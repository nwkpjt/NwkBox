import { useEffect, useMemo, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import {
  ArrowUp,
  Check,
  ChevronDown,
  FilePenLine,
  Paperclip,
  SlidersHorizontal,
  Square,
  Star,
  X,
} from 'lucide-react'
import type { Update } from '../shared/ipc-contract'
import type { Model, Message, Preview, Problem, Attachment, Send, Params } from '../shared/types'
import { Bubble, FileChip } from './Transcript'
import { Brand, Dialog, Icon, Feedback, useT } from './ui'
import { api, useWorkspace } from './workspace'
import { Parameters } from './Models'

function ModelPicker({ close }: { close: () => void }) {
  const t = useT()
  const { state, chat, saveChat, model, setup } = useWorkspace()
  const [term, search] = useState('')
  const providers = new Map(state.providers.map((p) => [p.id, p.name]))
  const query = term.trim().toLowerCase()
  const options = state.models
    .filter((x) =>
      [x.name, x.apiId, x.group, providers.get(x.providerId)].join(' ').toLowerCase().includes(query),
    )
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.group.localeCompare(b.group))
  function choose(next: Model) {
    if (model?.id !== next.id) saveChat({ modelId: next.id })
    close()
  }
  const list = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const hint = t('Поиск по модели, группе или провайдеру', 'Search model, group or provider')
  return (
    <Dialog title={t('Выбор модели', 'Choose model')} close={close}>
      <div className="flow">
        <input
          autoFocus
          ref={searchBox}
          data-testid="model-search"
          type="search"
          aria-label={hint}
          value={term}
          placeholder={hint}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && options.length) choose(options[0])
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              list.current?.querySelector('button')?.focus()
            }
          }}
          onChange={(e) => search(e.target.value)}
        />
        <div
          className="choices"
          ref={list}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const button = (event.target as HTMLElement).closest('button')
            const next =
              event.key === 'ArrowDown' ? button?.nextElementSibling : button?.previousElementSibling
            if (next instanceof HTMLButtonElement) next.focus()
            else if (event.key === 'ArrowUp') searchBox.current?.focus()
          }}
        >
          {!options.length && (
            <p role="status">
              {state.models.length
                ? t('Совпадений нет. Измените запрос.', 'No matches. Try another search.')
                : t('Добавьте модель в настройках.', 'Add a model in settings.')}
            </p>
          )}
          {options.map((x) => (
            <button
              key={x.id}
              className={model?.id === x.id ? 'selected' : ''}
              aria-current={model?.id === x.id}
              onClick={() => choose(x)}
            >
              {x.favorite && <Star />}
              <span>
                {x.name || x.apiId}
                <small>
                  {[
                    providers.get(x.providerId),
                    x.name && x.name !== x.apiId ? x.apiId : '',
                    (x.manual.visionInput ?? x.api.visionInput) === 'yes' ? t('Изображения', 'Vision') : '',
                    (x.manual.reasoning ?? x.api.reasoning) === 'yes' ? t('Рассуждения', 'Reasoning') : '',
                    x.group,
                    x.missing ? t('Нет в списке API', 'Not listed by API') : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {model?.id === x.id && <Check aria-hidden />}
            </button>
          ))}
        </div>
        {model && chat?.leaf && options.some((x) => x.providerId !== model.providerId) && (
          <small>
            {t(
              'При следующей отправке выбранный провайдер получит контекст этой ветки и вложения.',
              'The selected provider will receive this branch’s context and attachments on the next send.',
            )}
          </small>
        )}
        <button
          className="outline"
          onClick={() => {
            close()
            setup(state.providers.length ? 'models' : 'providers')
          }}
        >
          {t('Настроить модели', 'Manage models')}
        </button>
      </div>
    </Dialog>
  )
}

