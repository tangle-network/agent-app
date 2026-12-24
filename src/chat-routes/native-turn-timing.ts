/** Serializable route observations transferred to the existing native admission owner. */
import type { NativeTurnTimingFacts } from '../turn-trace/turn-facts'
export type { NativeTurnTimingFacts } from '../turn-trace/turn-facts'

export interface NativeCompletionHandoffOptions {
  /** Persist on the existing admission, keyed by turnStreamId. Initial origin must survive before handoff. */
  persistTimingFacts?(facts: NativeTurnTimingFacts): Promise<void>
  /** The durable owner's projection lease (preset-cloudflare `createNativeCompletionOwner().register()` passes its own).
   *  The route renews it on each event it forwards and every 5 s the box is quiet, and ends it when its stream ends. */
  projection?: NativeCompletionProjection
}

/** A lease that says a request still projects a handed-off turn. While it holds, the owner leaves a finished turn to that
 *  request; once it lapses or ends, the owner writes the answer itself. */
export interface NativeCompletionProjection {
  /** The request still forwards the turn's events. Safe to call on every event: the owner limits its writes. */
  renew(): Promise<void>
  /** The request stopped forwarding the turn: its stream ended, failed or was cancelled. */
  end(): Promise<void>
}

/** How often a route renews a handed-off turn's projection lease while no event arrives. */
export const NATIVE_PROJECTION_RENEW_INTERVAL_MS = 5_000

export interface NativeTimingTransfer {
  snapshot(): NativeTurnTimingFacts
  register(options?: NativeCompletionHandoffOptions): Promise<void>
  note(): Promise<void>
  flush(): Promise<void>
}

/** Initial registration is fail-closed. Later observations are serialized and waitUntil-tracked by the route. */
export function createNativeTimingTransfer(
  read: () => NativeTurnTimingFacts,
  onError: (error: unknown) => void,
): NativeTimingTransfer {
  let persist: NativeCompletionHandoffOptions['persistTimingFacts']
  let pending = Promise.resolve()
  return {
    snapshot: () => ({ ...read() }),
    async register(options) {
      if (!options?.persistTimingFacts) return
      await options.persistTimingFacts({ ...read() })
      persist = options.persistTimingFacts
    },
    note() {
      if (!persist) return pending
      const snapshot = { ...read() }
      const write = persist
      pending = pending.then(() => write(snapshot)).catch(onError)
      return pending
    },
    flush: () => pending,
  }
}
