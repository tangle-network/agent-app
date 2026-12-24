/**
 * Resumable chat turns — the router-path answer to "streams resume on
 * disconnect" (issue #27). A turn's loop events are teed into a store as they
 * stream; the turn keeps running under `ctx.waitUntil` when the client drops;
 * a reconnecting client replays the buffered tail by sequence number and
 * keeps following until the turn completes.
 *
 *   POST /chat/stream            → pumpBufferedTurn(...) + live NDJSON
 *   GET  /chat/stream/:turnId    → replayTurnEvents({ fromSeq }) → NDJSON
 *
 * Storage is a structural seam ({@link TurnEventStore}); a D1 implementation
 * ships here because that's what Cloudflare products have (KV is unsuitable:
 * eventually consistent cross-isolate). Per-token deltas would mean hundreds
 * of rows per turn, so consecutive text/reasoning deltas are coalesced within
 * a flush window before they are persisted — replay yields slightly chunkier
 * deltas with identical concatenation.
 */

export type TurnStatus = 'running' | 'complete' | 'error'

/** A running row is a renewable lease, not permanent truth. If the process
 *  driving a turn dies before writing a terminal status, reconnect discovery
 *  must eventually stop returning that abandoned row. */
export const DEFAULT_RUNNING_TURN_LEASE_MS = 5 * 60_000

/** Keep a healthy turn's lease comfortably ahead of expiry without turning
 *  per-token streaming into status-write traffic. */
export const DEFAULT_RUNNING_TURN_RENEW_INTERVAL_MS = 30_000

/** Represent a buffered turn event with a sequence number and serialized event data */
export interface BufferedTurnEvent {
  seq: number
  /** The serialized event line (JSON string, no trailing newline). */
  event: string
}

/** Manage and query turn events and their lifecycle statuses within a scoped event store */
export interface TurnEventStore {
  /**
   * Append rows while the turn is live. Implementations must ignore rows that
   * arrive after `setStatus` publishes `complete` or `error`; the terminal
   * status is the replay fence for a detached live projection.
   */
  append(turnId: string, events: BufferedTurnEvent[]): Promise<void>
  read(turnId: string, fromSeq: number): Promise<BufferedTurnEvent[]>
  /** Record turn lifecycle. `scopeId` (a thread/session id) is optional and lets
   *  {@link TurnEventStore.listRunning} rediscover this turn after a client reload
   *  loses the turnId; stores that don't track scope ignore it. */
  setStatus(turnId: string, status: TurnStatus, scopeId?: string, options?: TurnStatusWriteOptions): Promise<void>
  getStatus(turnId: string): Promise<TurnStatus | null>
  /** Unexpired running turnIds for a scope, newest first — so a reloaded client
   *  (clientRunId lost) can find and resume the in-flight turn without reviving
   *  a row abandoned by a dead process. Optional: a store records it only if
   *  `setStatus` was given a `scopeId`. */
  listRunning?(scopeId: string): Promise<string[]>
  /** Remove one turn's buffered events and keep its status, so a genuine
   *  re-stream after a crash starts at seq 0 without interleaving orphaned
   *  rows. `runDetachedTurn` requires it to recover a `running` turn. */
  resetEvents?(turnId: string): Promise<void>
  /** Explicitly remove one turn's events and status. Optional so existing
   *  custom stores remain source-compatible; the built-in D1 and memory stores
   *  provide it. */
  deleteTurn?(turnId: string): Promise<void>
  /** Remove terminal turns whose status was updated before `before` (Unix
   *  milliseconds or a Date). Running turns are never eligible. */
  pruneTerminalTurns?(before: number | Date): Promise<number>
  /** Running turns last renewed before `before` (Unix ms), oldest first, at most
   *  `limit`: the candidates {@link settleOrphanedTurns} settles. */
  listStaleRunning?(before: number, limit: number): Promise<StaleRunningTurn[]>
  /** The last `count` events of a turn, newest first; a bounded read of the tail. */
  readTail?(turnId: string, count: number): Promise<BufferedTurnEvent[]>
}

/** A running turn nothing has renewed since `updatedAt`. */
export interface StaleRunningTurn {
  turnId: string
  scopeId: string | null
  /** Unix ms of the last status write. */
  updatedAt: number
  /** Set on a plan follow-up claim (`createD1PlanFollowUpGate`), which keeps its own staleness and does not renew. */
  leaseToken?: string | null
}

/**
 * Settling a stream nothing produces any more. A sweep that ends an orphaned
 * stream must not move it in time, since reports place a stream by its update
 * time, and must not end one whose producer came back meanwhile.
 */
export interface TurnStatusWriteOptions {
  /** Keep the row's update time; a new row still takes the current time. */
  preserveUpdatedAt?: boolean
  /** Write only when the row is still `running` and was last updated before this time (Unix ms). */
  onlyIfRunningBefore?: number
}

/** Configure running-turn lease evaluation. The clock is injectable so store
 *  contract tests do not sleep. Keep the default in production unless a
 *  deployment also tunes the buffer's renewal interval. */
