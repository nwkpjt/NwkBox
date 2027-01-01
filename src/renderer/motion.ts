const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

// Measure only on a deliberate layout change. Animate the displacement, never
// width or height, so the virtual list and textarea need just one final layout.
export function captureMove(elements: (HTMLElement | null)[], axis: 'x' | 'y', anchor?: HTMLElement | null) {
  if (reduced.matches) return
  const id = 'chat-move-' + axis
  function position(node: HTMLElement) {
    const rect = (anchor ?? node).getBoundingClientRect()
    return axis === 'x' ? rect.left + rect.width / 2 : rect.top
  }
  const before = elements.flatMap((node) => (node ? [{ node, at: position(node) }] : []))
  return () => {
    if (reduced.matches) return
    for (const { node, at } of before) {
      if (!node.isConnected) continue
      for (const animation of node.getAnimations()) {
        if (animation.id === id) animation.cancel()
      }
      const delta = at - position(node)
      if (Math.abs(delta) < 2) continue
      const frames =
        axis === 'x'
          ? [{ translate: delta + 'px 0' }, { translate: '0 0' }]
          : [{ transform: 'translateY(' + delta + 'px)' }, { transform: 'translateY(0)' }]
      const move = node.animate(frames, {
        id,
        duration: axis === 'x' ? 230 : 290,
        easing: 'cubic-bezier(.24,.72,.22,1)',
      })
      const stop = () => move.cancel()
      reduced.addEventListener('change', stop)
      move.oncancel = move.onfinish = () => reduced.removeEventListener('change', stop)
    }
  }
}
