import { useEffect, useState } from 'react'
import {
  Archive,
  Ellipsis,
  Folder,
  FolderPlus,
  MessageSquare,
  PanelLeftClose,
  Pin,
  Search,
  Settings2,
  SquarePen,
  Trash2,
} from 'lucide-react'
import type { Chat, SearchHit } from '../shared/types'
import { api, useWorkspace } from './workspace'
import { Brand, Dialog, Icon, useT } from './ui'

export function Sidebar({ collapse }: { collapse: () => void }) {
  const t = useT()
  const { state, settings, check, chat, saveChat, refresh, confirm, newChat, openChat, setup } =
    useWorkspace()
  const [width, resize] = useState(state.settings.sidebarWidth)
  const [query, search] = useState('')
  const [hits, show] = useState<SearchHit[]>([])
  const [archived, archive] = useState(false)
  const [edit, setEdit] = useState<Chat>()
  const [folder, setFolder] = useState('')
  const [closed, fold] = useState<string[]>([])
  useEffect(() => {
    let live = true
    const timer = setTimeout(async () => {
      if (query.trim()) {
        const r = await api.chats.search(query)
        if (live && r.ok) show(r.value)
      }
    }, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, state.chats])
  const chats = state.chats
    .filter((c) => c.archived === archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const button = (c: Chat) => (
    <div
      className={'chat-link row ' + (chat?.id === c.id ? 'selected' : '')}
      key={c.id}
      onContextMenu={(e) => {
        e.preventDefault()
        setEdit(c)
      }}
    >
      <button className="grow" onClick={() => openChat(c.id)}>
        {c.pinned ? <Pin /> : <MessageSquare />}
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
    <aside className="sidebar" style={{ width }}>
      <div className="row spread">
        <strong className="wordmark">
          <Brand /> NwkBox
        </strong>
        <Icon label={t('Свернуть', 'Collapse')} onClick={collapse}>
          <PanelLeftClose />
        </Icon>
      </div>
      <button
        className="primary"
        data-testid="new-chat"
        onClick={() => {
          search('')
          archive(false)
          newChat()
        }}
      >
        <SquarePen />
        {t('Новый чат', 'New chat')}
        <kbd>Ctrl N</kbd>
      </button>
      <div className="query">
        <Search />
        <input
          id="search"
          type="search"
          data-testid="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder={t('Поиск по чатам', 'Search chats')}
        />
      </div>
      <div className="history">
        {query.trim() ? (
          hits.length ? (
            hits.map((x, i) => (
              <button className="hit" key={i} onClick={() => openChat(x.chatId, x.messageId)}>
                {state.chats.find((c) => c.id === x.chatId)?.title}
                <small>{x.snippet}</small>
              </button>
            ))
          ) : (
            <p>{t('Ничего не найдено', 'No results')}</p>
          )
        ) : (
          <>
            {chats.some((x) => x.pinned) && <h4>{t('Закреплено', 'Pinned')}</h4>}
            {chats.filter((x) => x.pinned).map(button)}
            <div className="row spread">
              <h4>{t('Папки', 'Folders')}</h4>
              <Icon label={t('Новая папка', 'New folder')} onClick={() => setFolder(' ')}>
                <FolderPlus />
              </Icon>
            </div>
            {folder && (
              <form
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
                  aria-label={t('Имя папки', 'Folder name')}
                  value={folder.trimStart()}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setFolder('')
                  }}
                  onChange={(e) => setFolder(' ' + e.target.value)}
                />
              </form>
            )}
            {state.folders.map((f) => (
              <section key={f.id}>
                <div className="row chat-link">
                  <button
                    className="grow"
                    onClick={() =>
                      fold(closed.includes(f.id) ? closed.filter((id) => id !== f.id) : [...closed, f.id])
                    }
                  >
                    <Folder />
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
            <h4>{archived ? t('Архив', 'Archive') : t('Недавние', 'Recent')}</h4>
            {chats.filter((c) => !c.folderId && !c.pinned).map(button)}
            {!chats.length && <small>{t('Здесь пока нет чатов', 'No chats here yet')}</small>}
          </>
        )}
      </div>
      <footer>
        <button
          className={archived ? 'selected' : ''}
          onClick={() => {
            archive(!archived)
            search('')
          }}
        >
          <Archive />
          {t('Архив', 'Archive')}
        </button>
        <button data-testid="settings" onClick={() => setup('providers')}>
          <Settings2 />
          {t('Настройки', 'Settings')}
          <kbd>Ctrl ,</kbd>
        </button>
      </footer>
      <div
        className="resizer"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(Math.min(410, Math.max(220, e.clientX)))
        }}
        onPointerUp={() => settings({ sidebarWidth: width })}
      />
      {edit && (
        <Dialog title={t('Настройки чата', 'Chat settings')} close={() => setEdit(undefined)}>
          <div className="flow">
            <label>
              {t('Название', 'Name')}
              <input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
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
                  if (edit.id === chat?.id) await saveChat({ title, pinned, archived, folderId })
                  else if (
                    current &&
                    check(await api.chats.save({ ...current, title, pinned, archived, folderId }))
                  )
                    await refresh()
                  setEdit(undefined)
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
