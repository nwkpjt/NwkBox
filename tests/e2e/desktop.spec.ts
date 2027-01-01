import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { writeFileSync, mkdtempSync, rmSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

import { docxFile, pdfFile } from '../fixtures/documents'

const pageErrors: string[] = []
const requests: Record<string, unknown>[] = []
let emptyCatalog = false
let appendReply: ((text: string, done?: boolean) => void) | undefined
const queries: { query: string; authenticated: boolean }[] = []
const server = createServer(async (req, res) => {
  if (req.url?.startsWith('/find/search?')) {
    const query = new URL(req.url, 'http://localhost').searchParams.get('q') ?? ''
    queries.push({ query, authenticated: !!req.headers.authorization })
    if (query === 'wait for search') return
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        results:
          query === 'nothing here'
            ? []
            : [
                {
                  title: 'Electron · Releases',
                  url: 'https://www.electronjs.org/releases',
                  content: 'Fixture version 42',
                },
                { title: 'Chromium · Project', url: 'https://www.chromium.org/', content: 'Second snippet' },
              ],
      }),
    )
    return
  }
  if (req.url === '/slow/models') return
  if (emptyCatalog && req.url === '/v1/models') {
    res.end('{"data":[]}')
    return
  }
  if (req.url === '/v1/models' || req.url === '/second/models') {
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        data: [
          {
            id: 'Atlas',
            capabilities: { visionInput: true, reasoning: true },
            reasoning_efforts: ['low', 'high'],
            context_length: 16384,
          },
          { id: 'Boreal' },
        ],
      }),
    )
    return
  }
  if (!['/v1/chat/completions', '/second/chat/completions'].includes(req.url!)) {
    res.writeHead(404)
    res.end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const expected = req.url === '/second/chat/completions' ? 'local-test-two' : 'local-test-one'
  requests.push({
    ...body,
    route: req.url,
    correctProviderKey: req.headers.authorization === 'Bearer ' + expected,
  })
  const prompt = body.messages.at(-1).content
  if (body.model === 'Boreal' && prompt === 'Count from one to five in English.') return
  if (prompt === 'await-first-token') return
  if (prompt === 'timeout' && requests.filter((r) => JSON.stringify(r).includes('timeout')).length === 1)
    return
  if (prompt === 'error') {
    res.writeHead(429, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'Limit reached' } }))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = (delta: object) => res.write('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n')
  if (prompt === 'controlled stream') {
    appendReply = (content, done) => {
      send({ content })
      if (done) res.end('data: [DONE]\n\n')
    }
    appendReply('**Start** [unfinished](https://example.org/)\n\n')
    return
  }
  send({ reasoning_content: 'Сравню варианты.' })
  send({ content: 'Сначала определим цель.' })
  if (typeof prompt === 'string' && prompt.includes('Fixture version 42'))
    send({ content: '\n\nRelease [1] and second source [2]. Missing [4]. array[1] and `[1]`.' })
  if (prompt === 'cancel') return
  if (prompt === 'timeout') send({ content: '\n\n$E=mc^2$\n\n```js\nconst project = 1\n```\n' })
  setTimeout(() => {
    send({
      content:
        '\\n\\n| Этап | Результат |\\n| --- | --- |\\n| Анализ | Список задач |\\n| Проверка | Отчёт |'.replaceAll(
          '\\n',
          '\n',
        ),
    })
    res.end('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":21}}\n\ndata: [DONE]\n\n')
  }, 450)
})
let app: ElectronApplication
let page: Page
let root: string
const id = (key: string) => page.getByTestId(key)
async function launch() {
  const executablePath = process.env.NWKBOX_EXECUTABLE
  const headless = process.platform === 'linux' && process.env.NWKBOX_HEADLESS === '1'
  app = await electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      ...(headless ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--user-data-dir=' + root,
      '--password-store=basic',
    ],
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => pageErrors.push(e.name))
  await page.waitForLoadState('domcontentloaded')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1366, 768))
}
async function applyAndCloseImmediately() {
  // Request dismissal in the same task, before the save IPC can resolve.
  await id('apply-params').evaluate((button) => {
    if (!(button instanceof HTMLButtonElement) || button.disabled) throw Error('Apply is unavailable')
    const drawer = button.closest('dialog')!
    button.click()
    drawer.requestClose()
  })
}
async function shot(name: string) {
  const dir = process.env.NWKBOX_SCREENSHOTS ?? 'test-results/screenshots'
  mkdirSync(dir, { recursive: true })
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const path = join(dir, name + '.png')
  if (name === 'thinking-zoom') {
    // Chromium page screenshots clip the native viewport at non-default zoom.
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'),
    )
    writeFileSync(path, Buffer.from(png, 'base64'))
  } else await page.screenshot({ path, animations: 'disabled' })
}
test.beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
})
test.afterAll(() => {
  server.closeAllConnections()
  server.close()
})
test.beforeEach(() => {
  emptyCatalog = false
  appendReply = undefined
  queries.length = 0
  requests.length = 0
  pageErrors.length = 0
  root = mkdtempSync(join(tmpdir(), 'nwkbox-test-'))
})
test.afterEach(async () => {
  if (app) {
    // A failed test may leave a pending answer. Never block teardown on a native dialog.
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 2
      })
      .catch(() => {})
    await app.close()
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})
test('desktop onboarding, streaming, persisted branches, IPC, files and recovery', async () => {
  await launch()
  await expect(id('theme')).toHaveValue('dark')
  await shot('setup')
  await id('theme').selectOption('light')
  await shot('light-setup')
  await id('theme').selectOption('dark')
  const documents = [
    { name: 'note.pdf', data: Array.from(pdfFile('hello')) },
    { name: 'note.docx', data: Array.from(await docxFile().generateAsync({ type: 'nodebuffer' })) },
  ]
  for (const file of documents) {
    const result = await page.evaluate(async ({ name, data }) => {
      const extracted = await window.nwk.attachments.extract({ name, bytes: new Uint8Array(data) })
      return extracted.ok ? extracted.value.text?.trim() : extracted.error.kind
    }, file)
    expect(result).toBe(file.name.endsWith('pdf') ? 'hello' : 'test')
  }
  await id('continue').click()
  await id('provider').selectOption('new')
  await id('provider-name').fill('Local API')
  await id('base-url').fill('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1')
  await id('connect').click()
  await expect(id('select-model')).toBeVisible()
  // A normal visibility check after clicking misses a one-frame empty workspace.
  const transition = await page.evaluateHandle(() => {
    let flashed = false
    const observer = new MutationObserver(() => {
      flashed ||= !!document.querySelector('.start-workspace')
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      return flashed
    }
  })
  await id('finish').click()
  await expect(id('composer')).toBeVisible()
  expect(await transition.evaluate((stop) => stop())).toBe(false)
  await transition.dispose()
  await expect(id('composer')).toBeFocused()
  expect(await page.evaluate(() => typeof window.require)).toBe('undefined')
  expect(await page.evaluate(async () => (await window.nwk.app.open('file:///etc/hosts')).ok)).toBe(false)
  await expect(id('thinking')).toContainText('Авто')
  await expect(id('params').locator('meter')).toHaveAttribute('max', '16384')
  await shot('empty')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 530))
  await expect(page.locator('.topbar select')).toHaveAttribute('title', 'Без пресета')
  await expect(id('model')).toHaveAttribute('title', 'Atlas · Local API')
  await expect
    .poll(() =>
      id('params').evaluate((el) => {
        const counter = el.querySelector('.counter')!
        const icon = el.querySelector('svg')!
        return icon.getBoundingClientRect().left - counter.getBoundingClientRect().right
      }),
    )
    .toBeGreaterThan(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1366, 768))
  await id('thinking').click()
  const levels = page.getByRole('menuitemradio')
  await expect(levels).toHaveCount(3)
  await expect(levels.first()).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(id('thinking')).toContainText('Глубокое')
  await expect(id('thinking')).toBeFocused()
  await id('composer').fill('Как подготовить план проекта?')
  await id('send').click()
  await expect(id('assistant').last()).toContainText('Сначала')
  await expect(id('assistant').last()).toContainText('Отчёт')
  await shot('chat')
  expect(requests[0]).toMatchObject({ model: 'Atlas', stream: true, reasoning_effort: 'high' })
  await page.keyboard.press('Control+Shift+m')
  await expect(levels.last()).toBeFocused()
  await shot('thinking')
  await page.keyboard.press('Escape')
  await expect(id('thinking')).toBeFocused()
  await app.close()
  await launch()
  await expect(id('assistant').last()).toContainText('Отчёт')
  await expect(id('thinking')).toContainText('Глубокое')
  await id('thinking').click()
  await page.getByRole('menuitemradio').first().click()
  await expect(id('thinking')).toContainText('Авто')
  await page.keyboard.press('Control+k')
  await expect(id('search')).toBeFocused()
  await id('search').fill('определим')
  await expect(page.locator('aside')).toContainText('определим')
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.hit').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(id('search')).toBeFocused()
  await expect(id('search')).toHaveValue('')
  await id('search').fill('nomatchesxyz')
  await expect(page.locator('aside')).toContainText('Ничего не найдено')
  await page.keyboard.press('Escape')
  await id('composer').fill('cancel')
  await id('send').click()
  await expect(id('assistant').last()).toContainText('Сначала')
  expect(requests[1]).not.toHaveProperty('reasoning_effort')
  await id('stop').click()
  await expect(id('stop')).toHaveCount(0)
  await id('composer').fill('error')
  await id('send').click()
  await expect(id('assistant').last()).toContainText('429')
  await shot('error')
  const result = await page.evaluate(async () => {
    const api = window.nwk
    const snap = await api.app.state()
    if (!snap.ok) throw Error(snap.error.kind)
    const { chats, models, settings } = snap.value
    const chat = chats[0]
    const history = await api.messages.list(chat.id)
    if (!history.ok) throw Error(history.error.kind)
    const statuses = history.value.map((m) => m.status)
    const invalid = await api.attachments.extract({ name: '../bad.png', bytes: new Uint8Array([1]) })
    const doc = await api.attachments.extract({
      name: 'brief.txt',
      bytes: new TextEncoder().encode('Project brief'),
    })
    if (!doc.ok) throw Error(doc.error.kind)
    const file = await api.attachments.extract({
      name: 'dot.png',
      bytes: Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
        (c) => c.charCodeAt(0),
      ),
    })
    if (!file.ok) throw Error(file.error.kind)
    const model = models.find((m) => m.apiId === 'Boreal')!
    const folder = { id: crypto.randomUUID(), name: 'Planning' }
    await api.folders.save(folder)
    await api.chats.save({ ...chat, folderId: folder.id, modelId: model.id, params: { effort: 'high' } })
    const input = {
      chatId: chat.id,
      text: 'Describe',
      attachments: [doc.value, file.value],
      editId: history.value[0].id,
    }
    const summary = await api.generation.preview(input)
    if (!summary.ok) throw Error(summary.error.kind)
    const previewBody = JSON.stringify(summary.value.body)
    const denied = await api.generation.start(input)
    const started = await api.generation.start({ ...input, confirmVision: true })
    await api.settings.save({ ...settings, lang: 'en', theme: 'dark' })
    return { denied, started, statuses, invalid, previewBody }
  })
  expect(result.invalid.ok).toBe(false)
  expect(result.previewBody).toContain('[image]')
  expect(result.previewBody).not.toContain('data:image/png')
  expect(result.statuses).toEqual(['completed', 'completed', 'completed', 'cancelled', 'completed', 'failed'])
  expect(result.denied).toMatchObject({ ok: false, error: { kind: 'vision_confirmation' } })
  expect(result.started.ok).toBe(true)
  await expect.poll(() => requests.length).toBe(4)
  expect(requests[3]).toMatchObject({ model: 'Boreal', reasoning_effort: 'high' })
  expect(JSON.stringify(requests[3])).toContain('Project brief')
  expect(JSON.stringify(requests[3])).toContain('data:image/png')
  expect(requests[3].messages).toHaveLength(1)
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const s = await window.nwk.app.state()
        if (!s.ok) return
        const list = await window.nwk.messages.list(s.value.chats[0].id)
        if (list.ok && list.value.length === 8) return list.value.at(-1)?.status
      }),
    )
    .toBe('completed')
  await app.close()
  await launch()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(id('assistant')).toHaveCount(1)
  await id('user').locator('.file').filter({ hasText: 'dot.png' }).click()
  await expect(page.getByRole('img', { name: 'dot.png' })).toHaveJSProperty('naturalWidth', 1)
  await page.keyboard.press('Escape')
  await id('params').click()
  await expect(id('budget')).toBeVisible()
  await shot('parameters')
  await page.keyboard.press('Escape')
  await expect(id('params')).toBeFocused()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(690, 510))
  await expect(id('settings')).toBeHidden()
  await shot('compact-chat')
  await id('thinking').click()
  await expect(page.getByRole('menu')).toBeInViewport({ ratio: 0.98 })
  await expect(page.getByRole('menu').getByRole('menuitemradio').first()).toBeInViewport()
  await shot('compact-thinking')
  await page.keyboard.press('Escape')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1366, 768))
  await id('settings').click()
  await id('tab-models').click()
  await shot('models')
  const editedName = page.getByLabel('Name', { exact: true })
  await editedName.fill('Unsaved draft')
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ index: 0 })
  await expect(id('confirm')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editedName).toHaveValue('Unsaved draft')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(840, 600))
  await shot('small')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(2560, 1440))
  await shot('large')
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(resolve(root))

  await page.keyboard.press('Escape')
  await id('confirm').click()
  const file = join(root, 'archive.json')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialogSync = () => path
    dialog.showOpenDialogSync = () => [path]
  }, file)
  const transfer = await page.evaluate(async () => {
    const api = window.nwk
    const current = await api.app.state()
    if (!current.ok) throw Error(current.error.kind)
    const id = current.value.chats[0].id
    const exported = await api.data.export({ format: 'json', ids: [id] })
    if (!exported.ok) throw Error(exported.error.kind)
    const preview = await api.data.preview()
    if (!preview.ok) throw Error(preview.error.kind)
    const received = await api.data.import([preview.value[0].id])
    if (!received.ok) throw Error(received.error.kind)
    const messages = await api.messages.list(received.value[0])
    if (!messages.ok) throw Error(messages.error.kind)
    return {
      count: messages.value.length,
      files: messages.value.flatMap((m) => m.attachments.map((a) => a.name)),
    }
  })
  expect(transfer).toEqual({ count: 8, files: ['brief.txt', 'dot.png'] })
  await id('new-chat').click()
  await expect(id('assistant')).toHaveCount(0)
  await id('params').click()
  await id('timeout').fill('1')
  await id('apply-params').click()
  await expect(id('apply-params')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(id('apply-params')).toBeHidden()
  await id('composer').fill('timeout')
  await id('send').click()
  await expect(id('assistant').last()).toContainText('timed out')
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await id('confirm').click()
  await expect(page.locator('.snippet code span').first()).toBeVisible()
  await expect(page.locator('.katex').first()).toBeVisible()
  await expect(id('assistant').last()).toContainText('Отчёт')
  await shot('retry')
  // A branch edit must not replace the unsent draft.
  await id('composer').fill('keep this draft')
  await id('user').first().getByRole('button', { name: 'Edit', exact: true }).click()
  await id('composer').fill('updated branch')
  await id('send').click()
  await expect(id('user').last()).toContainText('updated branch')
  await expect(id('assistant').last()).toContainText('Отчёт')
  await expect(id('composer')).toHaveValue('keep this draft')
  await page.keyboard.press('Control+k')
  await id('search').fill('timeout')
  // The title matches too. Pick the message result to navigate to the other branch.
  await expect(page.locator('.hit')).toHaveCount(2)
  await page.locator('.hit:has(small)').focus()
  await page.keyboard.press('Enter')
  await expect(id('user').last()).toContainText('timeout')
  await expect(id('user').last()).toHaveAttribute('data-highlight', 'true')
  await page.keyboard.press('Escape')
  await id('user').first().getByRole('button', { name: 'Next version' }).click()
  await expect(id('user').last()).toContainText('updated branch')
  await expect(id('composer')).toHaveValue('keep this draft')
  const limit = await page.evaluate(async () => {
    const api = window.nwk
    const s = await api.app.state()
    if (!s.ok) throw Error(s.error.kind)
    const chat = s.value.chats.find((c) => c.id === s.value.settings.lastChat)!
    const model = s.value.models.find((m) => m.id === chat.modelId)!
    await api.models.save({ ...model, manual: { contextWindow: 1 } })
    return api.generation.start({ chatId: chat.id, text: 'too long', attachments: [] })
  })
  expect(limit).toMatchObject({ ok: false, error: { kind: 'context_length' } })
  const owner = await page.evaluate(async () => {
    const api = window.nwk
    const snapshot = await api.app.state()
    if (!snapshot.ok) throw Error('Profile')
    const provider = snapshot.value.providers[0]
    const result = await api.providers.save({
      provider,
      secret: {
        mode: 'vault',
        password: 'test-password',
        credentials: { key: 'synthetic-credential-34921', headers: {} },
      },
    })
    if (!result.ok) throw Error(result.error.kind)
    return provider.id
  })
  await app.close()
  for (const path of [
    join(root, 'nwkbox.sqlite'),
    ...readdirSync(join(root, 'secrets')).map((name) => join(root, 'secrets', name)),
  ]) {
    expect(readFileSync(path).includes('synthetic-credential-34921')).toBe(false)
  }
  await launch()
  const vault = await page.evaluate(async (id) => {
    const api = window.nwk
    const snapshot = await api.app.state()
    if (!snapshot.ok) throw Error(snapshot.error.kind)
    const incorrect = await api.secrets.unlock({ id, password: 'wrong' })
    const valid = await api.secrets.unlock({ id, password: 'test-password' })
    return { mode: snapshot.value.secrets[id], wrong: incorrect.ok, valid: valid.ok }
  }, owner)
  expect(vault).toEqual({ mode: 'locked', wrong: false, valid: true })
  await id('composer').fill('first draft')
  await id('new-chat').click()
  await id('composer').fill('second draft')
  const drafts = await page.evaluate(async () => {
    const state = await window.nwk.app.state()
    return state.ok ? state.value.chats.map((chat) => chat.draft) : []
  })
  expect(drafts).toEqual(expect.arrayContaining(['first draft', 'second draft']))
  expect(pageErrors).toEqual([])
})

