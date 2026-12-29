import { BrainCircuit, Check, ChevronDown } from 'lucide-react'
import { useRef } from 'react'
import { thinking } from '../shared/parameters'
import { useT } from './ui'
import { useWorkspace } from './workspace'

export function Thinking({ locked }: { locked: boolean }) {
  const { chat, model, saveChat, state } = useWorkspace()
  const t = useT()
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  if (!chat || !model) return null
  const override = chat.params.effort
  const preset = state.presets.find((p) => p.id === chat.presetId)?.params.effort
  const inherited = preset ?? model.params.effort
  const requested = override ?? inherited
  const { disabled, unavailable, mismatch, unknown, options, effort } = thinking(model, requested)
  const title = t('Мышление', 'Thinking')
  const names = new Map([
    ['none', t('Без рассуждений', 'None')],
    ['minimal', t('Минимальное', 'Minimal')],
    ['low', t('Быстрое', 'Low')],
    ['medium', t('Стандартное', 'Medium')],
    ['high', t('Глубокое', 'High')],
    ['xhigh', t('Углублённое', 'Extra high')],
    ['max', t('Максимальное', 'Maximum')],
  ])
  function name(value?: string) {
    return value ? (names.get(value) ?? value) : t('Авто', 'Auto')
  }
  const reason = disabled
    ? t('Параметр отключён в настройках модели', 'Disabled in model settings')
    : t('Модель не поддерживает выбор уровня мышления', 'This model does not support reasoning effort')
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
        disabled={locked || unavailable}
        title={
          unavailable
            ? reason
            : mismatch
              ? t('Уровень недоступен для этой модели', 'Level unavailable for this model')
              : title + ' · Ctrl + Shift + M'
        }
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            menu.current?.showPopover()
          }
        }}
      >
        <BrainCircuit aria-hidden />
        <span>
          {title} · {unavailable ? t('Недоступно', 'Unavailable') : name(effort)}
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
        onToggle={(e) => {
          if (e.newState === 'open')
            menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus()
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
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
          e.preventDefault()
          const items = Array.from(e.currentTarget.querySelectorAll('button'))
          const i = items.indexOf(document.activeElement as HTMLButtonElement)
          const index =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? items.length - 1
                : (items.length + i + (e.key === 'ArrowUp' ? -1 : 1)) % items.length
          items[index]?.focus()
        }}
      >
        <header>{t('Уровень мышления', 'Reasoning effort')}</header>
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
          const selected = (override && !mismatch ? override : '') === value
          return (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              tabIndex={selected ? 0 : -1}
              aria-checked={selected}
              data-effort={value}
              onClick={() => choose(value)}
            >
              <span>
                {value ? name(value) : inheritedMode ? source + ' · ' + name(inheritedMode) : name()}
              </span>
              {value && names.has(value) && <small>{value}</small>}
              {selected && <Check aria-hidden />}
            </button>
          )
        })}
      </div>
    </>
  )
}
