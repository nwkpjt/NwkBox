import { imageSize } from 'image-size'
import { ProviderError } from './errors'

export const limits = {
  bytes: 10 * 1024 * 1024,
  pixels: 24_000_000,
  text: 200_000,
  expanded: 64 * 1024 * 1024,
  entries: 2048,
  pages: 500,
}

export function validateImage(bytes: Uint8Array): string {
  if (bytes.byteLength > limits.bytes) throw new ProviderError('attachment_limit', 'image')
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const invalid = new ProviderError('attachment_invalid', 'image')
  let mime: string
  if (
    buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    buffer.subarray(-12).toString('hex') === '0000000049454e44ae426082'
  ) {
    mime = 'image/png'
  } else if (
    buffer[0] === 255 &&
    buffer[1] === 216 &&
    buffer[2] === 255 &&
    buffer.at(-2) === 255 &&
    buffer.at(-1) === 217
  ) {
    mime = 'image/jpeg'
  } else if (
    buffer.subarray(0, 4).toString() === 'RIFF' &&
    buffer.subarray(8, 12).toString() === 'WEBP' &&
    buffer.readUInt32LE(4) + 8 === buffer.length
  ) {
    mime = 'image/webp'
  } else {
    throw invalid
  }
  let size
  try {
    size = imageSize(buffer)
  } catch {
    throw invalid
  }
  if (!size.width || !size.height) throw invalid
  if (size.width * size.height > limits.pixels) throw new ProviderError('attachment_limit', 'image')
  return mime
}
