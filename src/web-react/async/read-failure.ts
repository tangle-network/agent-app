/**
 * Why a read failed, in the few facts a notice, a retry and a log need, and
 * when it is worth reading again. React-free, so a poll can use it too.
 */

/** Never holds the answer's own text. */
export interface ReadFailure {
  /** The address that was read, which also tells one failing read from another. */
  path: string
  /** 0 when no answer came. */
  status: number
  /** The server's code, or `offline`, `timeout`, `network` or `unreadable` when no answer came. */
  code: string | null
  retryAfterMs?: number
  /** When it is tried again without anybody asking, epoch ms. */
  nextAt?: number
  /** It is being read again now. */
  trying?: boolean
}

/** Reads the facts off anything a load threw. `AsyncRequestError` carries them; so does any error with `status`, `code` or `retryAfterMs`. */
export function readFailure(cause: unknown, path: string): ReadFailure {
  const { status, code, retryAfterMs } = (cause && typeof cause === 'object' ? cause : {}) as { status?: unknown; code?: unknown; retryAfterMs?: unknown }
  const answered = typeof status === 'number' && status > 0 ? status : 0
  return {
    path,
    status: answered,
    code: typeof code === 'string' && /^[A-Za-z][\w.:-]{0,47}$/.test(code) ? code
      : answered ? null
      : typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline'
      : cause instanceof DOMException && cause.name === 'TimeoutError' ? 'timeout'
      : cause instanceof TypeError ? 'network' : 'unreadable',
    ...(typeof retryAfterMs === 'number' && { retryAfterMs }),
  }
}

/** The waits before each read nobody asked for. After the last one only a person tries again. */
const WAITS = [2_000, 6_000, 15_000, 30_000, 60_000, 60_000]

/** A 429 counts against the person, not the address: once one read is refused for it, none is repeated before this. */
let refusedUntil = 0

/** Whether reading again without being asked can help. A refusal that names the reader or the record stays as it is. */
export function canRepairRead({ status, code }: ReadFailure, tries: number): boolean {
  return tries <= WAITS.length
    && (status === 0 ? code !== 'unreadable' : status === 408 || status === 425 || status === 429 || status >= 500)
}

/** How long to wait before reading again after `tries` failures in a row, or undefined when reading again cannot help. */
export function readRepairWait(failure: ReadFailure, tries: number): number | undefined {
  const { status, retryAfterMs = 0 } = failure
  if (status === 429) refusedUntil = Math.max(refusedUntil, Date.now() + retryAfterMs)
  const wait = canRepairRead(failure, tries) ? WAITS[tries - 1] : undefined
  return wait === undefined ? undefined : Math.max(wait, retryAfterMs, refusedUntil - Date.now())
}

/** The reason in plain words, or nothing where the record gives none a person could use. */
export function readFailureReason({ status, code }: ReadFailure): string | undefined {
  if (code === 'offline') return 'You are offline.'
  if (code === 'network') return 'The connection dropped.'
  if (code === 'timeout') return 'No answer came in time.'
  if (status === 401) return 'You are signed out.'
  if (status === 403) return 'Your account cannot open it.'
  if (status === 404 || status === 410) return 'It is not on record.'
  if (status === 429) return 'Too much was asked for in a short time.'
  if (status >= 500) return 'Something failed on our side.'
}
