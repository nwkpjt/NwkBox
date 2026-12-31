import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, mkdir, lstat, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'

const source =
  'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/'
export const assets = [
  {
    name: 'en-ru-uk.tzf.gz',
    size: 33400935,
    hash: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
  },
  {
    name: 'silero_vad.onnx.gz',
    size: 1936861,
    hash: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  },
]
type Asset = (typeof assets)[number]

export function verify(bytes: Uint8Array, spec: Asset) {
  return bytes.byteLength === spec.size && createHash('sha256').update(bytes).digest('hex') === spec.hash
}

export async function cached(root: string, spec: Asset, checkDigest = true) {
  const path = join(root, spec.name)
  try {
    const file = await lstat(path)
    if (!file.isFile() || file.size !== spec.size) return false
    // During normal startup the recognizer verifies the digest in the child process.
    return !checkDigest || verify(await readFile(path), spec)
  } catch {
    return false
  }
}

export async function install(root: string, spec: Asset, signal: AbortSignal, request = fetch) {
  const response = await request(source + spec.name, { redirect: 'error', signal, credentials: 'omit' })
  if (!response.ok || !response.body) throw Error('download')
  const reader = response.body.getReader()
  const bytes = Buffer.alloc(spec.size)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.length > bytes.length) throw Error('size')
      bytes.set(value, length)
      length += value.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (length !== spec.size || !verify(bytes, spec)) throw Error('integrity')
  signal.throwIfAborted()
  await mkdir(root, { recursive: true, mode: 0o700 })
  const path = join(root, spec.name)
  const temp = path + '.' + randomUUID()
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, signal })
    signal.throwIfAborted()
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
  }
}
