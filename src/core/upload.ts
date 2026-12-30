import type { ClientRequest } from 'node:http'

const block = 64 * 1024

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Split only the path to large vision URLs created by buildRequest. Everything
// else (including model-specific extra fields) keeps native JSON semantics.
export function visionParts(body: unknown): string[] | undefined {
  if (!record(body) || !Array.isArray(body.messages)) return
  const split = new Set<object>()
  const urls = new Map<object, string>()
  for (const message of body.messages) {
    if (!record(message) || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (!record(part) || !record(part.image_url)) continue
      const url = part.image_url.url
      if (typeof url !== 'string' || url.length < block) continue
      // Only this ASCII alphabet is safe to quote without JSON.stringify.
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) continue
      urls.set(part.image_url, url)
      split.add(message)
      split.add(message.content)
      split.add(part)
      split.add(part.image_url)
    }
  }
  if (!urls.size) return
  split.add(body)
  split.add(body.messages)

  const parts: string[] = []
  let text = ''
  function append(value: unknown) {
    if (Array.isArray(value) && split.has(value)) {
      text += '['
      for (let i = 0; i < value.length; i++) {
        if (i) text += ','
        append(value[i])
      }
      text += ']'
    } else if (record(value) && split.has(value)) {
      text += '{'
      let comma = ''
      for (const key of Object.keys(value)) {
        const url = key === 'url' ? urls.get(value) : undefined
        const child = url ?? value[key]
        if (child === undefined) continue
        text += comma + JSON.stringify(key) + ':'
        if (url) {
          parts.push(text + '"', url)
          text = '"'
        } else append(child)
        comma = ','
      }
      text += '}'
    } else text += JSON.stringify(value) ?? 'null'
  }
  append(body)
  parts.push(text)
  return parts
}

// Respect HTTP backpressure. Never split a surrogate pair across UTF-8 writes.
export function sendBody(request: ClientRequest, body: unknown) {
  const parts = visionParts(body)
  if (!parts) {
    request.end(JSON.stringify(body))
    return
  }
  request.setHeader(
    'Content-Length',
    parts.reduce((size, part) => size + Buffer.byteLength(part), 0),
  )
  let index = 0
  let offset = 0
  const write = () => {
    while (index < parts.length && !request.destroyed) {
      const part = parts[index]
      let end = Math.min(offset + block, part.length)
      const last = part.charCodeAt(end - 1)
      if (end < part.length && last >= 0xd800 && last <= 0xdbff) end--
      const ready = request.write(part.slice(offset, end))
      offset = end
      if (offset === part.length) {
        index++
        offset = 0
      }
      if (!ready) {
        request.once('drain', write)
        return
      }
    }
    if (!request.destroyed) request.end()
  }
  // A provider may reject the upload before reading the entire request.
  request.once('response', () => request.off('drain', write))
  write()
}
