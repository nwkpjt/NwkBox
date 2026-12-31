import { Wordmark } from './Brand'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Check,
  Ellipsis,
  Folder,
  FolderPlus,
  FolderOpen,
  MessageSquare,
  PencilLine,
  PanelLeftClose,
  Pin,
  Search,
  Settings,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import type { Chat, SearchHit } from '../shared/types'
import type { Result } from '../shared/ipc-contract'
import { api, useWorkspace } from './workspace'
import { Dialog, Feedback, Icon, useT } from './ui'

function Results({ query }: { query: string }) {
  const t = useT()
  const { state, openChat } = useWorkspace()
  const [result, setResult] = useState<Result<SearchHit[]>>()
  const titles = useMemo(() => new Map(state.chats.map((c) => [c.id, c.title])), [state.chats])
  useEffect(() => {
    let live = true
    const timer = setTimeout(async () => {
      try {
        const response = await api.chats.search(query)
        if (live) setResult(response)
      } catch {
        if (live) setResult({ ok: false, error: { kind: 'storage', detail: '' } })
      }
    }, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, state.chats])

  if (result && !result.ok) return <Feedback error={result.error} />
  const hits = result?.value
  return (
    <>
      <div role="status" className="search-status">
        {!hits
          ? t('Поиск…', 'Searching…')
          : hits.length
            ? t('Результаты', 'Results') + ' · ' + hits.length
            : t('Ничего не найдено', 'No results')}
      </div>
      {hits?.map((hit) => (
        <button
          className="hit"
          key={hit.messageId ?? hit.chatId}
          onClick={() => openChat(hit.chatId, hit.messageId)}
        >
          <span>{titles.get(hit.chatId)}</span>
          {hit.messageId && <small>{hit.snippet}</small>}
        </button>
      ))}
    </>
  )
}

export function Sidebar({ collapse, hasDraft }: { collapse: () => void; hasDraft: (id: string) => boolean }) {
  const t = useT()
  const { state, settings, check, chat, saveChat, refresh, confirm, newChat, openChat, setup } =
    useWorkspace()
  const [width, resize] = useState(Math.min(410, Math.max(220, state.settings.sidebarWidth)))
  const [query, search] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const [archived, archive] = useState(false)
  const [edit, setEdit] = useState<Chat>()
  const [saving, setSaving] = useState(false)
  const [folder, setFolder] = useState('')
  const [closed, fold] = useState<string[]>([])
  const chats = useMemo(
    () =>
      state.chats
        .filter((c) => c.archived === archived)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [state.chats, archived],
  )
  const term = query.trim()
  const recent = archived ? t('Архив', 'Archive') : t('Недавние', 'Recent')
  const grouped = state.folders.length > 0 || !!folder
  const unfiled = chats.filter((chat) => !chat.folderId && !chat.pinned)
  const button = (c: Chat) => (
    <div
      className={'chat-link row ' + (chat?.id === c.id ? 'selected' : '')}
      key={c.id}
      onContextMenu={(e) => {
        e.preventDefault()
        setEdit(c)
      }}
    >
      <button
        className="grow"
        title={c.title}
        aria-current={chat?.id === c.id ? 'page' : undefined}
        onClick={() => openChat(c.id)}
      >
        {c.pinned && <Pin aria-label={t('Закреплено', 'Pinned')} />}
        {c.id !== chat?.id && (c.draft || hasDraft(c.id)) ? (
          <PencilLine className="draft-mark" aria-label={t('Черновик', 'Draft')} />
        ) : !c.pinned && (
          <MessageSquare aria-hidden />
        )}
        <span>{c.title}</span>
      </button>
      <Icon label={t('Меню чата', 'Chat menu')} onClick={() => setEdit(c)}>
        <Ellipsis />
      </Icon>
    </div>
  )
  const remove = (c: Chat) =>
    confirm(t('Удалить этот чат и все ветки?', 'Delete chat and all branches?'), async () => {
      if (check(await api.chats.remove(c.id))) {
        setEdit(undefined)
        await refresh()
      }
    })
  return (
    <aside
      className="sidebar"
      aria-label={t('История чатов', 'Chat history')}
      style={{ width }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
        const input = searchInput.current
        const list = history.current
        if (!input || !list || (e.target !== input && !list.contains(e.target as Node)) || !query) return
        if (e.key === 'Escape') {
          e.preventDefault()
          search('')
          input.focus()
          return
        }
        if (!term || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
        const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('.hit'))
        if (e.key === 'Enter') {
          if (e.target === input) buttons[0]?.click()
          return
        }
        e.preventDefault()
        const index = buttons.findIndex((button) => button === e.target)
        if (e.key === 'ArrowDown') buttons[index + 1]?.focus()
        else if (index === 0) input.focus()
        else buttons[index < 0 ? buttons.length - 1 : index - 1]?.focus()
      }}
    >
      <div className="row spread">
        <Wordmark />
        <Icon label={t('Свернуть', 'Collapse')} onClick={collapse}>
          <PanelLeftClose />
        </Icon>
      </div>
      <button
        className="primary"
        data-testid="new-chat"
        aria-keyshortcuts="Control+N"
        onClick={() => {
          search('')
          archive(false)
          newChat()
        }}
      >
        <Plus />
        {t('Новый чат', 'New chat')}
        <kbd aria-hidden>Ctrl N</kbd>
      </button>
      <div className="query">
        <Search />
        <input
          ref={searchInput}
          id="search"
          aria-label={t('Поиск по чатам', 'Search chats')}
          aria-keyshortcuts="Control+K"
          maxLength={512}
          type="search"
          data-testid="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder={t('Поиск по чатам', 'Search chats')}
        />
        {!query && <kbd aria-hidden>Ctrl K</kbd>}
      </div>
      <div className="history" ref={history}>
        {term ? (
          <Results key={term} query={term} />
        ) : (
          <>
            {chats.some((x) => x.pinned) && <h4>{t('Закреплено', 'Pinned')}</h4>}
            {chats.filter((x) => x.pinned).map(button)}
            <div className="row spread">
              <h4>{grouped ? t('Папки', 'Folders') : recent}</h4>
              <Icon label={t('Новая папка', 'New folder')} onClick={() => setFolder(' ')}>
                <FolderPlus />
              </Icon>
            </div>
            {folder && (
              <form
                className="row compact"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (
                    folder.trim() &&
                    check(await api.folders.save({ id: crypto.randomUUID(), name: folder.trim() }))
                  ) {
                    setFolder('')
                    await refresh()
                  }
                }}
              >
                <input
                  autoFocus
                  maxLength={512}
                  placeholder={t('Имя папки', 'Folder name')}
                  aria-label={t('Имя папки', 'Folder name')}
                  value={folder.trimStart()}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setFolder('')
                    }
                  }}
                  onChange={(e) => setFolder(' ' + e.target.value)}
                />
                <Icon type="submit" disabled={!folder.trim()} label={t('Создать папку', 'Create folder')}>
                  <Check />
                </Icon>
                <Icon label={t('Отмена', 'Cancel')} onClick={() => setFolder('')}>
                  <X />
                </Icon>
              </form>
            )}
            {state.folders.map((f) => (
              <section key={f.id}>
                <div className="row chat-link">
                  <button
                    className="grow"
                    title={f.name}
                    aria-expanded={!closed.includes(f.id)}
                    onClick={() =>
                      fold(closed.includes(f.id) ? closed.filter((id) => id !== f.id) : [...closed, f.id])
                    }
                  >
                    {closed.includes(f.id) ? <Folder /> : <FolderOpen />}
                    <span>{f.name}</span>
                  </button>
                  <Icon
                    label={t('Удалить папку', 'Delete folder')}
                    onClick={() =>
                      confirm(t('Удалить папку?', 'Delete folder?'), async () => {
                        if (check(await api.folders.remove(f.id))) await refresh()
                      })
                    }
                  >
                    <Trash2 />
                  </Icon>
                </div>
                {!closed.includes(f.id) && (
                  <div className="indent">
                    {chats.filter((c) => c.folderId === f.id && !c.pinned).map(button)}
                  </div>
                )}
              </section>
            ))}
            {grouped && unfiled.length > 0 && <h4>{recent}</h4>}
            {unfiled.map(button)}
            {!chats.length && <small>{t('Здесь пока нет чатов', 'No chats here yet')}</small>}
          </>
        )}
      </div>
      <footer>
        <button
          aria-pressed={archived}
          className={archived ? 'selected' : ''}
          onClick={() => {
            archive(!archived)
            search('')
          }}
        >
          <Archive />
          {t('Архив', 'Archive')}
        </button>
        <button data-testid="settings" aria-keyshortcuts="Control+," onClick={() => setup('providers')}>
          <Settings />
          {t('Настройки', 'Settings')}
          <kbd aria-hidden>Ctrl ,</kbd>
        </button>
      </footer>
      <div
        className="resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('Ширина панели', 'Sidebar width')}
        aria-valuemin={220}
        aria-valuemax={410}
        aria-valuenow={width}
        tabIndex={0}
        onKeyDown={(e) => {
          if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
          e.preventDefault()
          const next = Math.min(410, Math.max(220, width + (e.key === 'ArrowLeft' ? -10 : 10)))
          resize(next)
          settings({ sidebarWidth: next })
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(Math.min(410, Math.max(220, e.clientX)))
        }}
        onPointerUp={() => settings({ sidebarWidth: width })}
      />
      {edit && (
        <Dialog
          title={t('Настройки чата', 'Chat settings')}
          close={() => {
            if (!saving) setEdit(undefined)
          }}
        >
          <div className="flow" inert={saving} aria-busy={saving}>
            <label>
              {t('Название', 'Name')}
              <input
                maxLength={512}
                value={edit.title}
                onChange={(e) => setEdit({ ...edit, title: e.target.value })}
              />
            </label>
            <label>
              {t('Папка', 'Folder')}
              <select
                value={edit.folderId ?? ''}
                onChange={(e) => setEdit({ ...edit, folderId: e.target.value || undefined })}
              >
                <option value="">{t('Без папки', 'No folder')}</option>
                {state.folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={edit.pinned}
                onChange={(e) => setEdit({ ...edit, pinned: e.target.checked })}
              />
              {t('Закрепить', 'Pin')}
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={edit.archived}
                onChange={(e) => setEdit({ ...edit, archived: e.target.checked })}
              />
              {t('В архиве', 'Archived')}
            </label>
            <div className="row spread">
              <button className="danger" onClick={() => remove(edit)}>
                <Trash2 />
                {t('Удалить', 'Delete')}
              </button>
              <button
                className="primary"
                disabled={!edit.title.trim()}
                onClick={async () => {
                  const { title, pinned, archived, folderId } = edit
                  const current = state.chats.find((x) => x.id === edit.id)
                  if (!current || saving) return
                  setSaving(true)
                  try {
                    const patch = { title, pinned, archived, folderId }
                    if (edit.id === chat?.id) {
                      if (!(await saveChat(patch))) return
                    } else {
                      if (!check(await api.chats.save({ ...current, ...patch }))) return
                      await refresh()
                    }
                    setEdit(undefined)
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                {t('Сохранить', 'Save')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </aside>
  )
}