export interface TurnEventStoreOptions {
  runningTurnLeaseMs?: number
  now?: () => number
}

// ── coalescing ────────────────────────────────────────────────────────────

type AnyRecord = Record<string, unknown>

function deltaTypeOf(ev: unknown): 'text' | 'reasoning' | null {
  const e = ev as AnyRecord | null
  if (!e || typeof e !== 'object') return null
  const inner = (e.kind === 'event' ? (e.event as AnyRecord | undefined) : e) as AnyRecord | undefined
  if (!inner || typeof inner !== 'object') return null
  if ((inner.type === 'text' || inner.type === 'reasoning') && typeof inner.text === 'string') {
    return inner.type
  }
  return null
}

function innerOf(ev: unknown): AnyRecord | null {
  const e = ev as AnyRecord | null
  if (!e || typeof e !== 'object') return null
  const inner = (e.kind === 'event' ? e.event : e) as AnyRecord | undefined
  return inner && typeof inner === 'object' ? inner : null
}

/**
 * The key of a live-state event whose latest value supersedes earlier ones:
 * the model-processing heartbeat, and a harness's raw update of a text or
 * reasoning part (it carries the part's whole state, keyed by part id). Null
 * for every other event.
 *
 * A raw update arrives in two shapes: an agent-runtime harness nests the
 * harness event under `data.event`; a sandbox prompt stream forwards the box's
 * part update as `data` itself (`{ type: 'reasoning', part: { id } }`).
 */
function liveStateKeyOf(ev: unknown): string | null {
  const inner = innerOf(ev)
  if (!inner) return null
  if (inner.type === 'model-processing') return 'model-processing'
  if (inner.type !== 'raw') return null
  const data = inner.data as AnyRecord | undefined
  const raw = (data?.event as AnyRecord | undefined) ?? data
  const part = raw?.part as AnyRecord | undefined
  if ((raw?.type === 'text' || raw?.type === 'reasoning') && typeof part?.id === 'string') return `raw:${part.id}`
  return null
}

/** A sandbox `token` event's text: the box's model token, which the visible `text` delta repeats. Null otherwise. */
function tokenValueOf(ev: unknown): string | null {
  const inner = innerOf(ev)
  if (inner?.type !== 'token') return null
  const value = (inner.data as AnyRecord | undefined)?.value
  return typeof value === 'string' ? value : null
}

/** Whether an event only projects live progress, so it may wait for the flush window and be coalesced. */
export function isLiveProgressEvent(ev: unknown): boolean {
  return deltaTypeOf(ev) !== null || liveStateKeyOf(ev) !== null || tokenValueOf(ev) !== null
}

/**
 * Merge text and reasoning deltas of the same type into one event, across the
 * live-state events a harness interleaves with them, and keep only the latest
 * of each live-state event. A reasoning model streams three events per token
 * (its raw part update, a model-processing heartbeat and the delta); merging
 * only adjacent deltas wrote all three as rows (1.63 M rows in a
 * day, 59,659 in one turn). A sandbox stream adds a `token` event before each
 * text delta; tokens merge into one event of their own and do not break the
 * text run they repeat. Any other event is a boundary nothing merges across.
 * Concatenation-preserving: replaying the coalesced stream produces the same
 * accumulated text and tokens, and the latest state of every part.
 */
export function coalesceDeltas(events: unknown[]): unknown[] {
  const out: unknown[] = []
  let run: { type: 'text' | 'reasoning'; index: number } | null = null
  let tokens: number | null = null
  let stateSlots = new Map<string, number>()
  for (const ev of events) {
    const token = tokenValueOf(ev)
    if (token !== null) {
      if (tokens === null) {
        out.push(ev)
        tokens = out.length - 1
      } else {
        const merged = JSON.parse(JSON.stringify(out[tokens])) as AnyRecord
        const data = innerOf(merged)!.data as AnyRecord
        data.value = String(data.value) + token
        out[tokens] = merged
      }
      continue
    }
    const type = deltaTypeOf(ev)
    if (type) {
      if (run && run.type === type && innerOf(out[run.index])!.partId === innerOf(ev)!.partId
          && innerOf(out[run.index])!.speaker === innerOf(ev)!.speaker) {
        const merged = JSON.parse(JSON.stringify(out[run.index])) as AnyRecord
        innerOf(merged)!.text = String(innerOf(out[run.index])!.text) + String(innerOf(ev)!.text)
        out[run.index] = merged
      } else {
        out.push(ev)
        run = { type, index: out.length - 1 }
      }
      continue
    }
    const key = liveStateKeyOf(ev)
    if (key) {
      const slot = stateSlots.get(key)
      if (slot === undefined) {
        out.push(ev)
        stateSlots.set(key, out.length - 1)
      } else {
        out[slot] = ev
      }
      continue
    }
    out.push(ev)
    run = null
    tokens = null
    stateSlots = new Map()
  }
  return out
}

