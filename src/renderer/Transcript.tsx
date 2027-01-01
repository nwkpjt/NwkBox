import { Sources } from './Web'
import { Globe } from 'lucide-react'
import { Brand } from './Brand'
import { Children, isValidElement, memo, useDeferredValue, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { ChevronLeft, ChevronRight, Eye, EyeOff, Image, Paperclip, Pencil, RotateCw } from 'lucide-react'
import type { Message, Attachment, Problem, SourceLink } from '../shared/types'
import { CopyText, Dialog, Feedback, Icon, useT } from './ui'
import { api, useWorkspace } from './workspace'

async function loadHighlighter() {
  const [web, js] = await Promise.all([import('shiki/bundle/web'), import('shiki/engine/javascript')])
  return web.createHighlighter({
    themes: ['github-dark'],
    langs: [],
    engine: js.createJavaScriptRegexEngine(),
  })
}
let highlighter: ReturnType<typeof loadHighlighter> | undefined

function Highlight({ children }: { children?: ReactNode }) {
  const child = isValidElement<{ className?: string; children?: string }>(children)
    ? children.props
    : undefined
  const text = String(child?.children ?? '')
  const language = child?.className?.replace(/^language-/, '')
  const [tokens, setTokens] = useState<{ content: string; color?: string }[][]>()
  useEffect(() => {
    if (!language || text.length > 50000) return
    let active = true
    highlighter ??= loadHighlighter()
    highlighter
      .then(async (shiki) => {
        const lang = language as Parameters<typeof shiki.loadLanguage>[0]
        await shiki.loadLanguage(lang)
        const result = shiki.codeToTokens(text, {
          lang: language as Parameters<typeof shiki.codeToTokens>[1]['lang'],
          theme: 'github-dark',
        })
        if (active) setTokens(result.tokens)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [language, text])
  return (
    <div className="snippet">
      <div className="row spread">
        {language || 'text'}
        <CopyText value={text} />
      </div>
      <pre>
        <code>
          {tokens
            ? tokens.map((line, i) => (
                <div key={i}>
                  {line.map((token, j) => (
                    <span style={{ color: token.color }} key={j}>
                      {token.content}
                    </span>
                  ))}
                  {'\n'}
                </div>
              ))
            : text}
        </code>
      </pre>
    </div>
  )
}
// Never activate partial URLs, load images, or run syntax highlighting on a
// growing answer. Keep the amount of Markdown parsed per update bounded.
const LiveMarkdown = memo(function LiveMarkdown({ text }: { text: string }) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={[gfm]}
      components={{
        a: ({ children }) => <span>{children}</span>,
        img: ({ alt }) => <span>{alt}</span>,
        table: ({ children }) => (
          <div className="scroll">
            <table>{children}</table>
          </div>
        ),
        pre: ({ children }) => (
          <div className="snippet">
            <pre>{children}</pre>
          </div>
        ),
      }}
    >
      {text}
    </Markdown>
  )
})

function LiveReply({ text }: { text: string }) {
  const value = useDeferredValue(text)
  const limit = 6000
  if (value.length <= limit) return <LiveMarkdown text={value} />
  const boundary = Math.max(0, value.lastIndexOf('\n\n', limit))
  return (
    <>
      {boundary > 0 && <LiveMarkdown text={value.slice(0, boundary)} />}
      <div className="plain">{value.slice(boundary ? boundary + 2 : 0)}</div>
    </>
  )
}

type CitationProps = {
  links?: SourceLink[]
  panel: RefObject<HTMLDetailsElement | null>
}
const RichText = memo(function RichText({ text, links, panel }: { text: string } & CitationProps) {
  const t = useT()
  // Match text nodes only. Leave Markdown links, math, inline code and fenced code intact.
  function citations(children: ReactNode) {
    if (!links?.length) return children
    return Children.map(children, (child) => {
      if (typeof child !== 'string' || !child.includes('[')) return child
      const result: ReactNode[] = []
      let cursor = 0
      for (const match of child.matchAll(/(?<![\p{L}\p{N}_])\[([1-5])\]/gu)) {
        const number = Number(match[1])
        const link = links?.[number - 1]
        if (!link) continue
        const label =
          t('Источник', 'Source') + ' ' + number + ' · ' + link.title + ' · ' + new URL(link.url).host
        result.push(
          child.slice(cursor, match.index),
          <button
            key={match.index}
            type="button"
            className="citation"
            aria-label={label}
            title={label}
            onClick={() => {
              const el = panel.current
              if (!el) return
              el.open = true
              el.querySelectorAll('button')[number - 1]?.focus()
            }}
          >
            {number}
          </button>,
        )
        cursor = match.index + match[0].length
      }
      result.push(child.slice(cursor))
      return result
    })
  }
  return (
    <Markdown
      skipHtml
      remarkPlugins={[gfm, math]}
      rehypePlugins={[[katex, { trust: false, maxSize: 40, maxExpand: 500 }]]}
      components={{
        p: ({ children }) => <p>{citations(children)}</p>,
        li: ({ children, className }) => <li className={className}>{citations(children)}</li>,
        td: ({ children, style }) => <td style={style}>{citations(children)}</td>,
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ href, children }) =>
          href && /^https?:\/\//i.test(href) ? (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault()
                api.app.open(href)
              }}
            >
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        pre: Highlight,
        table: ({ children }) => (
          <div className="scroll">
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {text}
    </Markdown>
  )
})

type FileProps = {
  file: Attachment
  source?: { chatId: string; messageId: string }
  change?: (text: string) => void
}
function FileContent({ file, source, change }: FileProps) {
  const t = useT()
  const [loaded, setLoaded] = useState<Attachment>()
  const [error, fail] = useState<Problem>()
  const [attempt, retry] = useState(0)
  const chatId = source?.chatId
  const messageId = source?.messageId
  useEffect(() => {
    if (!chatId || !messageId) return
    let live = true
    api.messages.files({ chatId, messageId, fileId: file.id }).then((result) => {
      if (!live) return
      if (!result.ok) fail(result.error)
      else if (!result.value[0]) fail({ kind: 'attachment_invalid', detail: '' })
      else setLoaded(result.value[0])
    })
    return () => {
      live = false
    }
  }, [chatId, messageId, file.id, attempt])
  const current = source ? loaded : file
  if (error)
    return (
      <>
        <Feedback error={error} />
        <button
          className="outline"
          onClick={() => {
            fail(undefined)
            retry(attempt + 1)
          }}
        >
          {t('Повторить', 'Retry')}
        </button>
      </>
    )
  if (!current) return <p role="status">{t('Читаем вложение…', 'Loading attachment…')}</p>
  if (current.dataUrl) return <img className="preview-image" src={current.dataUrl} alt={file.name} />
  return (
    <>
      <small>
        {source
          ? t('Сохранённый текст документа', 'Saved document text')
          : t('Провайдер получит только этот текст.', 'Only this text is sent to the provider.')}
      </small>
      <textarea
        aria-label={file.name}
        rows={12}
        readOnly={!change}
        maxLength={200000}
        value={current.text ?? ''}
        onChange={(e) => change?.(e.target.value)}
      />
    </>
  )
}
export function FileChip(props: FileProps) {
  const { file } = props
  const t = useT()
  const [view, show] = useState(false)
  const size =
    file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + ' MiB' : Math.ceil(file.size / 1024) + ' KiB'
  return (
    <>
      <button className="file" title={file.name} onClick={() => show(true)}>
        {file.dataUrl ? (
          <img alt="" src={file.dataUrl} />
        ) : file.mime.startsWith('image/') ? (
          <Image aria-hidden />
        ) : (
          <Paperclip aria-hidden />
        )}
        <span>{file.name}</span>
        <small>{size}</small>
      </button>
      {view && (
        <Dialog title={file.name} close={() => show(false)}>
          <div className="flow">
            <FileContent {...props} />
            <button className="primary" onClick={() => show(false)}>
              {t('Готово', 'Done')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}

const MessageTime = memo(function MessageTime({
  value,
  lang,
  relative,
}: {
  value: string
  lang: string
  relative: boolean
}) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    if (!relative) return
    tick(Date.now())
    const timer = setInterval(() => tick(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [relative])
  const date = new Date(value)
  const minutes = Math.trunc((date.getTime() - now) / 60000)
  const unit = Math.abs(minutes) >= 1440 ? 'day' : Math.abs(minutes) >= 60 ? 'hour' : 'minute'
  const divisor = { day: 1440, hour: 60, minute: 1 }[unit]
  const time =
    relative && !minutes
      ? lang === 'ru'
        ? 'сейчас'
        : 'now'
      : relative
        ? new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(Math.trunc(minutes / divisor), unit)
        : date.toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })
  return (
    <time dateTime={value} title={date.toLocaleString(lang)}>
      {time}
    </time>
  )
})

export function Bubble({
  m,
  siblings,
  highlighted,
  branch,
  edit,
  retry,
  searchAgain,
  reload,
  busy,
}: {
  m: Message
  highlighted: boolean
  siblings: Message[]
  branch: (m: Message) => void
  edit: () => void
  retry: () => void
  searchAgain: () => void
  reload: () => void
  busy: boolean
}) {
  const { state, check, model, refresh, confirm } = useWorkspace()
  const t = useT()
  const sourcePanel = useRef<HTMLDetailsElement>(null)
  const index = siblings.findIndex((x) => x.id === m.id)
  const user = m.role === 'user'
  // Messages store the provider name, not its ID. Don't mutate a different
  // provider when model IDs are shared or the name is ambiguous.
  const providers = m.error?.param ? state.providers.filter((p) => p.name === m.provider) : []
  const param = providers.length === 1 && providers[0].id === model?.providerId ? m.error?.param : undefined
  const usage = m.usage
  const status = {
    completed: '',
    streaming: t('Генерация…', 'Generating…'),
    interrupted: t('Ответ прерван', 'Interrupted'),
    failed: t('Ошибка', 'Failed'),
    cancelled: t('Остановлено', 'Stopped'),
  }
  const time = (
    <MessageTime value={m.createdAt} lang={state.settings.lang} relative={state.settings.relativeTime} />
  )
  const excluded = m.excluded && <small>{t('Вне контекста', 'Excluded')}</small>
  return (
    <article
      data-testid={m.role}
      data-highlight={highlighted || undefined}
      aria-label={user ? t('Вы', 'You') : m.model}
      className={'bubble ' + m.role + (m.excluded ? ' excluded' : '')}
    >
      {!user && (
        <div className="row author">
          <Brand size={18} />
          <b>{m.model}</b>
          {time}
          {excluded}
        </div>
      )}
      <div className="prose">
        {m.reasoning && (
          <details>
            <summary>{t('Рассуждения', 'Reasoning')}</summary>
            <div className="plain reasoning">{m.reasoning}</div>
          </details>
        )}
        {user ? (
          <div className="plain">{m.text}</div>
        ) : m.status === 'streaming' ? (
          <LiveReply text={m.text} />
        ) : (
          <RichText text={m.text} links={m.sources} panel={sourcePanel} />
        )}
        {!!m.attachments.length && (
          <div className="row wrap">
            {m.attachments.map((f) => (
              <FileChip key={f.id} file={f} source={{ chatId: m.chatId, messageId: m.id }} />
            ))}
          </div>
        )}
        {!user &&
          m.sources &&
          (m.sources.length ? (
            <Sources links={m.sources} panel={sourcePanel} />
          ) : m.status === 'streaming' ? (
            <span className="web-searching" data-testid="web-searching" role="status">
              <Globe size={16} />
              {t('Ищу в интернете…', 'Searching the web…')}
            </span>
          ) : null)}
        <Feedback error={m.error} />
        {!user && m.sources && !busy && m.status !== 'streaming' && m.status !== 'completed' && (
          <div className="row wrap">
            <button className="web-searching" data-testid="web-retry" onClick={searchAgain}>
              <Globe size={15} />
              {t('Повторить с поиском', 'Retry with search')}
            </button>
            {!m.sources.length && (
              <button
                data-testid="web-skip"
                onClick={() =>
                  confirm(
                    t(
                      'Отправить исходный вопрос модели без поиска? Возможно списание.',
                      'Send the original question without a web search? Charges may apply.',
                    ),
                    retry,
                  )
                }
              >
                {t('Без поиска', 'Without search')}
              </button>
            )}
          </div>
        )}
        {param && model && model.apiId === m.model && !model.disabled.includes(param) && (
          <button
            className="outline"
            onClick={async () => {
              if (check(await api.models.save({ ...model, disabled: [...model.disabled, param] })))
                await refresh()
            }}
          >
            {t('Отключить для модели', 'Disable for this model')} · {param}
          </button>
        )}
      </div>
      <div className="row tools wrap">
        {user && excluded}
        {siblings.length > 1 && (
          <>
            <Icon
              label={t('Предыдущая версия', 'Previous version')}
              disabled={!index || busy}
              onClick={() => branch(siblings[index - 1])}
            >
              <ChevronLeft />
            </Icon>
            {index + 1} / {siblings.length}
            <Icon
              label={t('Следующая версия', 'Next version')}
              disabled={index === siblings.length - 1 || busy}
              onClick={() => branch(siblings[index + 1])}
            >
              <ChevronRight />
            </Icon>
          </>
        )}
        <CopyText value={m.text} />
        {!user && m.sources && m.status === 'completed' && (
          <Icon label={t('Повторить с поиском', 'Retry with search')} disabled={busy} onClick={searchAgain}>
            <Globe />
          </Icon>
        )}
        {user ? (
          <Icon label={t('Редактировать', 'Edit')} disabled={busy} onClick={edit}>
            <Pencil />
          </Icon>
        ) : (
          <Icon
            label={m.sources ? t('Повторить без поиска', 'Retry without search') : t('Повторить', 'Retry')}
            disabled={busy}
            onClick={() =>
              confirm(
                m.sources
                  ? t(
                      'Повторить без поиска? Возможно повторное списание.',
                      'Retry without search? Additional charges may apply.',
                    )
                  : t(
                      'Повторить запрос? Возможно повторное списание.',
                      'Retry request? Additional charges may apply.',
                    ),
                retry,
              )
            }
          >
            <RotateCw />
          </Icon>
        )}
        <Icon
          label={
            m.excluded
              ? t('Включить в контекст', 'Include in context')
              : t('Исключить из контекста', 'Exclude from context')
          }
          disabled={busy}
          onClick={async () => {
            if (check(await api.messages.exclude({ chatId: m.chatId, id: m.id, excluded: !m.excluded })))
              reload()
          }}
        >
          {m.excluded ? <EyeOff /> : <Eye />}
        </Icon>
        <span role="status" className={'message-status ' + m.status}>
          {m.status === 'streaming' ? (
            <>
              <span className="sr-only">{status[m.status]}</span>
              <span className="stream-dots" aria-hidden title={status[m.status]}>
                <i />
                <i />
                <i />
              </span>
            </>
          ) : (
            status[m.status]
          )}
        </span>
        {user && time}
        {usage && (
          <small title={t('Токены API · ввод и ответ', 'API tokens · input and output')}>
            <span className="sr-only">{t('Токены API', 'API tokens')}</span> ↑ {usage.input ?? '—'} ↓{' '}
            {usage.output ?? '—'}{' '}
            {usage.reasoning !== undefined && ' · ' + t('Рассуждения', 'Reasoning') + ' ' + usage.reasoning}
          </small>
        )}
      </div>
    </article>
  )
}
