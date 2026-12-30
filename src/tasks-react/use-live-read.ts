import { useCallback, useEffect, useRef, useState } from 'react'
import { TaskRequestError } from './client'

export interface LiveRead<T> {
  data?: T
  error?: TaskRequestError
  reload(): void
  /** Show what a write just returned. A read still on its way cannot undo it. */
  put(data: T): void
}

const SLOW_MS = 20_000
const FAST_MS = 2_000

/**
 * Read a screen and keep it current while someone looks at it: often while
 * `busy` says work is going on, now and then otherwise, and on return to the
 * tab. A dropped connection keeps the last good copy; losing access clears it.
 */
export function useLiveRead<T>(key: string, load: (signal: AbortSignal) => Promise<T>, busy: (data: T) => boolean): LiveRead<T> {
  const [state, setState] = useState<{ key: string; data?: T; error?: TaskRequestError }>({ key })
  const latest = useRef({ load, busy })
  latest.current = { load, busy }
  const active = useRef<AbortController | null>(null)

  const reload = useCallback(() => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    latest.current.load(controller.signal).then((data) => {
      if (!controller.signal.aborted) setState({ key, data })
    }, (cause: unknown) => {
      if (controller.signal.aborted) return
      const error = cause instanceof TaskRequestError ? cause : new TaskRequestError('The connection dropped.', 0, 'network')
      const gone = [401, 403, 404].includes(error.status)
      setState((before) => ({ key, error, ...(!gone && before.key === key && before.data !== undefined ? { data: before.data } : {}) }))
    })
  }, [key])
  const put = useCallback((data: T) => {
    active.current?.abort()
    setState({ key, data })
  }, [key])

  const current: { data?: T; error?: TaskRequestError } = state.key === key ? state : {}
  const fast = current.data !== undefined && busy(current.data)
  useEffect(() => {
    reload()
    return () => active.current?.abort()
  }, [reload])
  useEffect(() => {
    const again = () => { if (!document.hidden) reload() }
    const timer = setInterval(again, fast ? FAST_MS : SLOW_MS)
    window.addEventListener('focus', again)
    window.addEventListener('online', again)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', again)
      window.removeEventListener('online', again)
    }
  }, [fast, reload])
  return { ...(current.data !== undefined ? { data: current.data } : {}), ...(current.error ? { error: current.error } : {}), reload, put }
}