function asPartUpdate(ev: unknown): { partId: unknown; delta: unknown } | null {
  const e = ev as AnyRecord | null
  if (!e || typeof e !== 'object' || e.type !== 'message.part.updated') return null
  const data = e.data as AnyRecord | undefined
  if (!data || typeof data !== 'object') return null
  const part = data.part as AnyRecord | undefined
  const partId = part?.id ?? data.partId ?? part?.partId ?? null
  return { partId, delta: data.delta }
}

/**
 * Coalesce consecutive `message.part.updated` deltas for the SAME part into one
 * event. agent-runtime products stream `ChatStreamEvent` NDJSON
 * (`{type:'message.part.updated', data:{part, delta}}`); pumped through the
 * buffer with the default tool-loop coalescer, every per-token delta persists as
 * its own row because that coalescer never recognizes the shape. Pass this as
 * {@link PumpBufferedTurnOptions.coalesce} instead.
 *
 * Concatenation-preserving for BOTH consumer styles: the merged event keeps the
 * LATEST event's `data.part` (already the cumulative accumulation) and sets
 * `data.delta` to the concatenation of the merged deltas, so a client that
 * appends `delta` and one that reads the cumulative `part` both reconstruct the
 * identical final text.
 */
export function coalesceChatStreamEvents(events: unknown[]): unknown[] {
  const out: unknown[] = []
  for (const ev of events) {
    const cur = asPartUpdate(ev)
    const prevEv = out[out.length - 1]
    const prev = prevEv ? asPartUpdate(prevEv) : null
    if (cur && prev && cur.partId != null && cur.partId === prev.partId) {
      // Base the merged row on the latest event (its `part` is the most complete
      // accumulation); carry forward the summed delta.
      const merged = JSON.parse(JSON.stringify(ev)) as AnyRecord
      ;(merged.data as AnyRecord).delta = String(prev.delta ?? '') + String(cur.delta ?? '')
      out[out.length - 1] = merged
      continue
    }
    out.push(ev)
  }
  return out
}

// ── buffering core (the tap) ────────────────────────────────────────────────

/** Define options for buffering and flushing turn events with optional live client delivery and event coalescing */
export interface BufferedTurnOptions {
  store: TurnEventStore
  turnId: string
  /** Deliver one serialized line to the live client. Throwing here (client
   *  disconnected) does NOT stop buffering — events keep persisting. */
  write?: (line: string) => Promise<void> | void
  /** Flush buffered events to the store at most this often. Default 400ms. */
  flushIntervalMs?: number
  /** Flush window once a durable owner has taken the turn ({@link BufferedTurnTap.detach}). Live-progress events
   *  wait for it; any other event flushes at once, after them. Default 2000ms. */
  detachedFlushIntervalMs?: number
  /** Per-flush coalescer. Default {@link coalesceDeltas} (tool-loop text/reasoning
   *  deltas). agent-runtime products streaming `ChatStreamEvent` pass
   *  {@link coalesceChatStreamEvents} so per-token deltas don't each persist as a
   *  row. Must be concatenation-preserving. */
  coalesce?: (events: unknown[]) => unknown[]
  /** Optional scope (thread/session id) recorded with the turn status, so
   *  {@link TurnEventStore.listRunning} can find this turn after a reload. */
  scopeId?: string
  /** How often to renew the running-turn lease while a producer is alive.
   *  The timer is backed up by event-driven renewal when a runtime freezes
   *  unreferenced timers during remote I/O. Default
   *  {@link DEFAULT_RUNNING_TURN_RENEW_INTERVAL_MS}. */
  runningTurnRenewIntervalMs?: number
}

/** A push-driven buffer for a turn whose producer the caller does NOT own. */
export interface BufferedTurnTap {
  /** Buffer one event: persist (coalesced, on the flush window) + best-effort
   *  live-deliver. Wire to a push source's per-event hook (e.g. agent-runtime
   *  `handleChatTurn`'s `hooks.onEvent`). Marks the turn 'running' on first call.
   *  `execution.started` commits its ordered prefix before this tap's live write. */
  onEvent(raw: unknown): Promise<void>
  /** Settle the turn: final flush + set status. Call after the producer resolves
   *  ('complete') or rejects ('error'). 'error' flushes what was produced first. */
  done(status?: Extract<TurnStatus, 'complete' | 'error'>): Promise<void>
  /**
   * Give terminal-status ownership to an external durable runner. Stops this
   * tap's running-lease renewal and flushes its current projection, but keeps
   * `onEvent` available as an append-only live-observation path. After the
   * handoff, an event that is not live progress (a marker, interaction, tool
   * event, error or terminal event) flushes before `onEvent` returns, so a
   * durable owner cannot publish terminal status ahead of it; live progress
   * (deltas, heartbeats, raw part updates) is coalesced over
   * `detachedFlushIntervalMs`. Call it again when observation ends to flush any
   * final event.
   *
   * A caller MUST have registered that durable owner before detaching: this
   * method intentionally writes no replacement status.
   */
  detach(): Promise<void>
}

