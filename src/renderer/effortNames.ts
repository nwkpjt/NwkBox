import type { Translate } from './ui'

export function effortNames(t: Translate) {
  return new Map([
    ['none', t('Без рассуждений', 'None')],
    ['minimal', t('Минимальное', 'Minimal')],
    ['low', t('Быстрое', 'Low')],
    ['medium', t('Стандартное', 'Medium')],
    ['high', t('Глубокое', 'High')],
    ['xhigh', t('Углублённое', 'Extra high')],
    ['max', t('Максимальное', 'Maximum')],
  ])
}
