import type { Model, Provider } from '../shared/types'

export type ModelFilter = 'favorite' | 'vision' | 'reasoning'

function supportsReasoning(model: Model) {
  if (model.disabled.includes('reasoning_effort')) return false
  const status = model.manual.reasoning ?? model.api.reasoning
  const levels = model.manual.reasoningEfforts ?? model.api.reasoningEfforts
  return status === 'yes' || (status !== 'no' && !!levels?.some((level) => level.trim()))
}

export function indexModels(models: Model[], providers: Pick<Provider, 'id' | 'name'>[]) {
  const names = new Map(providers.map((p) => [p.id, p.name]))
  return models
    .map((model) => {
      const provider = names.get(model.providerId)
      return {
        model,
        provider,
        text: [model.name, model.apiId, model.group, provider].join(' ').toLowerCase(),
        favorite: model.favorite,
        vision: (model.manual.visionInput ?? model.api.visionInput) === 'yes',
        reasoning: supportsReasoning(model),
      }
    })
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.model.group.localeCompare(b.model.group))
}

export type ModelOption = ReturnType<typeof indexModels>[number]

export function searchModels(index: ModelOption[], term: string, filter?: ModelFilter) {
  const query = term.trim().toLowerCase()
  if (!query && !filter) return index
  return index.filter((entry) => (!filter || entry[filter]) && entry.text.includes(query))
}
