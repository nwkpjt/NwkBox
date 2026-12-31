import { validSearchEndpoint, validSourceUrl } from './search'
import { z } from 'zod'
import { safeParameter } from './parameters'

export const id = z.uuid()
const label = z.string().trim().min(1).max(512)
const seconds = z.number().positive().max(86400)
const support = z.enum(['yes', 'no', 'unknown'])
const tokens = z.int().positive().max(1_000_000_000)
const caps = z
  .strictObject({
    textInput: support,
    visionInput: support,
    fileInput: support,
    reasoning: support,
    toolCalling: support,
    streaming: support,
    temperature: support,
    topP: support,
    reasoningEfforts: z.array(label).max(100),
    contextWindow: tokens,
    maxOutputTokens: tokens,
  })
  .partial()
const params = z
  .strictObject({
    temperature: z.number().min(0).max(2),
    topP: z.number().min(0).max(1),
    maxTokens: tokens,
    effort: label,
    system: z.string().max(200000),
    timeout: seconds,
    extra: z
      .record(z.string(), z.json())
      .refine((x) => safeParameter(x) && JSON.stringify(x).length <= 65536),
  })
  .partial()
export const providerSchema = z.strictObject({
  id,
  name: label,
  baseUrl: z.string().max(2048),
  modelsPath: z.string().max(2048),
  maxField: z.enum(['max_tokens', 'max_completion_tokens']),
  includeUsage: z.boolean(),
  reasoningFields: z.array(label).max(30),
  connectTimeout: seconds,
  firstTimeout: seconds,
  idleTimeout: seconds,
  allowHttp: z.boolean(),
})
export const modelSchema = z.strictObject({
  id,
  providerId: id,
  apiId: label,
  name: z.string().max(512),
  group: z.string().max(512),
  favorite: z.boolean(),
  missing: z.boolean(),
  api: caps,
  manual: caps,
  params,
  think: z.boolean(),
  multiplier: z.number().nonnegative().optional(),
  disabled: z.array(label).max(256),
})
export const presetSchema = z.strictObject({
  id,
  name: label,
  description: z.string().max(5000),
  template: z.string().max(200000),
  params,
})
export const folderSchema = z.strictObject({ id, name: label })
const content = z.string().max(1_000_000)
export const chatSchema = z.strictObject({
  id,
  title: label,
  folderId: id.optional(),
  pinned: z.boolean(),
  archived: z.boolean(),
  updatedAt: z.iso.datetime(),
  modelId: id.optional(),
  presetId: id.optional(),
  params,
  draft: content,
  leaf: id.optional(),
})
const fileInfo = z.strictObject({
  id,
  name: label.refine((n) => !/[\\/\p{Cc}]/u.test(n) && n !== '.' && n !== '..'),
  size: z.int().nonnegative().max(10485760),
  mime: label,
})
export const attachmentSchema = fileInfo
  .extend({
    text: z.string().max(200000).optional(),
    dataUrl: z
      .string()
      .max(14000000)
      .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/)
      .optional(),
  })
  .refine((a) =>
    a.dataUrl !== undefined
      ? a.dataUrl.startsWith('data:' + a.mime + ';') && a.text === undefined
      : a.text !== undefined && !a.mime.startsWith('image/'),
  )