test('provider cancellation, keyboard model switching and stopping a pending response', async () => {
  await launch()
  await id('lang').selectOption('en')
  await id('continue').click()
  await id('provider').selectOption('new')
  await id('provider-name').fill('Local one')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  await id('base-url').fill(base + '/slow')
  await id('connect').click()
  await id('cancel-connect').click()
  await expect(page.getByRole('alert')).toContainText('Request cancelled')
  await expect(id('provider')).toBeEnabled()
  await expect(id('provider').locator('option:checked')).toHaveText('Local one')
  await id('base-url').fill(base + '/v1')
  await id('api-key').fill('local-test-one')
  await id('connect').click()
  await expect(id('select-model').locator('option')).toHaveCount(2)
  await page.getByText('Enter a model ID manually').click()
  await page.getByRole('textbox', { name: 'Model ID', exact: true }).fill('Atlas')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(id('finish')).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(id('select-model').locator('option')).toHaveCount(2)
  await id('finish').click()
  await id('composer').fill('await-first-token')
  await id('send').click()
  await expect.poll(() => requests.at(-1)?.route).toBe('/v1/chat/completions')
  expect(requests.at(-1)?.correctProviderKey).toBe(true)
  await expect(id('user')).toContainText('await-first-token')
  await id('new-chat').click()
  await expect(id('user')).toHaveCount(0)
  await page.locator('.chat-link button[title="await-first-token"]').click()
  await id('stop').click()
  await expect(id('assistant')).toContainText('Stopped')
  await id('composer').fill('test message')
  await page.keyboard.press('Control+,')
  await id('provider').selectOption('new')
  await id('provider-name').fill('Local two')
  await id('base-url').fill(base + '/second')
  await id('api-key').fill('local-test-two')
  await id('connect').click()
  await expect(page.getByRole('dialog')).toContainText('Connected. Models')
  await expect(id('provider').locator('option:checked')).toHaveText('Local two')
  await page.keyboard.press('Escape')
  await expect(id('composer')).toBeFocused()
  await page.keyboard.press('Control+m')
  await expect(id('model-search')).toBeFocused()
  await id('model-search').fill('missingxyz')
  await expect(page.getByRole('status').filter({ hasText: 'No matches' })).toBeVisible()
  await id('model-search').fill('local two')
  await expect(page.locator('.choices button')).toHaveCount(2)
  await expect(page.locator('.choices button').first()).toContainText('Vision')
  await shot('picker')
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.choices button').first()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(id('model')).toContainText('Local two')
  await expect(id('composer')).toHaveValue('test message')
  await id('params').click()
  await id('effort').selectOption('high')
  await applyAndCloseImmediately()
  await expect(id('apply-params')).toBeHidden()
  await id('attach').setInputFiles({
    name: 'context.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('attachment text'),
  })
  await expect(page.locator('.composer .file')).toContainText('context.txt')
  await id('send').click()
  await expect(id('assistant').last()).toContainText('Отчёт')
  expect(requests.at(-1)).toMatchObject({
    model: 'Atlas',
    reasoning_effort: 'high',
    route: '/second/chat/completions',
    correctProviderKey: true,
  })
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain('attachment text')
  await app.close()
  await launch()
  await expect(id('model')).toContainText('Local two')
  await id('params').click()
  await expect(id('effort')).toHaveValue('high')
  expect(pageErrors).toEqual([])
})