/**
 * The buffering core. Sequence-numbers every event, delivers it to `write`
 * (best-effort — a disconnected client never stops buffering), and flushes to
 * the store in coalesced batches. Drives both transports:
 *
 *   • {@link pumpBufferedTurn}     — when you OWN an `AsyncIterable` producer.
 *   • this tap (`onEvent`/`done`)  — when the producer owns iteration and only
 *     hands you a push callback (agent-runtime `handleChatTurn`'s `hooks.onEvent`
 *     + the finished body). Durability stays here in the shell; the engine needs
 *     no `TurnEventStore` seam.
 */
/** Serialized characters of pending events that force a flush before the window ends. */
const MAX_PENDING_CHARS = 64 * 1024

export function createBufferedTurnTap(opts: BufferedTurnOptions): BufferedTurnTap {
  const flushIntervalMs = opts.flushIntervalMs ?? 400
  const detachedFlushIntervalMs = opts.detachedFlushIntervalMs ?? 2000
  let pendingChars = 0
  const coalesce = opts.coalesce ?? coalesceDeltas
  const startedAt = Date.now()
  let seq = 0
  let clientGone = false
  let firstTextCommitted = false
  let pending: unknown[] = []
  let lastFlush = Date.now()
  let started = false
  let settled = false
  let detached = false
  let renewalTimer: ReturnType<typeof setTimeout> | undefined
  let renewal: Promise<void> = Promise.resolve()
  let lastRenewedAt = 0
  const runningTurnRenewIntervalMs = Math.max(
    1,
    opts.runningTurnRenewIntervalMs ?? DEFAULT_RUNNING_TURN_RENEW_INTERVAL_MS,
  )

  function clearRenewalTimer(): void {
    if (renewalTimer !== undefined) clearTimeout(renewalTimer)
    renewalTimer = undefined
  }

  function scheduleRenewal(): void {
    if (settled || detached || !opts.scopeId) return
    clearRenewalTimer()
    const elapsedMs = Math.max(0, Date.now() - lastRenewedAt)
    const delayMs = Math.max(1, runningTurnRenewIntervalMs - elapsedMs)
    renewalTimer = setTimeout(() => {
      renewalTimer = undefined
      void renewLease()
    }, delayMs)
    // A deliberately abandoned tap in a Node test must not keep the process
    // alive until the production renewal interval elapses.
    if (typeof renewalTimer === 'object' && 'unref' in renewalTimer) {
      renewalTimer.unref()
    }
  }

  async function renewLease(): Promise<void> {
    if (settled || detached || !opts.scopeId) return
    clearRenewalTimer()
    lastRenewedAt = Date.now()
    renewal = renewal
      .then(() => opts.store.setStatus(opts.turnId, 'running', opts.scopeId))
      .catch(() => {})
    await renewal
    scheduleRenewal()
  }

  async function flush(): Promise<void> {
    if (pending.length === 0) return
    const batch = coalesce(pending)
    pending = []
    pendingChars = 0
    const rows = batch.map((ev) => ({ seq: ++seq, event: JSON.stringify(ev) }))
    await opts.store.append(opts.turnId, rows)
    lastFlush = Date.now()
  }

  async function ensureStarted(): Promise<void> {
    if (started) return
    started = true
    // An external durable owner may have detached before the first observed
    // event. It owns status from that point, so this tap must never resurrect
    // its running lease.
    if (detached) return
    await opts.store.setStatus(opts.turnId, 'running', opts.scopeId)
    lastRenewedAt = Date.now()
    scheduleRenewal()
  }

  return {
    async onEvent(raw) {
      await ensureStarted()
      // Cloudflare may freeze an unreferenced timer while a producer is
      // awaiting remote I/O. A real event (including the route heartbeat)
      // therefore also renews any lease whose interval has elapsed.
      if (
        !detached &&
        opts.scopeId &&
        Date.now() - lastRenewedAt >= runningTurnRenewIntervalMs
      ) {
        await renewLease()
      }
      // Stamp ms-since-turn-start so any stored turn is replayable AND traceable
      // (see ../trace) from the same buffered rows.
      const ev = raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>), _t: Date.now() - startedAt } : raw
      const line = JSON.stringify(ev)
      pending.push(ev)
      pendingChars += line?.length ?? 0
      // Commit native identity or the first visible text and its ordered prefix.
      const firstText = !firstTextCommitted && deltaTypeOf(ev) === 'text' &&
        (innerOf(ev)!.text as string).trim().length > 0
      if (innerOf(ev)?.type === 'execution.started' || firstText) {
        await flush()
        if (firstText) firstTextCommitted = true
      }
      if (!clientGone && opts.write) {
        try {
          // Live delivery carries a provisional ordering hint, not the persisted
          // seq (coalescing changes seq assignment); clients resume with the
          // seqs from replay, or 0 for "everything".
          await opts.write(line)
        } catch {
          clientGone = true
        }
      }
      // Once detached, a turn marker, interaction, tool event, error or terminal event persists at once (with the
      // progress before it), and live progress waits for the window, so a reasoning model's per-token events do
      // not each become a row. An external owner's terminal status can fence at most the last window of progress.
      const due = detached
        ? !isLiveProgressEvent(ev) || Date.now() - lastFlush >= detachedFlushIntervalMs
        : Date.now() - lastFlush >= flushIntervalMs
      if (due || pendingChars >= MAX_PENDING_CHARS) await flush()
    },
    async done(status = 'complete') {
      await ensureStarted()
      if (detached) {
        await flush()
        return
      }
      settled = true
      clearRenewalTimer()
      await renewal
      if (status === 'error') {
        await flush().catch(() => {})
        await opts.store.setStatus(opts.turnId, 'error', opts.scopeId).catch(() => {})
        return
      }
      await flush()
      await opts.store.setStatus(opts.turnId, 'complete', opts.scopeId)
    },
    async detach() {
      detached = true
      clearRenewalTimer()
      // A renewal already queued before detach may be writing `running`. Wait
      // for it before returning so the durable owner can safely publish a
      // terminal status after the awaited handoff.
      await renewal
      await flush()
    },
  }
}

