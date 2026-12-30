import { useLayoutEffect, useState } from 'react'
import { Check, Plus, RotateCcw, Star, Trash2 } from 'lucide-react'
import { effortNames } from './effortNames'
import { useEditorState } from './edits'
import { Icon, useT } from './ui'
import type { Params, Model, Preset } from '../shared/types'
import type { Result } from '../shared/ipc-contract'
import { thinking, normalizeEfforts, numberInRange, parseExtra } from '../shared/parameters'
import { api, useWorkspace } from './workspace'

export function blankModel(providerId: string, apiId = ''): Model {
  return {
    id: crypto.randomUUID(),
    providerId,
    apiId,
    name: apiId,
    group: '',
    favorite: false,
    missing: false,
    api: {},
    manual: {},
    params: {},
    think: false,
    disabled: [],
  }
}

function readNumber(input: HTMLInputElement) {
  return input.value || input.validity.badInput ? input.valueAsNumber : undefined
}

function displayNumber(value?: number) {
  return Number.isNaN(value) ? '' : (value ?? '')
}

export function Parameters({
  params,
  change,
  model,
  inherited,
  outputConflict,
  onValidityChange,
}: {
  params: Params
  change: (p: Params) => void
  model?: Model
  outputConflict?: boolean
  inherited?: Params
  onValidityChange?: (valid: boolean) => void
}) {
  const t = useT()
  const [extra, setExtra] = useState(() => JSON.stringify(params.extra, null, 2) ?? '')
  const [extraError, setExtraError] = useState(() => {
    const parsed = parseExtra(extra)
    return parsed.ok ? undefined : parsed.reason
  })
  const maxField = useWorkspace().state.providers.find((p) => p.id === model?.providerId)?.maxField
  const caps = { ...model?.api, ...model?.manual }
  const auto = t('Авто', 'Auto')
  const names = effortNames(t)
  const effortLabel = t('Мышление', 'Reasoning effort')
  const systemLabel = t('Системная инструкция', 'System prompt')
  const reason = t('Модель не поддерживает этот параметр', 'Model does not support this parameter')
  const patch = (p: Params) => change({ ...params, ...p })
  function resetControl(field: keyof Params, label: string) {
    if (params[field] === undefined && !(field === 'extra' && extra)) return null
    return (
      <Icon
        className="icon reset-field"
        label={t('Сбросить', 'Reset') + ' · ' + label}
        onClick={(event) => {
          const control = event.currentTarget.parentElement?.querySelector('input, textarea, select')
          if (field === 'extra') {
            setExtra('')
            setExtraError(undefined)
          }
          patch({ [field]: undefined })
          if (control instanceof HTMLElement) control.focus()
        }}
      >
        <RotateCcw />
      </Icon>
    )
  }
  const fields = [
    [
      'temperature',
      t('Температура', 'Temperature'),
      2,
      caps.temperature === 'no' || model?.disabled.includes('temperature'),
    ],
    ['topP', 'Top P', 1, caps.topP === 'no' || model?.disabled.includes('top_p')],
    [
      'maxTokens',
      t('Токены ответа', 'Output tokens'),
      numberInRange('maxTokens', caps.maxOutputTokens) && caps.maxOutputTokens
        ? caps.maxOutputTokens
        : 1_000_000_000,
      maxField && model?.disabled.includes(maxField),
    ],
    ['timeout', t('Ожидание, с', 'Timeout, s'), 86400, false],
  ] as const
  const valid = !extraError && fields.every(([field, , max]) => numberInRange(field, params[field], max))
  useLayoutEffect(() => onValidityChange?.(valid), [valid, onValidityChange])
  const {
    options,
    unavailable: noEffort,
    mismatch,
  } = thinking(model ?? { api: {}, manual: {}, disabled: [] }, params.effort)
  const inheritedEffort = model && thinking(model, inherited?.effort).effort
  return (
    <div className="stack parameter-set">
      <div className="parameter">
        <label>
          {systemLabel}
          <textarea
            placeholder={inherited?.system ? t('Из пресета или модели', 'From preset or model') : auto}
            rows={3}
            maxLength={200000}
            value={params.system ?? ''}
            onChange={(e) => patch({ system: e.target.value || undefined })}
          />
        </label>
        {resetControl('system', systemLabel)}
      </div>
      <div className="grid">
        {fields.map(([field, label, max, disabled]) => {
          const inheritedError = field === 'maxTokens' && outputConflict
          const invalid = inheritedError || !numberInRange(field, params[field], max)
          return (
            <div className="parameter" key={field}>
              <label title={disabled ? reason : ''}>
                {label}
                <input
                  data-testid={field}
                  type="number"
                  aria-label={label}
                  aria-invalid={invalid}
                  min={field === 'maxTokens' ? 1 : 0}
                  max={max}
                  step={field === 'maxTokens' ? 1 : 'any'}
                  disabled={disabled && !invalid}
                  placeholder={disabled ? t('Недоступно', 'Unavailable') : String(inherited?.[field] ?? auto)}
                  value={displayNumber(params[field])}
                  onChange={(e) => patch({ [field]: readNumber(e.target) })}
                />
                {invalid && (
                  <small role="alert" className="danger">
                    {inheritedError
                      ? t(
                          'Унаследованный лимит слишком высок. Укажите не больше ',
                          'Inherited limit is too high. Enter at most ',
                        ) + max
                      : field === 'maxTokens'
                        ? t('Целое число от 1 до ', 'Whole number from 1 to ') + max
                        : field === 'timeout'
                          ? t('Больше 0 и до 86400 с', 'Greater than 0, up to 86400 s')
                          : t('Введите число от 0 до ', 'Enter a number from 0 to ') + max}
                  </small>
                )}
              </label>
              {resetControl(field, label)}
            </div>
          )
        })}
      </div>
      <div className="parameter">
        <label title={noEffort ? reason : ''}>
          {effortLabel}
          <select
            data-testid="effort"
            disabled={noEffort}
            value={params.effort ?? ''}
            onChange={(e) => patch({ effort: e.target.value || undefined })}
          >
            <option value="">
              {noEffort
                ? t('Недоступно', 'Unavailable')
                : inheritedEffort
                  ? t('По умолчанию', 'Default') + ' · ' + (names.get(inheritedEffort) ?? inheritedEffort)
                  : auto}
            </option>
            {mismatch && (
              <option disabled value={params.effort}>
                {params.effort} · {t('Недоступно', 'Unavailable')}
              </option>
            )}
            {options.map((value) => (
              <option key={value} value={value}>
                {names.get(value) ?? value}
              </option>
            ))}
          </select>
        </label>
        {resetControl('effort', effortLabel)}
      </div>
      <details className="parameter">
        <summary>{t('Дополнительные параметры (JSON)', 'Additional parameters (JSON)')}</summary>
        <textarea
          rows={5}
          className="code"
          aria-label="JSON"
          aria-invalid={!!extraError}
          value={extra}
          onChange={(e) => {
            const value = e.target.value
            setExtra(value)
            const parsed = parseExtra(value)
            if (parsed.ok) {
              setExtraError(undefined)
              patch({ extra: parsed.value })
            } else setExtraError(parsed.reason)
          }}
        />
        {resetControl('extra', 'JSON')}
      </details>
      {extraError && (
        <small role="alert" className="danger">
          {extraError === 'size'
            ? t('Максимум 65 536 символов в JSON.', 'JSON cannot exceed 65,536 characters.')
            : extraError === 'reserved'
              ? t(
                  'Уберите служебные поля запроса и параметры, для которых есть отдельные настройки.',
                  'Remove reserved request fields and parameters that have dedicated controls.',
                )
              : extraError === 'unsupported'
                ? t(
                    'Проверьте JSON. Ключи доступа, заголовки, недопустимые значения и вложенность более 20 уровней запрещены.',
                    'Check JSON for credentials, headers, invalid values or nesting deeper than 20 levels.',
                  )
                : t('Введите объект JSON или очистите поле.', 'Enter a JSON object or clear the field.')}
        </small>
      )}
    </div>
  )
}