async function localChat() {
  await launch()
  await id('lang').selectOption('en')
  await id('continue').click()
  await id('provider').selectOption('new')
  await id('provider-name').fill('Local API')
  await id('base-url').fill('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1')
  await id('connect').click()
  await expect(id('select-model')).toBeVisible()
  await id('finish').click()
  await expect(id('composer')).toBeVisible()
}

test('local symbol and lettering render in both themes and in About', async () => {
  await launch()
  const markIn = (area: string) => page.locator(area).getByRole('img', { name: 'NwkBox', exact: true })
  await expect(markIn('.cover')).toBeVisible()
  await id('skip').click()
  // An SVG wrapper can be visible even when the referenced file was not packaged.
  async function checkArtwork(area: string) {
    const mark = markIn(area)
    await expect(mark).toBeVisible()
    for (const selector of ['.brand', '.lettering']) {
      const png = await mark.locator(selector).screenshot({ animations: 'disabled' })
      const image = await loadImage(png)
      const ctx = createCanvas(image.width, image.height).getContext('2d')
      ctx.drawImage(image, 0, 0)
      const pixels = ctx.getImageData(0, 0, image.width, image.height).data
      const green = pixels.filter((_, i) => i % 4 === 1)
      expect(Math.max(...green) - Math.min(...green)).toBeGreaterThan(70)
    }
  }
  await checkArtwork('.sidebar')
  await id('settings').click()
  await id('tab-interface').click()
  await id('theme').selectOption('light')
  await id('tab-about').click()
  await checkArtwork('dialog')
  await page.keyboard.press('Escape')
  await checkArtwork('.sidebar')
  expect(pageErrors).toEqual([])
})

test('compact composer keeps chat controls in reach at 200% zoom', async () => {
  await localChat()
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(680, 500)
    win.webContents.setZoomFactor(2)
  })
  await id('thinking').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await id('web-toggle').click()
  await id('web-enable').click()
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'true')
  await id('composer').fill('Draft')
  await expect(id('params').locator('.counter')).toHaveAttribute('data-compact', /%$/)
  await expect(id('params')).toHaveAttribute('title', /Context .* \/ /)
  await expect(page.locator('.topbar select')).toBeInViewport()
  await expect.poll(() => page.locator('.topbar').evaluate((el) => el.clientHeight)).toBeLessThan(65)
  const actions = page.locator('.compose-actions')
  await expect.poll(() => actions.evaluate((el) => el.clientHeight)).toBeLessThan(46)
  expect(await actions.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const control of ['web-toggle', 'thinking', 'voice', 'send']) {
    await expect(id(control)).toBeInViewport({ ratio: 1 })
  }
  expect(requests).toHaveLength(0)
  expect(queries).toHaveLength(0)
})

