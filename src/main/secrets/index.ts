import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Credentials, SecretMode } from '../../shared/types'

type Storage = Pick<
  Electron.SafeStorage,
  'getSelectedStorageBackend' | 'isEncryptionAvailable' | 'encryptString' | 'decryptString'
>

const credentialsSchema = z.strictObject({
  key: z.string(),
  headers: z.record(z.string(), z.string()),
})
const encrypted = z.discriminatedUnion('mode', [
  z.strictObject({ version: z.literal(1), mode: z.literal('os'), data: z.base64() }),
  z.strictObject({
    version: z.literal(1),
    mode: z.literal('vault'),
    salt: z.base64().length(24),
    nonce: z.base64().length(16),
    tag: z.base64().length(24),
    data: z.base64(),
  }),
])
const maxRecordBytes = 1024 * 1024

function derive(password: string, salt: Buffer) {
  if (!password || password.length > 4096) throw new Error('vault_password')
  return scryptSync(password, salt, 32, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 ** 2 })
}

function seal(id: string, password: string, credentials: Credentials) {
  const salt = randomBytes(16)
  const nonce = randomBytes(12)
  const key = derive(password, salt)
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from('NwkBox:1:' + id))
    const data = Buffer.concat([cipher.update(JSON.stringify(credentials)), cipher.final()])
    return {
      version: 1,
      mode: 'vault',
      data: data.toString('base64'),
      salt: salt.toString('base64'),
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    }
  } finally {
    key.fill(0)
  }
}

export class Secrets {
  private readonly directory: string
  private readonly cache = new Map<string, { mode: SecretMode; credentials: Credentials }>()

  constructor(
    root: string,
    private portable: boolean,
    private storage: Storage,
  ) {
    this.directory = join(root, 'secrets')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    if (!lstatSync(this.directory).isDirectory()) throw new Error('unsafe_secret_directory')
  }

  get osAvailable() {
    try {
      if (this.portable || !this.storage.isEncryptionAvailable()) return false
      if (process.platform === 'win32' || process.platform === 'darwin') return true
      const allowed = ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']
      return process.platform === 'linux' && allowed.includes(this.storage.getSelectedStorageBackend())
    } catch {
      // app.state must remain available even if the native keychain is offline.
      return false
    }
  }

  private path(id: string) {
    return join(this.directory, z.uuid().parse(id) + '.json')
  }

  private read(id: string) {
    const file = this.path(id)
    if (!existsSync(file)) return
    try {
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size > maxRecordBytes) throw new Error()
      return encrypted.parse(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      throw new Error('corrupt_secret')
    }
  }

  status(id: string): SecretMode | 'locked' | 'none' {
    const cached = this.cache.get(id)
    if (cached) return cached.mode
    try {
      const record = this.read(id)
      if (!record) return 'none'
      return record.mode === 'vault' ? 'locked' : 'os'
    } catch {
      // Keep the app usable so a damaged record can be replaced or removed.
      return 'locked'
    }
  }

  get(id: string): Credentials {
    const cached = this.cache.get(id)
    if (cached) return structuredClone(cached.credentials)
    const record = this.read(id)
    if (!record) return { key: '', headers: {} }
    if (record.mode === 'vault') throw new Error('vault_locked')
    if (!this.osAvailable) throw new Error('os_unavailable')
    try {
      const plain = this.storage.decryptString(Buffer.from(record.data, 'base64'))
      const payload = JSON.parse(plain)
      if (payload.id !== id) throw new Error()
      return credentialsSchema.parse(payload.credentials)
    } catch {
      throw new Error('corrupt_secret')
    }
  }

  set(id: string, credentials: Credentials, mode: SecretMode, password = '') {
    const file = this.path(id)
    const values = credentialsSchema.parse(credentials)
    if (mode === 'session') {
      this.remove(id)
      this.cache.set(id, { mode, credentials: values })
      return
    }
    if (mode === 'os' && !this.osAvailable) throw new Error('os_unavailable')
    const record =
      mode === 'os'
        ? {
            version: 1,
            mode,
            data: this.storage.encryptString(JSON.stringify({ id, credentials: values })).toString('base64'),
          }
        : seal(id, password, values)
    const contents = JSON.stringify(record)
    if (Buffer.byteLength(contents) > maxRecordBytes) throw new Error('secret_too_large')
    const temp = file + '.' + randomUUID()
    try {
      writeFileSync(temp, contents, { mode: 0o600, flag: 'wx', flush: true })
      renameSync(temp, file)
    } finally {
      rmSync(temp, { force: true })
    }
    this.cache.delete(id)
    if (mode === 'vault') this.cache.set(id, { mode, credentials: values })
  }

  unlock(id: string, password: string) {
    const record = this.read(id)
    if (record?.mode !== 'vault') throw new Error('vault_missing')
    const key = derive(password, Buffer.from(record.salt, 'base64'))
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.nonce, 'base64'), {
        authTagLength: 16,
      })
      decipher.setAAD(Buffer.from('NwkBox:1:' + id))
      decipher.setAuthTag(Buffer.from(record.tag, 'base64'))
      const bytes = Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()])
      const credentials = credentialsSchema.parse(JSON.parse(bytes.toString('utf8')))
      this.cache.set(id, { mode: 'vault', credentials })
    } catch {
      throw new Error('vault_unlock_failed')
    } finally {
      key.fill(0)
    }
  }

  remove(id: string) {
    rmSync(this.path(id), { force: true })
    this.cache.delete(id)
  }

  reset() {
    this.cache.clear()
    for (const name of readdirSync(this.directory)) {
      if (name.endsWith('.json') && z.uuid().safeParse(name.slice(0, -5)).success) {
        rmSync(join(this.directory, name))
      }
    }
  }
}
