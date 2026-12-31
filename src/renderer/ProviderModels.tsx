import { useLayoutEffect, useRef, useState } from 'react'
import { Activity, Check, ChevronLeft, ChevronRight, SlidersHorizontal, Square } from 'lucide-react'
import type { Model, ProbeKind, ProbeResult, Problem, Provider } from '../shared/types'
import { thinking } from '../shared/parameters'
import { effortNames } from './effortNames'
import { EditContext, useEditScope } from './edits'
import { Models } from './Models'
import { Dialog, Feedback, Icon, useT } from './ui'
import { api } from './workspace'
import './provider-models.css'

const checks: ProbeKind[] = ['textInput', 'visionInput', 'streaming', 'reasoning']
type Findings = Partial<Record<ProbeKind, ProbeResult & { effort?: string }>>
const pageSize = 8

export function ProviderModels({
  models,
  provider,
  locked,
  choice,
}: {
  models: Model[]
  provider: Provider
  locked: boolean
  choice?: { id: string; select: (id: string) => void }
}) {
  const t = useT()
  const [query, search] = useState('')
  const [offset, move] = useState(0)
  const [action, open] = useState<{ id: string; type: 'edit' | 'probe' }>()
  const [history, save] = useState<Record<string, Findings>>({})
  const scope = useEditScope()
  const term = query.trim().toLowerCase()
  const matches = term ? models.filter((m) => (m.name + ' ' + m.apiId).toLowerCase().includes(term)) : models
  const start = offset < matches.length ? offset : 0
  const model = models.find((m) => m.id === action?.id)
  const close = () => open(undefined)
  return (
    <section className="provider-catalog stack compact" data-testid="provider-models">
      <div className="row spread wrap">
        <h3>
          {t('Модели', 'Models')} · {matches.length}
        </h3>
        {matches.length > pageSize && (
          <div className="row">
            <Icon
              label={t('Предыдущие модели', 'Previous models')}
              disabled={!start}
              onClick={() => move(start - pageSize)}
            >
              <ChevronLeft />
            </Icon>
            <small aria-live="polite">
              {start + 1}–{Math.min(start + pageSize, matches.length)}
            </small>
            <Icon
              label={t('Следующие модели', 'Next models')}
              disabled={start + pageSize >= matches.length}
              onClick={() => move(start + pageSize)}
            >
              <ChevronRight />
            </Icon>
          </div>
        )}
      </div>
      <input
        type="search"
        data-testid="provider-model-filter"
        value={query}
        aria-label={t('Фильтр моделей', 'Filter models')}
        placeholder={t('Название или ID', 'Name or ID')}
        onChange={(e) => {
          search(e.target.value)
          move(0)
        }}
      />
      {!matches.length && <small role="status">{t('Совпадений нет', 'No matches')}</small>}
      {locked && (
        <small>{t('Сначала сохраните изменения провайдера.', 'Save provider changes first.')}</small>
      )}
      {matches.slice(start, start + pageSize).map((m) => {
        const name = m.name || m.apiId
        const label = (
          <span className="catalog-name">
            <strong title={name}>{name}</strong>
            {name !== m.apiId && <small title={m.apiId}>{m.apiId}</small>}
          </span>
        )
        return (
          <div className="catalog-entry" key={m.id} data-testid="provider-model-row">
            {choice ? (
              <button
                className="catalog-choice"
                aria-pressed={choice.id === m.id}
                onClick={() => choice.select(m.id)}
              >
                <span className="choice-mark" aria-hidden>
                  {choice.id === m.id && <Check />}
                </span>
                {label}
              </button>
            ) : (
              label
            )}
            <div className="row">
              <button
                data-testid="probe-model"
                className="catalog-probe"
                aria-label={t('Проверить', 'Check') + ' · ' + name}
                disabled={locked}
                onClick={() => open({ type: 'probe', id: m.id })}
              >
                <Activity />
                {t('Проверить', 'Check')}
              </button>
              <Icon
                label={t('Настроить', 'Configure') + ' · ' + name}
                data-testid="configure-model"
                disabled={locked}
                onClick={() => open({ type: 'edit', id: m.id })}
              >
                <SlidersHorizontal />
              </Icon>
            </div>
          </div>
        )
      })}
      {model && action?.type === 'edit' && (
        <Dialog
          style="catalog-editor"
          title={t('Настройки модели', 'Model settings')}
          close={() => scope.leave(close)}
        >
          <div className="flow">
            <EditContext.Provider value={scope}>
              <Models target={model} />
            </EditContext.Provider>
          </div>
        </Dialog>
      )}
      {model && action?.type === 'probe' && (
        <ProbeDialog
          model={model}
          provider={provider}
          close={close}
          findings={history[model.id] ?? {}}
          record={(value) => save((previous) => ({ ...previous, [model.id]: value }))}
        />
      )}
    </section>
  )
}