test('chat motion follows the OS preference and keeps keyboard and screen reader feedback', async () => {
  await localChat()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const plate = page.locator('.stack-art .plate').first()
  await expect(plate).toHaveCSS('animation-name', 'unfold')
  const trace = page.locator('.trace-light').first()
  await expect(trace).toHaveCSS('animation-name', 'trace-arrive')
  await expect(id('send')).toHaveAccessibleName('Send')
  await expect(id('send')).toHaveAttribute('aria-keyshortcuts', 'Enter Control+Enter')
  await expect(id('thinking')).toHaveAccessibleName('Thinking · Auto')
  // The keyboard shortcut invokes click(). End may arrive before the async toggle event.
  const immediateFocus = await id('thinking').evaluate((trigger: HTMLButtonElement) => {
    trigger.click()
    return document.activeElement?.getAttribute('aria-checked')
  })
  expect(immediateFocus).toBe('true')
  const menu = page.locator('#thinking-menu')
  await expect(menu).toHaveCSS('animation-name', 'reveal')
  await expect(page.getByRole('menuitemradio').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await id('params').click()
  const drawer = page.locator('dialog.drawer')
  await expect(drawer).toHaveCSS('animation-name', 'slide-in')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(drawer).toHaveCSS('animation-name', 'none')
  await expect(plate).toHaveCSS('animation-name', 'none')
  await expect(trace).toHaveCSS('animation-name', 'none')
  await expect(page.locator('.composer')).toHaveCSS('transition-duration', '0s')
  await page.keyboard.press('Escape')
  await expect(id('params')).toBeFocused()
  await page.keyboard.press('Control+Shift+m')
  await expect(menu).toBeVisible()
  await expect(page.getByRole('menuitemradio').first()).toBeFocused()
  await expect(menu).toHaveCSS('animation-name', 'none')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(id('thinking')).toHaveAccessibleName('Thinking · High')
  await id('composer').fill('cancel')
  await id('send').click()
  await expect(id('user')).toHaveAccessibleName('You')
  await expect(id('user').locator('time')).toBeVisible()
  const dot = page.locator('.stream-dots i').first()
  await expect(dot).toHaveCSS('animation-name', 'none')
  await expect(page.locator('.message-status.streaming')).toContainText('Generating')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(dot).toHaveCSS('animation-name', 'reply')
  await id('stop').click()
  await expect(id('assistant')).toContainText('Stopped')
  expect(requests).toHaveLength(1)
  expect(pageErrors).toEqual([])
})

test('chat controls show inherited settings and reset individual overrides without sending', async () => {
  await localChat()
  await page.evaluate(async () => {
    const api = window.nwk
    const state = await api.app.state()
    if (!state.ok) throw Error('profile')
    const atlas = state.value.models.find((m) => m.apiId === 'Atlas')!
    const saved = await api.models.save({
      ...atlas,
      disabled: ['max_completion_tokens'],
      params: { temperature: 0.6, effort: 'low' },
    })
    if (!saved.ok) throw Error(saved.error.kind)
  })
  await page.reload()
  await expect(id('thinking')).toContainText('Low')
  await expect(id('params').locator('meter')).toHaveAttribute('max', '16384')
  const composer = page.locator('.composer')
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['sample'], 'outline.txt', { type: 'text/plain' }))
    return data
  })
  await composer.dispatchEvent('dragover', { dataTransfer: transfer })
  await expect(composer).toHaveAttribute('data-drop', 'true')
  await composer.dispatchEvent('drop', { dataTransfer: transfer })
  await expect(composer).not.toHaveAttribute('data-drop')
  await expect(composer.locator('.file')).toContainText('outline.txt')
  await expect(id('composer')).toHaveValue('')
  await id('new-chat').click()
  await expect(page.locator('.draft-mark')).toHaveCount(1)
  await page
    .locator('.chat-link button.grow')
    .filter({ has: page.locator('.draft-mark') })
    .click()
  await expect(id('composer')).toHaveValue('')
  await id('composer').fill('Review the plan')
  await expect(composer.locator('.file')).toContainText('outline.txt')
  await id('params').click()
  await expect(id('maxTokens')).toBeEnabled()
  await expect(id('temperature')).toHaveAttribute('placeholder', '0.6')
  await expect(id('effort').locator('option:checked')).toHaveText('Default · Low')
  await id('temperature').fill('0')
  await id('maxTokens').fill('1024')
  await id('effort').selectOption({ label: 'High' })
  await expect(id('effort')).toHaveValue('high')
  await expect(id('budget')).toContainText('Includes output budget')
  await shot('overrides')
  await page.getByRole('button', { name: 'Reset · Temperature' }).click()
  await expect(id('temperature')).toBeFocused()
  await expect(id('temperature')).toHaveValue('')
  await page.getByRole('button', { name: 'Reset · Reasoning effort' }).click()
  await expect(id('effort')).toHaveValue('')
  await page.getByText('Additional parameters (JSON)').click()
  await page.getByLabel('JSON', { exact: true }).fill('{')
  await expect(id('apply-params')).toBeDisabled()
  await page.getByRole('button', { name: 'Reset · JSON' }).click()
  await expect(id('apply-params')).toBeEnabled()
  await expect(id('maxTokens')).toHaveValue('1024')
  await id('apply-params').click()
  await expect(page.locator('.drawer-actions')).toContainText('Saved')
  await page.keyboard.press('Escape')
  expect(requests).toHaveLength(0)
  await id('send').click()
  await expect(id('assistant')).toContainText('Отчёт')
  expect(requests[0]).toMatchObject({ temperature: 0.6, max_tokens: 1024, reasoning_effort: 'low' })
  await expect(page.locator('.stack-art')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('document drafts, edits and focus survive navigation and validation', async () => {
  await localChat()
  await id('settings').click()
  await id('tab-interface').click()
  await id('theme').selectOption('light')
  await page.keyboard.press('Escape')
  await id('params').click()
  await page.getByText('Additional parameters (JSON)').click()
  const extra = page.getByLabel('JSON', { exact: true })
  for (const bad of ['{', '[]', '{"api_key":"synthetic"}', '{"stream":false}']) {
    await extra.fill(bad)
    await expect(id('apply-params')).toBeDisabled()
    await expect(extra).toHaveAttribute('aria-invalid', 'true')
  }
  await extra.fill('{"seed":0}')
  await id('temperature').fill('-1')
  await expect(id('apply-params')).toBeDisabled()
  await id('temperature').fill('0')
  await id('maxTokens').fill('1.5')
  await expect(id('apply-params')).toBeDisabled()
  await id('maxTokens').fill('4096')
  await id('apply-params').click()
  await expect(id('budget')).toContainText('Includes output budget')
  await id('budget').scrollIntoViewIfNeeded()
  await shot('budget')
  await page.keyboard.press('Escape')
  await id('attach').setInputFiles({
    name: 'draft.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('initial document'),
  })
  const file = page.locator('.composer .file')
  const doc = page.getByRole('textbox', { name: 'draft.txt' })
  const done = page.getByRole('button', { name: 'Done', exact: true })
  await file.click()
  await doc.fill('  ')
  await done.click()
  await expect(id('send')).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText('empty file')
  await id('composer').press('Enter')
  const rejected = await page.evaluate(async () => {
    const api = window.nwk
    const app = await api.app.state()
    if (!app.ok) throw Error('state')
    const chatId = app.value.chats[0].id
    const result = await api.generation.start({
      chatId,
      text: '',
      attachments: [{ id: crypto.randomUUID(), mime: 'text/plain', name: 'draft.txt', text: ' ', size: 1 }],
    })
    const history = await api.messages.timeline(chatId)
    return [!result.ok && result.error.kind, history.ok && history.value.length]
  })
  expect(rejected).toEqual(['attachment_empty', 0])
  expect(requests).toHaveLength(0)
  await file.click()
  await doc.fill('edited document')
  await done.click()
  await id('composer').fill('Draft with files')
  async function switchBack() {
    await id('new-chat').click()
    await expect(id('composer')).toHaveValue('')
    await expect(file).toHaveCount(0)
    await expect(page.locator('.draft-mark')).toHaveCount(1)
    await page.locator('.chat-link:not(.selected) button[title]').first().click()
  }
  await switchBack()
  await expect(id('composer')).toHaveValue('Draft with files')
  await file.click()
  await expect(doc).toHaveValue('edited document')
  await done.click()
  await id('composer').press('Enter')
  await expect(id('assistant')).toContainText('Отчёт')
  await expect(id('composer')).toBeFocused()
  expect(requests[0]).toMatchObject({ seed: 0, temperature: 0 })
  expect(JSON.stringify(requests[0].messages)).toContain('edited document')
  await page.keyboard.type('separate draft')
  await id('user').locator('.file').click()
  await expect(doc).toHaveValue('edited document')
  await expect(doc).not.toBeEditable()
  await done.click()
  await id('user').getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(id('composer')).toHaveValue('Draft with files')
  await id('composer').fill('branch revision')
  await file.click()
  await doc.fill('branch file')
  await done.click()
  await switchBack()
  await expect(id('composer')).toHaveValue('branch revision')
  await file.click()
  await expect(doc).toHaveValue('branch file')
  await done.click()
  await id('send').click()
  await expect(id('user')).toContainText('branch revision')
  await expect(id('assistant')).toContainText('Отчёт')
  await expect(id('composer')).toHaveValue('separate draft')
  expect(requests[1].messages).toHaveLength(1)
  expect(JSON.stringify(requests[1].messages)).toContain('branch file')
  await id('user').getByRole('button', { name: 'Previous version' }).click()
  await id('user').locator('.file').click()
  await expect(doc).toHaveValue('edited document')
  expect(pageErrors).toEqual([])
})

test('an interrupted SQLite commit is recoverable without a second provider request', async () => {
  await localChat()
  const db = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  try {
    db.exec(`CREATE TRIGGER fail_finish BEFORE UPDATE OF status ON messages
      WHEN OLD.status='streaming' AND NEW.status='completed'
      BEGIN SELECT RAISE(ABORT,'temporary write failure'); END`)
    await id('composer').fill('Keep this answer')
    await id('composer').press('Enter')
    await expect(id('retry-save')).toBeVisible()
    await expect(id('assistant')).toContainText('Отчёт')
    await expect(id('send')).toBeDisabled()
    await shot('recovery')
    await id('retry-save').click()
    await expect(page.getByText(/Storage error/)).toBeVisible()
    await id('new-chat').click()
    await expect(id('retry-save')).toHaveCount(0)
    await page.locator('.chat-link button[title="Keep this answer"]').click()
    await expect(id('retry-save')).toBeVisible()
    db.exec('DROP TRIGGER fail_finish')
    await id('retry-save').click()
    await expect(id('retry-save')).toHaveCount(0)
    await id('composer').fill('ready')
    await expect(id('send')).toBeEnabled()
    expect(requests).toHaveLength(1)
  } finally {
    db.close()
  }
  await app.close()
  await launch()
  await expect(id('assistant')).toContainText('Отчёт')
  await expect(id('retry-save')).toHaveCount(0)
  expect(requests).toHaveLength(1)
  expect(pageErrors).toEqual([])
})

test('provider, preset and chat edits require an explicit discard and survive a failed write', async () => {
  await localChat()
  await id('settings').click()
  const original = await id('provider-name').inputValue()
  await id('provider-name').fill('Edited provider')
  await id('provider').selectOption('new')
  await expect(id('confirm')).toHaveText('Discard')
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(id('provider-name')).toHaveValue('Edited provider')
  await id('tab-presets').click()
  await id('confirm').click()
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await name.fill('Keep me')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(id('confirm')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Keep editing' })).toBeFocused()
  await shot('guard')
  await page.keyboard.press('Escape')
  await expect(name).toHaveValue('Keep me')
  await id('save-preset').click()
  await expect(id('save-preset')).toContainText('Saved')
  await id('tab-providers').click()
  await expect(id('provider-name')).toHaveValue(original)
  await page.keyboard.press('Escape')
  await id('composer').fill('preview question')
  await id('params').click()
  await id('maxTokens').fill('1250')
  await id('effort').selectOption('high')
  await expect(id('budget')).toContainText('Includes output budget')
  await page.getByText('Preview JSON', { exact: true }).click()
  const json = page.locator('dialog pre')
  await expect(json).toContainText('"reasoning_effort": "high"')
  const preview = JSON.parse(await json.innerText())
  expect(preview).toMatchObject({ max_tokens: 1250, reasoning_effort: 'high' })
  expect(requests).toHaveLength(0)
  await page.keyboard.press('Escape')
  await expect(id('confirm')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(id('maxTokens')).toHaveValue('1250')
  await page.getByRole('button', { name: 'Model capabilities' }).click()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await id('budget').scrollIntoViewIfNeeded()
  await shot('live-budget')
  const db = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER fail_params BEFORE UPDATE OF params ON chats BEGIN SELECT RAISE(ABORT,'write failure'); END",
    )
    await applyAndCloseImmediately()
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(id('maxTokens')).toHaveValue('1250')
    await expect(page.locator('.drawer-actions')).toContainText('Unsaved changes')
    db.exec('DROP TRIGGER fail_params')
  } finally {
    db.close()
  }
  await id('apply-params').click()
  await expect(page.locator('.drawer-actions')).toContainText('Saved')
  await page.keyboard.press('Escape')
  await id('send').click()
  await expect(id('assistant')).toContainText('Отчёт')
  const { route, correctProviderKey, ...wire } = requests[0]
  expect(route).toBe('/v1/chat/completions')
  expect(typeof correctProviderKey).toBe('boolean')
  expect(wire).toEqual(preview)
  await id('params').click()
  await page.getByText('Additional parameters (JSON)').click()
  await page.getByLabel('JSON', { exact: true }).fill('{')
  await page.keyboard.press('Escape')
  await id('confirm').click()
  await id('params').click()
  await expect(id('maxTokens')).toHaveValue('1250')
  expect(pageErrors).toEqual([])
})

test('long custom reasoning levels can be found at 200% zoom and survive a change of model', async () => {
  await localChat()
  const custom = 'research-' + 'a'.repeat(500)
  await page.evaluate(async (custom) => {
    const api = window.nwk
    const app = await api.app.state()
    if (!app.ok) throw Error('profile')
    const model = app.value.models.find((m) => m.apiId === 'Atlas')!
    const reasoningEfforts = ['low', ...Array.from({ length: 98 }, (_, i) => 'custom-' + i), custom]
    const result = await api.models.save({ ...model, manual: { reasoningEfforts } })
    if (!result.ok) throw Error(result.error.kind)
  }, custom)
  await page.reload()
  await expect(id('thinking')).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(680, 500)
    win.webContents.setZoomFactor(2)
  })
  await id('params').click()
  await expect(id('budget')).toBeVisible()
  await id('maxTokens').fill('512')
  await expect(id('budget')).toContainText('Includes output budget')
  const flow = page.locator('.drawer > .flow')
  await expect.poll(() => flow.evaluate((el) => el.clientHeight / innerHeight)).toBeGreaterThan(0.5)
  await expect(id('apply-params')).toBeInViewport({ ratio: 0.99 })
  await page.keyboard.press('Escape')
  await id('confirm').click()
  await page.keyboard.press('Control+Shift+m')
  const items = page.getByRole('menuitemradio')
  await expect(items).toHaveCount(101)
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('End')
  await expect(items.last()).toBeFocused()
  await expect(items.last()).toBeInViewport({ ratio: 0.99 })
  await shot('thinking-zoom')
  await page.keyboard.press('Home')
  await page.keyboard.type('res')
  await expect(items.last()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(id('thinking')).toHaveAttribute('title', new RegExp(custom))
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.webContents.setZoomFactor(1)
    win.setSize(1366, 768)
  })
  await id('model').click()
  await id('model-search').fill('Boreal')
  await id('model-search').press('Enter')
  await expect(id('model')).toContainText('Boreal')
  await expect(id('model-search')).toHaveCount(0)
  await id('thinking').click()
  await expect(page.locator('#thinking-menu [aria-checked=true]')).toBeFocused()
  await expect(page.locator('#thinking-menu [aria-checked=true]')).toHaveAttribute('data-effort', custom)
  await page.keyboard.press('Escape')
  await id('composer').fill('custom reasoning')
  await id('send').click()
  await expect(id('assistant')).toContainText('Отчёт')
  expect(requests[0]).toMatchObject({ model: 'Boreal', reasoning_effort: custom })
  expect(pageErrors).toEqual([])
})

