import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { classifyError, listModels, validateProvider } from '../core'
import { ProviderError } from '../core/errors'
import { probeModel } from '../core/probe'
import { validateImage } from '../core/images'
import type { Store } from './db'
import type { Secrets } from './secrets'
import type { Calls, Result } from '../shared/ipc-contract'
import type { Model, Problem, Send } from '../shared/types'
import { schemas, modelSchema, messageSchema, problemSchema } from '../shared/schemas'
import { Dictation } from './dictation'
import { Generation, required } from './generation'
import { extract, cancelExtraction } from './extract'

type Handlers = { [K in keyof Calls]: (input: Calls[K][0]) => Calls[K][1] | Promise<Calls[K][1]> }

function problem(error: unknown): Problem {
  if (error instanceof ProviderError) return classifyError(error)
  if (error instanceof Error && /^(vault_|os_unavailable|corrupt_secret)/.test(error.message))
    return { kind: 'locked', detail: 'Vault' }
  if (
    error instanceof Error &&
    /^(invalid_|unsupported_|archive_|snapshot_|unsafe_destination)/.test(error.message)
  )
    return { kind: 'invalid', detail: 'File' }
  return { kind: 'storage', detail: 'Local data' }
}
function checkFiles(input: Send) {
  for (const file of input.attachments) {
    if (!file.dataUrl) continue
    const bytes = Buffer.from(file.dataUrl.split(',')[1], 'base64')
    if (bytes.length !== file.size || validateImage(bytes) !== file.mime)
      throw new ProviderError('attachment_invalid', 'Image')
  }
}

