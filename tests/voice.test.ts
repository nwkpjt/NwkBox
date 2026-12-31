import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, afterEach, beforeEach } from 'vitest'
import { cached, install } from '../src/main/voiceAssets'
import { insertTranscript } from '../src/renderer/draftVoice'
import { schemas } from '../src/shared/schemas'

const sample = 'audio'
const spec = { name: 'test.gz', size: sample.length, hash: createHash('sha256').update(sample).digest('hex') }
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nwk-voice-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
test('download replaces damaged cache only after checking exact size and digest', async () => {
  expect(await cached(root, spec)).toBe(false)
  await writeFile(join(root, spec.name), 'wrong')
  expect(await cached(root, spec)).toBe(false)
  const signal = new AbortController().signal
  for (const invalid of ['', 'longer', 'wrong']) {
    await expect(install(root, spec, signal, async () => new Response(invalid))).rejects.toThrow()
    expect(await readFile(join(root, spec.name), 'utf8')).toBe('wrong')
  }
  await install(root, spec, signal, async (url, opts) => {
    expect(String(url)).toMatch(
      /^https:\/\/raw\.githubusercontent\.com\/dkaraush\/tinyasr\/[0-9a-f]{40}\/models\/test\.gz$/,
    )
    expect(opts).toMatchObject({ redirect: 'error', credentials: 'omit' })
    return new Response(sample)
  })
  expect(await cached(root, spec)).toBe(true)
  expect(await readdir(root)).toEqual([spec.name])
})
test('aborts and network failures leave no temporary files', async () => {
  await expect(install(root, spec, AbortSignal.abort(), async () => new Response(sample))).rejects.toThrow()
  await expect(
    install(root, spec, new AbortController().signal, async () => new Response(null, { status: 503 })),
  ).rejects.toThrow()
  expect(await readdir(root)).toEqual([])
})
test('bundled WASM matches pinned upstream and exposes the streaming interface', async () => {
  const wasm = await readFile('assets/tinyasr/tinyasr.wasm')
  expect(createHash('sha256').update(wasm).digest('hex')).toBe(
    'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
  )
  const engine = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now: () => 0 } })
  expect(engine.exports.tinyasr_session_push).toBeTypeOf('function')
  expect(engine.exports.tinyasr_session_finish).toBeTypeOf('function')
})
test('validated IPC refuses arbitrary locations, invalid samples and oversized blocks', () => {
  const id = randomUUID()
  const start = { id, language: 'uk', download: true }
  expect(schemas['voice.start'][0].safeParse(start).success).toBe(true)
  expect(schemas['voice.start'][0].safeParse({ ...start, url: 'file:///' }).success).toBe(false)
  expect(schemas['voice.start'][0].safeParse({ ...start, language: '../' }).success).toBe(false)
  const push = schemas['voice.push'][0]
  for (const pcm of [new Float32Array([NaN]), new Float32Array(8193), new Float32Array(0), [0]]) {
    expect(push.safeParse({ id, pcm }).success).toBe(false)
  }
  expect(push.safeParse({ id, pcm: new Float32Array(2048) }).success).toBe(true)
  expect(push.safeParse({ id }).success).toBe(true)
})
test('dictation respects selection, punctuation and concurrent edits', () => {
  const selected = { value: 'Hello you!', selectionStart: 6, selectionEnd: 9 }
  expect(insertTranscript(selected, selected, 'there')).toEqual({ value: 'Hello there!', caret: 11 })
  expect(
    insertTranscript(selected, { value: 'Новый текст', selectionStart: 5, selectionEnd: 11 }, 'живой').value,
  ).toBe('Новый живой текст')
  const cursor = { value: 'Первая\n', selectionStart: 7, selectionEnd: 7 }
  expect(insertTranscript(cursor, cursor, 'Вторая').value).toBe('Первая\nВторая')
})
