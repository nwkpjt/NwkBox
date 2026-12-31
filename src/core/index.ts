import { classifyError } from './errors'
import { listModels, stream, validateProvider } from './network'
import { buildRequest } from './request'

export type { StreamEvent } from './sse'
export { classifyError, listModels, buildRequest, stream, validateProvider }
export interface ProviderAdapter {
  id: string
  listModels: typeof listModels
  buildRequest: typeof buildRequest
  stream: typeof stream
  classifyError: typeof classifyError
}
const chat: ProviderAdapter = { id: 'openai-chat', listModels, buildRequest, stream, classifyError }
export const adapters = new Map([[chat.id, chat]])