// ── pump (producer side) ──────────────────────────────────────────────────

/** Define options to pump data from an asynchronous iterable source with buffered turn control */
export interface PumpBufferedTurnOptions extends BufferedTurnOptions {
  source: AsyncIterable<unknown>
}

/**
 * Drive a turn to completion regardless of the live client, when you OWN the
 * producer as an `AsyncIterable`. A thin driver over {@link createBufferedTurnTap}.
 * Returns a promise that resolves when the turn finishes — hand it to
 * `ctx.waitUntil` so a disconnect can't kill the turn. Never rejects on
 * client-write failure; a source error marks the turn 'error' (after flushing
 * what was produced) and rethrows.
 */
export async function pumpBufferedTurn(opts: PumpBufferedTurnOptions): Promise<void> {
  const tap = createBufferedTurnTap(opts)
  try {
    for await (const raw of opts.source) await tap.onEvent(raw)
    await tap.done('complete')
  } catch (err) {
    await tap.done('error')
    throw err
  }
}

// ── replay (consumer side) ────────────────────────────────────────────────

/** Define options for replaying turn events with control over sequence, polling, and timeout */
export interface ReplayTurnEventsOptions {
  store: TurnEventStore
  turnId: string
  /** Replay strictly after this sequence number (0 = from the beginning). */
  fromSeq?: number
  /** Poll cadence while the turn is still running. Default 500ms. */
  pollMs?: number
  /** Give up following a 'running' turn after this long. Default 120s. */
  timeoutMs?: number
}

/**
 * Yield buffered events after `fromSeq`, then keep polling while the turn is
 * still 'running' until it completes, errors, or times out. Terminates with a
 * final `{seq: -1, event: '{"type":"turn_status",...}'}` marker so clients
 * know why the replay ended.
 */
