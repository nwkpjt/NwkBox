import { Wordmark } from './Brand'
import { blankModel } from './Models'
import { ProviderModels } from './ProviderModels'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Pencil, PlugZap, RefreshCw, Trash2 } from 'lucide-react'
import type { Provider, SecretMode, Problem } from '../shared/types'
import type { SecretInput } from '../shared/ipc-contract'
import { EditContext, useEditScope, useEditorState } from './edits'
import { StackArt } from './StackArt'
import { Feedback, useT } from './ui'
import { api, useWorkspace } from './workspace'

export function Appearance() {
  const t = useT()
  const { settings, state } = useWorkspace()
  return (
    <>
      <label>
        {t('Язык', 'Language')}
        <select
          data-testid="lang"
          value={state.settings.lang}
          onChange={(e) => settings({ lang: e.target.value === 'en' ? 'en' : 'ru' })}
        >
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </label>
      <label>
        {t('Оформление', 'Appearance')}
        <select
          data-testid="theme"
          value={state.settings.theme}
          onChange={(e) => settings({ theme: e.target.value as typeof state.settings.theme })}
        >
          <option value="system">{t('Как в системе', 'System')}</option>
          <option value="light">{t('Светлое', 'Light')}</option>
          <option value="dark">{t('Графит', 'Graphite')}</option>
        </select>
      </label>
    </>
  )
}

export function Welcome() {
  const t = useT()
  const { settings } = useWorkspace()
  const scope = useEditScope()
  const [step, setStep] = useState(false)
  return (
    <main className="welcome">
      <section className="wizard">
        <aside className="cover">
          <Wordmark />
          <StackArt />
          <small>NWK Project</small>
        </aside>
        <div className="flow">
          <h1>
            {step ? t('Подключение', 'Connection') : t('Добро пожаловать в NwkBox', 'Welcome to NwkBox')}
          </h1>
          {step ? (
            <EditContext.Provider value={scope}>
              <Providers onboarding />
            </EditContext.Provider>
          ) : (
            <>
              <p>
                {t(
                  'Подключайте модели разных провайдеров и храните переписку на этом устройстве.',
                  'Chat with models from different providers and keep conversations on this device.',
                )}
              </p>
              <Appearance />
              <button data-testid="continue" className="primary" onClick={() => setStep(true)}>
                {t('Продолжить', 'Continue')}
                <ArrowRight />
              </button>
            </>
          )}
          <div className="row spread">
            {step && (
              <button disabled={scope.status === 'saving'} onClick={() => scope.leave(() => setStep(false))}>
                {t('Назад', 'Back')}
              </button>
            )}
            <button
              className="subtle"
              data-testid="skip"
              disabled={scope.status === 'saving'}
              onClick={() => scope.leave(() => settings({ onboarded: true }))}
            >
              {t('Пропустить настройку', 'Skip setup')}
            </button>
          </div>
        </div>
      </section>
    </main>
  )
}

function blankProvider(): Provider {
  return {
    id: crypto.randomUUID(),
    name: '',
    baseUrl: '',
    modelsPath: '/models',
    maxField: 'max_tokens',
    includeUsage: false,
    reasoningFields: ['reasoning_content', 'reasoning'],
    connectTimeout: 15,
    firstTimeout: 300,
    idleTimeout: 120,
    allowHttp: false,
  }
}

function suggestedName(baseUrl: string) {
  try {
    return new URL(baseUrl).host
  } catch {
    return ''
  }
}

