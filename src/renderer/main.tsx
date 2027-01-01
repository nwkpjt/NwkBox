import { Brand, BrandDefs } from './Brand'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { PanelLeftOpen, PlugZap, SquarePen } from 'lucide-react'
import '@fontsource-variable/manrope'
import './style.css'
import './motion.css'
import { captureMove } from './motion'
import type { Chat, Problem, Settings } from '../shared/types'
import type { Result, Snapshot, Update } from '../shared/ipc-contract'
import { api, WorkspaceContext, type Tab } from './workspace'
import { Locale, Dialog, Feedback, Icon, type Translate } from './ui'
import { Welcome } from './Providers'
import { Preferences } from './Settings'
import { StackArt } from './StackArt'
import { Sidebar } from './Sidebar'
import { Conversation, type ComposerDraft } from './Conversation'

const compact = window.matchMedia('(width < 760px)')

function App() {
  const [state, setState] = useState<Snapshot>()
  const latest = useRef<Snapshot>(undefined)
  const [tab, setup] = useState<Tab>()
  const [error, fail] = useState<Problem>()
  const [ask, prompt] = useState<{ label: string; action: () => void; kind?: 'discard' }>()
  const [connected, connect] = useState(new Set<string>())
  const [narrow, setNarrow] = useState(compact.matches)
  const [collapsed, collapse] = useState(compact.matches)
  const overlay = narrow && !collapsed
  function toggleHistory(hidden: boolean) {
    const move =
      !narrow && hidden !== collapsed
        ? captureMove(
            Array.from(document.querySelectorAll<HTMLElement>('.compose-wrap, .timeline, .topbar .model')),
            'x',
          )
        : undefined
    flushSync(() => collapse(hidden))
    move?.()
  }
  function showHistory() {
    // Move focus in the same event as the shortcut, before another key can arrive.
    toggleHistory(false)
    document.getElementById('search')?.focus()
  }
  function hideHistory() {
    toggleHistory(true)
    document.querySelector<HTMLButtonElement>('.expand')?.focus()
  }
  const writing = useRef(new Map<string, { text: string }>())
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({})
  const [requests, setRequests] = useState<Record<string, Update>>({})
  const [target, jump] = useState<{ id: string; messageId: string }>()
  const t: Translate = (ru, en) => (state?.settings.lang === 'en' ? en : ru)
  function check<T>(result: Result<T>): result is { ok: true; value: T } {
    if (!result.ok) fail(result.error)
    return result.ok
  }
  function update(snapshot: Snapshot) {
    latest.current = snapshot
    setState(snapshot)
    document.documentElement.dataset.theme = snapshot.settings.theme
    document.documentElement.lang = snapshot.settings.lang
  }
  useEffect(() => {
    const adapt = () => {
      setNarrow(compact.matches)
      // A chat settings dialog belongs to Sidebar. Do not unmount an open form.
      if (compact.matches && document.querySelector('.sidebar dialog[open]')) return
      collapse(compact.matches)
    }
    adapt()
    compact.addEventListener('change', adapt)
    return () => compact.removeEventListener('change', adapt)
  }, [])
  async function refresh() {
    const result = await api.app.state()
    if (check(result)) {
      const snapshot = result.value
      update({
        ...snapshot,
        chats: snapshot.chats.map((chat) => {
          const pending = writing.current.get(chat.id)
          return pending ? { ...chat, draft: pending.text } : chat
        }),
      })
      const ids = new Set(result.value.chats.map((chat) => chat.id))
      setDrafts((old) => Object.fromEntries(Object.entries(old).filter(([id]) => ids.has(id))))
    }
  }
  useEffect(() => {
    refresh()
    return api.generation.onEvent((event) => {
      const id = event.message.chatId
      setRequests((old) => {
        const next = { ...old }
        if (event.message.status === 'streaming') next[id] = event
        else delete next[id]
        return next
      })
      if (event.message.status !== 'streaming') refresh()
    })
  }, [])
  const chat = state?.chats.find((c) => c.id === state.settings.lastChat) ?? state?.chats[0]
  const model = state?.models.find((x) => x.id === chat?.modelId)
  async function settings(patch: Partial<Settings>) {
    const merged = { ...latest.current!.settings, ...patch }
    update({ ...latest.current!, settings: merged })
    const saved = check(await api.settings.save(merged))
    if (!saved) await refresh()
    return saved
  }
  function draftStatus(id: string, failed: boolean) {
    const current = latest.current!
    if (current.unsavedDrafts.includes(id) === failed) return
    const unsavedDrafts = failed
      ? [...current.unsavedDrafts, id]
      : current.unsavedDrafts.filter((key) => key !== id)
    update({ ...current, unsavedDrafts })
  }
  async function saveDraft(text: string) {
    if (!chat) return
    const { id } = chat
    const current = latest.current!
    const pending = { text }
    writing.current.set(id, pending)
    update({ ...current, chats: current.chats.map((c) => (c.id === id ? { ...c, draft: text } : c)) })
    const result = await api.chats.draft({ id, text })
    // Late acknowledgements cannot replace a newer keystroke, including a deletion.
    if (writing.current.get(id) !== pending) return
    writing.current.delete(id)
    if (latest.current?.chats.some((c) => c.id === id)) draftStatus(id, !result.ok)
  }
  async function saveChat(patch: Partial<Chat>) {
    const current = latest.current!
    const previous = current.chats.find((x) => x.id === chat?.id)
    if (!previous) return false
    const next = { ...previous, ...patch }
    update({ ...current, chats: current.chats.map((x) => (x.id === next.id ? next : x)) })
    if (check(await api.chats.save(next))) {
      if (!writing.current.has(next.id)) draftStatus(next.id, false)
      return true
    }
    await refresh()
    return false
  }
  async function openChat(id: string, messageId?: string) {
    jump(messageId ? { id, messageId } : undefined)
    if (compact.matches) collapse(true)
    // Opening the first chat also completes setup. Commit both together so
    // the empty workspace never appears while the settings write is pending.
    await settings({ lastChat: id, onboarded: true })
    if (!messageId) requestAnimationFrame(() => document.getElementById('composer')?.focus())
  }
  async function newChat(modelId?: string) {
    const id = crypto.randomUUID()
    const current = latest.current!
    const record: Chat = {
      id,
      title: t('Новый чат', 'New chat'),
      updatedAt: new Date().toISOString(),
      pinned: false,
      archived: false,
      draft: '',
      params: {},
      modelId: modelId ?? model?.id ?? current.models.find((x) => !x.missing)?.id,
    }
    // Switch the composer in this click handler. A keystroke during IPC must
    // never update the previous conversation's draft.
    const saved = api.chats.save(record)
    update({ ...current, chats: [record, ...current.chats] })
    const selection = openChat(id)
    if (!check(await saved)) {
      await selection
      await refresh()
      return
    }
    await selection
  }
  useEffect(() => {
    function shortcuts(e: KeyboardEvent) {
      if (
        !state?.settings.onboarded ||
        e.isComposing ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return
      if (overlay && e.key === 'Escape') {
        e.preventDefault()
        hideHistory()
        return
      }
      if (!(e.ctrlKey || e.metaKey) || (e.shiftKey && e.code !== 'KeyM') || e.altKey) return
      // The main view is inert behind compact history. Reveal it before focus
      // or a programmatic click, otherwise keyboard actions target hidden UI.
      if (overlay && (e.code === 'KeyM' || e.code === 'KeyL')) toggleHistory(true)
      const menu = document.querySelector<HTMLElement>('#thinking-menu:popover-open')
      if (menu && !e.shiftKey) menu.hidePopover()
      switch (e.code) {
        case 'KeyN':
          newChat()
          break
        case 'KeyK':
          showHistory()
          break
        case 'Comma':
          setup('providers')
          break
        case 'KeyM':
          document.getElementById(e.shiftKey ? 'thinking' : 'model')?.click()
          break
        case 'KeyL':
          document.getElementById('composer')?.focus()
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  })
  if (!state)
    return (
      <div className="center">
        <Brand size={46} />
        {error ? (
          <>
            <Feedback error={error} />
            <button
              className="outline"
              onClick={() => {
                fail(undefined)
                refresh()
              }}
            >
              {t('Повторить', 'Retry')}
            </button>
          </>
        ) : (
          <span role="status">{t('Открываем профиль…', 'Opening profile…')}</span>
        )}
      </div>
    )
  const connection = (id: string, status: boolean) =>
    connect((old) => {
      const next = new Set(old)
      if (status) next.add(id)
      else next.delete(id)
      return next
    })
  return (
    <Locale.Provider value={state.settings.lang}>
      <WorkspaceContext.Provider
        value={{
          state,
          chat,
          model,
          connected,
          connection,
          refresh,
          settings,
          saveChat,
          saveDraft,
          newChat,
          openChat,
          setup,
          check,
          fail,
          confirm: (label, action, kind) => prompt({ label, action, kind }),
        }}
      >
        {!state.settings.onboarded ? (
          <Welcome />
        ) : (
          <div className="workspace">
            {overlay && <div aria-hidden className="history-backdrop" onClick={hideHistory} />}
            {!collapsed && <Sidebar collapse={hideHistory} hasDraft={(id) => Object.hasOwn(drafts, id)} />}
            <main className="main" inert={overlay}>
              {collapsed && (
                <Icon
                  className="icon expand"
                  label={t('Развернуть панель', 'Show sidebar')}
                  onClick={showHistory}
                >
                  <PanelLeftOpen />
                </Icon>
              )}
              {chat ? (
                <Conversation
                  key={chat.id}
                  update={requests[chat.id]}
                  composer={drafts[chat.id]}
                  patchComposer={(apply) => {
                    if (!latest.current?.chats.some((c) => c.id === chat.id)) return
                    setDrafts((old) => {
                      const next = { ...old }
                      const draft = apply(old[chat.id] ?? {})
                      if (draft.editing || draft.attachments?.length) next[chat.id] = draft
                      else delete next[chat.id]
                      return next
                    })
                  }}
                  target={target?.id === chat.id ? target : undefined}
                />
              ) : (
                <div className="center start-workspace">
                  <StackArt />
                  <h1>{t('Начните разговор', 'Start a conversation')}</h1>
                  {state.models.length ? (
                    <button className="primary" onClick={() => newChat()}>
                      <SquarePen />
                      {t('Новый чат', 'New chat')}
                    </button>
                  ) : (
                    <button className="primary" onClick={() => setup('providers')}>
                      <PlugZap />
                      {t('Подключить провайдера', 'Connect provider')}
                    </button>
                  )}
                </div>
              )}
            </main>
            {tab && <Preferences tab={tab} close={() => setup(undefined)} />}
          </div>
        )}
        {ask && (
          <Dialog title={ask.label} close={() => prompt(undefined)}>
            <div className="row flow end wrap">
              <button
                className={ask.kind === 'discard' ? 'primary' : undefined}
                data-initial-focus
                onClick={() => prompt(undefined)}
              >
                {ask.kind === 'discard' ? t('Продолжить правку', 'Keep editing') : t('Отмена', 'Cancel')}
              </button>
              <button
                className={ask.kind === 'discard' ? 'danger' : 'primary'}
                data-testid="confirm"
                onClick={() => {
                  prompt(undefined)
                  ask.action()
                }}
              >
                {ask.kind === 'discard' ? t('Не сохранять', 'Discard') : t('Подтвердить', 'Confirm')}
              </button>
            </div>
          </Dialog>
        )}
        {error && (
          <Dialog title={t('Ошибка', 'Error')} close={() => fail(undefined)}>
            <div className="flow">
              <Feedback error={error} />
            </div>
          </Dialog>
        )}
      </WorkspaceContext.Provider>
    </Locale.Provider>
  )
}

createRoot(document.getElementById('root')!).render(
  <>
    <BrandDefs />
    <App />
  </>,
)