export async function* replayTurnEvents(opts: ReplayTurnEventsOptions): AsyncGenerator<BufferedTurnEvent> {
  const pollMs = opts.pollMs ?? 500
  const timeoutMs = opts.timeoutMs ?? 120_000
  let cursor = opts.fromSeq ?? 0
  const deadline = Date.now() + timeoutMs

  for (;;) {
    const batch = await opts.store.read(opts.turnId, cursor)
    for (const row of batch) {
      cursor = Math.max(cursor, row.seq)
      yield row
    }
    const status = await opts.store.getStatus(opts.turnId)
    if (status !== 'running') {
      // Writers flush before publishing terminal status; include rows committed after the first read.
      yield* await opts.store.read(opts.turnId, cursor)
      yield { seq: -1, event: JSON.stringify({ type: 'turn_status', status: status ?? 'unknown' }) }
      return
    }
    if (Date.now() >= deadline) {
      yield { seq: -1, event: JSON.stringify({ type: 'turn_status', status: 'timeout' }) }
      return
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

/**
 * Serialize a replayed row for the wire, stamping the buffer ordinal ONTO the
 * line so a reconnecting client can continue from `?fromSeq=<lastSeq>`.
 *
 * The seq lives on the {@link BufferedTurnEvent} row wrapper, not inside the
 * serialized event — `flush()` builds `{seq: ++seq, event: JSON.stringify(ev)}`.
 * A route that enqueues `row.event` alone therefore emits lines with no seq at
 * all, and every client cursor silently pins to 0: each reconnect refetches the
 * whole turn and re-applies every delta onto already-rendered state. This
 * restores the contract `web-react/chat-stream` already documents ("replayed
 * lines carry an extra `seq` — transparently ignored").
 *
 * The `{seq: -1}` `turn_status` sentinel is passed through unstamped: it is a
 * terminator, not a cursor position, and stamping it would move a client's
 * cursor to -1.
 *
 * Fail-soft by construction — a line that is not a JSON object passes through
 * verbatim. A stamping bug must degrade to today's behaviour, never break a
 * replay.
 */
export function stampReplaySeq(row: BufferedTurnEvent): string {
  if (row.seq <= 0) return row.event
  const line = row.event
  // Cheap splice instead of parse+stringify: these rows are already canonical
  // JSON objects from `JSON.stringify`, and replay is a hot per-event path.
  if (line.charCodeAt(0) !== 0x7b /* { */) return line
  const rest = line.slice(1)
  return rest.trimStart().startsWith('}')
    ? `{"seq":${row.seq}${rest}`
    : `{"seq":${row.seq},${rest}`
}

// ── D1 store ──────────────────────────────────────────────────────────────

/** A bound D1 statement used by the turn store. */
export interface D1BoundForTurns {
  run(): Promise<unknown>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  first<T = Record<string, unknown>>(): Promise<T | null>
}

/** Minimal structural D1 contract (Cloudflare `D1Database` satisfies it). */
export interface D1LikeForTurns {
  prepare(sql: string): {
    bind(...values: unknown[]): D1BoundForTurns
  }
  /** D1's only atomic primitive. Retention refuses a driver without it rather
   *  than deleting events and status in separate, reorderable requests. */
  batch?(statements: D1BoundForTurns[]): Promise<unknown[]>
}

function normalizeTurnCutoff(before: number | Date): { milliseconds: number; iso: string } {
  const milliseconds = before instanceof Date ? before.getTime() : before
  if (!Number.isFinite(milliseconds)) {
    throw new RangeError('turn retention cutoff must be a finite Unix-millisecond timestamp or a valid Date')
  }
  const date = new Date(milliseconds)
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('turn retention cutoff is outside the supported Date range')
  }
  return { milliseconds, iso: date.toISOString() }
}

async function runAtomicTurnBatch(
  db: D1LikeForTurns,
  statements: D1BoundForTurns[],
): Promise<unknown[]> {
  if (typeof db.batch !== 'function') {
    throw new Error('turn retention requires D1 batch() for atomic deletion')
  }
  return db.batch(statements)
}

function changesFromD1Result(result: unknown): number {
  if (!result || typeof result !== 'object') return 0
  const meta = (result as { meta?: unknown }).meta
  if (meta && typeof meta === 'object') {
    const changes = (meta as { changes?: unknown }).changes
    if (typeof changes === 'number' && Number.isFinite(changes)) return changes
  }
  const changes = (result as { changes?: unknown }).changes
  return typeof changes === 'number' && Number.isFinite(changes) ? changes : 0
}

/** Schema for the D1 store — append to the product's migrations. */
export const TURN_EVENTS_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS turn_events (
  turnId TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event TEXT NOT NULL,
  PRIMARY KEY (turnId, seq)
);
CREATE TABLE IF NOT EXISTS turn_status (
  turnId TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  scopeId TEXT,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turn_status_scope ON turn_status (scopeId, status);
CREATE INDEX IF NOT EXISTS idx_turn_status_retention ON turn_status (status, updatedAt);
`

/** For deployments whose `turn_status` table predates `scopeId`/`listRunning` —
 *  run once to add the column (the CREATE above already includes it for new
 *  deployments). SQLite ignores a duplicate-add error if already applied. */
export const TURN_STATUS_SCOPE_MIGRATION_SQL = `ALTER TABLE turn_status ADD COLUMN scopeId TEXT;`

/** Run once before using `createD1PlanFollowUpGate`: it adds the lease column
 *  the gate fences its claims on. Stores that never take follow-up claims do
 *  not need it, so the base turn tables leave it out. */
export const TURN_STATUS_LEASE_MIGRATION_SQL = 'ALTER TABLE turn_status ADD COLUMN leaseToken TEXT;'

/** For deployments that already have the turn tables, add the index used by
 *  terminal-turn retention without rerunning the table migration. */
export const TURN_STATUS_RETENTION_MIGRATION_SQL = 'CREATE INDEX IF NOT EXISTS idx_turn_status_retention ON turn_status (status, updatedAt);'

/** Resolve a TurnEventStore that appends and reads turn events using a D1-like database interface */
/** A store that lists running turns by scope, as the turn lock's default reclaim needs. */
export type ListingTurnEventStore = TurnEventStore & Required<Pick<TurnEventStore, 'listRunning'>>

/** 100 D1 variables per statement, three per row. */
const D1_APPEND_CHUNK = 33

export function createD1TurnEventStore(
  db: D1LikeForTurns,
  options: TurnEventStoreOptions = {},
): ListingTurnEventStore {
  const now = options.now ?? Date.now
  const runningTurnLeaseMs = Math.max(
    1,
    options.runningTurnLeaseMs ?? DEFAULT_RUNNING_TURN_LEASE_MS,
  )
  return {
    async append(turnId, events) {
      if (!events.length) return
      // One multi-row insert per flush window keeps write volume bounded, but
      // D1 caps a statement at 100 bound variables, so a burst of more than 33
      // events (a subagent finishing, a long tool result) failed the whole
      // flush with `D1_ERROR: too many SQL variables` and killed the turn.
      // Rows are appended in order across chunks; a partial failure leaves a
      // prefix, which the ordered `seq` column already tolerates on replay.
      for (let start = 0; start < events.length; start += D1_APPEND_CHUNK) {
        const chunk = events.slice(start, start + D1_APPEND_CHUNK)
        const placeholders = chunk.map(() => '(?, ?, ?)').join(', ')
        const values = chunk.flatMap((e) => [turnId, e.seq, e.event])
        await db
          .prepare(
            `WITH pending(turnId, seq, event) AS (VALUES ${placeholders})
             INSERT OR IGNORE INTO turn_events (turnId, seq, event)
             SELECT pending.turnId, pending.seq, pending.event
             FROM pending
             WHERE NOT EXISTS (
               SELECT 1 FROM turn_status
               WHERE turn_status.turnId = pending.turnId
                 AND turn_status.status IN ('complete', 'error')
             )`,
          )
          .bind(...values)
          .run()
      }
    },
    async read(turnId, fromSeq) {
      const { results } = await db
        .prepare('SELECT seq, event FROM turn_events WHERE turnId = ? AND seq > ? ORDER BY seq ASC')
        .bind(turnId, fromSeq)
        .all<{ seq: number; event: string }>()
      return results
    },
    async setStatus(turnId, status, scopeId, options = {}) {
      const at = new Date(now()).toISOString()
      if (options.onlyIfRunningBefore !== undefined) {
        // A guarded write never creates a row: it settles one that exists, is running and is stale.
        await db
          .prepare(
            `UPDATE turn_status SET status = ?, scopeId = COALESCE(?, scopeId)${options.preserveUpdatedAt ? '' : ', updatedAt = ?'} WHERE turnId = ? AND status = 'running' AND updatedAt < ?`,
          )
          .bind(...[status, scopeId ?? null, ...(options.preserveUpdatedAt ? [] : [at]), turnId, new Date(options.onlyIfRunningBefore).toISOString()])
          .run()
        return
      }
      // COALESCE preserves a scopeId set on the initial 'running' write when a
      // later 'complete'/'error' write passes none. A late `running` renew must
      // never overwrite `complete`/`error` (disconnect → delayed stale update; #1528).
      await db
        .prepare(
          `INSERT INTO turn_status (turnId, status, scopeId, updatedAt) VALUES (?, ?, ?, ?) ON CONFLICT(turnId) DO UPDATE SET status = excluded.status, scopeId = COALESCE(excluded.scopeId, turn_status.scopeId)${options.preserveUpdatedAt ? '' : ', updatedAt = excluded.updatedAt'} WHERE excluded.status != 'running' OR turn_status.status = 'running'`,
        )
        .bind(turnId, status, scopeId ?? null, at)
        .run()
    },
    async getStatus(turnId) {
      const row = await db.prepare('SELECT status FROM turn_status WHERE turnId = ?').bind(turnId).first<{ status: TurnStatus }>()
      return row?.status ?? null
    },
    async listRunning(scopeId) {
      const { results } = await db
        .prepare(
          "SELECT turnId FROM turn_status WHERE scopeId = ? AND status = 'running' AND updatedAt >= ? ORDER BY updatedAt DESC, rowid DESC",
        )
        .bind(scopeId, new Date(now() - runningTurnLeaseMs).toISOString())
        .all<{ turnId: string }>()
      return results.map((r) => r.turnId)
    },
    async resetEvents(turnId) {
      await db.prepare('DELETE FROM turn_events WHERE turnId = ?').bind(turnId).run()
    },
    async deleteTurn(turnId) {
      await runAtomicTurnBatch(db, [
        db.prepare('DELETE FROM turn_events WHERE turnId = ?').bind(turnId),
        db.prepare('DELETE FROM turn_status WHERE turnId = ?').bind(turnId),
      ])
    },
    async listStaleRunning(before, limit) {
      const { results } = await db
        // `*` so a deployment that applied TURN_STATUS_LEASE_MIGRATION_SQL also returns its follow-up claims' leaseToken.
        .prepare("SELECT * FROM turn_status WHERE status = 'running' AND updatedAt < ? ORDER BY updatedAt ASC LIMIT ?")
        .bind(new Date(before).toISOString(), Math.max(1, Math.floor(limit)))
        .all<{ turnId: string; scopeId: string | null; updatedAt: string; leaseToken?: string | null }>()
      return results.map((row) => ({
        turnId: row.turnId,
        scopeId: row.scopeId ?? null,
        updatedAt: Date.parse(row.updatedAt),
        ...(row.leaseToken ? { leaseToken: row.leaseToken } : {}),
      }))
    },
    async readTail(turnId, count) {
      const { results } = await db
        .prepare('SELECT seq, event FROM turn_events WHERE turnId = ? ORDER BY seq DESC LIMIT ?')
        .bind(turnId, Math.max(1, Math.floor(count)))
        .all<{ seq: number; event: string }>()
      return results
    },
    async pruneTerminalTurns(before) {
      const cutoff = normalizeTurnCutoff(before)
      const terminalBefore = "status IN ('complete', 'error') AND updatedAt < ?"
      const results = await runAtomicTurnBatch(db, [
        db
          .prepare(
            `DELETE FROM turn_events WHERE turnId IN (SELECT turnId FROM turn_status WHERE ${terminalBefore})`,
          )
          .bind(cutoff.iso),
        db.prepare(`DELETE FROM turn_status WHERE ${terminalBefore}`).bind(cutoff.iso),
      ])
      return changesFromD1Result(results[1])
    },
  }
}

/** In-memory store for tests and keyless local dev. */
export function createMemoryTurnEventStore(
  options: TurnEventStoreOptions = {},
): ListingTurnEventStore {
  const events = new Map<string, BufferedTurnEvent[]>()
  const status = new Map<string, TurnStatus>()
  const scopes = new Map<string, string>()
  const order: string[] = []
  const updatedAt = new Map<string, number>()
  const now = options.now ?? Date.now
  const runningTurnLeaseMs = Math.max(
    1,
    options.runningTurnLeaseMs ?? DEFAULT_RUNNING_TURN_LEASE_MS,
  )
  return {
    async append(turnId, rows) {
      if (status.get(turnId) === 'complete' || status.get(turnId) === 'error') return
      const list = events.get(turnId) ?? []
      list.push(...rows)
      events.set(turnId, list)
    },
    async read(turnId, fromSeq) {
      return (events.get(turnId) ?? []).filter((e) => e.seq > fromSeq)
    },
    async setStatus(turnId, s, scopeId, options = {}) {
      if (options.onlyIfRunningBefore !== undefined) {
        const stale = status.get(turnId) === 'running' && (updatedAt.get(turnId) ?? Number.POSITIVE_INFINITY) < options.onlyIfRunningBefore
        if (!stale) return
      }
      const current = status.get(turnId)
      // Ordinary renewals must not resurrect a settled turn (#1528).
      if (s === 'running' && (current === 'complete' || current === 'error')) return
      const existed = status.has(turnId)
      status.set(turnId, s)
      if (scopeId) scopes.set(turnId, scopeId)
      if (!order.includes(turnId)) order.push(turnId)
      if (!(options.preserveUpdatedAt && existed)) updatedAt.set(turnId, now())
    },
    async getStatus(turnId) {
      return status.get(turnId) ?? null
    },
    async listRunning(scopeId) {
      const cutoff = now() - runningTurnLeaseMs
      return order
        .filter(
          (turnId) =>
            status.get(turnId) === 'running' &&
            scopes.get(turnId) === scopeId &&
            (updatedAt.get(turnId) ?? Number.NEGATIVE_INFINITY) >= cutoff,
        )
        .sort((left, right) => {
          const updatedDelta = (updatedAt.get(right) ?? 0) - (updatedAt.get(left) ?? 0)
          return updatedDelta || order.indexOf(right) - order.indexOf(left)
        })
    },
    async resetEvents(turnId) {
      events.delete(turnId)
    },
    async deleteTurn(turnId) {
      events.delete(turnId)
      status.delete(turnId)
      scopes.delete(turnId)
      updatedAt.delete(turnId)
      const index = order.indexOf(turnId)
      if (index >= 0) order.splice(index, 1)
    },
    async listStaleRunning(before, limit) {
      return order
        .filter((turnId) => status.get(turnId) === 'running' && (updatedAt.get(turnId) ?? Number.POSITIVE_INFINITY) < before)
        .sort((left, right) => (updatedAt.get(left) ?? 0) - (updatedAt.get(right) ?? 0))
        .slice(0, Math.max(1, Math.floor(limit)))
        .map((turnId) => ({ turnId, scopeId: scopes.get(turnId) ?? null, updatedAt: updatedAt.get(turnId)! }))
    },
    async readTail(turnId, count) {
      return (events.get(turnId) ?? []).slice(-Math.max(1, Math.floor(count))).reverse()
    },
    async pruneTerminalTurns(before) {
      const cutoff = normalizeTurnCutoff(before).milliseconds
      const removable = order.filter((turnId) => {
        const s = status.get(turnId)
        return (s === 'complete' || s === 'error') && (updatedAt.get(turnId) ?? Number.POSITIVE_INFINITY) < cutoff
      })
      for (const turnId of removable) {
        events.delete(turnId)
        status.delete(turnId)
        scopes.delete(turnId)
        updatedAt.delete(turnId)
      }
      if (removable.length) {
        const removed = new Set(removable)
        for (let i = order.length - 1; i >= 0; i--) {
          if (removed.has(order[i]!)) order.splice(i, 1)
        }
      }
      return removable.length
    },
  }
}
