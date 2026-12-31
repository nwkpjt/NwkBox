import { createContext, useContext, useLayoutEffect, useState } from 'react'
import { useWorkspace } from './workspace'
import { useT } from './ui'

export type EditState = 'clean' | 'dirty' | 'saving'

// Only share the state of the editor. Credentials and form contents stay in the form.
export const EditContext = createContext<ReturnType<typeof useEditScope> | undefined>(undefined)

export function useLeaveEditor(state: EditState) {
  const t = useT()
  const { confirm } = useWorkspace()
  return (action: () => void) => {
    if (state === 'saving') return
    if (state === 'dirty') {
      confirm(t('Отменить несохранённые изменения?', 'Discard unsaved changes?'), action, 'discard')
    } else action()
  }
}

export function useEditScope() {
  const [status, report] = useState<EditState>('clean')
  return { status, report, leave: useLeaveEditor(status) }
}

export function useEditorState(dirty: boolean, saving: boolean) {
  const report = useContext(EditContext)?.report
  const state = saving ? 'saving' : dirty ? 'dirty' : 'clean'
  useLayoutEffect(() => {
    report?.(state)
    return () => report?.('clean')
  }, [report, state])
  return useLeaveEditor(state)
}
