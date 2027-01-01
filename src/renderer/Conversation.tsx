import { captureMove } from './motion'
import { useVoice } from './Voice'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BrainCircuit,
  Check,
  ChevronDown,
  Eye,
  FilePenLine,
  Layers,
  BookOpenText,
  Paperclip,
  SlidersHorizontal,
  Square,
  Star,
  X,
} from 'lucide-react'
import type { TimelineMessage, Update } from '../shared/ipc-contract'
import type { Model, Message, Preview, Problem, Attachment, Send, Params } from '../shared/types'
import { Bubble, FileChip } from './Transcript'
import { ChatArt } from './StackArt'
import { Dialog, Icon, Feedback, useT } from './ui'
import { api, useWorkspace } from './workspace'
import { useLeaveEditor } from './edits'
import { WebButton, WebDialog } from './Web'
import { Thinking } from './Thinking'
import { Parameters } from './Models'
import { indexModels, searchModels, type ModelFilter, type ModelOption } from './modelPicker'

function ModelPicker({ close }: { close: () => void }) {
  const t = useT()
  const { state, chat, saveChat, model, setup } = useWorkspace()
  const [term, search] = useState('')
  const [filterId, setFilter] = useState<ModelFilter>()
  const catalog = useMemo(() => indexModels(state.models, state.providers), [state.models, state.providers])
  const filters = (
    [
      { id: 'favorite', icon: Star, name: t('Избранное', 'Favorites') },
      { id: 'vision', icon: Eye, name: t('Зрение', 'Vision') },
      { id: 'reasoning', icon: BrainCircuit, name: t('Мышление', 'Reasoning') },
    ] as const
  ).filter(({ id }) => catalog.some((entry) => entry[id]))
  const active = filters.find((item) => item.id === filterId)?.id
  const options = useMemo(() => searchModels(catalog, term, active), [catalog, term, active])
  const locale = t('ru-RU', 'en-US')
  const numbers = useMemo(() => new Intl.NumberFormat(locale), [locale])
  const list = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const virtualized = options.length > 64
  const virtual = useRef<VirtuosoHandle>(null)
  const pendingFocus = useRef<number | undefined>(undefined)
  const [scrollParent, setScrollParent] = useState<HTMLElement>()
  const hint = t('Поиск по модели, группе или провайдеру', 'Search model, group or provider')

  useLayoutEffect(() => {
    if (!virtualized) return
    // Compact layouts scroll the dialog body instead of the choices alone.
    const choices = list.current!
    function updateParent() {
      setScrollParent(getComputedStyle(choices).overflowY === 'visible' ? choices.parentElement! : choices)
    }
    updateParent()
    window.addEventListener('resize', updateParent)
    return () => window.removeEventListener('resize', updateParent)
  }, [virtualized])
  useLayoutEffect(() => {
    pendingFocus.current = undefined
    const scroller = scrollParent ?? list.current!
    scroller.scrollTop = 0
  }, [term, active, scrollParent])

  function choose(next: Model) {
    if (model?.id !== next.id) saveChat({ modelId: next.id })
    close()
  }
  function focusOption(index: number) {
    if (!options[index]) return
    const button = list.current?.querySelector<HTMLButtonElement>(`button[data-index="${index}"]`)
    if (button) button.focus()
    else {
      // Home and End can target a row outside the mounted range.
      pendingFocus.current = index
      // Scroll to an edge directly. Virtuoso retries scrollToIndex after measuring
      // wrapped rows, which can override the next keyboard movement.
      if (scrollParent && (index === 0 || index === options.length - 1)) {
        scrollParent.scrollTop = index === 0 ? 0 : scrollParent.scrollHeight
      } else virtual.current?.scrollToIndex({ index })
    }
  }
  function renderOption(index: number, { model: x, provider, vision, reasoning }: ModelOption) {
    const limit = x.manual.contextWindow ?? x.api.contextWindow
    return (
      <div key={x.id} role="listitem" aria-setsize={options.length} aria-posinset={index + 1}>
        <button
          data-index={index}
          ref={(button) => {
            if (button && pendingFocus.current === index) {
              pendingFocus.current = undefined
              button.focus()
            }
          }}
          className={model?.id === x.id ? 'selected' : ''}
          aria-current={model?.id === x.id}
          onClick={() => choose(x)}
        >
          {x.favorite && <Star aria-label={t('Избранное', 'Favorite')} className="favorite" />}
          <span>
            {x.name || x.apiId}
            <small>
              {[
                provider,
                x.name && x.name !== x.apiId ? x.apiId : '',
                vision ? t('Зрение', 'Vision') : '',
                reasoning ? t('Мышление', 'Reasoning') : '',
                x.group,
                x.missing ? t('Нет в списке API', 'Not listed by API') : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </span>
          {!!limit && (
            <small className="model-limit" title={t('Окно контекста', 'Context window')}>
              {numbers.format(limit)} {t('ток.', 'tokens')}
            </small>
          )}
          {model?.id === x.id && <Check aria-hidden />}
        </button>
      </div>
    )
  }
  return (
    <Dialog style="model-picker" title={t('Выбор модели', 'Choose model')} close={close}>
      <div
        className="flow"
        onFocusCapture={() => {
          pendingFocus.current = undefined
        }}
      >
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
            if (event.key === 'Enter' && options.length) {
              // Closing restores focus to the trigger. Consume Enter before it can reopen the picker.
              event.preventDefault()
              choose(options[0].model)
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              focusOption(0)
            }
          }}
          onChange={(e) => search(e.target.value)}
        />
        {filters.length > 0 && (
          <div className="model-filters row wrap" role="group" aria-label={t('Фильтры', 'Filters')}>
            {filters.map(({ id, icon: Glyph, name }) => (
              <button
                key={id}
                aria-pressed={active === id}
                onClick={() => setFilter(active === id ? undefined : id)}
              >
                <Glyph aria-hidden />
                {name}
              </button>
            ))}
          </div>
        )}
        <div
          className="choices"
          ref={list}
          role={options.length ? 'list' : undefined}
          onKeyDown={(event) => {
            const button = (event.target as HTMLElement).closest('button')
            if (!button) return
            const index = Number(button.dataset.index)
            let next: number
            switch (event.key) {
              case 'Home':
                next = 0
                break
              case 'End':
                next = options.length - 1
                break
              case 'ArrowDown':
                next = index + 1
                break
              case 'ArrowUp':
                next = index - 1
                break
              case 'Tab':
                if (!virtualized) return
                next = index + (event.shiftKey ? -1 : 1)
                if (!options[next]) return
                break
              default:
                return
            }
            event.preventDefault()
            if (next < 0) searchBox.current?.focus()
            else focusOption(next)
          }}
        >
          {!options.length && (
            <p role="status">
              {state.models.length
                ? t(
                    'Совпадений нет. Измените запрос или фильтр.',
                    'No matches. Try another search or filter.',
                  )
                : t('Добавьте модель в настройках.', 'Add a model in settings.')}
            </p>
          )}
          {!virtualized
            ? options.map((option, index) => renderOption(index, option))
            : scrollParent && (
                <Virtuoso
                  ref={virtual}
                  customScrollParent={scrollParent}
                  data={options}
                  defaultItemHeight={64}
                  initialItemCount={12}
                  increaseViewportBy={160}
                  computeItemKey={(_, option) => option.model.id}
                  itemContent={renderOption}
                />
              )}
        </div>
        {model && chat?.leaf && options.some((x) => x.model.providerId !== model.providerId) && (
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

type Estimate = Omit<Preview, 'body'>

function ContextBudget({ preview }: { preview: Estimate }) {
  const t = useT()
  const total = preview.estimate + preview.output
  const remaining = preview.limit === undefined ? undefined : preview.limit - total
  const over = remaining !== undefined && remaining < 0
  const format = (n: number) => n.toLocaleString(t('ru-RU', 'en-US'))
  const title = t('Контекст запроса', 'Request context')
  return (
    <section className={over ? 'budget exceeded' : 'budget'} data-testid="budget">
      <div className="row spread">
        <strong>{title}</strong>
        <b>
          ≈ {format(total)}
          {preview.limit ? ' / ' + format(preview.limit) : ''}
        </b>
      </div>
      {preview.limit && (
        <meter aria-label={title} value={Math.min(preview.limit, total)} max={preview.limit} />
      )}
      <small>
        {remaining === undefined
          ? t('Лимит модели неизвестен', 'Model limit unknown')
          : (over ? t('Превышение на ', 'Over by ') : t('Осталось ', 'Remaining ')) +
            format(Math.abs(remaining)) +
            t(' ток.', ' tokens')}
        {' · '}
        {preview.output
          ? t('С учётом ответа', 'Includes output budget')
          : t('Без учёта ответа', 'Input only')}
      </small>
    </section>
  )
}
function RequestDrawer({ input, close }: { input: Send; close: () => void }) {
  const { chat, model, state, setup, saveChat } = useWorkspace()
  const preset = state.presets.find((item) => item.id === chat?.presetId)
  const provider = state.providers.find((item) => item.id === model?.providerId)
  const inherited = {
    ...model?.params,
    ...preset?.params,
    timeout: preset?.params.timeout ?? model?.params.timeout ?? provider?.firstTimeout,
  }
  const t = useT()
  const [fieldsValid, setValid] = useState(true)
  const [params, change] = useState<Params>(chat!.params)
  const limit = model?.manual.maxOutputTokens ?? model?.api.maxOutputTokens
  const excessiveDefault = !!(
    limit &&
    inherited.maxTokens &&
    inherited.maxTokens > limit &&
    provider &&
    !model?.disabled.includes(provider.maxField)
  )
  const outputConflict = excessiveDefault && params.maxTokens === undefined
  const valid = fieldsValid && !outputConflict
  const [version, reset] = useState(0)
  const [showJson, setShowJson] = useState(false)
  const [saving, setSaving] = useState(false)
  const pendingSave = useRef<{ closeAfterSave: boolean } | null>(null)
  const [saved, markSaved] = useState(false)
  const [result, setResult] = useState<{ preview?: Preview; problem?: Problem }>()
  const [updating, setUpdating] = useState(true)
  const dirty = !fieldsValid || JSON.stringify(params) !== JSON.stringify(chat!.params)
  const leave = useLeaveEditor(saving ? 'saving' : dirty ? 'dirty' : 'clean')
  const preview = valid ? result?.preview : undefined
  useEffect(() => {
    if (!valid || !model) return
    let active = true
    setUpdating(true)
    const timer = setTimeout(async () => {
      const response = await api.generation.preview({ ...input, chatParams: params })
      if (!active) return
      setResult(response.ok ? { preview: response.value } : { problem: response.error })
      setUpdating(false)
    }, 160)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [input, model, params, valid])
  // IPC can finish before React commits the result. Keep accepting Escape
  // through that interval and consume the request only for this save.
  useLayoutEffect(() => {
    if (saving || !pendingSave.current) return
    const { closeAfterSave } = pendingSave.current
    pendingSave.current = null
    if (closeAfterSave && saved) close()
  }, [saving, saved, close])
  function requestClose() {
    if (pendingSave.current) pendingSave.current.closeAfterSave = true
    else leave(close)
  }
  async function apply(next: Params) {
    // Keep the active button focusable for Escape while the write is in flight.
    if (pendingSave.current) return
    pendingSave.current = { closeAfterSave: false }
    markSaved(false)
    setSaving(true)
    try {
      if (await saveChat({ params: next })) {
        if (next !== params) {
          change(next)
          reset((n) => n + 1)
        }
        markSaved(true)
      }
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog title={t('Параметры чата', 'Chat parameters')} close={requestClose} style="drawer">
      <div className="flow">
        <div className="row spread wrap drawer-model">
          <strong>{model?.name || model?.apiId || t('Без модели', 'No model')}</strong>
          <button
            className="model-link"
            disabled={saving}
            onClick={() =>
              leave(() => {
                close()
                setup('models')
              })
            }
          >
            {t('Возможности модели', 'Model capabilities')} <ArrowUpRight />
          </button>
        </div>
        {model && (
          <div className="preview-summary" aria-busy={valid && updating}>
            {preview && <ContextBudget preview={preview} />}
            {valid && !updating && <Feedback error={result?.problem} />}
            {valid && updating && !preview && (
              <small role="status">{t('Считаем контекст…', 'Estimating context…')}</small>
            )}
            {!valid && (
              <small className="danger">
                {t('Исправьте параметры для предпросмотра.', 'Fix the fields to preview this request.')}
              </small>
            )}
          </div>
        )}
        <small className="inherit-note">
          {t(
            'Пустые поля используют настройки модели и провайдера.',
            'Empty fields use model and provider defaults.',
          )}
          {preset &&
            ' ' + t('Приоритет у пресета', 'Preset overrides apply first') + ' «' + preset.name + '».'}
        </small>
        <fieldset className="request-fields" disabled={saving}>
          <Parameters
            key={version}
            params={params}
            inherited={inherited}
            outputConflict={outputConflict}
            onValidityChange={setValid}
            change={(next) => {
              markSaved(false)
              change(next)
            }}
            model={model}
          />
        </fieldset>
        {preview && (
          <>
            <h3>{t('Предпросмотр запроса', 'Request preview')}</h3>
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
                  !updating &&
                  preview.body !== undefined &&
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
      <footer className="drawer-actions row wrap">
        <small role="status" className="grow">
          {saving
            ? t('Сохранение…', 'Saving…')
            : dirty
              ? t('Есть изменения', 'Unsaved changes')
              : saved
                ? t('Сохранено', 'Saved')
                : ''}
        </small>
        <button
          aria-disabled={saving}
          onClick={() =>
            leave(() => {
              // Clearing all fields must not persist a known-invalid inherited limit.
              if (excessiveDefault) {
                markSaved(false)
                change({})
                reset((n) => n + 1)
              } else void apply({})
            })
          }
        >
          {t('Сбросить', 'Reset')}
        </button>
        <button
          data-testid="apply-params"
          className="primary"
          disabled={!valid}
          aria-disabled={!valid || saving}
          onClick={() => apply(params)}
        >
          {t('Применить', 'Apply')}
        </button>
      </footer>
    </Dialog>
  )
}

const emptyFiles: Attachment[] = []
export type ComposerDraft = { attachments?: Attachment[]; editing?: Message }
export function Conversation({
  update,
  target,
  composer,
  patchComposer,
}: {
  update?: Update
  target?: { messageId: string }
  composer?: ComposerDraft
  patchComposer: (apply: (old: ComposerDraft) => ComposerDraft) => void
}) {
  const t = useT()
  const workspace = useWorkspace()
  const { model, state, check, refresh, saveChat, saveDraft, connected, setup, confirm } = workspace
  const chat = workspace.chat!
  const provider = state.providers.find((p) => p.id === model?.providerId)
  const preset = state.presets.find((p) => p.id === chat.presetId)
  const [panel, open] = useState<'params' | 'model' | 'template'>()
  const [web, setWeb] = useState<{ endpoint: string; editId?: string }>()
  const [webDialog, setWebDialog] = useState<{ retryId?: string; query?: string }>()
  const [loading, setLoading] = useState(!!chat.leaf)
  const [messages, setMessages] = useState<TimelineMessage[]>([])
  const [request, setRequest] = useState<string>()
  const [submitting, submit] = useState(false)
  const [error, fail] = useState<Problem>()
  const [preview, view] = useState<Estimate>()
  const { attachments = emptyFiles, editing } = composer ?? {}
  const edit = (value?: Message) => patchComposer((old) => ({ ...old, editing: value }))
  const attach = (value: Attachment[]) => patchComposer((old) => ({ ...old, attachments: value }))
  const [extracting, extract] = useState(false)
  const extraction = useRef(0)
  useEffect(
    () => () => {
      extraction.current++
    },
    [],
  )
  const input = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const timeline = useRef<VirtuosoHandle>(null)
  const latest = useRef(0)
  const dock = useRef<ReturnType<typeof captureMove>>(undefined)
  const follow = useRef(true)
  const resizing = useRef<number | undefined>(undefined)
  useEffect(() => {
    // Chromium can emit a scroll at the old offset between a zoom change and
    // Virtuoso's new measurements. Preserve the reader's intent across that frame.
    function resize() {
      if (resizing.current !== undefined) cancelAnimationFrame(resizing.current)
      resizing.current = requestAnimationFrame(() => {
        resizing.current = undefined
        if (follow.current) timeline.current?.scrollToIndex({ index: 'LAST', align: 'end' })
      })
    }
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      if (resizing.current !== undefined) cancelAnimationFrame(resizing.current)
    }
  }, [])
  const [away, setAway] = useState(false)
  const [unread, setUnread] = useState(false)
  const [highlight, setHighlight] = useState<typeof target>(undefined)
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(undefined), 2400)
    return () => clearTimeout(timer)
  }, [highlight])
  useEffect(() => {
    if (update && !follow.current) setUnread(true)
  }, [update])
  function resume() {
    follow.current = true
    setAway(false)
    setUnread(false)
  }
  const active = update?.requestId ?? request
  const streaming = useMemo(() => messages.some((m) => m.status === 'streaming'), [messages])
  const pending = useMemo(() => messages.find((m) => m.unsaved), [messages])
  const busy = submitting || !!active || streaming || !!pending
  async function retrySave() {
    if (!pending || submitting) return
    submit(true)
    fail(undefined)
    const result = await api.generation.savePending({ chatId: chat.id, messageId: pending.id })
    if (result.ok) await reload()
    else fail(result.error)
    submit(false)
  }
  const [retryingDraft, setRetryingDraft] = useState(false)
  const draft = editing?.text ?? chat.draft
  const change = (text: string) => (editing ? edit({ ...editing, text }) : saveDraft(text))
  const voice = useVoice(input, change, editing?.id, busy)
  const files = editing?.attachments ?? attachments
  function setFiles(next: Attachment[]) {
    if (editing)
      patchComposer((old) =>
        old.editing?.id === editing.id ? { ...old, editing: { ...old.editing, attachments: next } } : old,
      )
    else attach(next)
  }
  const emptyDocument = files.find((f) => !f.dataUrl && !f.text?.trim())
  async function beginEdit(message: Message) {
    fail(undefined)
    if (message.attachments.length) {
      submit(true)
      const result = await api.messages.files({ chatId: chat.id, messageId: message.id })
      submit(false)
      if (!result.ok) return fail(result.error)
      if (result.value.length !== message.attachments.length)
        return fail({ kind: 'attachment_invalid', detail: '' })
      edit({ ...message, attachments: result.value })
    } else edit(message)
    setWeb(undefined)
    input.current?.focus()
  }
  const searchEndpoint =
    web && web.editId === editing?.id && web.endpoint === state.settings.searchEndpoint
      ? web.endpoint
      : undefined
  const payload: Send = {
    searchEndpoint,
    chatId: chat.id,
    text: draft,
    attachments: files,
    editId: editing?.id,
  }
  async function reload() {
    const seq = ++latest.current
    const result = await api.messages.timeline(chat.id)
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
          // The live overlay disappears on completion. Keep its final text visible
          // until the authoritative timeline (including any save failure) arrives.
          setMessages((rows) => rows.map((m) => (m.id === event.message.id ? event.message : m)))
          setRequest(undefined)
          reload()
        }
      }),
    [chat.id],
  )
  // A draft may contain large images. Only pass metadata for preview and estimates.
  const previewInput = useMemo<Send>(
    () => ({
      chatId: chat.id,
      text: draft,
      editId: editing?.id,
      attachments: files.map((f) => (f.dataUrl ? { id: f.id, name: f.name, mime: f.mime, size: f.size } : f)),
    }),
    [chat.id, draft, editing?.id, files],
  )
  useEffect(() => {
    if (!model) {
      view(undefined)
      return
    }
    let live = true
    const timer = setTimeout(async () => {
      const result = await api.generation.estimate(previewInput)
      if (live) view(result.ok ? result.value : undefined)
    }, 220)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [previewInput, model, chat.params, chat.leaf, preset, messages])
  const { byId, siblings } = useMemo(() => {
    const byId = new Map<string, Message>()
    const siblings = new Map<string | undefined, Message[]>()
    for (const m of messages) {
      byId.set(m.id, m)
      const group = siblings.get(m.parentId)
      if (group) group.push(m)
      else siblings.set(m.parentId, [m])
    }
    return { byId, siblings }
  }, [messages])
  // The new leaf and the timeline arrive over separate IPC calls. Do not
  // flash the welcome screen between two messages in an existing chat.
  const displayed = useRef<string>(undefined)
  const chain = useMemo(() => {
    const result: Message[] = []
    let node = chat.leaf ? byId.get(chat.leaf) : undefined
    if (chat.leaf && !node && displayed.current) node = byId.get(displayed.current)
    while (node && result.length < byId.size) {
      result.push(node)
      node = node.parentId ? byId.get(node.parentId) : undefined
    }
    return result.reverse()
  }, [chat.leaf, byId])
  useLayoutEffect(() => {
    displayed.current = chain.at(-1)?.id
    if (chain.length && dock.current) {
      dock.current()
      dock.current = undefined
    }
  }, [chain])
  function branch(m: Message) {
    let leaf = m
    const descendants = new Map(messages.map((x) => [x.parentId, x]))
    while (descendants.has(leaf.id)) {
      const id = leaf.id
      leaf = descendants.get(id)!
      descendants.delete(id)
    }
    return saveChat({ leaf: leaf.id })
  }
  const visited = useRef<typeof target>(undefined)
  useEffect(() => {
    if (!target || visited.current === target || !messages.length) return
    const index = chain.findIndex((x) => x.id === target.messageId)
    const match = messages.find((x) => x.id === target.messageId)
    if (index === -1 && match && !busy && !extracting) {
      visited.current = target
      const navigate = async () => {
        submit(true)
        try {
          if (await branch(match)) {
            if (editing) edit(undefined)
            // Once the saved branch is visible, scroll to the matching ancestor.
            visited.current = undefined
          }
        } finally {
          submit(false)
        }
      }
      if (editing) {
        confirm(
          t('Отменить правку и перейти в другую ветку?', 'Discard your edit and open another branch?'),
          navigate,
          'discard',
        )
      } else void navigate()
    } else if (index >= 0) {
      visited.current = target
      if (index < chain.length - 1) follow.current = false
      setHighlight(target)
      timeline.current?.scrollToIndex({ index, align: 'center' })
    }
  }, [target, messages, chat.leaf, busy, extracting, editing])
  async function send(data: Send = payload) {
    if (voice.active || busy || extracting || (!data.retryId && emptyDocument)) return
    submit(true)
    fail(undefined)
    const move = !chain.length
      ? captureMove([input.current?.closest<HTMLElement>('.compose-wrap') ?? null], 'y', input.current)
      : undefined
    const result = await api.generation.start(data)
    if (result.ok) {
      setRequest(result.value.requestId)
      setWeb(undefined)
      if (!data.retryId) {
        if (data.editId) edit(undefined)
        else attach([])
      }
      dock.current = move
      resume()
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
  const total = preview ? preview.estimate + preview.output : undefined
  const over = preview?.limit !== undefined && total !== undefined && total > preview.limit
  const empty = !loading && !chain.length
  const context = t('Контекст', 'Context')
  const count =
    total === undefined
      ? ''
      : '≈ ' +
        total.toLocaleString(t('ru-RU', 'en-US')) +
        (preview?.limit ? ' / ' + preview.limit.toLocaleString(t('ru-RU', 'en-US')) : '')
  const compactCount =
    preview?.limit && total !== undefined
      ? total > preview.limit
        ? '>100%'
        : Math.ceil((100 * total) / preview.limit) + '%'
      : total?.toLocaleString(t('ru-RU', 'en-US'), { notation: 'compact' })
  const paramsLabel = t('Параметры чата', 'Chat parameters')
  const sendLabel = t('Отправить', 'Send')
  const enter = state.settings.send === 'enter'
  const hint = t(
    'Перетащите файл сюда. Shift + Enter для новой строки.',
    'Drop a file here. Shift + Enter for a new line.',
  )
  return (
    <>
      <header className="topbar">
        <button
          data-testid="model"
          title={[model?.name || model?.apiId, provider?.name].filter(Boolean).join(' · ')}
          id="model"
          className="model"
          disabled={submitting}
          onClick={() => open('model')}
        >
          <span className="model-emblem">
            <Layers aria-hidden />
            <i
              className={provider && connected.has(provider.id) ? 'online' : ''}
              title={
                provider && connected.has(provider.id)
                  ? t('Подключение проверено', 'Connection checked')
                  : t('Подключение не проверено', 'Connection not checked')
              }
            />
          </span>
          <span>
            {model?.name || model?.apiId || t('Выберите модель', 'Choose model')}
            <small>
              {provider?.name} {model?.multiplier !== undefined && '≈ ×' + model.multiplier}
            </small>
          </span>
          <ChevronDown />
        </button>
        <div className="row">
          <div className="chat-preset" data-selected={preset ? true : undefined}>
            <BookOpenText aria-hidden />
            <select
              aria-label={t('Пресет', 'Preset')}
              title={preset?.name ?? t('Без пресета', 'No preset')}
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
          </div>
          <button
            data-testid="params"
            className={'context-control' + (over ? ' danger' : '')}
            onClick={() => open('params')}
            title={paramsLabel + (count ? ' · ' + context + ' ' + count : '')}
            aria-label={paramsLabel}
            aria-description={count ? context + ' ' + count : undefined}
          >
            {count && (
              <span className="readout">
                <span className="counter" data-compact={compactCount}>
                  {count}
                </span>
                {preview?.limit && total !== undefined && (
                  <meter aria-hidden value={Math.min(preview.limit, total)} max={preview.limit} />
                )}
              </span>
            )}
            <SlidersHorizontal />
          </button>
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
          followOutput={away ? false : () => follow.current}
          atBottomThreshold={6}
          onWheel={(e) => {
            if (e.deltaY < 0 && e.currentTarget.scrollTop > 0) follow.current = false
          }}
          onScroll={({ currentTarget: el }) => {
            // A taller response can change "at bottom" before a scroll happens.
            // Only an actual move away from the end should detach the reader.
            if (resizing.current !== undefined && follow.current) return
            if (el.scrollHeight - el.scrollTop - el.clientHeight <= 6) resume()
            else {
              follow.current = false
              setAway(true)
            }
          }}
          atBottomStateChange={(bottom) => {
            if (bottom) resume()
            else if (!follow.current) setAway(true)
          }}
          totalListHeightChanged={() => {
            if (follow.current) timeline.current?.scrollToIndex({ index: 'LAST', align: 'end' })
          }}
          computeItemKey={(_, m) => m.id}
          itemContent={(_, m) => (
            <Bubble
              m={m.id === update?.message.id ? update.message : m}
              highlighted={highlight?.messageId === m.id}
              siblings={siblings.get(m.parentId)!}
              branch={branch}
              busy={voice.active || busy || extracting || !!editing}
              reload={reload}
              edit={() => beginEdit(m)}
              searchAgain={() => setWebDialog({ retryId: m.id, query: byId.get(m.parentId!)?.text })}
              retry={() => send({ chatId: chat.id, text: '', attachments: [], retryId: m.id })}
            />
          )}
        />
      ) : null}
      {away && chain.length > 0 && !loading && (
        <div className="jump-anchor">
          <Icon
            label={t('К последнему сообщению', 'Jump to latest message')}
            data-testid="jump-latest"
            data-unread={unread || undefined}
            aria-description={unread ? t('Есть продолжение ответа', 'New response content') : undefined}
            onClick={() => {
              resume()
              timeline.current?.scrollToIndex({ index: 'LAST', align: 'end' })
              input.current?.focus({ preventScroll: true })
            }}
          >
            <ArrowDown />
          </Icon>
        </div>
      )}
      <section className={'compose-wrap' + (empty ? ' starting' : '')}>
        {empty && (
          <div className="empty-chat">
            <ChatArt />
            <h1>{model ? t('С чего начнём?', 'Where should we start?') : t('Новый чат', 'New chat')}</h1>
            {!model && (
              <button
                className="primary"
                onClick={() => (state.models.length ? open('model') : setup('providers'))}
              >
                {state.models.length
                  ? t('Выбрать модель', 'Choose a model')
                  : t('Подключить провайдера', 'Connect provider')}
                <ArrowUpRight />
              </button>
            )}
          </div>
        )}
        {state.unsavedDrafts.includes(chat.id) && (
          <div role="alert" className="error row spread wrap">
            <span>{t('Черновик пока только в памяти.', 'Draft is only in memory.')}</span>
            <button
              className="outline"
              data-testid="retry-draft"
              disabled={submitting || retryingDraft}
              onClick={async () => {
                setRetryingDraft(true)
                try {
                  await saveDraft(chat.draft)
                } finally {
                  setRetryingDraft(false)
                }
              }}
            >
              {t('Сохранить ещё раз', 'Retry save')}
            </button>
          </div>
        )}
        {pending && (
          <div role="alert" className="error row spread wrap">
            <span>
              {t(
                'Ответ не записан на диск. Сохраните или скопируйте его до выхода.',
                'Answer not saved to disk. Save or copy it before closing the app.',
              )}
            </span>
            <button className="outline" data-testid="retry-save" disabled={submitting} onClick={retrySave}>
              {t('Сохранить ещё раз', 'Retry save')}
            </button>
          </div>
        )}
        <Feedback error={error} />
        {emptyDocument && (
          <p role="alert" className="danger">
            {t('Добавьте текст или удалите пустое вложение', 'Add text or remove the empty file')} «
            {emptyDocument.name}»
          </p>
        )}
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
          onDragOver={(e) => {
            e.preventDefault()
            if (e.dataTransfer.types.includes('Files')) e.currentTarget.dataset.drop = 'true'
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) delete e.currentTarget.dataset.drop
          }}
          onDrop={(e) => {
            e.preventDefault()
            delete e.currentTarget.dataset.drop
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
          {voice.panel}
          <textarea
            id="composer"
            data-testid="composer"
            aria-label={t('Сообщение', 'Message')}
            aria-keyshortcuts="Control+L"
            aria-description={hint}
            maxLength={1000000}
            rows={2}
            ref={input}
            value={draft}
            readOnly={submitting}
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
          <div className="row spread compose-actions">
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
                className="attach-action"
                label={t(
                  'Прикрепить или перетащить файлы · до 8 по 10 МБ, 24 Мп, 200 000 знаков',
                  'Attach or drop files · up to 8 × 10 MiB, 24 MP, 200,000 characters',
                )}
                disabled={extracting || submitting}
                onClick={() => file.current?.click()}
              >
                <Paperclip />
              </Icon>
              <WebButton
                endpoint={searchEndpoint}
                disabled={submitting}
                toggle={() => (searchEndpoint ? setWeb(undefined) : setWebDialog({}))}
              />
              <Thinking locked={submitting} />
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
            <div className="row send-actions">
              {voice.control}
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
                  label={sendLabel}
                  title={sendLabel + ' · ' + (enter ? 'Enter' : 'Ctrl + Enter')}
                  aria-keyshortcuts={enter ? 'Enter Control+Enter' : 'Control+Enter'}
                  disabled={
                    !model ||
                    voice.active ||
                    busy ||
                    extracting ||
                    !!emptyDocument ||
                    (!draft.trim() && !files.length)
                  }
                  onClick={() => send()}
                >
                  <ArrowUp />
                </Icon>
              )}
            </div>
          </div>
        </div>
      </section>
      {voice.dialog}
      {panel === 'model' && <ModelPicker close={() => open(undefined)} />}
      {webDialog && (
        <WebDialog
          close={() => setWebDialog(undefined)}
          retry={!!webDialog.retryId}
          query={webDialog.query}
          enable={(endpoint) => {
            setWebDialog(undefined)
            if (webDialog.retryId)
              void send({
                chatId: chat.id,
                text: '',
                attachments: [],
                retryId: webDialog.retryId,
                searchEndpoint: endpoint,
              })
            else {
              setWeb({ endpoint, editId: editing?.id })
              requestAnimationFrame(() => input.current?.focus())
            }
          }}
        />
      )}
      {panel === 'params' && <RequestDrawer input={previewInput} close={() => open(undefined)} />}
      {panel === 'template' && preset && (
        <Template text={preset.template} apply={(s) => change(draft + s)} close={() => open(undefined)} />
      )}
    </>
  )
}
