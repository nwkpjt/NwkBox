export type Support = 'yes' | 'no' | 'unknown'
export type ProbeKind = 'textInput' | 'visionInput' | 'streaming' | 'reasoning'
export interface ProbeResult {
  support: Support
  reason: 'verified' | 'unsupported' | 'inconclusive' | 'accepted'
}
export interface Capabilities {
  textInput?: Support
  visionInput?: Support
  fileInput?: Support
  reasoning?: Support
  toolCalling?: Support
  streaming?: Support
  temperature?: Support
  topP?: Support
  reasoningEfforts?: string[]
  contextWindow?: number
  maxOutputTokens?: number
}
export interface Params {
  temperature?: number
  topP?: number
  maxTokens?: number
  effort?: string
  system?: string
  timeout?: number
  extra?: Record<string, unknown>
}
export interface Provider {
  id: string
  name: string
  baseUrl: string
  modelsPath: string
  maxField: 'max_tokens' | 'max_completion_tokens'
  includeUsage: boolean
  reasoningFields: string[]
  connectTimeout: number
  firstTimeout: number
  idleTimeout: number
  allowHttp: boolean
}
export interface Credentials {
  key: string
  headers: Record<string, string>
}
export type SecretMode = 'session' | 'os' | 'vault'
export interface Model {
  id: string
  providerId: string
  apiId: string
  name: string
  group: string
  favorite: boolean
  missing: boolean
  api: Capabilities
  manual: Capabilities
  params: Params
  think: boolean
  multiplier?: number
  disabled: string[]
}
export interface Preset {
  id: string
  name: string
  description: string
  template: string
  params: Params
}
export interface Folder {
  id: string
  name: string
}
export interface Chat {
  id: string
  title: string
  folderId?: string
  pinned: boolean
  archived: boolean
  updatedAt: string
  modelId?: string
  presetId?: string
  params: Params
  draft: string
  leaf?: string
}
export interface Attachment {
  id: string
  name: string
  size: number
  mime: string
  text?: string
  dataUrl?: string
}
export interface Usage {
  input?: number
  output?: number
  reasoning?: number
  cached?: number
  cost?: number
}
export interface Problem {
  kind: string
  detail: string
  param?: string
}
export interface SourceLink {
  title: string
  url: string
}
export interface WebSource extends SourceLink {
  snippet: string
}
export interface Message {
  sources?: SourceLink[]
  id: string
  chatId: string
  parentId?: string
  role: 'user' | 'assistant'
  text: string
  reasoning: string
  attachments: Attachment[]
  excluded: boolean
  status: 'streaming' | 'completed' | 'cancelled' | 'failed' | 'interrupted'
  model?: string
  provider?: string
  createdAt: string
  usage?: Usage
  error?: Problem
}
export interface Settings {
  searchEndpoint?: string
  lang: 'ru' | 'en'
  voiceLanguage?: 'ru' | 'en' | 'uk'
  theme: 'light' | 'dark' | 'system'
  onboarded: boolean
  send: 'enter' | 'ctrl'
  relativeTime: boolean
  sidebarWidth: number
  lastChat?: string
}
export interface State {
  providers: Provider[]
  models: Model[]
  presets: Preset[]
  folders: Folder[]
  chats: Chat[]
  settings: Settings
}
export interface SearchHit {
  chatId: string
  messageId?: string
  snippet: string
}
export interface Send {
  searchEndpoint?: string
  chatId: string
  text: string
  attachments: Attachment[]
  editId?: string
  retryId?: string
  confirmVision?: boolean
}
export interface Preview {
  body: unknown
  estimate: number
  limit?: number
  output: number
  system: number
  documents: number
  images: number
}