export function Providers({ onboarding = false }: { onboarding?: boolean }) {
  const t = useT()
  const { state } = useWorkspace()
  const scope = useContext(EditContext)!
  const [id, select] = useState(state.providers[0]?.id ?? 'new')
  const [fresh, create] = useState(blankProvider)
  const [busy, setBusy] = useState(false)
  const current = state.providers.find((p) => p.id === id) ?? fresh
  return (
    <>
      <label>
        {t('Провайдер', 'Provider')}
        <select
          data-testid="provider"
          value={id}
          disabled={busy}
          onChange={(e) => {
            const value = e.target.value
            scope.leave(() => {
              if (value === 'new') create(blankProvider())
              select(value)
            })
          }}
        >
          {state.providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="new">{t('Добавить провайдера', 'Add provider')}</option>
        </select>
      </label>
      <ProviderEditor
        key={current.id}
        current={current}
        busy={busy}
        setBusy={setBusy}
        onboarding={onboarding}
        select={(next) => {
          if (next === 'new') create(blankProvider())
          select(next)
        }}
      />
    </>
  )
}

function ProviderEditor({
  current,
  busy,
  setBusy,
  onboarding,
  select,
}: {
  current: Provider
  busy: boolean
  setBusy: (value: boolean) => void
  onboarding: boolean
  select: (id: string) => void
}) {
  const t = useT()
  const { state, check, refresh, confirm, connection, connected, newChat } = useWorkspace()
  const [p, set] = useState(current)
  const [clean, setClean] = useState(current)
  const [key, setKey] = useState('')
  const [headers, setHeaders] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<SecretMode>(state.osAvailable ? 'os' : 'session')
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<Problem>()
  const [manual, setManual] = useState('')
  const [selected, setSelected] = useState('')
  const [saved, setSaved] = useState(false)
  const [compact, setCompact] = useState(false)
  const fields = useRef<HTMLFieldSetElement>(null)
  const [catalogRevision, refreshCatalog] = useState(0)
  const [empty, setEmpty] = useState(false)
  const providerName = p.name.trim() || suggestedName(p.baseUrl)
  const dirty =
    !!(key || headers || password || manual.trim()) ||
    (p !== clean && JSON.stringify(p) !== JSON.stringify(clean))
  const leave = useEditorState(dirty, busy)
  const existing = state.secrets[p.id] ?? 'none'
  const fetched = saved && !busy && !error && connected.has(p.id)
  const resultHeading = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!fetched) return
    resultHeading.current?.focus({ preventScroll: true })
    resultHeading.current?.scrollIntoView({ block: compact ? 'nearest' : 'start' })
  }, [fetched, compact])
  const models = state.models.filter((m) => m.providerId === p.id && !m.missing)
  const modelId = models.find((m) => m.id === selected)?.id ?? models[0]?.id
  const insecure =
    /^http:\/\//i.test(p.baseUrl.trim()) &&
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(p.baseUrl.trim())
  const change = (patch: Partial<Provider>) => {
    set({ ...p, ...patch })
    setSaved(false)
    setEmpty(false)
    setError(undefined)
  }
  async function submit(connect = false, manualId = '', confirmed = false) {
    const old = state.providers.find((x) => x.id === p.id)
    if (!confirmed && existing !== 'none' && old && old.baseUrl !== p.baseUrl.trim().replace(/\/+$/, '')) {
      confirm(
        t(
          'При смене адреса сохранённый ключ и заголовки будут удалены. Продолжить?',
          'Changing the URL removes the saved key and headers. Continue?',
        ),
        () => submit(connect, manualId, true),
      )
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      let secret: SecretInput | undefined
      if (key || headers) {
        let extra
        try {
          extra = JSON.parse(headers || '{}')
        } catch {
          setError({ kind: 'invalid', detail: t('Проверьте JSON заголовков', 'Check header JSON') })
          return
        }
        secret = {
          mode,
          credentials: { key, headers: extra },
          password: mode === 'vault' ? password : undefined,
        }
      }
      const provider = {
        ...p,
        name: providerName,
        baseUrl: p.baseUrl.trim(),
        reasoningFields: p.reasoningFields.filter(Boolean),
      }
      const result = await api.providers.save({ provider, secret })
      if (!result.ok) {
        setError(result.error)
        return
      }
      set(provider)
      setClean(provider)
      if (
        secret ||
        old?.baseUrl !== provider.baseUrl ||
        old?.maxField !== provider.maxField ||
        old?.reasoningFields.join(',') !== provider.reasoningFields.join(',')
      )
        refreshCatalog((value) => value + 1)
      setEmpty(false)
      setKey('')
      setHeaders('')
      setPassword('')
      setSaved(false)
      connection(p.id, false)
      if (connect) {
        setConnecting(true)
        const test = await api.providers.connect(p.id)
        setConnecting(false)
        connection(p.id, test.ok)
        if (!test.ok) setError(test.error)
        else {
          setEmpty(test.value.length === 0)
          setCompact(onboarding && test.value.length > 0)
        }
      }
      if (manualId) {
        const known = state.models.find((m) => m.providerId === p.id && m.apiId === manualId)
        const m = known ? { ...known, missing: false } : blankModel(p.id, manualId)
        const added = await api.models.save(m)
        if (added.ok) {
          setSelected(m.id)
          setManual('')
        } else setError(added.error)
      }
      await refresh()
      if (!old) select(p.id)
      setSaved(true)
    } finally {
      setConnecting(false)
      setBusy(false)
    }
  }
  const showCatalog = compact && !error && !!models.length
  const secretLabel = {
    none: t('Без ключа', 'No key'),
    locked: t('Хранилище закрыто', 'Vault locked'),
    session: t('Только до выхода', 'Session only'),
    os: t('Ключ сохранён в системе', 'Stored by the OS'),
    vault: t('Ключ сохранён в хранилище', 'Saved to vault'),
  }
  return (
    <>
      <fieldset ref={fields} className="provider-fields" disabled={busy} hidden={showCatalog}>
        <label>
          {t('Название', 'Name')}
          <input
            data-testid="provider-name"
            placeholder={suggestedName(p.baseUrl) || t('Необязательно', 'Optional')}
            value={p.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        <label>
          {t('Базовый адрес API', 'API base URL')}
          <input
            data-testid="base-url"
            value={p.baseUrl}
            placeholder="http://localhost:8080/v1"
            onChange={(e) => change({ baseUrl: e.target.value, allowHttp: false })}
          />
        </label>
        {p.baseUrl.startsWith('https://api.nwkai.store') && (
          <small>
            {t(
              'Проверьте адрес и настройки NWKAI.STORE перед подключением.',
              'Verify the NWKAI.STORE address and settings before connecting.',
            )}
          </small>
        )}
        {insecure && (
          <label className="check warn">
            <input
              type="checkbox"
              checked={p.allowHttp}
              onChange={(e) => change({ allowHttp: e.target.checked })}
            />
            {t(
              'Разрешить отправку ключа и сообщений по незашифрованному HTTP',
              'Allow sending keys and messages over unencrypted HTTP',
            )}
          </label>
        )}
        <label>
          {t('Ключ API', 'API key')} · {secretLabel[existing]}
          <input
            type="password"
            autoComplete="off"
            data-testid="api-key"
            value={key}
            onChange={(e) => {
              setSaved(false)
              setKey(e.target.value)
            }}
            placeholder={existing === 'none' ? t('Необязательно', 'Optional') : '••••••••'}
          />
        </label>
        <details>
          <summary>{t('Заголовки и совместимость', 'Headers and compatibility')}</summary>
          <div className="stack">
            <label>
              {t('Дополнительные заголовки (JSON)', 'Additional headers (JSON)')}
              <input
                type="password"
                autoComplete="off"
                value={headers}
                onChange={(e) => {
                  setSaved(false)
                  setHeaders(e.target.value)
                }}
              />
            </label>
            <label>
              {t('Путь списка моделей', 'Models path')}
              <input value={p.modelsPath} onChange={(e) => change({ modelsPath: e.target.value })} />
            </label>
            <label>
              {t('Поле лимита ответа', 'Output limit field')}
              <select
                value={p.maxField}
                onChange={(e) => change({ maxField: e.target.value as Provider['maxField'] })}
              >
                <option>max_tokens</option>
                <option>max_completion_tokens</option>
              </select>
            </label>
            <label>
              {t('Поля рассуждений через запятую', 'Reasoning fields, comma separated')}
              <input
                value={p.reasoningFields.join(',')}
                onChange={(e) => change({ reasoningFields: e.target.value.split(',').map((s) => s.trim()) })}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={p.includeUsage}
                onChange={(e) => change({ includeUsage: e.target.checked })}
              />
              stream_options.include_usage
            </label>
            {(['connectTimeout', 'firstTimeout', 'idleTimeout'] as const).map((field, i) => (
              <label key={field}>
                {
                  [
                    t('Подключение, с', 'Connection, s'),
                    t('Первое событие, с', 'First event, s'),
                    t('Пауза, с', 'Idle, s'),
                  ][i]
                }
                <input
                  type="number"
                  min={1}
                  value={p[field]}
                  onChange={(e) => change({ [field]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
        </details>
        {(key || headers) && (
          <>
            {existing !== 'none' && (
              <small>
                {t(
                  'Новый ключ и заголовки заменят обе сохранённые настройки.',
                  'New credentials replace both the previous key and headers.',
                )}
              </small>
            )}
            <label>
              {t('Хранение ключа', 'Key storage')}
              <select value={mode} onChange={(e) => setMode(e.target.value as SecretMode)}>
                <option value="session">{t('До выхода', 'Session')}</option>
                {state.osAvailable && <option value="os">{t('Средствами ОС', 'Operating system')}</option>}
                <option value="vault">{t('С паролем', 'Password vault')}</option>
              </select>
            </label>
            {mode === 'vault' && (
              <small>
                {t(
                  'При утрате пароля ключи восстановить нельзя.',
                  'Keys cannot be recovered if you lose the password.',
                )}
              </small>
            )}
          </>
        )}
        {((mode === 'vault' && (key || headers)) || existing === 'locked') && (
          <label>
            {t('Пароль хранилища', 'Vault password')}
            <input
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {existing === 'locked' && (
          <button
            className="outline"
            onClick={async () => {
              if (check(await api.secrets.unlock({ id: p.id, password }))) {
                setPassword('')
                await refresh()
              }
            }}
          >
            {t('Разблокировать', 'Unlock')}
          </button>
        )}
      </fieldset>
      <div className={showCatalog ? 'row wrap connection-summary' : 'row wrap'}>
        {showCatalog && fetched && (
          <div ref={resultHeading} className="row success" role="status" tabIndex={-1}>
            <Check />
            {t('Подключено', 'Connected')}
          </div>
        )}
        {showCatalog && (
          <button
            data-testid="edit-connection"
            disabled={busy}
            onClick={() => {
              setCompact(false)
              requestAnimationFrame(() => fields.current?.querySelector('input')?.focus())
            }}
          >
            <Pencil />
            {t('Изменить', 'Edit connection')}
          </button>
        )}
        <button
          data-testid="connect"
          className={showCatalog ? '' : 'primary'}
          disabled={busy || !providerName || !p.baseUrl.trim() || (insecure && !p.allowHttp)}
          onClick={() => submit(true)}
        >
          {showCatalog ? <RefreshCw /> : <PlugZap />}
          {connecting
            ? t('Получение моделей…', 'Fetching models…')
            : showCatalog
              ? t('Обновить', 'Refresh')
              : t('Получить модели', 'Fetch models')}
        </button>
        {connecting && (
          <button className="outline" data-testid="cancel-connect" onClick={() => api.providers.cancel(p.id)}>
            {t('Отменить', 'Cancel')}
          </button>
        )}
        {!onboarding && !connecting && (
          <button className="outline" disabled={busy} onClick={() => submit()}>
            {t('Сохранить', 'Save')}
          </button>
        )}
      </div>
      <Feedback error={error} />
      {!showCatalog && saved && !busy && !error && (
        <div ref={resultHeading} className="row success" role="status" tabIndex={-1}>
          <Check />
          {empty
            ? models.length
              ? t('Список пуст. Показаны сохранённые модели.', 'Empty list. Showing saved models.')
              : t('Список пуст. Добавьте модель по ID.', 'Empty list. Add a model by ID.')
            : connected.has(p.id)
              ? t('Подключено. Моделей', 'Connected. Models') + ' · ' + models.length
              : t('Сохранено', 'Saved')}
        </div>
      )}
      <details open={!!error || empty || undefined}>
        <summary>{t('Ввести ID модели вручную', 'Enter a model ID manually')}</summary>
        <div className="row">
          <input
            disabled={busy}
            value={manual}
            aria-label={t('ID модели', 'Model ID')}
            onChange={(e) => setManual(e.target.value)}
          />
          <button
            className="outline"
            disabled={busy || !manual.trim()}
            onClick={() => submit(false, manual.trim())}
          >
            {t('Добавить', 'Add')}
          </button>
        </div>
      </details>
      {models.length > 0 && (
        <ProviderModels
          key={catalogRevision}
          models={models}
          provider={current}
          locked={busy || dirty}
          choice={onboarding ? { id: modelId, select: setSelected } : undefined}
        />
      )}
      {onboarding && models.length > 0 && (
        <div className="first-chat row">
          <select
            aria-label={t('Модель для чата', 'Chat model')}
            data-testid="select-model"
            value={modelId}
            onChange={(e) => setSelected(e.target.value)}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name || m.apiId}
              </option>
            ))}
          </select>
          <button
            className="primary"
            disabled={busy}
            data-testid="finish"
            onClick={() => leave(() => newChat(modelId))}
          >
            {t('Открыть чат', 'Open chat')}
            <ArrowRight />
          </button>
        </div>
      )}
      {!busy && !onboarding && state.providers.some((x) => x.id === p.id) && (
        <div className="row wrap">
          {existing !== 'none' && (
            <button
              className="danger"
              onClick={() =>
                confirm(t('Удалить ключ и заголовки?', 'Remove credentials?'), async () => {
                  if (check(await api.secrets.remove(p.id))) {
                    refreshCatalog((value) => value + 1)
                    connection(p.id, false)
                    setSaved(false)
                    setPassword('')
                    await refresh()
                  }
                })
              }
            >
              {t('Удалить ключ', 'Remove key')}
            </button>
          )}
          <button
            className="danger"
            onClick={() =>
              confirm(t('Удалить провайдера и его модели?', 'Remove provider and its models?'), async () => {
                if (check(await api.providers.remove(p.id))) {
                  select(state.providers.find((x) => x.id !== p.id)?.id ?? 'new')
                  await refresh()
                }
              })
            }
          >
            <Trash2 />
            {t('Удалить провайдера', 'Remove provider')}
          </button>
        </div>
      )}
    </>
  )
}