function Template({ text, apply, close }: { text: string; apply: (s: string) => void; close: () => void }) {
  const t = useT()
  const [values, set] = useState<Record<string, string>>({})
  const keys = Array.from(new Set(Array.from(text.matchAll(/\{\{([^{}]+)\}\}/g), (x) => x[1])))
  const result = text.replace(/\{\{([^{}]+)\}\}/g, (match, key) =>
    Object.hasOwn(values, key) ? values[key] : match,
  )
  return (
    <Dialog title={t('Шаблон сообщения', 'Message template')} close={close}>
      <div className="flow">
        {keys.map((k) => (
          <label key={k}>
            {k}
            <input
              value={Object.hasOwn(values, k) ? values[k] : ''}
              onChange={(e) => set({ ...values, [k]: e.target.value })}
            />
          </label>
        ))}
        <div className="plain">{result}</div>
        <button
          className="primary"
          onClick={() => {
            apply(result)
            close()
          }}
        >
          {t('Вставить', 'Insert')}
        </button>
      </div>
    </Dialog>
  )
}

function RequestDrawer({
  preview,
  problem,
  close,
}: {
  preview?: Preview
  problem?: Problem
  close: () => void
}) {
  const { chat, model, setup, saveChat } = useWorkspace()
  const t = useT()
  const [params, change] = useState<Params>(chat!.params)
  const [version, reset] = useState(0)
  const [showJson, setShowJson] = useState(false)
  return (
    <Dialog title={t('Параметры чата', 'Chat parameters')} close={close} style="drawer">
      <div className="flow">
        <button
          className="outline"
          onClick={() => {
            close()
            setup('models')
          }}
        >
          {t('Возможности модели', 'Model capabilities')}
        </button>
        <small>
          {t(
            'Пустые поля наследуют настройки пресета и модели.',
            'Empty fields inherit preset and model settings.',
          )}
        </small>
        <Parameters key={version} params={params} change={change} model={model} />
        <div className="row">
          <button data-testid="apply-params" className="primary" onClick={() => saveChat({ params })}>
            {t('Применить', 'Apply')}
          </button>
          <button
            onClick={() => {
              change({})
              reset(version + 1)
              saveChat({ params: {} })
            }}
          >
            {t('Сбросить', 'Reset')}
          </button>
        </div>
        <Feedback error={problem} />
        {preview && (
          <>
            <h3>{t('Текущий запрос', 'Current request')}</h3>
            <small>
              {t(
                'Оценка по объёму UTF-8, около 3 байт на токен и 1024 токена на изображение. Фактическое значение зависит от модели.',
                'UTF-8 estimate, about 3 bytes per token and 1024 tokens per image. Actual usage varies by model.',
              )}
            </small>
            <div className="stack compact">
              {[
                [t('Система', 'System'), preview.system],
                [
                  t('Сообщения', 'Messages'),
                  preview.estimate - preview.system - preview.documents - preview.images * 1024,
                ],
                [t('Документы', 'Documents'), preview.documents],
                [t('Изображения', 'Images'), preview.images * 1024],
                [t('Бюджет ответа', 'Output budget'), preview.output || t('Авто', 'Auto')],
                [t('Лимит', 'Limit'), preview.limit ?? t('Неизвестен', 'Unknown')],
              ].map(([k, v]) => (
                <div className="row spread" key={k}>
                  {k}
                  <b>{v}</b>
                </div>
              ))}
            </div>
            <details onToggle={(e) => setShowJson(e.currentTarget.open)}>
              <summary>{t('Предпросмотр JSON', 'Preview JSON')}</summary>
              <pre className="plain">
                {showJson &&
                  JSON.stringify(
                    preview.body,
                    (_, v) => (typeof v === 'string' && v.startsWith('data:image/') ? '[image]' : v),
                    2,
                  )}
              </pre>
            </details>
          </>
        )}
      </div>
    </Dialog>
  )
}

