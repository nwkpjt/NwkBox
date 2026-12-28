import { utilityProcess } from 'electron'
import { join } from 'node:path'
import { ProviderError } from '../core/errors'
import { attachmentSchema } from '../shared/schemas'
import type { Attachment } from '../shared/types'

export function extract(input: { name: string; bytes: Uint8Array }) {
  return new Promise<Attachment>((resolve, reject) => {
    const child = utilityProcess.fork(join(__dirname, 'worker.cjs'), [], {
      stdio: 'ignore',
      execArgv: ['--max-old-space-size=384'],
    })
    const fail = () => reject(new ProviderError('attachment_invalid', 'File'))
    const timer = setTimeout(() => {
      fail()
      child.kill()
    }, 30000)
    child.once('exit', () => {
      clearTimeout(timer)
      fail()
    })
    child.once('message', (result) => {
      clearTimeout(timer)
      const file = attachmentSchema.safeParse(result?.attachment)
      if (file.success) resolve(file.data)
      else
        reject(
          new ProviderError(
            /^attachment_[a-z]+$/.test(result?.error) ? result.error : 'attachment_invalid',
            'File',
          ),
        )
      child.kill()
    })
    child.postMessage(input)
  })
}