export function register(win: BrowserWindow, entry: string, db: Store, secrets: Secrets, portable: boolean) {
  const contents = win.webContents
  const voice = new Dictation(contents,entry)
  const gen = new Generation(db, secrets, ({ requestId, message }) => {
    if (!contents.isDestroyed() && contents.getURL() === entry)
      contents.send('generation.event', { requestId, message: messageSchema.parse(message) })
  })
  // Retain only failed text writes. Attachments remain scoped to the renderer.
  const drafts = new Map<string, string>()
  const connecting = new Map<string, AbortController>()
  const probes = new Map<string, { providerId: string; controller: AbortController }>()
  function stopProbes(providerId?: string) {
    for (const probe of probes.values()) {
      if (!providerId || providerId === probe.providerId) probe.controller.abort()
    }
  }
  function stop() {
    voice.stop()
    stopProbes()
    cancelExtraction()
    gen.stop()
    for (const c of connecting.values()) c.abort()
    connecting.clear()
  }
  function canClose() {
    if (!gen.pendingCount && !drafts.size) return true
    let russian = true
    try {
      russian = db.state().settings.lang === 'ru'
    } catch {
      // Even if the profile is temporarily unreadable, the user must be able to stay and copy answers.
    }
    const warnings = []
    if (gen.pendingCount)
      warnings.push((russian ? 'Несохранённые ответы' : 'Unsaved answers') + ' (' + gen.pendingCount + ')')
    if (drafts.size)
      warnings.push((russian ? 'Несохранённые черновики' : 'Unsaved drafts') + ' (' + drafts.size + ')')
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: warnings.join(' · '),
      detail: russian
        ? 'При выходе без сохранения изменения будут потеряны. Можно остаться и скопировать текст.'
        : 'Unsaved changes will be lost if you exit. You can stay and copy the text.',
      buttons: russian
        ? ['Остаться', 'Сохранить и выйти', 'Выйти без сохранения']
        : ['Stay', 'Save and exit', 'Exit without saving'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (choice === 2) return true
    if (choice !== 1) return false
    try {
      gen.saveAllPending(drafts)
      drafts.clear()
      return true
    } catch {
      dialog.showMessageBoxSync(win, {
        type: 'error',
        message: drafts.size
          ? russian
            ? 'Не удалось сохранить изменения'
            : 'Could not save changes'
          : russian
            ? 'Не удалось сохранить ответы'
            : 'Could not save answers',
        detail: russian
          ? 'Скопируйте текст или проверьте место на диске и повторите сохранение.'
          : 'Copy the text or check the available disk space and retry saving.',
        buttons: ['OK'],
      })
      return false
    }
  }
  function confirm(ru: string, en: string, detail = '') {
    const russian = db.state().settings.lang === 'ru'
    return (
      dialog.showMessageBoxSync(win, {
        type: 'question',
        message: russian ? ru : en,
        detail,
        buttons: russian ? ['Отмена', 'Продолжить'] : ['Cancel', 'Continue'],
        defaultId: 0,
        cancelId: 0,
      }) === 1
    )
  }
  function choose(extension: string) {
    return dialog.showOpenDialogSync(win, {
      properties: ['openFile'],
      filters: [{ name: 'NwkBox', extensions: [extension] }],
    })?.[0]
  }
  function save(extension: string) {
    return dialog.showSaveDialogSync(win, {
      defaultPath: 'NwkBox-' + new Date().toISOString().slice(0, 10) + '.' + extension,
      filters: [{ name: 'NwkBox', extensions: [extension] }],
    })
  }
  function idle() {
    gen.assertIdle()
    if (connecting.size || probes.size) throw new ProviderError('busy', 'Connection')
  }
  const handlers: Handlers = {
    'voice.start': input=>voice.start(input),
    'voice.push': input=>voice.push(input),
    'voice.cancel': id=>voice.stop(id),
    'app.state': () => {
      const state = db.state()
      for (const chat of state.chats) chat.draft = drafts.get(chat.id) ?? chat.draft
      const statuses = Object.fromEntries(
        state.providers.map((p) => [p.id, secrets.status(db.secretId(p.id))]),
      )
      return {
        ...state,
        secrets: statuses,
        unsavedDrafts: [...drafts.keys()],
        portable,
        osAvailable: secrets.osAvailable,
        version: app.getVersion(),
      }
    },
    'app.open': async (href) => {
      const url = new URL(href)
      if (url.username || url.password || !['http:', 'https:'].includes(url.protocol))
        throw new ProviderError('invalid', 'URL')
      if (confirm('Открыть ссылку в браузере?', 'Open link in your browser?', url.href))
        await shell.openExternal(url.href)
    },
    'settings.save': (input) => db.saveSettings(input),
    'providers.save': ({ provider, secret }) => {
      const normalized = validateProvider(provider)
      const old = db.state().providers.find((p) => p.id === provider.id)
      const previous = old && db.secretId(provider.id)
      connecting.get(provider.id)?.abort()
      stopProbes(provider.id)
      let allocated: string | undefined
      try {
        db.transaction(() => {
          db.saveProvider(normalized, Boolean(secret))
          if (secret) {
            allocated = db.secretId(provider.id)
            secrets.set(allocated, secret.credentials, secret.mode, secret.password)
          }
        })
      } catch (error) {
        if (allocated && allocated !== previous) secrets.remove(allocated)
        throw error
      }
      if (previous && previous !== db.secretId(provider.id)) secrets.remove(previous)
    },
    'providers.remove': (id) => {
      connecting.get(id)?.abort()
      stopProbes(id)
      const key = db.secretId(id)
      db.removeProvider(id)
      secrets.remove(key)
    },
    'providers.cancel': (id) => connecting.get(id)?.abort(),
    'providers.connect': async (id) => {
      if (connecting.has(id)) throw new ProviderError('busy', 'Connection')
      const provider = required(db.state().providers.find((p) => p.id === id))
      const controller = new AbortController()
      connecting.set(id, controller)
      try {
        const found = await listModels(provider, secrets.get(db.secretId(id)), controller.signal)
        if (controller.signal.aborted) throw new ProviderError('aborted', 'Connection')
        // An empty catalog can also mean a temporarily unavailable index.
        // Keep configured IDs usable until a nonempty catalog replaces it.
        if (found.length === 0) return []
        const known = db.state().models.filter((m) => m.providerId === id)
        const index = new Map(known.map((m) => [m.apiId, m]))
        const models: Model[] = found.map(({ id: apiId, api }) => {
          const previous = index.get(apiId)
          index.delete(apiId)
          return modelSchema.parse({
            id: randomUUID(),
            providerId: id,
            apiId,
            name: apiId,
            group: '',
            favorite: false,
            manual: {},
            params: {},
            think: false,
            disabled: [],
            ...previous,
            missing: false,
            api,
          })
        })
        db.transaction(() => {
          for (const model of models) db.saveModel(model)
          for (const missing of index.values()) db.saveModel({ ...missing, missing: true })
        })
        return models
      } finally {
        connecting.delete(id)
      }
    },
    'secrets.unlock': ({ id, password }) => secrets.unlock(db.secretId(id), password),
    'secrets.remove': (id) => {
      stopProbes(id)
      secrets.remove(db.secretId(id))
    },
    'models.probe': async ({ id, kind, effort }) => {
      if (probes.has(id)) throw new ProviderError('busy', 'Probe')
      const { models, providers } = db.state()
      const model = required(models.find((m) => m.id === id))
      const provider = required(providers.find((p) => p.id === model.providerId))
      const credentials = secrets.get(db.secretId(provider.id))
      const controller = new AbortController()
      probes.set(id, { providerId: provider.id, controller })
      try {
        const result = await probeModel(provider, model, credentials, kind, controller.signal, effort)
        if (controller.signal.aborted) throw new ProviderError('aborted', 'Probe')
        return result
      } finally {
        probes.delete(id)
      }
    },
    'models.cancelProbe': (id) => probes.get(id)?.controller.abort(),
    'models.save': (input) => {
      const previous = db.state().models.find((m) => m.id === input.id)
      if (previous && previous.providerId !== input.providerId) throw new ProviderError('invalid', 'Provider')
      probes.get(input.id)?.controller.abort()
      db.saveModel({ ...input, api: previous?.apiId === input.apiId ? previous.api : {} })
    },
    'models.remove': (id) => {
      probes.get(id)?.controller.abort()
      db.removeModel(id)
    },
    'chats.save': (input) => {
      const pending = drafts.get(input.id)
      db.saveChat(pending === undefined ? input : { ...input, draft: pending })
      drafts.delete(input.id)
    },
    'chats.draft': ({ id, text }) => {
      try {
        db.saveDraft(id, text)
        drafts.delete(id)
      } catch (error) {
        // Ignore late writes to deleted chats. A failed update must not recreate one.
        if (!(error instanceof Error && error.message === 'invalid_chat')) drafts.set(id, text)
        throw error
      }
    },
    'chats.remove': (id) => {
      gen.assertIdle(id)
      db.removeChat(id)
      gen.discardPending(id)
      drafts.delete(id)
    },
    'chats.search': (input) => db.search(input),
    'folders.save': (input) => db.saveFolder(input),
    'folders.remove': (id) => db.removeFolder(id),
    'presets.save': (input) => db.savePreset(input),
    'presets.remove': (id) => db.removePreset(id),
    'messages.list': (id) => db.messages(id),
    'messages.timeline': (id) => gen.timeline(id),
    'messages.files': ({ chatId, messageId, fileId }) => db.messageFiles(chatId, messageId, fileId),
    'messages.exclude': ({ chatId, id, excluded }) => {
      if (!db.setExcluded(chatId, id, excluded)) throw new ProviderError('busy', 'Generation')
    },
    'generation.estimate': (input) => {
      const { estimate, output, limit, system, images, documents } = gen.prepare(input, true).request
      return { estimate, output, limit, system, images, documents }
    },
    'generation.preview': ({ chatParams, ...input }) => gen.prepare(input, true, chatParams).request,
    'generation.start': (input) => {
      checkFiles(input)
      const started = gen.start(input)
      if (!input.editId && !input.retryId) drafts.delete(input.chatId)
      return started
    },
    'generation.cancel': (id) => gen.cancel(id),
    'generation.savePending': ({ chatId, messageId }) => gen.savePending(chatId, messageId),
    'attachments.cancel': cancelExtraction,
    'attachments.extract': extract,
    'data.export': ({ format, ids }) => {
      const path = save(format === 'markdown' ? 'md' : 'json')
      if (!path) return false
      if (format === 'markdown') db.exportMarkdown(path, ids[0])
      else db.exportJSON(path, ids)
      return true
    },
    'data.preview': () => {
      const path = choose('json')
      return path ? db.previewImport(path) : []
    },
    'data.import': (ids) => db.importChats(ids),
    'data.backup': () => {
      const path = save('sqlite')
      if (!path) return false
      db.backup(path)
      return true
    },
    'data.restore': () => {
      idle()
      const path = choose('sqlite')
      if (
        !path ||
        !confirm(
          'Заменить данные профиля и удалить текущие ключи?',
          'Replace profile data and remove current keys?',
          path,
        )
      )
        return false
      db.restore(path)
      gen.discardPending()
      drafts.clear()
      secrets.reset()
      return true
    },
    'data.clear': () => {
      idle()
      if (!confirm('Удалить все чаты и вложения?', 'Remove all chats and attachments?')) return false
      db.clearHistory()
      gen.discardPending()
      drafts.clear()
      return true
    },
    'data.reset': () => {
      idle()
      if (!confirm('Удалить все данные профиля и ключи?', 'Remove all profile data and keys?')) return false
      db.reset()
      gen.discardPending()
      drafts.clear()
      secrets.reset()
      return true
    },
  }
  function bind<K extends keyof Calls>(channel: K) {
    const [input, output] = schemas[channel]
    ipcMain.handle(channel, async (event, payload): Promise<Result<Calls[K][1]>> => {
      if (
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url !== entry
      )
        return { ok: false, error: { kind: 'invalid', detail: 'Origin' } }
      try {
        const parsed = input.safeParse(payload)
        if (!parsed.success)
          return {
            ok: false,
            error: { kind: 'invalid', detail: channel + ' ' + parsed.error.issues[0].path.join('.') },
          }
        const result = await handlers[channel](parsed.data as Calls[K][0])
        return { ok: true, value: output.parse(result) as Calls[K][1] }
      } catch (error) {
        const checked = problemSchema.safeParse(problem(error))
        return { ok: false, error: checked.success ? checked.data : { kind: 'invalid', detail: channel } }
      }
    })
  }
  for (const key of Object.keys(handlers) as (keyof Calls)[]) bind(key)
  return { canClose, stop }
}
