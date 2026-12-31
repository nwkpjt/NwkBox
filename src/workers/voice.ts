import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { recognizer } from './recognizer'

process.parentPort.once('message', ({ data }) => {
  let listen: ReturnType<typeof recognizer>
  try {
    listen = recognizer(data.root, readFileSync(join(__dirname, 'tinyasr', 'tinyasr.wasm')), data.language)
  } catch (error) {
    process.parentPort.postMessage(
      error instanceof Error && error.message === 'integrity' ? 'download' : 'engine',
    )
    return
  }
  process.parentPort.on('message', ({ data }) => {
    const pcm = data ? new Float32Array(data) : undefined
    process.parentPort.postMessage(listen(pcm))
  })
  process.parentPort.postMessage('ready')
})
