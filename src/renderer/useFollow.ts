import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { UIEvent, WheelEvent } from 'react'
import type { Update } from '../shared/ipc-contract'

// An index-based jump can retry after the next measurement, even if the user
// has since scrolled up. Use the real scroll range for following a live reply.
export function useFollow(update?: Update) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null)
  const [away, setAway] = useState(false)
  const [unread, setUnread] = useState(false)
  const following = useRef(true)
  const frame = useRef<number | undefined>(undefined)
  const bottom = useRef({ top: 0, width: 0, height: 0 })

  const scrollerRef = useCallback((node: HTMLElement | Window | null) => {
    setViewport(node instanceof HTMLElement ? node : null)
  }, [])
  const followEnd = useCallback(() => {
    if (!viewport || !following.current || frame.current !== undefined) return
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined
      if (!following.current) return
      viewport.scrollTop = viewport.scrollHeight
      bottom.current = { top: viewport.scrollTop, width: viewport.clientWidth, height: viewport.clientHeight }
    })
  }, [viewport])
  useLayoutEffect(() => {
    if (!viewport) return
    const observer = new ResizeObserver(followEnd)
    observer.observe(viewport)
    return () => {
      observer.disconnect()
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = undefined
    }
  }, [viewport, followEnd])
  useEffect(() => {
    if (update && !following.current) setUnread(true)
  }, [update])

  function resume() {
    following.current = true
    setAway(false)
    setUnread(false)
    followEnd()
  }
  function pause() {
    following.current = false
  }
  function onWheel(e: WheelEvent<HTMLElement>) {
    if (e.deltaY < 0 && e.currentTarget.scrollTop > 0) pause()
  }
  function onScroll({ currentTarget: el }: UIEvent<HTMLElement>) {
    const last = bottom.current
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 6) {
      bottom.current = { top: el.scrollTop, width: el.clientWidth, height: el.clientHeight }
      if (!following.current) resume()
      return
    }
    // Zoom can emit a scroll at the old offset before the new rows are
    // measured. A growing answer also changes the range without a user scroll.
    const resized = last.width !== el.clientWidth || last.height !== el.clientHeight
    if (following.current && (resized || el.scrollTop >= last.top)) {
      followEnd()
      return
    }
    pause()
    setAway(true)
  }

  return { scrollerRef, onScroll, onWheel, followEnd, resume, pause, away, unread }
}
