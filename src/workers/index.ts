import { extract } from './extract'
import { ProviderError } from '../core/errors'

process.parentPort.once('message', async ({ data }) => {
  try {
    const attachment = await extract(data.name, data.bytes)
    process.parentPort.postMessage({ attachment })
  } catch (error) {
    process.parentPort.postMessage({
      error: error instanceof ProviderError ? error.kind : 'attachment_invalid',
    })
  }
})
