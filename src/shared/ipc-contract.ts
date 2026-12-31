import type {
  State,
  SecretMode,
  Problem,
  Provider,
  Credentials,
  Model,
  ProbeKind,
  ProbeResult,
  Chat,
  Settings,
  Folder,
  Preset,
  Message,
  SearchHit,
  Send,
  Params,
  Preview,
  Attachment,
} from './types'

export type Result<T> = { ok: true; value: T } | { ok: false; error: Problem }
export type Snapshot = State & {
  unsavedDrafts: string[]
  portable: boolean
  osAvailable: boolean
  secrets: Record<string, SecretMode | 'locked' | 'none'>
  version: string
}
export type TimelineMessage = Message & { unsaved?: boolean }
export type Update = { requestId: string; message: Message }
export type SecretInput = { mode: SecretMode; credentials: Credentials; password?: string }
export type Transfer = { id: string; title: string; count: number }
export interface Calls {
  'voice.start': [
    { id: string; language: 'ru' | 'en' | 'uk'; download: boolean },
    'ready' | 'download' | 'engine' | 'network',
  ]
  'voice.push': [{ id: string; pcm?: Float32Array }, string]
  'voice.cancel': [string, void]
  'app.state': [void, Snapshot]
  'app.open': [string, void]
  'settings.save': [Settings, void]
  'providers.save': [{ provider: Provider; secret?: SecretInput }, void]
  'providers.remove': [string, void]
  'providers.cancel': [string, void]
  'providers.connect': [string, Model[]]
  'secrets.unlock': [{ id: string; password: string }, void]
  'secrets.remove': [string, void]
  'models.probe': [{ id: string; kind: ProbeKind; effort?: string }, ProbeResult]
  'models.cancelProbe': [string, void]
  'models.save': [Model, void]
  'models.remove': [string, void]
  'chats.save': [Chat, void]
  'chats.draft': [{ id: string; text: string }, void]
  'chats.remove': [string, void]
  'chats.search': [string, SearchHit[]]
  'folders.save': [Folder, void]
  'folders.remove': [string, void]
  'presets.save': [Preset, void]
  'presets.remove': [string, void]
  'messages.list': [string, Message[]]
  'messages.timeline': [string, TimelineMessage[]]
  'messages.files': [{ chatId: string; messageId: string; fileId?: string }, Attachment[]]
  'messages.exclude': [{ chatId: string; id: string; excluded: boolean }, void]
  'generation.start': [Send, { requestId: string; messageId: string }]
  'generation.cancel': [string, void]
  'generation.savePending': [{ chatId: string; messageId: string }, void]
  'generation.estimate': [Send, Omit<Preview, 'body'>]
  'generation.preview': [Send & { chatParams?: Params }, Preview]
  'attachments.cancel': [void, void]
  'attachments.extract': [{ name: string; bytes: Uint8Array }, Attachment]
  'data.export': [{ format: 'markdown' | 'json'; ids: string[] }, boolean]
  'data.preview': [void, Transfer[]]
  'data.import': [string[], string[]]
  'data.backup': [void, boolean]
  'data.restore': [void, boolean]
  'data.clear': [void, boolean]
  'data.reset': [void, boolean]
}
type Group = keyof Calls extends `${infer G}.${string}` ? G : never
export type Bridge = {
  [G in Group]: {
    [K in keyof Calls as K extends `${G}.${infer M}` ? M : never]: (
      input: Calls[K][0],
    ) => Promise<Result<Calls[K][1]>>
  }
} & { generation: { onEvent: (callback: (event: Update) => void) => () => void } }
declare global {
  interface Window {
    nwk: Bridge
  }
}
