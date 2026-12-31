import { webSearch } from '../core/webSearch'
import { searchQueryLimit, validSearchEndpoint } from '../shared/search'
import type { WebSource } from '../shared/types'
import { randomUUID } from 'node:crypto'
import { adapters, classifyError } from '../core'
import { ProviderError } from '../core/errors'
import type { Preview, Message, Send, Params, Credentials, Provider } from '../shared/types'
import type { TimelineMessage, Update } from '../shared/ipc-contract'
import type { Store } from './db'
import type { Secrets } from './secrets'

const adapter = adapters.get('openai-chat')!
export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new ProviderError('invalid', 'Missing reference')
  return value
}
export function resolveParams(...layers: (Params | undefined)[]): Params {
  const fields = layers
    .flatMap((layer) => Object.entries(layer ?? {}))
    .filter(([, value]) => value !== undefined)
  return Object.fromEntries(fields)
}
function checkBudget(request: Preview) {
  if (request.limit && request.estimate + request.output > request.limit)
    throw new ProviderError('context_length', `${request.estimate} + ${request.output} > ${request.limit}`)
}
function createMessage(chatId: string, role: Message['role'], parentId?: string): Message {
  return {
    id: randomUUID(),
    chatId,
    parentId,
    role,
    text: '',
    reasoning: '',
    attachments: [],
    excluded: false,
    status: role === 'assistant' ? 'streaming' : 'completed',
    createdAt: new Date().toISOString(),
  }
}

export class Generation {
  private readonly pending = new Map<string, Message>()
  private running = new Map<string, { chatId: string; controller: AbortController }>()
  constructor(
    private db: Store,
    private secrets: Pick<Secrets, 'get'>,
    private notify: (event: Update) => void,
  ) {}
  assertIdle(chatId?: string) {
    if ([...this.running.values()].some((r) => !chatId || r.chatId === chatId))
      throw new ProviderError('busy', 'Generation')
  }
  timeline(chatId: string): TimelineMessage[] {
    const messages = this.db.timeline(chatId)
    const pending = this.pending.get(chatId)
    if (!pending) return messages
    return messages.map((m) => (m.id === pending.id ? { ...pending, unsaved: true } : m))
  }
  savePending(chatId: string, messageId: string) {
    const message = this.pending.get(chatId)
    if (!message || message.id !== messageId) throw new ProviderError('invalid', 'Pending message')
    // A failed retry must leave the original answer available for another attempt.
    this.db.putMessage(message)
    this.pending.delete(chatId)
  }
  get pendingCount() {
    return this.pending.size
  }
  saveAllPending(drafts: ReadonlyMap<string, string> = new Map()) {
    if (!this.pending.size && !drafts.size) return
    // The close dialog promises to save everything. Only retire the in-memory
    // copies after all answers and drafts have committed together.
    this.db.transaction(() => {
      for (const [id, text] of drafts) this.db.saveDraft(id, text)
      for (const message of this.pending.values()) this.db.putMessage(message)
    })
    this.pending.clear()
  }
  discardPending(chatId?: string) {
    if (chatId === undefined) this.pending.clear()
    else this.pending.delete(chatId)
  }
  cancel(id: string) {
    this.running.get(id)?.controller.abort()
  }
  stop() {
    for (const { controller } of this.running.values()) controller.abort()
  }