function useEditor<T extends Model | Preset>(initial: T | (() => T)) {
  const { check, refresh } = useWorkspace()
  const [item, set] = useState<T>(initial)
  const [clean, setClean] = useState(item)
  const [valid, setValid] = useState(true)
  const [saved, mark] = useState(false)
  const [saving, busy] = useState(false)
  const dirty = !valid || (item !== clean && JSON.stringify(item) !== JSON.stringify(clean))
  const leave = useEditorState(dirty, saving)
  function replace(next: T) {
    set(next)
    setClean(next)
    setValid(true)
    mark(false)
  }
  function select(next: T) {
    leave(() => replace(next))
  }
  async function save(value: T, write: (value: T) => Promise<Result<void>>) {
    busy(true)
    try {
      if (check(await write(value))) {
        setClean(value)
        set((current) => (current === item ? value : current))
        mark(true)
        await refresh()
      }
    } finally {
      busy(false)
    }
  }
  return {
    item,
    set,
    select,
    replace,
    save,
    valid,
    setValid,
    saved: saved && item === clean && valid,
    saving,
  }
}

export function Models({ target }: { target?: Model }) {
  const t = useT()
  const { state, model, check, refresh, confirm } = useWorkspace()
  const [query, search] = useState('')
  const editor = useEditor(
    () => target ?? model ?? state.models[0] ?? blankModel(state.providers[0]?.id ?? ''),
  )
  const { item: m, set, saved, saving } = editor
  const patch = (changes: Partial<Model>) => set({ ...m, ...changes })
  const manual = m.manual
  const normalized = normalizeEfforts(manual)
  const efforts = normalized.reasoningEfforts ?? []
  const invalidEfforts = efforts.length > 100 || efforts.some((value) => value.length > 512)
  const invalidLimits =
    !numberInRange('maxTokens', manual.contextWindow) || !numberInRange('maxTokens', manual.maxOutputTokens)
  const invalidMultiplier = !numberInRange('multiplier', m.multiplier)
  const apiId = m.apiId.trim()
  const duplicate = state.models.some(
    (x) => x.id !== m.id && x.providerId === m.providerId && x.apiId === apiId,
  )
  function save() {
    return editor.save({ ...m, apiId, name: m.name.trim() || apiId, manual: normalized }, api.models.save)
  }
  const flags = {
    textInput: t('Текст', 'Text'),
    visionInput: t('Изображения', 'Vision'),
    fileInput: t('Приём файлов API', 'Native files'),
    reasoning: t('Рассуждения', 'Reasoning'),
    toolCalling: t('Вызов инструментов', 'Tool calling'),
    streaming: t('Поток', 'Streaming'),
    temperature: t('Температура', 'Temperature'),
    topP: 'Top P',
    contextWindow: t('Окно контекста', 'Context window'),
    maxOutputTokens: t('Предел ответа', 'Output limit'),
    reasoningEfforts: t('Уровни рассуждений', 'Reasoning efforts'),
  }
  const matches = state.models.filter((x) =>
    (x.name + ' ' + x.group + ' ' + x.apiId).toLowerCase().includes(query.toLowerCase()),
  )
  const existing = state.models.some((x) => x.id === m.id)
  const add = () => editor.select(blankModel(m.providerId))
  if (!state.providers.length) return <p>{t('Сначала добавьте провайдера.', 'Add a provider first.')}</p>
  return (
    <>
      {!target && (
        <>
          <div className="row">
            <input
              type="search"
              placeholder={t('Найти модель', 'Search models')}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <button className="outline" disabled={saving} onClick={add}>
              <Plus />
              {t('Добавить', 'Add')}
            </button>
          </div>
          <select
            aria-label={t('Модель', 'Model')}
            value={m.id}
            disabled={saving}
            onChange={(e) => editor.select(state.models.find((x) => x.id === e.target.value)!)}
          >
            {!matches.some((x) => x.id === m.id) && (
              <option value={m.id}>{m.name || t('Новая модель', 'New model')}</option>
            )}
            {matches.map((x) => (
              <option key={x.id} value={x.id}>
                {x.favorite ? '★ ' : ''}
                {x.name || x.apiId} · {state.providers.find((p) => p.id === x.providerId)?.name}
                {x.missing ? t(' (нет в списке)', ' (missing)') : ''}
              </option>
            ))}
          </select>
        </>
      )}
      <div className="grid">
        <label>
          {t('Провайдер', 'Provider')}
          <select
            value={m.providerId}
            disabled={existing}
            onChange={(e) => patch({ providerId: e.target.value })}
          >
            {state.providers.map((x) => (
              <option value={x.id} key={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('ID модели', 'Model ID')}
          <input
            maxLength={512}
            aria-invalid={duplicate}
            value={m.apiId}
            disabled={existing}
            onChange={(e) => patch({ apiId: e.target.value })}
          />
          {duplicate && (
            <small role="alert" className="danger">
              {t(
                'У провайдера уже есть модель с таким ID.',
                'This provider already has a model with this ID.',
              )}
            </small>
          )}
        </label>
        <label>
          {t('Имя', 'Name')}
          <input maxLength={512} value={m.name} onChange={(e) => patch({ name: e.target.value })} />
        </label>
        <label>
          {t('Группа', 'Group')}
          <input maxLength={512} value={m.group} onChange={(e) => patch({ group: e.target.value })} />
        </label>
        <label>
          {t('Множитель списания', 'Usage multiplier')}
          <input
            type="number"
            min="0"
            step="any"
            value={displayNumber(m.multiplier)}
            aria-invalid={invalidMultiplier}
            onChange={(e) => patch({ multiplier: readNumber(e.target) })}
          />
          {invalidMultiplier && (
            <small role="alert" className="danger">
              {t('Введите число от 0.', 'Enter a non-negative number.')}
            </small>
          )}
        </label>
        <button className={m.favorite ? 'selected' : ''} onClick={() => patch({ favorite: !m.favorite })}>
          <Star fill={m.favorite ? 'currentColor' : 'none'} />
          {t('Избранное', 'Favorite')}
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={m.think} onChange={(e) => patch({ think: e.target.checked })} />
        {t('Разбирать теги <think>', 'Parse <think> tags')}
      </label>
      <h3>{t('Возможности модели', 'Capabilities')}</h3>
      {(Object.keys(flags) as (keyof typeof flags)[]).map((k) => {
        const value = manual[k] ?? m.api[k]
        const update = (v: unknown) => {
          const next = { ...manual, [k]: v }
          if (v === undefined) delete next[k]
          patch({ manual: next })
        }
        return (
          <div className="flag" key={k}>
            <div>
              {flags[k]}
              <small>
                {manual[k] !== undefined
                  ? t('Вручную', 'Manual')
                  : m.api[k] !== undefined
                    ? 'API'
                    : t('Неизвестно', 'Unknown')}
              </small>
            </div>
            {k === 'reasoningEfforts' ? (
              <input
                aria-label={flags[k]}
                aria-invalid={invalidEfforts}
                placeholder="low,medium,high"
                value={value?.toString() ?? ''}
                onChange={(e) => update(e.target.value.split(','))}
              />
            ) : k === 'contextWindow' || k === 'maxOutputTokens' ? (
              <input
                aria-label={flags[k]}
                type="number"
                min={1}
                max={1_000_000_000}
                aria-invalid={!numberInRange('maxTokens', manual[k])}
                value={displayNumber(manual[k] ?? m.api[k])}
                onChange={(e) => update(readNumber(e.target))}
              />
            ) : (
              <select
                aria-label={flags[k]}
                data-testid={k}
                value={value ?? 'unknown'}
                onChange={(e) => update(e.target.value)}
              >
                <option value="unknown">{t('Неизвестно', 'Unknown')}</option>
                <option value="yes">{t('Да', 'Yes')}</option>
                <option value="no">{t('Нет', 'No')}</option>
              </select>
            )}
            <Icon
              label={t('Сбросить к автоопределению', 'Reset to automatic')}
              onClick={() => update(undefined)}
            >
              <RotateCcw />
            </Icon>
          </div>
        )
      })}
      {invalidLimits && (
        <small role="alert" className="danger">
          {t(
            'Лимиты токенов должны быть целыми числами от 1 до 1 000 000 000.',
            'Token limits must be whole numbers from 1 to 1,000,000,000.',
          )}
        </small>
      )}
      {invalidEfforts && (
        <small role="alert" className="danger">
          {t(
            'Укажите до 100 уровней, каждый до 512 символов.',
            'Enter up to 100 levels of up to 512 characters each.',
          )}
        </small>
      )}
      <h3>{t('Параметры по умолчанию', 'Defaults')}</h3>
      <Parameters
        key={m.id}
        onValidityChange={editor.setValid}
        model={m}
        params={m.params}
        change={(params) => patch({ params })}
      />
      {m.disabled.map((x) => (
        <button key={x} onClick={() => patch({ disabled: m.disabled.filter((v) => v !== x) })}>
          {t('Включить снова', 'Enable again')} · {x}
        </button>
      ))}
      <div className="row sticky">
        <button
          data-testid="save-model"
          className="primary"
          disabled={
            saving ||
            !editor.valid ||
            !apiId ||
            duplicate ||
            invalidMultiplier ||
            invalidLimits ||
            invalidEfforts
          }
          onClick={save}
        >
          {saved && <Check />}
          {saved ? t('Сохранено', 'Saved') : t('Сохранить', 'Save')}
        </button>
        {existing && !target && (
          <button
            className="danger"
            disabled={saving}
            onClick={() =>
              confirm(t('Удалить модель?', 'Remove model?'), async () => {
                if (check(await api.models.remove(m.id))) {
                  await refresh()
                  editor.replace(blankModel(m.providerId))
                }
              })
            }
          >
            <Trash2 />
            {t('Удалить', 'Delete')}
          </button>
        )}
      </div>
    </>
  )
}

export function Presets() {
  const t = useT()
  const { state, check, refresh, confirm } = useWorkspace()
  function blank(): Preset {
    return { id: crypto.randomUUID(), name: '', description: '', template: '', params: {} }
  }
  const editor = useEditor(state.presets[0] ?? blank)
  const { item: p, set, saved, saving } = editor
  const existing = state.presets.some((x) => x.id === p.id)
  return (
    <>
      <div className="row">
        <select
          aria-label={t('Пресет', 'Preset')}
          value={p.id}
          disabled={saving}
          onChange={(e) => editor.select(state.presets.find((x) => x.id === e.target.value)!)}
        >
          {!existing && <option value={p.id}>{t('Новый пресет', 'New preset')}</option>}
          {state.presets.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <button className="outline" disabled={saving} onClick={() => editor.select(blank())}>
          <Plus />
          {t('Создать', 'Create')}
        </button>
      </div>
      <label>
        {t('Название', 'Name')}
        <input maxLength={512} value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} />
      </label>
      <label>
        {t('Описание', 'Description')}
        <input
          maxLength={5000}
          value={p.description}
          onChange={(e) => set({ ...p, description: e.target.value })}
        />
      </label>
      <label>
        {t('Шаблон сообщения', 'Message template')}
        <textarea
          rows={3}
          placeholder={t(
            'Пример: переведи {{текст}} на {{язык}}',
            'Example: translate {{text}} into {{language}}',
          )}
          maxLength={200000}
          value={p.template}
          onChange={(e) => set({ ...p, template: e.target.value })}
        />
      </label>
      <Parameters
        key={p.id}
        onValidityChange={editor.setValid}
        params={p.params}
        change={(params) => set({ ...p, params })}
      />
      <div className="row">
        <button
          className="primary"
          data-testid="save-preset"
          disabled={saving || !editor.valid || !p.name.trim()}
          onClick={() => editor.save({ ...p, name: p.name.trim() }, api.presets.save)}
        >
          {saved && <Check />}
          {saved ? t('Сохранено', 'Saved') : t('Сохранить', 'Save')}
        </button>
        {existing && (
          <button
            className="danger"
            disabled={saving}
            onClick={() =>
              confirm(t('Удалить пресет?', 'Remove preset?'), async () => {
                if (check(await api.presets.remove(p.id))) {
                  editor.replace(blank())
                  await refresh()
                }
              })
            }
          >
            {t('Удалить', 'Delete')}
          </button>
        )}
      </div>
    </>
  )
}
