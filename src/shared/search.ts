// Keep renderer validation and the main process on the same URL contract.
export const searchQueryLimit = 2000
// Stable identifiers keep the consented recipients explicit in settings and IPC.
export const defaultSearch = 'mwmbl+wikipedia'

export function builtInSearch(value: string): value is typeof defaultSearch | 'mwmbl' {
  return value === defaultSearch || value === 'mwmbl'
}

function httpUrl(value: string) {
  if (value.length > 2048 || !/^https?:\/\/[^/]/i.test(value) || /[\s\\\p{Cc}]/u.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password && url.href.length <= 2048) return url
  } catch {
    return
  }
}

export function validSourceUrl(value: string): boolean {
  return !!httpUrl(value)
}

export function validSearchEndpoint(value: string): boolean {
  if (builtInSearch(value)) return true
  const url = httpUrl(value)
  if (!url || /[?#]/.test(value)) return false
  return (
    url.protocol === 'https:' ||
    url.hostname === 'localhost' ||
    url.hostname === '[::1]' ||
    /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
  )
}
