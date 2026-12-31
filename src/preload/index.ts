import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge, Calls, Update } from '../shared/ipc-contract'

function method<K extends keyof Calls>(channel: K) {
  return (input: Calls[K][0]) => ipcRenderer.invoke(channel, input)
}
const bridge: Bridge = {
  voice: {start:method('voice.start'),push:method('voice.push'),cancel:method('voice.cancel')},
  app: { state: method('app.state'), open: method('app.open') },
  settings: { save: method('settings.save') },
  providers: {
    save: method('providers.save'),
    connect: method('providers.connect'),
    cancel: method('providers.cancel'),
    remove: method('providers.remove'),
  },
  secrets: { unlock: method('secrets.unlock'), remove: method('secrets.remove') },
  models: {
    save: method('models.save'),
    remove: method('models.remove'),
    probe: method('models.probe'),
    cancelProbe: method('models.cancelProbe'),
  },
  chats: {
    draft: method('chats.draft'),
    save: method('chats.save'),
    remove: method('chats.remove'),
    search: method('chats.search'),
  },
  folders: { save: method('folders.save'), remove: method('folders.remove') },
  presets: { save: method('presets.save'), remove: method('presets.remove') },
  messages: {
    list: method('messages.list'),
    timeline: method('messages.timeline'),
    files: method('messages.files'),
    exclude: method('messages.exclude'),
  },
  generation: {
    start: method('generation.start'),
    cancel: method('generation.cancel'),
    savePending: method('generation.savePending'),
    preview: method('generation.preview'),
    estimate: method('generation.estimate'),
    onEvent(callback: (update: Update) => void) {
      const handle = (_: Electron.IpcRendererEvent, update: Update) => callback(update)
      ipcRenderer.on('generation.event', handle)
      return () => ipcRenderer.off('generation.event', handle)
    },
  },
  attachments: { cancel: method('attachments.cancel'), extract: method('attachments.extract') },
  data: {
    export: method('data.export'),
    preview: method('data.preview'),
    import: method('data.import'),
    backup: method('data.backup'),
    restore: method('data.restore'),
    clear: method('data.clear'),
    reset: method('data.reset'),
  },
}
contextBridge.exposeInMainWorld('nwk', bridge)