export function Conversation({ update, target }: { update?: Update; target?: { messageId: string } }) {
  const t = useT()
  const workspace = useWorkspace()
  const { model, state, check, refresh, saveChat, connected, setup, confirm } = workspace
  const chat = workspace.chat!
  const provider = state.providers.find((p) => p.id === model?.providerId)
  const preset = state.presets.find((p) => p.id === chat.presetId)
  const [panel, open] = useState<'params' | 'model' | 'template'>()
  const [loading, setLoading] = useState(!!chat.leaf)
  const [messages, setMessages] = useState<Message[]>([])
  const [request, setRequest] = useState<string>()
  const [submitting, submit] = useState(false)
  const [error, fail] = useState<Problem>()
  const [preview, view] = useState<Preview>()
  const [issue, report] = useState<Problem>()
  const [attachments, attach] = useState<Attachment[]>([])
  const [editing, edit] = useState<Message>()
  const [extracting, extract] = useState(false)
  const extraction = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const timeline = useRef<VirtuosoHandle>(null)
  const latest = useRef(0)
  const follow = useRef(true)
  const active = update?.requestId ?? request
  const busy = submitting || !!active || messages.some((m) => m.status === 'streaming')
  const draft = editing?.text ?? chat.draft
  const change = (text: string) => (editing ? edit({ ...editing, text }) : saveChat({ draft: text }))
  const files = editing?.attachments ?? attachments
  function setFiles(next: Attachment[]) {
    if (editing) edit((current) => current && { ...current, attachments: next })
    else attach(next)
  }
  const payload: Send = { chatId: chat.id, text: draft, attachments: files, editId: editing?.id }
  async function reload() {
    const seq = ++latest.current
    const result = await api.messages.list(chat.id)
    if (seq !== latest.current) return
    setLoading(false)
    if (check(result)) {
      setMessages(result.value)
      if (!result.value.some((m) => m.status === 'streaming')) setRequest(undefined)
    }
  }
  useEffect(() => {
    reload()
  }, [chat.leaf, state.chats.length])
  useEffect(
    () =>
      api.generation.onEvent((event) => {
        if (event.message.chatId === chat.id && event.message.status !== 'streaming') {
          setRequest(undefined)
          reload()
        }
      }),
    [chat.id],
  )
  useEffect(() => {
    let live = true
    const timer = setTimeout(async () => {
      if (!model) {
        report(undefined)
        view(undefined)
        return
      }
      const result = await api.generation.preview(payload)
      if (live) {
        view(result.ok ? result.value : undefined)
        report(result.ok ? undefined : result.error)
      }
    }, 220)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [chat, model, preset, messages, files, editing])
  const chain = useMemo(() => {
    const map = new Map(messages.map((m) => [m.id, m]))
    if (update) map.set(update.message.id, update.message)
    const result: Message[] = []
    let node = chat.leaf ? map.get(chat.leaf) : undefined
    while (node) {
      result.push(node)
      map.delete(node.id)
      node = node.parentId ? map.get(node.parentId) : undefined
    }
    return result.reverse()
  }, [chat.leaf, messages, update])
  function branch(m: Message) {
    let leaf = m
    const descendants = new Map(messages.map((x) => [x.parentId, x]))
    while (descendants.has(leaf.id)) {
      const id = leaf.id
      leaf = descendants.get(id)!
      descendants.delete(id)
    }
    saveChat({ leaf: leaf.id })
  }
  const visited = useRef<typeof target>(undefined)
  useEffect(() => {
    if (!target || visited.current === target || !messages.length) return
    const index = chain.findIndex((x) => x.id === target.messageId)
    const match = messages.find((x) => x.id === target.messageId)
    if (index === -1 && match && !busy) branch(match)
    else if (index >= 0) {
      visited.current = target
      timeline.current?.scrollToIndex({ index, align: 'center' })
    }
  }, [target, messages, chat.leaf, busy])
  async function send(data: Send = payload) {
    if (busy || extracting) return
    submit(true)
    fail(undefined)
    const result = await api.generation.start(data)
    if (result.ok) {
      setRequest(result.value.requestId)
      if (!data.retryId) {
        if (!data.editId) attach([])
        edit(undefined)
      }
      follow.current = true
      await Promise.all([refresh(), reload()])
    } else if (result.error.kind === 'vision_confirmation') {
      confirm(
        t(
          'Поддержка изображений неизвестна. Отправить их провайдеру?',
          'Vision support unknown. Send images to the provider?',
        ),
        () => send({ ...data, confirmVision: true }),
      )
    } else fail(result.error)
    submit(false)
  }
  async function addFiles(list: FileList) {
    if (extracting || submitting) return
    const all = Array.from(list)
    const seq = ++extraction.current
    const next = [...files]
    extract(true)
    fail(undefined)
    try {
      for (const item of all) {
        if (next.length >= 8 || item.size > 10485760) {
          fail({ kind: 'attachment_limit', detail: item.name })
          break
        }
        const bytes = new Uint8Array(await item.arrayBuffer())
        if (seq !== extraction.current) return
        const result = await api.attachments.extract({ name: item.name, bytes })
        if (seq !== extraction.current) return
        if (!result.ok) {
          fail(result.error)
          break
        }
        next.push(result.value)
      }
      if (seq === extraction.current) setFiles(next)
    } catch {
      fail({ kind: 'attachment_invalid', detail: '' })
    } finally {
      if (seq === extraction.current) extract(false)
    }
  }
  const over = preview?.limit && preview.estimate + preview.output > preview.limit
  return (
    <>
      <header className="topbar">
        <button
          data-testid="model"
          id="model"
          className="model"
          disabled={submitting}
          onClick={() => open('model')}
        >
          <i
            className={provider && connected.has(provider.id) ? 'online' : ''}
            title={
              provider && connected.has(provider.id)
                ? t('Подключение проверено', 'Connection checked')
                : t('Подключение не проверено', 'Connection not checked')
            }
          />
          <span>
            {model?.name || model?.apiId || t('Выберите модель', 'Choose model')}
            <small>
              {provider?.name} {model?.multiplier !== undefined && '≈ ×' + model.multiplier}
            </small>
          </span>
          <ChevronDown />
        </button>
        <div className="row">
          <select
            aria-label={t('Пресет', 'Preset')}
            value={chat.presetId ?? ''}
            onChange={(e) =>
              e.target.value === 'add'
                ? setup('presets')
                : saveChat({ presetId: e.target.value || undefined })
            }
          >
            <option value="">{t('Без пресета', 'No preset')}</option>
            {state.presets.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
            <option value="add">{t('Настроить…', 'Manage…')}</option>
          </select>
          <button
            className={over ? 'danger' : 'counter'}
            onClick={() => open('params')}
            title={t('Контекст, токены', 'Context, tokens')}
          >
            {preview ? '≈ ' + preview.estimate + ' / ' + (preview.limit ?? '?') : '—'}
          </button>
          <Icon label={t('Параметры', 'Parameters')} data-testid="params" onClick={() => open('params')}>
            <SlidersHorizontal />
          </Icon>
        </div>
      </header>
      {loading ? (
        <div className="center" role="status">
          {t('Загружаем историю…', 'Loading history…')}
        </div>
      ) : chain.length ? (
        <Virtuoso
          className="timeline"
          ref={timeline}
          data={chain}
          initialTopMostItemIndex={{ index: chain.length - 1, align: 'end' }}
          followOutput="auto"
          atBottomStateChange={(atBottom) => {
            follow.current = atBottom
          }}
          totalListHeightChanged={() => {
            if (follow.current) timeline.current?.scrollToIndex({ index: 'LAST', align: 'end' })
          }}
          computeItemKey={(_, m) => m.id}
          itemContent={(_, m) => (
            <Bubble
              m={m}
              siblings={messages.filter((x) => x.parentId === m.parentId)}
              branch={branch}
              busy={busy || extracting}
              reload={reload}
              edit={() => {
                edit(m)
                input.current?.focus()
              }}
              retry={() => send({ chatId: chat.id, text: '', attachments: [], retryId: m.id })}
            />
          )}
        />
      ) : (
        <div className="center">
          <Brand size={44} />
          <h1>
            {model ? t('С чего начнём?', 'Where should we start?') : t('Выберите модель', 'Choose a model')}
          </h1>
          {!model && (
            <button
              className="outline"
              onClick={() => (state.models.length ? open('model') : setup('providers'))}
            >
              {state.models.length
                ? t('Список моделей', 'Browse models')
                : t('Подключить провайдера', 'Connect provider')}
            </button>
          )}
        </div>
      )}
      <section className="compose-wrap">
        <Feedback error={error} />
        {over && (
          <p className="danger">
            {t(
              'Превышен лимит. Исключите часть сообщений или сократите вложения.',
              'Context exceeded. Exclude messages or shorten attachments.',
            )}
          </p>
        )}
        <div
          className="composer"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            addFiles(e.dataTransfer.files)
          }}
        >
          {editing && (
            <div className="row spread">
              {t('Редактирование в новой ветке', 'Editing in a new branch')}
              <Icon
                label={t('Отмена', 'Cancel')}
                disabled={extracting || submitting}
                onClick={() => edit(undefined)}
              >
                <X />
              </Icon>
            </div>
          )}
          {!!files.length && (
            <div className="row wrap">
              {files.map((f) => (
                <div className="row" key={f.id}>
                  <FileChip
                    file={f}
                    change={
                      extracting || submitting
                        ? undefined
                        : (text) => setFiles(files.map((x) => (x.id === f.id ? { ...x, text } : x)))
                    }
                  />
                  <Icon
                    label={t('Убрать', 'Remove') + ' ' + f.name}
                    disabled={extracting || submitting}
                    onClick={() => setFiles(files.filter((x) => x.id !== f.id))}
                  >
                    <X />
                  </Icon>
                </div>
              ))}
            </div>
          )}
          <textarea
            id="composer"
            data-testid="composer"
            aria-label={t('Сообщение', 'Message')}
            aria-keyshortcuts="Control+L"
            maxLength={1000000}
            rows={2}
            ref={input}
            value={draft}
            disabled={submitting}
            placeholder={t('Напишите сообщение…', 'Write a message…')}
            onChange={(e) => change(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault()
                addFiles(e.clipboardData.files)
              }
            }}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                (state.settings.send === 'enter' || e.ctrlKey || e.metaKey)
              ) {
                e.preventDefault()
                if (model && (draft.trim() || files.length)) send()
              }
            }}
          />
          <div className="row spread">
            <div className="row">
              <input
                data-testid="attach"
                type="file"
                multiple
                hidden
                ref={file}
                onChange={(e) => {
                  if (e.target.files) addFiles(e.target.files)
                  e.target.value = ''
                }}
              />
              <Icon
                label={t(
                  'Прикрепить файлы · до 8 по 10 МБ, 24 Мп, 200 000 знаков',
                  'Attach files · up to 8 × 10 MiB, 24 MP, 200,000 characters',
                )}
                disabled={extracting || submitting}
                onClick={() => file.current?.click()}
              >
                <Paperclip />
              </Icon>
              {extracting && (
                <button
                  onClick={() => {
                    extraction.current++
                    void api.attachments.cancel()
                    extract(false)
                  }}
                >
                  {t('Чтение · Отменить', 'Reading · Cancel')}
                </button>
              )}
              {preset?.template && (
                <button onClick={() => open('template')}>
                  <FilePenLine />
                  {t('Шаблон', 'Template')}
                </button>
              )}
            </div>
            <div className="row">
              <small>{state.settings.send === 'enter' ? 'Enter' : 'Ctrl + Enter'}</small>
              {active ? (
                <Icon
                  className="primary icon"
                  data-testid="stop"
                  label={t('Остановить', 'Stop')}
                  onClick={() => api.generation.cancel(active)}
                >
                  <Square fill="currentColor" />
                </Icon>
              ) : (
                <Icon
                  className="primary icon"
                  data-testid="send"
                  label={t('Отправить', 'Send')}
                  disabled={!model || busy || extracting || (!draft.trim() && !files.length)}
                  onClick={() => send()}
                >
                  <ArrowUp />
                </Icon>
              )}
            </div>
          </div>
        </div>
      </section>
      {panel === 'model' && <ModelPicker close={() => open(undefined)} />}
      {panel === 'params' && (
        <RequestDrawer preview={preview} problem={issue} close={() => open(undefined)} />
      )}
      {panel === 'template' && preset && (
        <Template text={preset.template} apply={(s) => change(draft + s)} close={() => open(undefined)} />
      )}
    </>
  )
}
