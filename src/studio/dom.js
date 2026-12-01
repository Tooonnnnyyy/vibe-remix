// Tiny DOM helpers shared by the studio views.

export const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/**
 * Pointer drag that survives the dragged element being re-rendered: the move
 * and up listeners live on the window, not on the element. `onMove` is only
 * called once the pointer has travelled a few pixels, so a plain click never
 * turns into a drag. Returns nothing; `onEnd(moved)` reports how it finished.
 */
export function drag(event, { onStart, onMove, onEnd, threshold = 4 }) {
  if (event.button !== 0) return
  const x0 = event.clientX
  const y0 = event.clientY
  let moved = false
  const move = (e) => {
    const dx = e.clientX - x0
    const dy = e.clientY - y0
    if (!moved) {
      if (Math.hypot(dx, dy) < threshold) return
      moved = true
      onStart?.(e)
    }
    onMove?.(e, dx, dy)
  }
  const up = (e) => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    onEnd?.(moved, e)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

// Run `fn` at most once per animation frame.
export function throttleFrame(fn) {
  let queued = false
  return () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      fn()
    })
  }
}

export const isTyping = (target) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) &&
  !(target instanceof HTMLInputElement && ['range', 'checkbox', 'button'].includes(target.type))

export function instrumentOptions(patches, families, selected) {
  return families
    .map(([family, label]) => {
      const items = patches.filter((p) => p.family === family)
      if (!items.length) return ''
      const options = items
        .map((p) => `<option value="${esc(p.id)}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}</option>`)
        .join('')
      return `<optgroup label="${esc(label)}">${options}</optgroup>`
    })
    .join('')
}
