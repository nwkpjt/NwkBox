import { app, utilityProcess, type WebContents, type UtilityProcess } from 'electron'
import { join } from 'node:path'
import type { Calls } from '../shared/ipc-contract'
import { assets, cached, install } from './voiceAssets'

type Session = {
  id: string
  controller: AbortController
  child?: UtilityProcess
  timer?: ReturnType<typeof setTimeout>
  busy: boolean
  ready: boolean
}

export class Dictation {
  private current?: Session
  private root = join(app.getPath('userData'), 'voice')

  constructor(contents: WebContents, entry: string) {
    const authorized = (sender: WebContents | null) =>
      !!this.current?.ready && sender === contents && !contents.isDestroyed() && contents.getURL() === entry
    contents.session.setPermissionRequestHandler((sender, permission, callback, details) => {
      callback(
        permission === 'media' &&
          authorized(sender) &&
          details.isMainFrame &&
          details.requestingUrl === entry &&
          'mediaTypes' in details &&
          details.mediaTypes?.length === 1 &&
          details.mediaTypes[0] === 'audio',
      )
    })
    contents.session.setPermissionCheckHandler(
      (sender, permission, _origin, details) =>
        permission === 'media' && authorized(sender) && details.mediaType === 'audio',
    )
    contents.on('did-start-navigation', () => this.stop())
    contents.on('render-process-gone', () => this.stop())
  }

  stop(id?: string) {
    const session = this.current
    if (!session || (id && id !== session.id)) return
    this.current = undefined
    session.controller.abort()
    clearTimeout(session.timer)
    session.child?.kill()
  }

  private arm(session: Session, ms: number) {
    clearTimeout(session.timer)
    session.timer = setTimeout(() => this.stop(session.id), ms)
  }

  private exchange(session: Session, input: unknown) {
    const child = session.child!
    this.arm(session, 30000)
    return new Promise<string>((resolve, reject) => {
      const signal = session.controller.signal
      const abort = () => {
        child.removeListener('message', receive)
        reject(Error('invalid_voice'))
      }
      const receive = (data: unknown) => {
        signal.removeEventListener('abort', abort)
        if (typeof data !== 'string') return reject(Error('invalid_voice'))
        this.arm(session, 60000)
        resolve(data)
      }
      child.once('message', receive)
      signal.addEventListener('abort', abort, { once: true })
      child.postMessage(input)
    })
  }

  async start({ id, language, download }: Calls['voice.start'][0]): Promise<Calls['voice.start'][1]> {
    this.stop()
    const session: Session = { id, controller: new AbortController(), busy: true, ready: false }
    this.current = session
    this.arm(session, 180000)
    const signal = session.controller.signal
    let failure: 'engine' | 'network' = 'engine'
    try {
      for (const spec of assets) {
        if (await cached(this.root, spec, download)) continue
        if (!download) return 'download'
        failure = 'network'
        await install(this.root, spec, signal)
      }
      failure = 'engine'
      signal.throwIfAborted()
      session.child = utilityProcess.fork(join(__dirname, 'voice.cjs'), [], { stdio: 'ignore' })
      session.child.once('exit', () => {
        if (this.current === session) this.stop()
      })
      const result = await this.exchange(session, { root: this.root, language })
      if (result === 'download') return 'download'
      if (result !== 'ready') return 'engine'
      session.ready = true
      session.busy = false
      return 'ready'
    } catch {
      return failure
    } finally {
      if (!session.ready && this.current === session) this.stop()
    }
  }

  async push({ id, pcm }: Calls['voice.push'][0]) {
    const session = this.current
    if (!session?.ready || session.id !== id || session.busy) throw Error('invalid_voice')
    session.busy = true
    try {
      const text = await this.exchange(session, pcm ?? null)
      session.busy = false
      return text
    } finally {
      if ((!pcm || session.busy) && this.current === session) this.stop()
    }
  }
}
