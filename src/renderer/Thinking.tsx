import { BrainCircuit, Check, ChevronDown } from 'lucide-react'
import { useRef } from 'react'
import { thinking } from '../shared/parameters'
import { effortNames } from './effortNames'
import { useT } from './ui'
import { useWorkspace } from './workspace'
import './thinking.css'

export function Thinking({ locked }: { locked: boolean }) {
  const { chat, model, saveChat, state } = useWorkspace()
  const t = useT()
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef({ prefix: '', time: 0 })
  if (!chat || !model) return null
  const override = chat.params.effort
  const preset = state.presets.find((p) => p.id === chat.presetId)?.params.effort
  const inherited = preset ?? model.params.effort
  const requested = override ?? inherited
  const { disabled, unavailable, mismatch, unknown, options, effort } = thinking(model, requested)
  const title = t('Мышление', 'Thinking')
  const names = effortNames(t)
  function name(value?: string) {
    return value ? (names.get(value) ?? value) : t('Авто', 'Auto')
  }
  const reason = disabled
    ? t('Параметр отключён в настройках модели', 'Disabled in model settings')
    : t('Модель не поддерживает выбор уровня мышления', 'This model does not support reasoning effort')
  const current = unavailable ? t('Недоступно', 'Unavailable') : name(effort)
  const source = preset ? t('Из пресета', 'From preset') : t('Из модели', 'From model')
  const inheritedMode = thinking(model, inherited).effort
  function choose(value: string) {
    menu.current?.hidePopover()
    trigger.current?.focus()
    if (chat) void saveChat({ params: { ...chat.params, effort: value || undefined } })
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        id="thinking"
        data-testid="thinking"
        aria-keyshortcuts="Control+Shift+M"
        className={'thinking ' + (effort ? 'on' : '')}
        popoverTarget="thinking-menu"
        aria-haspopup="menu"
        aria-label={title + ' · ' + current}
        disabled={locked || unavailable}
        title={
          unavailable
            ? reason
            : mismatch
              ? t('Уровень недоступен для этой модели', 'Level unavailable for this model')
              : title + ' · ' + current + ' · Ctrl + Shift + M'
        }
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            menu.current?.showPopover()
          }
        }}
      >
        <BrainCircuit aria-hidden />
        <span key={current}>
          {current}
          {mismatch && !unavailable ? ' *' : ''}
        </span>
        {!unavailable && <ChevronDown aria-hidden />}
      </button>
      <div
        ref={menu}
        id="thinking-menu"
        popover="auto"
        role="menu"
        aria-label={title}
        onBeforeToggle={(e) => {
          if (e.newState !== 'open') return
          search.current.prefix = ''
          const selected = e.currentTarget.querySelector<HTMLButtonElement>('[aria-checked=true]')
          const initial = selected ?? e.currentTarget.querySelector('button')
          // Let the popover focus the current item synchronously. A delayed
          // toggle handler can lose the first keystroke or undo navigation.
          e.currentTarget.querySelector('button[autofocus]')?.removeAttribute('autofocus')
          initial?.setAttribute('autofocus', '')
        }}
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            menu.current?.hidePopover()
            trigger.current?.focus()
            return
          }
          if (e.key === 'Escape') {
            trigger.current?.focus()
            return
          }
          if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
          const items = Array.from(e.currentTarget.querySelectorAll('button'))
          const i = items.indexOf(document.activeElement as HTMLButtonElement)
          if (e.key.length === 1 && e.key !== ' ') {
            // Search both the localized label and the exact API name, without selecting on focus.
            e.preventDefault()
            const previous = search.current
            const key = e.key.toLowerCase()
            const prefix =
              e.timeStamp - previous.time < 700 && previous.prefix !== key ? previous.prefix + key : key
            search.current = { prefix, time: e.timeStamp }
            const start = prefix.length === 1 ? i + 1 : Math.max(0, i)
            for (let offset = 0; offset < items.length; offset++) {
              const item = items[(start + offset) % items.length]
              if ([item.textContent, item.dataset.effort].some((s) => s?.toLowerCase().startsWith(prefix))) {
                item.focus()
                break
              }
            }
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
          search.current.prefix = ''
          e.preventDefault()
          const index =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? items.length - 1
                : (items.length + i + (e.key === 'ArrowUp' ? -1 : 1)) % items.length
          items[index]?.focus()
        }}
      >
        <header className="row">
          {t('Уровень мышления', 'Reasoning effort')}
          <kbd>Ctrl ⇧ M</kbd>
        </header>
        {mismatch && (
          <p>
            {t('Текущая модель не принимает уровень', 'The current model does not accept')} «{requested}».{' '}
            {t('Используется авто.', 'Using Auto.')}
          </p>
        )}
        {unknown && (
          <p>
            {t(
              'API не сообщил о поддержке. Выбор добавит reasoning_effort в запрос.',
              'Support unknown. Selecting a level adds reasoning_effort to the request.',
            )}
          </p>
        )}
        {['', ...options].map((value) => {
          const selected = (override && !mismatch ? override : '') === value && !(mismatch && inheritedMode)
          const label = value ? name(value) : inheritedMode ? source + ' · ' + name(inheritedMode) : name()
          return (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              tabIndex={selected ? 0 : -1}
              aria-checked={selected}
              data-effort={value}
              title={label}
              onClick={() => choose(value)}
            >
              <span>{label}</span>
              {value && names.has(value) && label.toLowerCase() !== value && <small>{value}</small>}
              {selected && <Check aria-hidden />}
            </button>
          )
        })}
      </div>
    </>
  )
}