test('closing with unsaved answers defaults to staying and allows a local retry at exit', async () => {
  await localChat()
  const db = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  try {
    db.exec(`CREATE TRIGGER block_exit_write BEFORE UPDATE OF status ON messages
      WHEN NEW.status='completed'
      BEGIN SELECT RAISE(ABORT,'temporary write failure'); END`)
    await id('composer').fill('Save on exit')
    await id('composer').press('Enter')
    await expect(id('retry-save')).toBeVisible()
    const warning = {
      message: 'Unsaved answers (1)',
      buttons: ['Stay', 'Save and exit', 'Exit without saving'],
      defaultId: 0,
      cancelId: 0,
    }
    expect(await tryClosing(0)).toMatchObject([warning])
    await expect(id('assistant')).toContainText('Отчёт')
    expect(await tryClosing(1)).toMatchObject([warning, { message: 'Could not save answers' }])
    await expect(id('retry-save')).toBeVisible()
    db.exec('DROP TRIGGER block_exit_write')
  } finally {
    db.close()
  }
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 1
  })
  await app.close()
  await launch()
  await expect(id('assistant')).toContainText('Отчёт')
  await expect(id('retry-save')).toHaveCount(0)
  expect(requests).toHaveLength(1)
  expect(pageErrors).toEqual([])
})

