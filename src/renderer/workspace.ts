import { createContext, useContext } from 'react'
import type { Snapshot, Result } from '../shared/ipc-contract'
import type { Chat, Settings, Model, Problem } from '../shared/types'
export const api = window.nwk
export type Tab =
  'providers' | 'models' | 'presets' | 'interface' | 'data' | 'security' | 'shortcuts' | 'about'
export interface Workspace {
  state: Snapshot
  chat?: Chat
  model?: Model
  connected: Set<string>
  connection: (id: string, status: boolean) => void
  refresh: () => Promise<void>
  settings: (patch: Partial<Settings>) => Promise<boolean>
  saveDraft: (text: string) => Promise<void>
  saveChat: (patch: Partial<Chat>) => Promise<boolean>
  newChat: (modelId?: string) => Promise<void>
  openChat: (id: string, messageId?: string) => Promise<void>
  setup: (tab: Tab) => void
  check: <T>(result: Result<T>) => result is { ok: true; value: T }
  fail: (error: Problem) => void
  confirm: (label: string, action: () => void, kind?: 'discard') => void
}
export const WorkspaceContext = createContext<Workspace | null>(null)
export function useWorkspace() {
  return useContext(WorkspaceContext)!
}
