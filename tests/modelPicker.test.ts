import { expect, test } from 'vitest'
import { indexModels, searchModels } from '../src/renderer/modelPicker'
import type { Model } from '../src/shared/types'

const model: Model = {
  id: 'm',
  providerId: 'p',
  name: 'Маяк',
  apiId: 'wire-model',
  group: 'Test',
  favorite: false,
  missing: false,
  api: {},
  manual: {},
  params: {},
  think: false,
  disabled: [],
}

test('search covers the whole catalog and keeps favorites, group order and ties stable', () => {
  const models = Array.from({ length: 2000 }, (_, i) => ({
    ...model,
    id: String(i),
    apiId: 'wire-' + i,
    favorite: i === 1998,
    group: i === 1999 ? 'Alpha' : 'Test',
  }))
  const index = indexModels(models, [{ id: 'p', name: 'Local' }])
  expect(models[0].id).toBe('0')
  expect(searchModels(index, ' ')).toBe(index)
  expect(searchModels(index, '  WIRE-1999 ')).toEqual([index[1]])
  expect(searchModels(index, 'alpha')).toEqual([index[1]])
  expect(searchModels(index, 'Маяк', 'favorite')).toEqual([index[0]])
  expect(
    searchModels(index, 'local')
      .slice(0, 4)
      .map((x) => x.model.id),
  ).toEqual(['1998', '1999', '0', '1'])
})

test('duplicate names respect provider, capability overrides and disabled reasoning', () => {
  const index = indexModels(
    [
      {
        ...model,
        api: { visionInput: 'yes', reasoning: 'yes' },
        manual: { visionInput: 'no', reasoning: 'no' },
      },
      { ...model, id: 'n', providerId: 'q', manual: { visionInput: 'yes', reasoningEfforts: ['high'] } },
      { ...model, id: 'o', api: { reasoning: 'yes' }, disabled: ['reasoning_effort'] },
    ],
    [
      { id: 'p', name: 'First' },
      { id: 'q', name: 'Second' },
    ],
  )
  expect(searchModels(index, 'SECOND').map((x) => x.model.id)).toEqual(['n'])
  expect(searchModels(index, 'First', 'vision')).toHaveLength(0)
  expect(searchModels(index, 'wire-model', 'vision').map((x) => x.model.id)).toEqual(['n'])
  expect(searchModels(index, 'маяк', 'reasoning').map((x) => x.model.id)).toEqual(['n'])
})