async function tryClosing(choice: number) {
  return app.evaluate(async ({ dialog, BrowserWindow }, choice) => {
    const calls: { message: string; buttons?: string[]; cancelId?: number; defaultId?: number }[] = []
    dialog.showMessageBoxSync = (...args: unknown[]) => {
      const { message, buttons, cancelId, defaultId } = args.at(-1) as Electron.MessageBoxSyncOptions
      calls.push({ message, buttons, cancelId, defaultId })
      return choice
    }
    const win = BrowserWindow.getAllWindows()[0]
    win.close()
    await new Promise<void>((resolve) => setImmediate(resolve))
    return calls
  }, choice)
}

test('draft write failures keep text across navigation, refresh, retry and safe exit', async () => {
  await localChat()
  const db = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  const block = () =>
    db.exec(
      "CREATE TRIGGER fail_draft BEFORE UPDATE OF draft ON chats BEGIN SELECT RAISE(ABORT,'disk full'); END",
    )
  try {
    await id('composer').fill('saved')
    await expect.poll(() => db.prepare('SELECT draft FROM chats').get()?.draft).toBe('saved')
    block()
    await id('composer').fill('new local text')
    await expect(id('retry-draft')).toBeVisible()
    await expect(id('composer')).toHaveValue('new local text')
    await id('composer').fill('latest local text')
    await id('new-chat').click()
    await expect(id('composer')).toHaveValue('')
    await page.locator('.chat-link:not(.selected) button[title]').first().click()
    await expect(id('composer')).toHaveValue('latest local text')
    await page.reload()
    await expect(id('composer')).toHaveValue('latest local text')
    await id('retry-draft').click()
    await expect(id('retry-draft')).toBeEnabled()
    expect(db.prepare("SELECT count(*) AS n FROM chats WHERE draft='saved'").get()?.n).toBe(1)
    db.exec('DROP TRIGGER fail_draft')
    await id('retry-draft').click()
    await expect(id('retry-draft')).toBeHidden()
    expect(db.prepare("SELECT count(*) AS n FROM chats WHERE draft='latest local text'").get()?.n).toBe(1)
    block()
    await id('composer').fill('saved at exit')
    await expect(id('retry-draft')).toBeVisible()
    expect(await tryClosing(0)).toMatchObject([{ message: 'Unsaved drafts (1)', defaultId: 0, cancelId: 0 }])
    expect(await tryClosing(1)).toHaveLength(2)
    await expect(id('composer')).toHaveValue('saved at exit')
    db.exec('DROP TRIGGER fail_draft')
  } finally {
    db.close()
  }
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 1
  })
  await app.close()
  await launch()
  await expect(id('composer')).toHaveValue('saved at exit')
  await expect(id('retry-draft')).toBeHidden()
  expect(requests).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('history search asks before abandoning an edit on another branch', async () => {
  await localChat()
  async function send(text: string) {
    await id('composer').fill(text)
    await id('send').click()
    await expect(id('user').last()).toContainText(text)
    await expect(id('assistant').last()).toContainText('Отчёт')
    await expect(id('stop')).toBeHidden()
  }
  const edit = () => id('user').last().getByRole('button', { name: 'Edit', exact: true }).click()
  // The first and last mounted rows depend on the viewport and OS font metrics.
  // The selected leaf identifies the active branch even when its root is offscreen.
  const activeLeaf = () =>
    page.evaluate(async () => {
      const state = await window.nwk.app.state()
      if (!state.ok) throw Error(state.error.kind)
      return state.value.chats.find((c) => c.id === state.value.settings.lastChat)?.leaf
    })
  await send('Oldbranch')
  const originalLeaf = await activeLeaf()
  expect(originalLeaf).toBeTruthy()
  await edit()
  await send('Currentbranch')
  await send('followup')
  const editedLeaf = await activeLeaf()
  expect(editedLeaf).toBeTruthy()
  expect(editedLeaf).not.toBe(originalLeaf)
  await edit()
  await id('composer').fill('revised followup')
  await id('search').fill('Oldbranch')
  const hit = page
    .locator('.hit')
    .filter({ has: page.locator('small') })
    .first()
  await hit.click()
  await expect(id('confirm')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(id('composer')).toHaveValue('revised followup')
  expect(await activeLeaf()).toBe(editedLeaf)
  await send('revised followup')
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain('Currentbranch')
  expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain('Oldbranch')
  await edit()
  await id('composer').fill('discard this edit')
  await hit.click()
  await id('confirm').click()
  await expect.poll(activeLeaf).toBe(originalLeaf)
  await expect(id('user').first()).toContainText('Oldbranch')
  await expect(id('composer')).toHaveValue('')
  expect(requests).toHaveLength(4)
  expect(pageErrors).toEqual([])
})

test('chat settings survive a failed write and compact window resize', async () => {
  await localChat()
  await page.getByRole('button', { name: 'Chat menu' }).click()
  const form = page.getByRole('dialog', { name: 'Chat settings' })
  await form.getByLabel('Name').fill('Updated title')
  await form.getByLabel('Pin').check()
  const db = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER fail_title BEFORE UPDATE OF title ON chats BEGIN SELECT RAISE(ABORT,'disk full'); END",
    )
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('dialog', { name: 'Error' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(form).toBeVisible()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(690, 540))
    await page.waitForFunction(() => innerWidth < 760)
    await expect(form.getByLabel('Name')).toHaveValue('Updated title')
    await expect(form.getByLabel('Pin')).toBeChecked()
    db.exec('DROP TRIGGER fail_title')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toBeHidden()
    expect(db.prepare('SELECT title,pinned FROM chats').get()).toMatchObject({
      title: 'Updated title',
      pinned: 1,
    })
  } finally {
    db.close()
  }
  expect(pageErrors).toEqual([])
})