function ProbeDialog({
  model,
  provider,
  close,
  findings,
  record,
}: {
  model: Model
  provider: Provider
  close: () => void
  findings: Findings
  record: (findings: Findings) => void
}) {
  const t = useT()
  const names = effortNames(t)
  const limited = model.disabled.includes(provider.maxField)
  const reasoning = thinking(model, model.params.effort)
  const levels = reasoning.disabled ? [] : reasoning.options.filter((x) => x !== 'none')
  const [effort, choose] = useState(
    [findings.reasoning?.effort, model.params.effort, 'high', 'medium'].find(
      (x) => x && levels.includes(x),
    ) ?? levels[0],
  )
  const [selected, select] = useState(checks.filter((k) => k !== 'reasoning' || !!effort))
  const [active, setActive] = useState<ProbeKind>()
  const [failure, fail] = useState<{ kind: ProbeKind; problem: Problem }>()
  const [stopped, setStopped] = useState(false)
  const running = useRef(false)
  useLayoutEffect(
    () => () => {
      if (running.current) {
        running.current = false
        void api.models.cancelProbe(model.id)
      }
    },
    [model.id],
  )
  const labels = {
    textInput: t('Текст', 'Text'),
    visionInput: t('Зрение', 'Vision'),
    streaming: t('Поток', 'Streaming'),
    reasoning: t('Мышление', 'Reasoning'),
  }
  const status = {
    verified: t('Подтверждено', 'Verified'),
    unsupported: t('Нет поддержки', 'Unsupported'),
    inconclusive: t('Неясно', 'Inconclusive'),
    accepted: t('Уровень принят без подтверждения', 'Level accepted, unverified'),
  }
  const support = { yes: t('да', 'yes'), no: t('нет', 'no'), unknown: t('неизвестно', 'unknown') }
  async function run() {
    if (running.current || limited || !selected.length) return
    running.current = true
    fail(undefined)
    setStopped(false)
    const updated = { ...findings }
    for (const kind of selected) delete updated[kind]
    record({ ...updated })
    for (const kind of checks) {
      if (!selected.includes(kind)) continue
      setActive(kind)
      const level = kind === 'reasoning' ? { effort } : {}
      const result = await api.models
        .probe({ id: model.id, kind, ...level })
        .catch(() => ({ ok: false as const, error: { kind: 'network', detail: '' } }))
      if (!running.current) break
      if (!result.ok) {
        fail({ kind, problem: result.error })
        break
      }
      updated[kind] = { ...result.value, ...level }
      record({ ...updated })
      if (kind === 'textInput' && result.value.support !== 'yes') break
    }
    running.current = false
    setActive(undefined)
  }
  function stop() {
    running.current = false
    setStopped(true)
    void api.models.cancelProbe(model.id)
  }
  return (
    <Dialog style="probe-sheet" title={t('Проверка модели', 'Model check')} close={close}>
      <div className="flow">
        <div className="probe-title">
          <strong>{model.apiId}</strong>
          <small>
            {provider.name} · {provider.baseUrl}
          </small>
        </div>
        <div className="probe-checks">
          {checks.map((kind) => {
            const finding = findings[kind]
            const current = finding?.effort && finding.effort !== effort ? undefined : finding
            const manual = model.manual[kind]
            return (
              <div key={kind} className="probe-item">
                <div>
                  <label className="check">
                    <input
                      type="checkbox"
                      data-testid={'probe-' + kind}
                      checked={selected.includes(kind)}
                      disabled={limited || !!active || (kind === 'reasoning' && !effort)}
                      onChange={(e) =>
                        select(e.target.checked ? [...selected, kind] : selected.filter((x) => x !== kind))
                      }
                    />
                    {labels[kind]}
                  </label>
                  <small>
                    API · {support[model.api[kind] ?? 'unknown']}
                    {manual && ' / ' + t('вручную', 'manual') + ' · ' + support[manual]}
                  </small>
                </div>
                <div
                  className="probe-outcome"
                  data-testid={'probe-result-' + kind}
                  data-support={current?.support}
                  role="status"
                >
                  {active === kind
                    ? t('Проверка…', 'Checking…')
                    : kind === 'reasoning' && !effort
                      ? t('Уровни отключены', 'Levels disabled')
                      : kind === 'reasoning' && current?.reason === 'verified'
                        ? t('Есть признаки рассуждений', 'Reasoning detected')
                        : current
                          ? status[current.reason]
                          : t('Не проверено', 'Not tested')}
                </div>
                {failure?.kind === kind && <Feedback error={failure.problem} />}
                {kind === 'reasoning' && effort && (
                  <select
                    data-testid="probe-effort"
                    aria-label={t('Уровень мышления', 'Reasoning effort')}
                    value={effort}
                    onChange={(e) => choose(e.target.value)}
                    disabled={limited || !!active || !selected.includes(kind)}
                  >
                    {levels.map((value) => (
                      <option key={value} value={value}>
                        {names.get(value) || value}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )
          })}
        </div>
        {limited ? (
          <small className="warn">
            {t(
              'Для проверки включите лимит ответа в настройках модели.',
              'Enable the output limit in model settings to run checks.',
            )}{' '}
            · {provider.maxField}
          </small>
        ) : (
          <small id="probe-cost">
            {t(
              'Провайдер может списать средства. По одному запросу на проверку, без истории чата. Настройки не изменятся.',
              'Charges may apply. One request per check, without chat history. Your settings stay unchanged.',
            )}
          </small>
        )}
        {stopped && <small role="status">{t('Проверка остановлена', 'Check stopped')}</small>}

        <div className={active ? 'row wrap sticky' : 'row wrap'}>
          <button
            data-testid={active ? 'probe-stop' : 'probe-start'}
            aria-describedby={limited || active ? undefined : 'probe-cost'}
            className="primary"
            disabled={active ? stopped : limited || !selected.length}
            onClick={active ? stop : run}
          >
            {active ? (
              <>
                <Square />
                {t('Остановить', 'Stop')}
              </>
            ) : (
              <>
                {t('Запустить', 'Run checks')} · {selected.length}
              </>
            )}
          </button>
          <button data-testid="probe-close" onClick={close}>
            {t('Закрыть', 'Close')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
