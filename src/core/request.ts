import type { Message, Model, Params, Preview, Provider } from '../shared/types'
import { ProviderError } from './errors'

function estimateTokens(text: string) {
  // A conservative heuristic for mixed Cyrillic, code and English; no vendor tokenizer.
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3)
}

const reserved =
  /^(?:model|messages|stream|stream_options|authorization|headers?|api[-_]?key|token|access_token|password|secret|tools?|tool_choice|functions?|function_call|__proto__|constructor|prototype|temperature|top_p|max_tokens|max_completion_tokens|reasoning_effort)$/i

export function buildRequest(
  provider: Provider,
  model: Model,
  params: Params,
  messages: Message[],
  confirmVision: boolean | 'preview' = false,
): Preview {
  const caps = { ...model.api, ...model.manual }
  if (model.providerId !== provider.id || caps.textInput === 'no') {
    throw new ProviderError('bad_request', 'model')
  }
  const streaming = caps.streaming !== 'no'
  const wire: unknown[] = []
  const system = params.system ? estimateTokens(params.system) + 4 : 0
  if (params.system) wire.push({ role: 'system', content: params.system })
  let estimate = system
  let documents = 0
  let images = 0
  for (const message of messages) {
    if (message.excluded) continue
    let text = message.text
    const vision = []
    for (const file of message.attachments) {
      if (file.dataUrl) {
        if (caps.visionInput === 'no') throw new ProviderError('vision_unsupported', 'vision')
        if (!confirmVision && caps.visionInput !== 'yes') {
          throw new ProviderError('vision_confirmation', 'vision')
        }
        if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(file.dataUrl)) {
          throw new ProviderError('attachment_invalid', 'image')
        }
        // The renderer only displays a placeholder. Avoid copying historical image data over IPC.
        const url = confirmVision === 'preview' ? '[image]' : file.dataUrl
        vision.push({ type: 'image_url', image_url: { url } })
        images++
        estimate += 1024
      } else if (file.text) {
        const block = '\n\n[' + file.name + ']\n' + file.text
        text += block
        documents += estimateTokens(block)
      }
    }
    if (!text && !vision.length) continue
    estimate += estimateTokens(text) + 4
    const content = vision.length ? [{ type: 'text', text }, ...vision] : text
    wire.push({ role: message.role, content })
  }
  const body: Record<string, unknown> = { model: model.apiId, stream: streaming, messages: wire }
  if (provider.includeUsage && streaming) body.stream_options = { include_usage: true }
  if (params.temperature !== undefined && caps.temperature !== 'no') body.temperature = params.temperature
  if (params.topP !== undefined && caps.topP !== 'no') body.top_p = params.topP
  if (params.effort && caps.reasoning !== 'no') body.reasoning_effort = params.effort
  if (params.maxTokens !== undefined) body[provider.maxField] = params.maxTokens
  for (const [key, value] of Object.entries(params.extra ?? {})) {
    if (!reserved.test(key)) body[key] = value
  }
  for (const key of model.disabled) {
    if (!['model', 'stream', 'messages'].includes(key)) delete body[key]
  }
  const output = Number(body[provider.maxField] ?? 0)
  if (caps.maxOutputTokens && output > caps.maxOutputTokens) {
    throw new ProviderError('bad_request', provider.maxField, provider.maxField)
  }
  return { body, estimate, output, limit: caps.contextWindow, system, images, documents }
}
