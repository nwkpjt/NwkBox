import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Check, Copy, TriangleAlert, X } from 'lucide-react'
import type { Problem } from '../shared/types'

export const Locale = createContext<'ru' | 'en'>('ru')
export type Translate = (ru: string, en: string) => string
export function useT(): Translate {
  const lang = useContext(Locale)
  return (ru, en) => (lang === 'ru' ? ru : en)
}

export function Blueprint() {
  return (
    <svg aria-hidden viewBox="0 0 320 360" className="blueprint" fill="none">
      <defs>
        <pattern id="grid" width="40" height="20" patternUnits="userSpaceOnUse">
          <path d="M0 0 40 20M0 20 40 0" stroke="#ff994f" strokeWidth=".5" opacity=".22" />
        </pattern>
      </defs>
      <rect width="320" height="360" fill="url(#grid)" />
      <path d="M40 40V320M160 0V360M280 40V320" stroke="#ea8041" strokeDasharray="3 6" />
      {[2, 1, 0].map((i) => (
        <g transform={'translate(0 ' + i * 60 + ')'} key={i} stroke="#ff994f" strokeLinejoin="round">
          <path d="M40 100 160 40 280 100 280 124 160 184 40 124Z" fill="#1e1e21" />
          <path d="M160 160 280 100 280 124 160 184Z" fill="#733717" />
          <path d="M40 100 160 40 280 100 160 160Z" fill={['#ff994f', '#be5c22', '#854523'][i]} />
          <path d="M55 119 88 135" strokeWidth="2" />
          <circle cx="105" cy="143" r="2" fill="#ff994f" />
        </g>
      ))}
      <use
        href="#nwk-symbol"
        width="76"
        height="76"
        transform="translate(160 62) matrix(1 .5 -1 .5 0 0)"
        color="#1e1e21"
      />
    </svg>
  )
}

export function Icon({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className="icon" aria-label={label} title={label} {...props}>
      {children}
    </button>
  )
}

export function CopyText({ value }: { value: string }) {
  const t = useT()
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (status === 'idle') return
    const timer = setTimeout(() => setStatus('idle'), 2500)
    return () => clearTimeout(timer)
  }, [status])
  const label = {
    idle: t('Копировать', 'Copy'),
    copied: t('Скопировано', 'Copied'),
    failed: t('Не удалось скопировать', 'Copy failed'),
  }[status]
  return (
    <>
      <Icon
        disabled={!value}
        label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setStatus('copied')
          } catch {
            setStatus('failed')
          }
        }}
      >
        {status === 'copied' ? <Check /> : status === 'failed' ? <TriangleAlert /> : <Copy />}
      </Icon>
      <span className="sr-only" role="status">
        {status !== 'idle' && label}
      </span>
    </>
  )
}

export function Dialog({
  title,
  close,
  children,
  style = '',
}: {
  title: string
  close: () => void
  children: ReactNode
  style?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const t = useT()
  // Close while the dialog is attached so the browser restores focus to the opener.
  useLayoutEffect(() => {
    const target = ref.current!
    target.showModal()
    target
      .querySelector<HTMLElement>('[data-initial-focus], .flow:has(> .choices) input[type="search"]')
      ?.focus()
    return () => target.close()
  }, [])
  return (
    <dialog
      className={style}
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <Icon label={t('Закрыть', 'Close')} onClick={close}>
          <X />
        </Icon>
      </header>
      {children}
    </dialog>
  )
}

export function Feedback({ error }: { error?: Problem }) {
  const t = useT()
  if (!error) return null
  const descriptions: Record<string, string> = {
    storage: t(
      'Ошибка записи. Проверьте место на диске и доступ к профилю.',
      'Storage error. Check disk space and profile permissions.',
    ),
    locked: t(
      'Проверьте пароль хранилища или замените ключ.',
      'Check the vault password or replace the key.',
    ),
    busy: t('Дождитесь завершения текущей операции.', 'Wait for the current operation to finish.'),
    attachment_limit: t(
      'Файл превышает лимит размера, текста или разрешения.',
      'File exceeds the size, text or resolution limit.',
    ),
    attachment_empty: t(
      'Нет извлекаемого текста. Распознавание сканов недоступно.',
      'No extractable text. Scans require OCR.',
    ),
    attachment_format: t('Этот формат не поддерживается.', 'Unsupported file format.'),
    attachment_invalid: t(
      'Не удалось прочитать файл. Проверьте формат и содержимое.',
      'Could not read the file. Check its format and contents.',
    ),
    vision_unsupported: t(
      'Выберите модель с поддержкой изображений или исключите их.',
      'Choose a model with vision or exclude the images.',
    ),
    auth: t('Проверьте ключ API.', 'Check your API key.'),
    forbidden: t('Проверьте права доступа к модели.', 'Check your model permissions.'),
    not_found: t(
      'Проверьте адрес, путь /v1 и ID модели. Можно добавить ID вручную.',
      'Check the URL, /v1 path and model ID. You can enter a model ID manually.',
    ),
    rate_limit: t('Достигнут лимит запросов. Повторите позже.', 'Rate limit reached. Try again later.'),
    quota: t('Проверьте квоту у провайдера.', 'Check your provider quota.'),
    context_length: t(
      'Уменьшите вложения или исключите часть сообщений.',
      'Reduce attachments or exclude some messages.',
    ),
    bad_request: t('Проверьте параметры запроса.', 'Check request parameters.'),
    server: t('Ошибка провайдера. Повторите позже.', 'Provider error. Try again later.'),
    search_config: t(
      'Проверьте адрес SearXNG и длину запроса (1–2000 знаков).',
      'Check the SearXNG address and query length (1–2000 characters).',
    ),
    search_empty: t(
      'Поиск не нашёл источников. Уточните запрос.',
      'No sources found. Try a more specific query.',
    ),
    search_failed: t(
      'Поиск недоступен. Проверьте адрес и поддержку JSON в SearXNG.',
      'Search unavailable. Check the SearXNG address and JSON support.',
    ),
    search_timeout: t('Поиск не ответил за 15 секунд.', 'Search timed out after 15 seconds.'),
    network: t('Проверьте адрес и соединение.', 'Check the URL and your connection.'),
    tls: t('Проверьте сертификат сервера.', 'Check the server certificate.'),
    timeout: t('Истекло время ожидания. Увеличьте таймаут.', 'Request timed out. Increase the timeout.'),
    aborted: t('Запрос отменён.', 'Request cancelled.'),
    protocol: t('Проверьте совместимость API.', 'Check API compatibility.'),
  }
  return (
    <div className="error" role="alert">
      {descriptions[error.kind] || t('Проверьте данные.', 'Check your input.')}
      {error.detail && (
        <details>
          <summary>{t('Подробнее', 'Details')}</summary>
          {error.detail}
        </details>
      )}
    </div>
  )
}
