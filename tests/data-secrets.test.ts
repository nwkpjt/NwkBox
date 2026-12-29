import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Secrets } from '../src/main/secrets'

let root: string
const providerId = randomUUID()
const credentials = { key: 'test-only-value', headers: { 'X-Test': 'test-only-header' } }
const storage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret' as const,
  encryptString: vi.fn((text: string) => Buffer.from(text).reverse()),
  decryptString: (value: Buffer) => Buffer.from(value).reverse().toString(),
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nwkbox-secret-'))
  storage.encryptString.mockClear()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

it('keeps session tokens in memory, rejects untrusted IDs and returns defensive copies', () => {
  const secrets = new Secrets(root, false, storage)
  secrets.set(providerId, credentials, 'session')
  const copy = secrets.get(providerId)
  copy.key = 'changed'
  expect(secrets.get(providerId)).toEqual(credentials)
  expect(readdirSync(join(root, 'secrets'))).toEqual([])
  expect(new Secrets(root, false, storage).status(providerId)).toBe('none')
  expect(() => secrets.remove('../escape')).toThrow()
})

it('blocks OS storage on portable profiles, basic_text and unavailable keychains', () => {
  const portable = new Secrets(root, true, storage)
  expect(() => portable.set(providerId, credentials, 'os')).toThrow('os_unavailable')
  const unavailable = new Secrets(root, false, { ...storage, isEncryptionAvailable: () => false })
  expect(unavailable.osAvailable).toBe(false)
  if (process.platform === 'linux') {
    const basic = new Secrets(root, false, { ...storage, getSelectedStorageBackend: () => 'basic_text' })
    expect(() => basic.set(providerId, credentials, 'os')).toThrow('os_unavailable')
  }
  expect(storage.encryptString).not.toHaveBeenCalled()
})

it('binds OS-protected credentials to provider IDs and removes old records when switching to session', () => {
  const secrets = new Secrets(root, false, storage)
  secrets.set(providerId, credentials, 'os')
  const file = join(root, 'secrets', providerId + '.json')
  expect(readFileSync(file, 'utf8')).not.toContain(credentials.key)
  const reopened = new Secrets(root, false, storage)
  expect(reopened.get(providerId)).toEqual(credentials)
  const other = randomUUID()
  writeFileSync(join(root, 'secrets', other + '.json'), readFileSync(file))
  expect(() => reopened.get(other)).toThrow('corrupt_secret')
  reopened.set(providerId, credentials, 'session')
  expect(new Secrets(root, false, storage).status(providerId)).toBe('none')
  reopened.reset()
  expect(readdirSync(join(root, 'secrets'))).toEqual([])
})

// Several real scrypt operations can exceed the default five seconds on a busy CI worker.
it(
  'locks on restart and authenticates the password, provider identity and entire ciphertext',
  { timeout: 20000 },
  () => {
    const secrets = new Secrets(root, true, storage)
    const file = join(root, 'secrets', providerId + '.json')
    const password = 'test-only-password'
    secrets.set(providerId, credentials, 'vault', password)
    const ciphertext = readFileSync(file, 'utf8')
    for (const value of [password, credentials.key, credentials.headers['X-Test']]) {
      expect(ciphertext).not.toContain(value)
    }
    secrets.set(providerId, credentials, 'vault', password)
    const fresh = readFileSync(file, 'utf8')
    expect(fresh).not.toEqual(ciphertext)
    const reopened = new Secrets(root, true, storage)
    expect(reopened.status(providerId)).toBe('locked')
    expect(() => reopened.get(providerId)).toThrow('vault_locked')
    expect(() => reopened.unlock(providerId, 'wrong')).toThrow('vault_unlock_failed')
    expect(reopened.status(providerId)).toBe('locked')
    reopened.unlock(providerId, password)
    expect(reopened.get(providerId)).toEqual(credentials)
    const other = randomUUID()
    writeFileSync(join(root, 'secrets', other + '.json'), fresh)
    expect(() => reopened.unlock(other, password)).toThrow('vault_unlock_failed')
    const damaged = JSON.parse(fresh)
    damaged.data = Buffer.from('invalid').toString('base64')
    writeFileSync(file, JSON.stringify(damaged))
    const corrupted = new Secrets(root, true, storage)
    expect(() => corrupted.unlock(providerId, password)).toThrow('vault_unlock_failed')
    writeFileSync(file, 'broken')
    expect(() => corrupted.get(providerId)).toThrow('corrupt_secret')
    corrupted.remove(providerId)
    expect(corrupted.status(providerId)).toBe('none')
  },
)

it('keeps session credentials usable when the operating system keychain probe throws', () => {
  const secrets = new Secrets(root, false, {
    ...storage,
    isEncryptionAvailable() {
      throw new Error('keychain unavailable')
    },
  })
  expect(secrets.osAvailable).toBe(false)
  expect(() => secrets.set(providerId, credentials, 'os')).toThrow('os_unavailable')
  expect(storage.encryptString).not.toHaveBeenCalled()
  secrets.set(providerId, credentials, 'session')
  expect(secrets.get(providerId)).toEqual(credentials)
})