  prepare(input: Send, preview = false, chatParams?: Params) {
    const state = this.db.state()
    const chat = required(state.chats.find((c) => c.id === input.chatId))
    const model = required(state.models.find((m) => m.id === chat.modelId))
    const provider = required(state.providers.find((p) => p.id === model.providerId))
    const preset = state.presets.find((p) => p.id === chat.presetId)
    const params = resolveParams(model.params, preset?.params, chatParams ?? chat.params)
    if (input.retryId && input.editId) throw new ProviderError('invalid', 'Edit')
    const limit = model.manual.contextWindow ?? model.api.contextWindow
    const messages = this.db.contextMessages(
      chat.id,
      input.retryId ?? input.editId ?? chat.leaf,
      preview || !!limit,
    )
    const retry = input.retryId ? required(messages.pop()) : undefined
    const edit = input.editId ? required(messages.pop()) : undefined
    if ((retry && retry.role !== 'assistant') || (edit && edit.role !== 'user'))
      throw new ProviderError('invalid', 'Role')
    const user = retry
      ? required(messages.pop())
      : {
          ...createMessage(chat.id, 'user', edit ? edit.parentId : chat.leaf),
          text: input.text,
          attachments: input.attachments,
        }
    if (user.role !== 'user') throw new ProviderError('invalid', 'Role')
    // Retrying explicitly selects this prompt, even if it was excluded from later context.
    if (retry && user.excluded) user.attachments = this.db.messageFiles(chat.id, user.id)
    if (user.attachments.some((file) => !file.mime.startsWith('image/') && !file.text?.trim()))
      throw new ProviderError('attachment_empty', 'Document')
    if (!preview && !user.text.trim() && !user.attachments.length) throw new ProviderError('invalid', 'Empty')
    // Image cost depends only on the number of files. Check the budget before
    // reading historical BLOBs. Never accept metadata in place of a new upload.
    const history = retry ? [...messages, user] : messages
    const deferred =
      !preview && limit
        ? history.filter((m) => m.attachments.some((f) => !f.dataUrl && f.mime.startsWith('image/')))
        : []
    if (deferred.length) {
      checkBudget(
        adapter.buildRequest(provider, model, params, [...messages, { ...user, excluded: false }], 'preview'),
      )
      for (const message of deferred) message.attachments = this.db.messageFiles(chat.id, message.id)
    }
    messages.push({ ...user, excluded: false })
    const request = adapter.buildRequest(
      provider,
      model,
      params,
      messages,
      preview ? 'preview' : input.confirmVision,
    )
    const endpoint = input.searchEndpoint
    if (
      endpoint !== undefined &&
      (!validSearchEndpoint(endpoint) ||
        endpoint !== state.settings.searchEndpoint ||
        !user.text.trim() ||
        user.text.trim().length > searchQueryLimit)
    ) {
      throw new ProviderError('search_config', '')
    }
    const search =
      !preview && endpoint
        ? async (signal: AbortSignal) => {
            const sources = await webSearch(endpoint, user.text, signal)
            signal.throwIfAborted()
            const enriched = adapter.buildRequest(
              provider,
              model,
              params,
              messages,
              input.confirmVision,
              sources,
            )
            checkBudget(enriched)
            return { body: enriched.body, sources }
          }
        : undefined
    return {
      search,
      chat,
      user,
      retry,
      model,
      request,
      provider: { ...provider, firstTimeout: params.timeout ?? provider.firstTimeout },
    }
  }
  start(input: Send) {
    this.assertIdle(input.chatId)
    if (this.pending.has(input.chatId)) throw new ProviderError('busy', 'Unsaved response')
    const { chat, model, user, retry, request, provider, search } = this.prepare(input)
    checkBudget(request)
    const credentials = this.secrets.get(this.db.secretId(provider.id))
    const message = {
      ...createMessage(chat.id, 'assistant', user.id),
      model: model.apiId,
      provider: provider.name,
      ...(search && { sources: [] }),
    }
    const requestId = randomUUID()
    const controller = new AbortController()
    this.db.transaction(() => {
      if (!retry) this.db.putMessage(user)
      this.db.putMessage(message)
      const title = !chat.leaf
        ? user.text.trim().split('\n')[0].slice(0, 70) || user.attachments[0]?.name || chat.title
        : chat.title
      this.db.saveChat({
        ...chat,
        title,
        draft: retry || input.editId ? chat.draft : '',
        leaf: message.id,
        updatedAt: message.createdAt,
      })
    })
    this.running.set(requestId, { controller, chatId: chat.id })
    // Keep Stop available when switching chats before the first token.
    this.notify({ message, requestId })
    void this.run(
      { message, requestId },
      provider,
      credentials,
      request.body,
      controller,
      model.think,
      search,
    )
    return { requestId, messageId: message.id }
  }
  private async run(
    update: Update,
    provider: Provider,
    credentials: Credentials,
    body: unknown,
    controller: AbortController,
    think: boolean,
    search?: (signal: AbortSignal) => Promise<{ body: unknown; sources: WebSource[] }>,
  ) {
    const { message, requestId } = update
    let dirty = false
    let pendingWrite = false
    let storageError = false
    const flush = setInterval(() => {
      if (dirty) this.notify(update)
      dirty = false
    }, 32)
    const persist = setInterval(() => {
      if (!pendingWrite) return
      try {
        this.db.putMessage(message)
        pendingWrite = false
      } catch {
        storageError = true
        controller.abort()
      }
    }, 750)
    try {
      if (search) {
        const result = await search(controller.signal)
        controller.signal.throwIfAborted()
        body = result.body
        message.sources = result.sources.map(({ title, url }) => ({ title, url }))
        pendingWrite = true
        this.notify(update)
      }
      for await (const event of adapter.stream(provider, credentials, body, controller.signal, think)) {
        if (event.type === 'usage') {
          const { input, output, reasoning, cached, cost } = event
          message.usage = { input, output, reasoning, cached, cost }
        } else if (event.type !== 'finish') {
          const field = event.type === 'text_delta' ? 'text' : 'reasoning'
          if (message[field].length + event.text.length > 15_000_000)
            throw new ProviderError('protocol', 'Response size')
          message[field] += event.text
        }
        dirty = true
        pendingWrite = true
      }
      message.status = controller.signal.aborted ? 'cancelled' : 'completed'
    } catch (error) {
      const problem = classifyError(error)
      if (controller.signal.aborted) message.status = 'cancelled'
      else {
        message.status = problem.kind === 'interrupted' ? 'interrupted' : 'failed'
        message.error = problem
      }
    } finally {
      clearInterval(flush)
      clearInterval(persist)
      this.running.delete(requestId)
      try {
        if (storageError) {
          message.status = 'failed'
          message.error = { kind: 'storage', detail: 'SQLite' }
        }
        this.db.putMessage(message)
      } catch {
        this.pending.set(message.chatId, message)
      }
      this.notify(update)
    }
  }
}
