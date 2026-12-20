/** Deliver an ordered batch on the next paint. Closing the source drains the last batch,
 * including work queued while animation frames were suspended. */
export function frameBuffer<T>(deliver: (items: T[]) => void) {
  let pending: T[] = []
  let frame: number | undefined
  function flush() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    const items = pending
    pending = []
    if (items.length) deliver(items)
  }
  return {
    push(item: T) {
      pending.push(item)
      if (typeof requestAnimationFrame !== 'function') flush()
      else if (frame === undefined) frame = requestAnimationFrame(flush)
    },
    flush,
  }
}
