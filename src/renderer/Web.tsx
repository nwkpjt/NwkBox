import { useState } from 'react'
import { ArrowUpRight, Globe, X } from 'lucide-react'
import type { SourceLink } from '../shared/types'
import { validSearchEndpoint } from '../shared/search'
import { Dialog, useT } from './ui'
import { api, useWorkspace } from './workspace'
import './web.css'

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
    ? t('Отключить поиск', 'Disable web search') + ' · ' + new URL(endpoint).host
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
      {endpoint && (
        <>
          {t('Поиск', 'Search')}
          <X size={14} />
        </>
      )}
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
  const [url, edit] = useState(state.settings.searchEndpoint ?? '')
  const [saving, save] = useState(false)
  const endpoint = url.trim()
  const valid = validSearchEndpoint(endpoint)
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
          {t('Адрес сервера SearXNG', 'SearXNG server address')}
          <input
            data-initial-focus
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
        {retry && (
          <div className="web-query" data-testid="web-query">
            {query}
          </div>
        )}
        <div className="web-privacy">
          <Globe />
          <div>
            {retry
              ? t(
                  'Сервер получит текст исходного сообщения. Повторный ответ модели может быть платным.',
                  'The server will receive the original message text. The model may charge for a new answer.',
                )
              : t(
                  'Сервер получит текст только следующего сообщения, до 2 000 знаков. Файлы и история останутся вне поиска.',
                  'The server will receive only the next message text, up to 2,000 characters. Files and history stay out of the search.',
                )}
            <small>
              {t(
                'Модель получит найденные фрагменты и ссылки.',
                'The model receives search snippets and links.',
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

export function Sources({ links }: { links: SourceLink[] }) {
  const t = useT()
  const { check } = useWorkspace()
  return (
    <details className="web-links" data-testid="web-sources">
      <summary>
        <Globe size={15} />
        {t('Источники', 'Sources')} · {links.length}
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
