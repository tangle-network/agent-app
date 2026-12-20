import { useLayoutEffect, useRef, useState } from 'react'

/** Define configuration options for controlling smooth text reveal animation rates */
export interface SmoothRevealOptions {
  /** Baseline reveal rate when nearly caught up. Default 90 chars/s. */
  baseCharsPerSecond?: number
  /** Extra chars/s per backlog character — the catch-up pressure. Default 5. */
  catchUpPerChar?: number
  /** Hard ceiling so giant bursts still animate. Default 2400 chars/s. */
  maxCharsPerSecond?: number
}

/** Pure reveal step: how many characters should be visible after `dtMs`.
 *  Kept for consumers that explicitly animate a character count. */
export function nextRevealCount(
  shown: number,
  targetLength: number,
  dtMs: number,
  opts: SmoothRevealOptions = {},
): number {
  if (shown >= targetLength) return targetLength
  const base = opts.baseCharsPerSecond ?? 90
  const catchUp = opts.catchUpPerChar ?? 5
  const max = opts.maxCharsPerSecond ?? 2400
  const backlog = targetLength - shown
  const rate = Math.min(max, base + backlog * catchUp)
  return Math.min(targetLength, shown + (rate * dtMs) / 1000)
}

/** Show the newest cumulative text on the next frame. Rate options remain accepted
 * for existing callers. The chat transport already batches its own events. */
export function useSmoothText(target: string, enabled: boolean, _opts?: SmoothRevealOptions): string {
  const [shown, setShown] = useState(target)
  const latest = useRef(target)
  const frame = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    latest.current = target
    if (!enabled || typeof requestAnimationFrame !== 'function') {
      setShown(target)
    } else if (frame.current === undefined && shown !== target) {
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined
        setShown(latest.current)
      })
    }
  }, [enabled, shown, target])
  useLayoutEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
  }, [])
  return enabled && target.startsWith(shown) ? shown : target
}
