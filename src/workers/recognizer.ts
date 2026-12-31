import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { assets, verify } from '../main/voiceAssets'

interface Word {
  text: string
  join?: boolean
}
interface Event {
  type: 'replace' | 'commit' | 'partial'
  words: Word[]
  open: Word[]
  tail: Word[]
}
type Engine = { memory: WebAssembly.Memory } & Record<`tinyasr_${string}`, (...args: number[]) => number>

// One isolated WASM instance per recording. All audio is 16 kHz mono Float32.
export function recognizer(root: string, wasm: Uint8Array<ArrayBuffer>, language: string) {
  const module = new WebAssembly.Module(wasm)
  const api = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } })
    .exports as Engine
  function withBytes(bytes: Uint8Array, use: (address: number) => number) {
    const address = api.tinyasr_alloc(bytes.length)
    if (!address) throw Error('allocation')
    try {
      new Uint8Array(api.memory.buffer, address, bytes.length).set(bytes)
      return use(address)
    } finally {
      api.tinyasr_dealloc(address, bytes.length)
    }
  }
  function load(index: number) {
    const spec = assets[index]
    const bytes = readFileSync(join(root, spec.name))
    if (!verify(bytes, spec)) throw Error('integrity')
    return gunzipSync(bytes, { maxOutputLength: 40_000_000 })
  }
  const session = withBytes(new Uint8Array(256), (err) => {
    const speech = load(0)
    const vad = load(1)
    const models = withBytes(speech, (a) =>
      withBytes(vad, (b) => api.tinyasr_load(a, speech.length, b, vad.length, err, 256)),
    )
    if (!models) throw Error('model')
    return withBytes(Buffer.from(language + '\0'), (lang) =>
      api.tinyasr_session_new(models, lang, api.tinyasr_clock(), 1, 0, err, 256),
    )
  })
  if (!session) throw Error('session')
  let committed: Word[] = []
  let partial: Word[] = []
  return (pcm?: Float32Array) => {
    const address = pcm
      ? withBytes(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), (p) =>
          api.tinyasr_session_push(session, p, pcm.length),
        )
      : api.tinyasr_session_finish(session)
    const buffer = Buffer.from(api.memory.buffer)
    const end = buffer.indexOf(0, address)
    if (!address || end < address) throw Error('decode')
    const events: Event[] = JSON.parse(buffer.toString('utf8', address, end))
    for (const event of events) {
      if (event.type === 'partial') partial = [...event.open, ...event.tail]
      else {
        if (event.type === 'replace') committed = event.words
        else if (event.type === 'commit') committed.push(...event.words)
        partial = []
      }
    }
    const words = pcm ? committed.concat(partial) : committed
    return words
      .map((word, i) => (i && !word.join && !word.text.startsWith('\n') ? ' ' : '') + word.text)
      .join('')
      .trim()
  }
}
