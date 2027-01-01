import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { UIEvent, WheelEvent } from 'react'
import type { Update } from '../shared/ipc-contract'

function position(el: HTMLElement) {
  return { top: el.scrollTop, width: el.clientWidth, height: el.clientHeight, extent: el.scrollHeight }
}

// An index-based jump can retry after the next measurement, even if the user
// has since scrolled up. Use the real scroll range for following a live reply.
export function useFollow(update?: Update) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null)
  const [away, setAway] = useState(false)
  const [unread, setUnread] = useState(false)
  const following = useRef(true)
  const frame = useRef<number | undefined>(undefined)
  const bottom = useRef<ReturnType<typeof position>>(undefined)

  const scrollerRef = useCallback((node: HTMLElement | Window | null) => {
    setViewport(node instanceof HTMLElement ? node : null)
  }, [])
  const followEnd = useCallback(() => {
    if (!viewport || !following.current || frame.current !== undefined) return
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined
      if (!following.current) return
      viewport.scrollTop = viewport.scrollHeight
      bottom.current = position(viewport)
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
    if (!e.ctrlKey && e.deltaY < 0 && e.currentTarget.scrollTop > 0) pause()
  }
  function onScroll({ currentTarget: el }: UIEvent<HTMLElement>) {
    const last = bottom.current
    const current = position(el)
    if (current.extent - current.top - current.height <= 6) {
      bottom.current = current
      if (!following.current) resume()
      return
    }
    // Zoom changes the viewport. Replacing the list's estimated row heights
    // can also clamp scrollTop before the final answer has been measured.
    const remeasured =
      !last ||
      current.width !== last.width ||
      current.height !== last.height ||
      current.extent !== last.extent
    if (following.current && (remeasured || current.top >= last.top)) {
      followEnd()
      return
    }
    pause()
    setAway(true)
  }

  return { scrollerRef, onScroll, onWheel, followEnd, resume, pause, away, unread }
}