test('inherited output above the model limit requires an override unless the field is disabled', async () => {
  await localChat()
  async function configure(disabled: boolean) {
    await page.evaluate(async (disabled) => {
      const api = window.nwk
      const state = await api.app.state()
      if (!state.ok) throw Error('profile')
      const model = state.value.models.find((m) => m.apiId === 'Atlas')!
      const provider = state.value.providers.find((p) => p.id === model.providerId)!
      const saved = await api.models.save({
        ...model,
        manual: { ...model.manual, maxOutputTokens: 1024 },
        disabled: disabled ? [provider.maxField] : [],
      })
      if (!saved.ok) throw Error(saved.error.kind)
      if (!disabled) {
        const presetId = crypto.randomUUID()
        const preset = await api.presets.save({
          id: presetId,
          name: 'Long',
          description: '',
          template: '',
          params: { maxTokens: 4096 },
        })
        if (!preset.ok) throw Error(preset.error.kind)
        const chat = await api.chats.save({ ...state.value.chats[0], presetId })
        if (!chat.ok) throw Error(chat.error.kind)
      }
    }, disabled)
    await page.reload()
    await id('params').click()
  }
  await configure(false)
  await expect(id('maxTokens')).toHaveAttribute('placeholder', '4096')
  await expect(id('maxTokens')).toHaveAttribute('aria-invalid', 'true')
  await expect(page.locator('.parameter').filter({ has: id('maxTokens') })).toContainText('1024')
  await expect(id('apply-params')).toBeDisabled()
  await id('maxTokens').fill('512')
  await expect(id('budget')).toContainText('512')
  await expect(id('apply-params')).toBeEnabled()
  await page.getByRole('button', { name: 'Reset · Output tokens' }).click()
  await expect(id('apply-params')).toBeDisabled()
  await configure(true)
  await expect(id('maxTokens')).toBeDisabled()
  await expect(id('apply-params')).toBeEnabled()
  expect(requests).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('compact history dismisses safely and never hides the keyboard target', async () => {
  await localChat()
  await id('composer').fill('keep this draft')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(690, 520))
  const expand = page.getByRole('button', { name: 'Show sidebar' })
  await expand.click()
  await expect(id('search')).toBeFocused()
  await expect(page.locator('main.main')).toHaveJSProperty('inert', true)
  await id('search').fill('missing')
  await page.keyboard.press('Escape')
  await expect(id('search')).toHaveValue('')
  await expect(id('search')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(expand).toBeFocused()
  await page.keyboard.press('Control+k')
  await expect(id('search')).toBeFocused()
  await shot('history')
  await page.mouse.click(530, 350)
  await expect(expand).toBeFocused()
  await page.keyboard.press('Control+k')
  await expect(id('search')).toBeFocused()
  await page.keyboard.press('Control+l')
  await expect(id('composer')).toBeFocused()
  await expect(id('composer')).toHaveValue('keep this draft')
  await page.keyboard.press('Control+k')
  await expect(id('search')).toBeFocused()
  await page.keyboard.press('Control+Shift+m')
  await expect(page.getByRole('menuitemradio').first()).toBeFocused()
  await expect(id('search')).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(id('thinking')).toBeFocused()
  expect(requests).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('web search is per turn, private, cancellable and preserves branch sources on restart', async () => {
  await localChat()
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/find'
  const text = 'What changed in Electron?'
  await id('composer').fill(text)
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'false')
  await id('web-toggle').click()
  await expect(id('web-engine')).toHaveValue('mwmbl+wikipedia')
  await expect(id('web-endpoint')).toHaveCount(0)
  await expect(id('web-enable')).toBeEnabled()
  await id('web-enable').click()
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(id('web-toggle')).toHaveAccessibleName(/Mwmbl and Wikipedia/)
  await id('web-toggle').click()
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(id('composer')).toHaveValue(text)
  await id('web-toggle').click()
  await id('web-engine').selectOption('searxng')
  await id('web-endpoint').fill('https://user:pass@example.org/')
  await expect(id('web-enable')).toBeDisabled()
  await id('web-endpoint').fill(endpoint)
  await id('web-enable').click()
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'true')
  await id('params').click()
  await expect(id('budget')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(queries).toEqual([])
  await id('send').click()
  await expect(id('web-sources')).toHaveCount(1)
  await expect(id('stop')).toHaveCount(0)
  expect(queries).toEqual([{ query: text, authenticated: false }])
  expect(JSON.stringify(requests[0])).toContain('Fixture version 42')
  await expect(id('user')).toHaveText(new RegExp('What changed'))
  await expect(id('user')).not.toContainText('Fixture version')
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'false')
  const citations = page.locator('.citation')
  const sources = id('web-sources').getByRole('button')
  const summary = id('web-sources').locator('summary')
  await expect(citations).toHaveCount(2)
  await expect(citations.nth(1)).toHaveAccessibleName(/Chromium/)
  await citations.nth(1).press('Enter')
  await expect(sources.nth(1)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(summary).toBeFocused()
  await expect(id('web-sources')).not.toHaveAttribute('open')
  await summary.click()
  await expect(id('web-sources').getByRole('button')).toHaveCount(2)
  await page.mouse.move(5, 5)
  await shot('web-search')
  await app.close()
  await launch()
  await expect(id('web-sources')).toContainText('Electron · Releases')
  // Virtuoso first mounts just the last reply for measurement, then restores the entire exchange.
  await expect(id('user')).toBeVisible()
  await expect(page.locator('.citation').first()).toBeInViewport()
  await page.locator('.citation').first().press('Space')
  await expect(id('web-sources').getByRole('button').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await id('composer').fill('No search')
  await id('send').click()
  await expect(id('assistant')).toHaveCount(2)
  await expect(id('stop')).toHaveCount(0)
  expect(queries).toHaveLength(1)
  expect(JSON.stringify(requests[1])).not.toContain('Fixture version 42')
  async function ask(question: string) {
    await id('composer').fill(question)
    await id('web-toggle').click()
    await expect(id('web-endpoint')).toHaveValue(endpoint)
    await id('web-enable').click()
    await id('send').click()
  }
  await ask('wait for search')
  await expect(id('web-searching')).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(id('web-searching').locator('svg')).toHaveCSS('animation-name', 'none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(id('web-searching').locator('svg')).toHaveCSS('animation-name', 'web-turn')
  await expect.poll(() => queries.length).toBe(2)
  await id('stop').click()
  await expect(id('assistant').last()).toContainText('Stopped')
  await ask('nothing here')
  await expect(id('assistant').last()).toContainText('No sources found')
  expect(requests).toHaveLength(2)
  // Retrying a prior search must not leave another search armed in the composer.
  await id('web-toggle').click()
  await id('web-enable').click()
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'true')
  await id('assistant').filter({ hasText: 'No sources found' }).getByTestId('web-retry').click()
  await expect(id('web-query')).toHaveText('nothing here')
  await id('web-enable').click()
  await expect.poll(() => queries.length).toBe(4)
  await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(id('assistant').last()).toContainText('No sources found')
  expect(queries[3].query).toBe('nothing here')
  await id('assistant').filter({ hasText: 'No sources found' }).getByTestId('web-skip').click()
  await id('confirm').click()
  await expect.poll(() => requests.length).toBe(3)
  await expect(id('stop')).toHaveCount(0)
  expect(queries).toHaveLength(4)
  expect(pageErrors).toEqual([])
})

test('provider catalog configures one model and probes only after consent', async () => {
  await launch()
  await id('lang').selectOption('en')
  await id('continue').click()
  await id('provider').selectOption('new')
  await id('provider-name').fill('Local API')
  await id('base-url').fill('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1')
  await id('api-key').fill('local-test-one')
  await id('connect').click()
  const rows = id('provider-model-row')
  await expect(rows).toHaveCount(2)
  await id('provider-model-filter').fill('atlas')
  await expect(rows).toHaveCount(1)
  await id('configure-model').click()
  await id('visionInput').selectOption('no')
  await id('save-model').click()
  await expect(id('save-model')).toContainText('Saved')
  await page.keyboard.press('Escape')
  await expect(id('provider-model-filter')).toHaveValue('atlas')
  await id('probe-model').click()
  await id('probe-effort').selectOption('high')
  expect(requests).toHaveLength(0)
  await id('probe-start').click()
  await expect(id('probe-result-streaming')).toHaveAttribute('data-support', 'yes')
  await expect(id('probe-result-reasoning')).toHaveAttribute('data-support', 'yes')
  await expect(id('probe-result-visionInput')).toHaveAttribute('data-support', 'unknown')
  await expect(id('probe-result-textInput')).toHaveAttribute('data-support', 'yes')
  expect(requests).toHaveLength(4)
  expect(requests.every((x) => x.model === 'Atlas' && x.correctProviderKey)).toBe(true)
  expect(requests[3].reasoning_effort).toBe('high')
  await shot('model-check')
  await id('probe-close').click()
  await id('connect').click()
  await expect(id('connect')).toBeEnabled()
  await id('provider-model-filter').fill('Atlas')
  await id('configure-model').click()
  await expect(id('visionInput')).toHaveValue('no')
  await page.keyboard.press('Escape')
  await id('provider-model-filter').fill('Boreal')
  await id('probe-model').click()
  await id('probe-start').click()
  await expect.poll(() => requests.length).toBe(5)
  await id('probe-stop').click()
  await expect(id('probe-start')).toBeEnabled()
  await page.keyboard.press('Escape')
  await id('finish').click()
  await expect(id('composer')).toBeVisible()
  await expect(id('user')).toHaveCount(0)
  expect(requests).toHaveLength(5)
  expect(pageErrors).toEqual([])
})

test('empty refresh keeps the saved catalog and a failed search setting never enables transmission', async () => {
  await localChat()
  await id('settings').click()
  await id('provider').selectOption({ label: 'Local API' })
  await expect(id('provider-model-row')).toHaveCount(2)
  emptyCatalog = true
  await id('connect').click()
  await expect(page.getByText('Empty list. Showing saved models.')).toBeVisible()
  await expect(id('provider-model-row')).toHaveCount(2)
  await id('configure-model').first().click()
  await page.keyboard.press('Escape')
  await expect(id('settings')).toBeAttached()
  await expect(id('provider-model-filter')).toBeVisible()
  await page.keyboard.press('Escape')
  await id('composer').fill('keep local')
  const db = new DatabaseSync(join(root, 'nwkbox.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER block_search BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT,'disk full'); END",
    )
    await id('web-toggle').click()
    await id('web-engine').selectOption('searxng')
    await id('web-endpoint').fill('http://127.0.0.1:8888')
    await id('web-enable').click()
    await expect(page.getByRole('dialog', { name: 'Error' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(id('web-endpoint')).toHaveValue('http://127.0.0.1:8888')
    await page.keyboard.press('Escape')
    await expect(id('web-toggle')).toHaveAttribute('aria-pressed', 'false')
    await expect(id('composer')).toHaveValue('keep local')
    expect(queries).toHaveLength(0)
    expect(requests).toHaveLength(0)
  } finally {
    db.close()
  }
})

test('stream follows growth, respects a reader above the end and resumes on demand', async () => {
  await localChat()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      const result = animate.call(this, frames, options)
      if (result.id) this.setAttribute('data-last-motion', result.id)
      return result
    }
  })
  await page.getByRole('button', { name: 'Collapse', exact: true }).click()
  const wrap = page.locator('.compose-wrap')
  await expect(wrap).toHaveAttribute('data-last-motion', 'chat-move-x')
  await id('composer').fill('controlled stream')
  await id('composer').press('Enter')
  await expect(wrap).toHaveAttribute('data-last-motion', 'chat-move-y')
  const reply = id('assistant')
  await expect(reply.locator('strong')).toHaveText('Start')
  await expect(reply.locator('a')).toHaveCount(0)
  const list = page.locator('.timeline')
  const remaining = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  const lines = Array.from({ length: 34 }, (_, i) => 'Paragraph ' + i + '\n\n').join('')
  appendReply!(lines)
  await expect(reply).toContainText('Paragraph 33')
  await expect.poll(remaining).toBeLessThanOrEqual(6)
  await expect(id('jump-latest')).toHaveCount(0)
  await list.evaluate((el) => (el.scrollTop = 90))
  await expect(id('jump-latest')).toBeVisible()
  await id('composer').fill('Unsent note')
  appendReply!(lines + 'Still streaming')
  await expect(id('jump-latest')).toHaveAttribute('data-unread', 'true')
  const textBounds = await reply.locator('.prose').boundingBox()
  const arrow = await id('jump-latest').boundingBox()
  expect(arrow!.x).toBeGreaterThan(textBounds!.x + textBounds!.width)
  await expect(reply).toContainText('Still streaming')
  await expect.poll(remaining).toBeGreaterThan(1800)
  expect(await list.evaluate((el) => el.scrollTop)).toBeCloseTo(90, 0)
  async function zoom(factor: number) {
    await app.evaluate(({ BrowserWindow }, value) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(value)
    }, factor)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(1000)
  }
  await zoom(1.5)
  await expect(id('jump-latest')).toBeVisible()
  await expect.poll(remaining).toBeGreaterThan(1000)
  await id('jump-latest').press('Enter')
  await expect.poll(remaining).toBeLessThanOrEqual(6)
  await expect(id('composer')).toBeFocused()
  await expect(id('composer')).toHaveValue('Unsent note')
  appendReply!('\n\n' + lines + 'Finished', true)
  await expect(reply).toContainText('Finished')
  await expect(id('stop')).toHaveCount(0)
  await expect.poll(remaining).toBeLessThanOrEqual(6)
  await expect(reply.locator('a')).toHaveAttribute('href', 'https://example.org/')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(wrap).toHaveAttribute('data-last-motion', 'chat-move-y')
  await zoom(2)
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(740)
  await expect.poll(remaining).toBeLessThanOrEqual(6)
  await expect(id('jump-latest')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('jump to the latest message from history keeps the draft and keyboard focus', async () => {
  await localChat()
  await id('composer').fill(Array.from({ length: 60 }, (_, i) => 'Line ' + i).join('\n'))
  await id('send').click()
  await expect(id('assistant')).toContainText('Сначала')
  await expect(id('stop')).toHaveCount(0)
  await id('composer').fill('Unsent follow-up')
  await expect(id('jump-latest')).toHaveCount(0)
  await page.locator('.timeline').evaluate((el) => (el.scrollTop = 0))
  await expect(id('jump-latest')).toHaveAccessibleName('Jump to latest message')
  await id('jump-latest').press('Enter')
  await expect(id('jump-latest')).toHaveCount(0)
  await expect(id('assistant')).toBeInViewport()
  await expect(id('composer')).toBeFocused()
  await expect(id('composer')).toHaveValue('Unsent follow-up')
})

test('choose from the catalog, then filter the model picker at 200% without sending', async () => {
  await launch()
  await id('lang').selectOption('en')
  await id('continue').click()
  await id('provider').selectOption('new')
  const address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1'
  await id('base-url').fill(address)
  await id('connect').click()
  await expect(id('edit-connection')).toBeVisible()
  await expect(id('base-url')).toBeHidden()
  await id('edit-connection').click()
  await expect(id('base-url')).toHaveValue(address)
  await id('connect').click()
  await expect(id('edit-connection')).toBeVisible()
  await id('provider-model-filter').fill('Boreal')
  const choice = id('provider-model-row').getByRole('button', { name: 'Boreal', exact: true })
  await choice.press('Enter')
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await expect(id('select-model').locator('option:checked')).toHaveText('Boreal')
  await id('finish').click()
  await expect(id('model')).toContainText('Boreal')
  await id('composer').fill('Draft')
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(680, 500)
    win.webContents.setZoomFactor(2)
  })
  await page.keyboard.press('Control+m')
  const picker = page.getByRole('dialog', { name: 'Choose model' })
  const items = picker.locator('.choices button')
  await expect(items).toHaveCount(2)
  const vision = picker.getByRole('button', { name: 'Vision', exact: true })
  await vision.click()
  await expect(items).toHaveCount(1)
  await expect(items).toContainText('Atlas')
  await expect(items).toContainText('16,384 tokens')
  await id('model-search').fill('Boreal')
  await expect(picker.getByRole('status')).toContainText('No matches')
  await vision.click()
  await expect(items).toContainText('Boreal')
  await id('model-search').clear()
  await picker.getByRole('button', { name: 'Reasoning', exact: true }).click()
  await expect(items).toHaveCount(1)
  await expect(items).toContainText('Atlas')
  await id('model-search').press('ArrowDown')
  await expect(items).toBeFocused()
  await expect(items).toBeInViewport()
  expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.keyboard.press('Enter')
  await expect(id('model')).toContainText('Atlas')
  await expect(id('composer')).toHaveValue('Draft')
  expect(requests).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('dictation requires download consent, remembers language and preserves the draft', async () => {
  await localChat()
  await id('composer').fill('Keep this draft')
  await id('voice').click()
  await expect(id('voice-download')).toContainText('35 MB')
  await expect(id('voice-language')).toHaveValue('en')
  await expect(id('voice-language')).toBeFocused()
  expect(
    await id('voice-download').evaluate(
      (b) => b.clientWidth >= 180 && b.scrollHeight <= b.clientHeight && b.scrollWidth <= b.clientWidth,
    ),
  ).toBe(true)
  await id('voice-language').selectOption('uk')
  await expect(id('voice-language')).toHaveValue('uk')
  await page.keyboard.press('Escape')
  await expect(id('voice-download')).toHaveCount(0)
  await expect(id('composer')).toHaveValue('Keep this draft')
  await expect(id('send')).toBeEnabled()
  await app.close()
  await launch()
  await id('voice').click()
  await expect(id('voice-language')).toHaveValue('uk')
  await page.keyboard.press('Escape')
  await expect(id('composer')).toHaveValue('Keep this draft')
  expect(readdirSync(root)).not.toContain('voice')
  expect(requests).toEqual([])
  expect(pageErrors).toEqual([])
})
