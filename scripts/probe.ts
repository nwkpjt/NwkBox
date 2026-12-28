import { appendFile } from 'node:fs/promises'
import { classifyError, listModels, stream } from '../src/core'
import type { Provider } from '../src/shared/types'

async function probe() {
  const baseUrl = process.env.NWKBOX_TEST_BASE_URL
  const key = process.env.NWKBOX_TEST_API_KEY
  const model = process.env.NWKBOX_TEST_MODEL
  if (!baseUrl || !key || !model || process.env.NWKBOX_TEST_CONFIRM !== '1') {
    return 'не проверено. Нужны NWKBOX_TEST_BASE_URL, NWKBOX_TEST_API_KEY, NWKBOX_TEST_MODEL и NWKBOX_TEST_CONFIRM=1.'
  }
  const provider: Provider = {
    id: 'probe',
    name: 'probe',
    baseUrl,
    modelsPath: '/models',
    maxField: 'max_tokens',
    reasoningFields: ['reasoning_content', 'reasoning'],
    includeUsage: false,
    connectTimeout: 10,
    firstTimeout: 60,
    idleTimeout: 30,
    allowHttp: false,
  }
  const credentials = { key, headers: {} }
  const signal = AbortSignal.timeout(90_000)
  const results = []
  try {
    const models = await listModels(provider, credentials, signal)
    results.push(models.some((m) => m.id === model) ? '/models OK, ID найден' : '/models OK, ID отсутствует')
  } catch (error) {
    results.push('/models ' + classifyError(error).kind)
  }
  const body = { model, stream: true, max_tokens: 8, messages: [{ role: 'user', content: 'Reply OK' }] }
  const events = new Set<string>()
  try {
    for await (const event of stream(provider, credentials, body, signal)) events.add(event.type)
    results.push('chat/completions ' + [...events].join(', '))
  } catch (error) {
    results.push('chat/completions ' + classifyError(error).kind)
  }
  return results.join('. ')
}

probe()
  .then(async (result) => {
    // The report deliberately omits URLs, model identifiers, free-form errors and responses.
    const line = '\n- ' + new Date().toISOString() + ' · probe · ' + result + '\n'
    await appendFile('docs/COMPATIBILITY.md', line)
    console.log(line.trim())
  })
  .catch(() => {
    console.error('probe failed')
    process.exitCode = 1
  })