export const problemSchema = z.strictObject({
  kind: label,
  detail: z.string().max(16384),
  param: z.string().max(512).optional(),
})
const attachments = z.array(attachmentSchema).max(8)
const searchEndpoint = z.string().max(2048).refine(validSearchEndpoint).optional()
export const messageSchema = z.strictObject({
  sources: z
    .array(
      z.strictObject({
        title: z.string().max(180),
        url: z.string().max(2048).refine(validSourceUrl),
      }),
    )
    .max(5)
    .optional(),
  id,
  chatId: id,
  parentId: id.optional(),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(16000000),
  reasoning: z.string().max(16000000),
  attachments,
  excluded: z.boolean(),
  status: z.enum(['streaming', 'completed', 'cancelled', 'failed', 'interrupted']),
  model: z.string().max(512).optional(),
  provider: z.string().max(512).optional(),
  createdAt: z.iso.datetime(),
  usage: z
    .strictObject({
      input: z.number(),
      output: z.number(),
      cached: z.number(),
      reasoning: z.number(),
      cost: z.number(),
    })
    .partial()
    .optional(),
  error: problemSchema.optional(),
})
export const settingsSchema = z.strictObject({
  searchEndpoint,
  lang: z.enum(['ru', 'en']),
  voiceLanguage: z.enum(['ru', 'en', 'uk']).optional(),
  theme: z.enum(['light', 'dark', 'system']),
  onboarded: z.boolean(),
  send: z.enum(['enter', 'ctrl']),
  relativeTime: z.boolean(),
  sidebarWidth: z.number().min(100).max(1000),
  lastChat: id.optional(),
})
const password = z.string().min(1).max(2048)
const secret = z.strictObject({
  mode: z.enum(['session', 'os', 'vault']),
  password: password.optional(),
  credentials: z.strictObject({
    key: z
      .string()
      .max(16384)
      .regex(/^[^\r\n]*$/),
    headers: z
      .record(
        z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
        z
          .string()
          .max(16384)
          .regex(/^[^\r\n]*$/),
      )
      .refine((o) => Object.keys(o).length <= 40),
  }),
})
const send = z.strictObject({
  searchEndpoint,
  chatId: id,
  text: content,
  attachments,
  editId: id.optional(),
  retryId: id.optional(),
  confirmVision: z.boolean().optional(),
})
// A preview can estimate an image from its metadata. Sending still requires the full file.
const previewInput = send.extend({
  attachments: z
    .array(
      z.union([
        attachmentSchema,
        fileInfo.extend({
          mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
        }),
      ]),
    )
    .max(8),
})
const ids = z.array(id).min(1).max(10000)
const secretMode = z.enum(['session', 'os', 'vault', 'locked', 'none'])
const snapshot = z.strictObject({
  unsavedDrafts: z.array(id),
  providers: z.array(providerSchema),
  models: z.array(modelSchema),
  folders: z.array(folderSchema),
  presets: z.array(presetSchema),
  chats: z.array(chatSchema),
  settings: settingsSchema,
  secrets: z.record(id, secretMode),
  osAvailable: z.boolean(),
  portable: z.boolean(),
  version: label,
})
const preview = z.strictObject({
  body: z.unknown(),
  estimate: z.number(),
  limit: tokens.optional(),
  output: z.number(),
  system: z.number(),
  documents: z.number(),
  images: z.number(),
})
const empty = z.void()
export const schemas = {
  'voice.start': [
    z.strictObject({ id, language: z.enum(['ru', 'en', 'uk']), download: z.boolean() }),
    z.enum(['ready', 'download', 'engine', 'network']),
  ],
  'voice.push': [
    z.strictObject({
      id,
      pcm: z
        .instanceof(Float32Array)
        .refine((p) => p.length > 0 && p.length <= 8192 && p.every(Number.isFinite))
        .optional(),
    }),
    z.string().max(1000000),
  ],
  'voice.cancel': [id, empty],
  'app.state': [empty, snapshot],
  'app.open': [z.url({ protocol: /^https?$/ }).max(4096), empty],
  'providers.save': [z.strictObject({ provider: providerSchema, secret: secret.optional() }), empty],
  'providers.remove': [id, empty],
  'providers.cancel': [id, empty],
  'providers.connect': [id, z.array(modelSchema)],
  'secrets.unlock': [z.strictObject({ id, password }), empty],
  'secrets.remove': [id, empty],
  'settings.save': [settingsSchema, empty],
  'models.probe': [
    z.strictObject({
      id,
      kind: z.enum(['textInput', 'visionInput', 'streaming', 'reasoning']),
      effort: label.optional(),
    }),
    z.strictObject({
      support,
      reason: z.enum(['verified', 'unsupported', 'inconclusive', 'accepted']),
    }),
  ],
  'models.cancelProbe': [id, empty],
  'models.save': [modelSchema, empty],
  'models.remove': [id, empty],
  'chats.save': [chatSchema, empty],
  'chats.draft': [z.strictObject({ id, text: content }), empty],
  'chats.remove': [id, empty],
  'chats.search': [
    z.string().max(512),
    z.array(z.strictObject({ chatId: id, messageId: id.optional(), snippet: z.string() })),
  ],
  'folders.save': [folderSchema, empty],
  'folders.remove': [id, empty],
  'presets.save': [presetSchema, empty],
  'presets.remove': [id, empty],
  'messages.list': [id, z.array(messageSchema)],
  'messages.timeline': [
    id,
    z.array(messageSchema.extend({ attachments: z.array(fileInfo).max(8), unsaved: z.boolean().optional() })),
  ],
  'messages.files': [z.strictObject({ chatId: id, messageId: id, fileId: id.optional() }), attachments],
  'messages.exclude': [z.strictObject({ chatId: id, id, excluded: z.boolean() }), empty],
  'generation.start': [send, z.strictObject({ requestId: id, messageId: id })],
  'generation.cancel': [id, empty],
  'generation.savePending': [z.strictObject({ chatId: id, messageId: id }), empty],
  'generation.preview': [previewInput.extend({ chatParams: params.optional() }), preview],
  'generation.estimate': [previewInput, preview.omit({ body: true })],
  'attachments.cancel': [empty, empty],
  'attachments.extract': [
    z.strictObject({ name: label, bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength <= 10485760) }),
    attachmentSchema,
  ],
  'data.export': [z.strictObject({ format: z.enum(['markdown', 'json']), ids }), z.boolean()],
  'data.preview': [empty, z.array(z.strictObject({ id, title: label, count: z.int().nonnegative() }))],
  'data.import': [ids, z.array(id)],
  'data.backup': [empty, z.boolean()],
  'data.restore': [empty, z.boolean()],
  'data.clear': [empty, z.boolean()],
  'data.reset': [empty, z.boolean()],
} as const
