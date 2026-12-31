export type Selection = { value: string; selectionStart: number; selectionEnd: number }
export function insertTranscript(original: Selection, now: Selection, transcript: string) {
  const { value, selectionStart } = now
  // Never delete text selected or typed while recording.
  const [start, end] =
    original.value === value
      ? [original.selectionStart, original.selectionEnd]
      : [selectionStart, selectionStart]
  const before = value.slice(0, start)
  const after = value.slice(end)
  const prefix = before + (/\S$/.test(before) ? ' ' : '') + transcript
  const space = /^[^\s.,;:!?…)\]}]/.test(after) ? ' ' : ''
  return { value: prefix + space + after, caret: prefix.length }
}
