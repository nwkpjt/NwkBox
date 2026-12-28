import { useState } from 'react'
import { Check, Plus, RotateCcw, Star, Trash2 } from 'lucide-react'
import { Icon, useT } from './ui'
import type { Params, Model, Preset } from '../shared/types'
import { api, useWorkspace } from './workspace'
import { blankModel } from './Providers'

export function Parameters({
  params,
  change,
  model,
}: {
  params: Params
  change: (p: Params) => void
  model?: Model
}) {
  const t = useT()
  const [extra, setExtra] = useState(JSON.stringify(params.extra, null, 2) ?? '')
  const [invalid, setInvalid] = useState(false)
  const caps = { ...model?.api, ...model?.manual }
  const auto = t('Авто', 'Auto')
  const reason = t('Модель не поддерживает этот параметр', 'Model does not support this parameter')
  const patch = (p: Params) => change({ ...params, ...p })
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
      caps.maxOutputTokens,
      model?.disabled.some((x) => x === 'max_tokens' || x === 'max_completion_tokens'),
    ],
    ['timeout', t('Ожидание, с', 'Timeout, s'), 86400, false],
  ] as const
  const noEffort = caps.reasoning === 'no' || model?.disabled.includes('reasoning_effort')
  return (
    <div className="stack">
      <label>
        {t('Системная инструкция', 'System prompt')}
        <textarea
          placeholder={auto}
          rows={3}
          value={params.system ?? ''}
          onChange={(e) => patch({ system: e.target.value || undefined })}
        />
      </label>
      <div className="grid">
        {fields.map(([field, label, max, disabled]) => (
          <label key={field} title={disabled ? reason : ''}>
            {label}
            <input
              data-testid={field}
              type="number"
              min={field === 'maxTokens' || field === 'timeout' ? 1 : 0}
              max={max}
              step={field === 'maxTokens' || field === 'timeout' ? 1 : 0.1}
              disabled={disabled}
              placeholder={auto}
              value={params[field] ?? ''}
              onChange={(e) => patch({ [field]: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <label title={noEffort ? reason : ''}>
        {t('Уровень рассуждений', 'Reasoning effort')}
        <select
          data-testid="effort"
          disabled={noEffort}
          value={params.effort ?? ''}
          onChange={(e) => patch({ effort: e.target.value || undefined })}
        >
          <option value="">{auto}</option>
          {Array.from(
            new Set([
              ...(caps.reasoningEfforts ?? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
              params.effort,
            ]),
          )
            .filter(Boolean)
            .map((x) => (
              <option key={x}>{x}</option>
            ))}
        </select>
      </label>
      <details>
        <summary>{t('Дополнительные параметры (JSON)', 'Additional parameters (JSON)')}</summary>
        <textarea
          rows={5}
          className="code"
          aria-label="JSON"
          value={extra}
          onChange={(e) => {
            const value = e.target.value
            setExtra(value)
            try {
              const parsed = value.trim() ? JSON.parse(value) : undefined
              if (parsed !== undefined && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)))
                throw Error()
              patch({ extra: parsed })
              setInvalid(false)
            } catch {
              setInvalid(true)
            }
          }}
        />
        {invalid && (
          <small role="alert" className="danger">
            {t(
              'Введите объект JSON. Сохранится последнее корректное значение.',
              'Enter a JSON object. The last valid value will be saved.',
            )}
          </small>
        )}
      </details>
    </div>
  )
}

export function Models() {
  const t = useT()
  const { state, model, check, refresh, confirm } = useWorkspace()
  const [query, search] = useState('')
  const [m, set] = useState(model ?? state.models[0] ?? blankModel(state.providers[0]?.id ?? ''))
  const [saved, mark] = useState(false)
  const patch = (changes: Partial<Model>) => {
    set({ ...m, ...changes })
    mark(false)
  }
  const manual = m.manual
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
  const add = () => {
    set(blankModel(state.providers[0]?.id ?? ''))
    mark(false)
  }
  if (!state.providers.length) return <p>{t('Сначала добавьте провайдера.', 'Add a provider first.')}</p>
  return (
    <>
      <div className="row">
        <input
          type="search"
          placeholder={t('Найти модель', 'Search models')}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button className="outline" onClick={add}>
          <Plus />
          {t('Добавить', 'Add')}
        </button>
      </div>
      <select
        aria-label={t('Модель', 'Model')}
        value={m.id}
        onChange={(e) => {
          set(state.models.find((x) => x.id === e.target.value)!)
          mark(false)
        }}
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
          <input value={m.apiId} disabled={existing} onChange={(e) => patch({ apiId: e.target.value })} />
        </label>
        <label>
          {t('Имя', 'Name')}
          <input value={m.name} onChange={(e) => patch({ name: e.target.value })} />
        </label>
        <label>
          {t('Группа', 'Group')}
          <input value={m.group} onChange={(e) => patch({ group: e.target.value })} />
        </label>
        <label>
          {t('Множитель списания', 'Usage multiplier')}
          <input
            type="number"
            min="0"
            step="any"
            value={m.multiplier ?? ''}
            onChange={(e) =>
              patch({ multiplier: e.target.value === '' ? undefined : Number(e.target.value) })
            }
          />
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
        const update = (v: unknown) => patch({ manual: { ...manual, [k]: v } })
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
                placeholder="low,medium,high"
                value={value?.toString() ?? ''}
                onChange={(e) => update(e.target.value.split(',').map((s) => s.trim()))}
              />
            ) : k === 'contextWindow' || k === 'maxOutputTokens' ? (
              <input
                aria-label={flags[k]}
                type="number"
                min={1}
                value={value?.toString() ?? ''}
                onChange={(e) => update(e.target.value ? Number(e.target.value) : undefined)}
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
      <h3>{t('Параметры по умолчанию', 'Defaults')}</h3>
      <Parameters key={m.id} model={m} params={m.params} change={(params) => patch({ params })} />
      {m.disabled.map((x) => (
        <button key={x} onClick={() => patch({ disabled: m.disabled.filter((v) => v !== x) })}>
          {t('Включить снова', 'Enable again')} · {x}
        </button>
      ))}
      <div className="row sticky">
        <button
          data-testid="save-model"
          className="primary"
          disabled={!m.apiId.trim()}
          onClick={async () => {
            if (check(await api.models.save({ ...m, name: m.name || m.apiId }))) {
              await refresh()
              mark(true)
            }
          }}
        >
          {saved && <Check />}
          {saved ? t('Сохранено', 'Saved') : t('Сохранить', 'Save')}
        </button>
        {existing && (
          <button
            className="danger"
            onClick={() =>
              confirm(t('Удалить модель?', 'Remove model?'), async () => {
                if (check(await api.models.remove(m.id))) {
                  await refresh()
                  add()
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
  const [p, set] = useState(state.presets[0] ?? blank)
  const existing = state.presets.some((x) => x.id === p.id)
  return (
    <>
      <div className="row">
        <select
          aria-label={t('Пресет', 'Preset')}
          value={p.id}
          onChange={(e) => set(state.presets.find((x) => x.id === e.target.value)!)}
        >
          {!existing && <option value={p.id}>{t('Новый пресет', 'New preset')}</option>}
          {state.presets.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <button className="outline" onClick={() => set(blank())}>
          <Plus />
          {t('Создать', 'Create')}
        </button>
      </div>
      <label>
        {t('Название', 'Name')}
        <input value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} />
      </label>
      <label>
        {t('Описание', 'Description')}
        <input value={p.description} onChange={(e) => set({ ...p, description: e.target.value })} />
      </label>
      <label>
        {t('Шаблон сообщения', 'Message template')}
        <textarea
          rows={3}
          placeholder={t(
            'Пример: переведи {{текст}} на {{язык}}',
            'Example: translate {{text}} into {{language}}',
          )}
          value={p.template}
          onChange={(e) => set({ ...p, template: e.target.value })}
        />
      </label>
      <Parameters key={p.id} params={p.params} change={(params) => set({ ...p, params })} />
      <div className="row">
        <button
          className="primary"
          disabled={!p.name.trim()}
          onClick={async () => {
            if (check(await api.presets.save(p))) await refresh()
          }}
        >
          {t('Сохранить', 'Save')}
        </button>
        {existing && (
          <button
            className="danger"
            onClick={() =>
              confirm(t('Удалить пресет?', 'Remove preset?'), async () => {
                if (check(await api.presets.remove(p.id))) {
                  set(blank())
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
