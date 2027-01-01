import { useState, type RefObject } from 'react'
import { ArrowUpRight, Globe, X } from 'lucide-react'
import type { SourceLink } from '../shared/types'
import { builtInSearch, defaultSearch, validSearchEndpoint } from '../shared/search'
import { Dialog, useT, type Translate } from './ui'
import { api, useWorkspace } from './workspace'
import './web.css'

function searchName(endpoint: string, t: Translate) {
  if (endpoint === defaultSearch) return t('Mwmbl и Википедия', 'Mwmbl and Wikipedia')
  if (endpoint === 'mwmbl') return 'Mwmbl'
  return new URL(endpoint).host
}

export function WebButton({
  endpoint,
  disabled,
  toggle,
}: {
  endpoint?: string
  disabled: boolean
  toggle: () => void
}) {
  const t = useT()
  const label = endpoint
    ? t('Отключить поиск', 'Disable web search') + ' · ' + searchName(endpoint, t)
    : t('Поиск в интернете', 'Search the web')
  return (
    <button
      className="web-toggle"
      data-testid="web-toggle"
      type="button"
      aria-pressed={!!endpoint}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={toggle}
    >
      <Globe />
      <span className="web-caption" aria-hidden>
        {t('Поиск', 'Search')}
        <X size={14} />
      </span>
    </button>
  )
}

export function WebDialog({
  close,
  enable,
  retry,
  query,
}: {
  close: () => void
  enable: (endpoint: string) => void
  retry: boolean
  query?: string
}) {
  const t = useT()
  const { state, settings } = useWorkspace()
  const saved = state.settings.searchEndpoint ?? defaultSearch
  const [engine, setEngine] = useState(builtInSearch(saved) ? saved : 'searxng')
  const [url, edit] = useState(builtInSearch(saved) ? '' : saved)
  const [saving, save] = useState(false)
  const custom = engine === 'searxng'
  const endpoint = custom ? url.trim() : engine
  const valid = validSearchEndpoint(endpoint) && !(custom && builtInSearch(endpoint))
  return (
    <Dialog
      title={t('Поиск в интернете', 'Web search')}
      close={() => {
        if (!saving) close()
      }}
    >
      <form
        className="flow"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!valid || saving) return
          save(true)
          const stored =
            endpoint === state.settings.searchEndpoint || (await settings({ searchEndpoint: endpoint }))
          save(false)
          if (stored) enable(endpoint)
        }}
      >
        <label>
          {t('Где искать', 'Search with')}
          <select
            data-initial-focus
            data-testid="web-engine"
            value={engine}
            disabled={saving}
            onChange={(e) => setEngine(e.target.value)}
          >
            <option value={defaultSearch}>{searchName(defaultSearch, t)}</option>
            <option value="mwmbl">{t('Только Mwmbl', 'Mwmbl only')}</option>
            <option value="searxng">{t('Свой сервер SearXNG', 'Custom SearXNG server')}</option>
          </select>
        </label>
        {custom && (
          <>
            <label>
              {t('Адрес сервера SearXNG', 'SearXNG server address')}
              <input
                data-testid="web-endpoint"
                type="url"
                value={url}
                disabled={saving}
                placeholder="https://search.example.org"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => edit(e.target.value)}
                aria-invalid={!!endpoint && !valid}
              />
            </label>
            <small>
              {t(
                'Нужен сервер SearXNG с поддержкой JSON. Используйте HTTPS или локальный сервер.',
                'Use a JSON-enabled SearXNG instance over HTTPS or on localhost.',
              )}
            </small>
            {endpoint && !valid && (
              <div role="alert" className="error">
                {t(
                  'Укажите базовый адрес без ключа, параметров и пароля.',
                  'Enter a base URL without keys, parameters or passwords.',
                )}
              </div>
            )}
          </>
        )}
        {retry && (
          <div className="web-query" data-testid="web-query">
            {query}
          </div>
        )}
        <div className="web-privacy">
          <Globe />
          <div>
            <strong>{valid ? searchName(endpoint, t) : 'SearXNG'}</strong>{' '}
            {t(endpoint === defaultSearch ? 'получат' : 'получит', 'will receive')}{' '}
            {retry
              ? t(
                  'текст исходного сообщения. Повторный ответ модели может быть платным.',
                  'the original message text. The model may charge for a new answer.',
                )
              : t(
                  'только текст следующего сообщения, до 2 000 знаков.',
                  'only the next message text, up to 2,000 characters.',
                )}
            <small>
              {t(
                'Файлы и история в поиск не попадут. Модель получит найденные фрагменты и ссылки.',
                'Files and chat history stay out of search. The model receives snippets and links.',
              )}
            </small>
          </div>
        </div>
        <button data-testid="web-enable" disabled={!valid || saving} className="primary">
          {retry
            ? t('Повторить с поиском', 'Retry with search')
            : t('Включить на одно сообщение', 'Enable for one message')}
        </button>
      </form>
    </Dialog>
  )
}

export function Sources({
  links,
  panel,
}: {
  links: SourceLink[]
  panel: RefObject<HTMLDetailsElement | null>
}) {
  const t = useT()
  const { check } = useWorkspace()
  return (
    <details
      className="web-links"
      data-testid="web-sources"
      ref={panel}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !e.currentTarget.open) return
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.open = false
        e.currentTarget.querySelector('summary')?.focus()
      }}
    >
      <summary>
        <Globe size={15} />
        {t('Источники', 'Sources')} <span className="source-count">{links.length}</span>
      </summary>
      <div className="source-list">
        {links.map(({ url, title }, i) => (
          <button key={i} type="button" title={url} onClick={async () => check(await api.app.open(url))}>
            <b>{i + 1}</b>
            <span>
              {title}
              <small>{new URL(url).host}</small>
            </span>
            <ArrowUpRight />
          </button>
        ))}
      </div>
    </details>
  )
}
