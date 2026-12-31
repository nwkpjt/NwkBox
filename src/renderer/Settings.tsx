import { VoiceLanguage } from './Voice'
import { Wordmark } from './Brand'
import { useState } from 'react'
import {
  Blocks,
  Cable,
  Database,
  Info,
  Keyboard,
  Monitor,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import { Dialog, useT } from './ui'
import type { Transfer } from '../shared/ipc-contract'
import { api, useWorkspace, type Tab } from './workspace'
import { EditContext, useEditScope } from './edits'
import { Models, Presets } from './Models'
import { Providers, Appearance } from './Providers'

export function Preferences({ tab, close }: { tab: Tab; close: () => void }) {
  const t = useT()
  const { state, setup, settings } = useWorkspace()
  const scope = useEditScope()
  const { status, leave } = scope
  const pages = [
    ['providers', Cable, t('Провайдеры', 'Providers')],
    ['models', Blocks, t('Модели', 'Models')],
    ['presets', SlidersHorizontal, t('Пресеты', 'Presets')],
    ['interface', Monitor, t('Интерфейс', 'Interface')],
    ['data', Database, t('Чаты и данные', 'Chats and data')],
    ['security', ShieldCheck, t('Безопасность', 'Security')],
    ['shortcuts', Keyboard, t('Сочетания клавиш', 'Shortcuts')],
    ['about', Info, t('О программе', 'About')],
  ] as const
  return (
    <Dialog title={t('Настройки', 'Settings')} style="preferences" close={() => leave(close)}>
      <div className="split">
        <nav>
          {pages.map(([id, Icon, label]) => (
            <button
              data-testid={'tab-' + id}
              key={id}
              className={tab === id ? 'selected' : ''}
              aria-current={id === tab ? 'page' : undefined}
              disabled={status === 'saving' && tab !== id}
              onClick={() => {
                if (id !== tab) leave(() => setup(id))
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
        </nav>
        <section key={tab} className="flow">
          <div className="row spread wrap">
            <h2>{pages.find(([x]) => x === tab)?.[2]}</h2>
            {status !== 'clean' && (
              <small className="edit-status" role="status">
                {status === 'saving' ? t('Сохранение…', 'Saving…') : t('Есть изменения', 'Unsaved changes')}
              </small>
            )}
          </div>
          <EditContext.Provider value={scope}>
            {tab === 'providers' && <Providers />}
            {tab === 'models' && <Models />}
            {tab === 'presets' && <Presets />}
          </EditContext.Provider>
          {tab === 'interface' && (
            <>
              <Appearance />
              <VoiceLanguage />
              <label>
                {t('Отправить сообщение', 'Send message')}
                <select
                  value={state.settings.send}
                  onChange={(e) => settings({ send: e.target.value === 'ctrl' ? 'ctrl' : 'enter' })}
                >
                  <option value="enter">Enter</option>
                  <option value="ctrl">Ctrl + Enter</option>
                </select>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={state.settings.relativeTime}
                  onChange={(e) => settings({ relativeTime: e.target.checked })}
                />
                {t('Относительное время', 'Relative timestamps')}
              </label>
            </>
          )}
          {tab === 'data' && <Data />}
          {tab === 'security' && (
            <>
              <p>
                {t(
                  'История и вложения хранятся локально без шифрования. Провайдер получает выбранный контекст, изображения и текст документов при отправке.',
                  'History and attachments are stored locally without encryption. Sending shares selected context, images and document text with the provider.',
                )}
              </p>
              <p>
                {state.osAvailable
                  ? t('Доступно системное хранилище ключей.', 'OS key storage available.')
                  : t(
                      'Укажите пароль хранилища или держите ключ до выхода.',
                      'Set a vault password or keep keys for this session only.',
                    )}
              </p>
              <button className="outline" onClick={() => setup('providers')}>
                {t('Управление ключами', 'Manage keys')}
              </button>
            </>
          )}
          {tab === 'shortcuts' &&
            [
              ['Ctrl + N', t('Новый чат', 'New chat')],
              ['Ctrl + K', t('Поиск', 'Search')],
              ['Ctrl + M', t('Выбрать модель', 'Switch model')],
              ['Ctrl + Shift + M', t('Уровень мышления', 'Reasoning effort')],
              ['Ctrl + ,', t('Настройки', 'Settings')],
              ['Ctrl + L', t('Ввод сообщения', 'Focus composer')],
              ['Shift + Enter', t('Новая строка', 'New line')],
            ].map(([key, label]) => (
              <div className="row spread" key={key}>
                {label}
                <kbd>{key}</kbd>
              </div>
            ))}
          {tab === 'about' && (
            <>
              <h3 className="row wrap">
                <Wordmark />
                {state.version} {state.portable ? 'Portable' : ''}
              </h3>
              <p>Developed by NWK Project</p>
              <button onClick={() => api.app.open('https://github.com/nwkpjt/NwkBox')}>GitHub ↗</button>
            </>
          )}
        </section>
      </div>
    </Dialog>
  )
}

function Data() {
  const t = useT()
  const { state, chat, check, refresh } = useWorkspace()
  const [preview, set] = useState<Transfer[]>([])
  const [ids, select] = useState<string[]>([])
  const [success, mark] = useState('')
  const done = t('Готово', 'Done')
  return (
    <>
      <p>
        {t(
          'Экспорт не включает ключи API. Копии на диске сохраняются после удаления истории.',
          'Exports exclude API keys. Existing backups survive history deletion.',
        )}
      </p>
      {chat && (
        <button
          className="outline"
          onClick={async () => {
            const r = await api.data.export({ format: 'markdown', ids: [chat.id] })
            if (check(r) && r.value) mark(done)
          }}
        >
          {t('Текущий чат в Markdown', 'Current chat as Markdown')}
        </button>
      )}
      <button
        className="outline"
        disabled={!state.chats.length}
        onClick={async () => {
          const r = await api.data.export({ format: 'json', ids: state.chats.map((x) => x.id) })
          if (check(r) && r.value) mark(done)
        }}
      >
        {t('Все чаты в JSON', 'All chats as JSON')}
      </button>
      <button
        className="outline"
        onClick={async () => {
          const r = await api.data.preview()
          if (check(r)) {
            set(r.value)
            select([])
          }
        }}
      >
        {t('Импорт из JSON', 'Import JSON')}
      </button>
      {preview.map((x) => (
        <label className="check" key={x.id}>
          <input
            type="checkbox"
            checked={ids.includes(x.id)}
            onChange={(e) => select(e.target.checked ? [...ids, x.id] : ids.filter((id) => id !== x.id))}
          />
          {x.title} · {x.count}
        </label>
      ))}
      {!!preview.length && (
        <button
          className="primary"
          disabled={!ids.length}
          onClick={async () => {
            if (check(await api.data.import(ids))) {
              set([])
              mark(done)
              await refresh()
            }
          }}
        >
          {t('Импортировать выбранные', 'Import selected')}
        </button>
      )}
      {(
        [
          ['backup', t('Резервная копия', 'Back up')],
          ['restore', t('Восстановить копию', 'Restore backup')],
          ['clear', t('Очистить историю', 'Clear history')],
          ['reset', t('Сбросить все данные', 'Reset all data')],
        ] as const
      ).map(([kind, label]) => (
        <button
          key={kind}
          className={kind === 'clear' || kind === 'reset' ? 'danger' : 'outline'}
          onClick={async () => {
            mark('')
            const result = await api.data[kind]()
            if (check(result) && result.value) {
              if (kind === 'clear' || kind === 'reset' || kind === 'restore') location.reload()
              else mark(done)
            }
          }}
        >
          {label}
        </button>
      ))}
      <small role="status">{success}</small>
    </>
  )
}
