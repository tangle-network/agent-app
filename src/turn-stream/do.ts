/**
 * Durable Object transport for thread/workspace locks, workspace signals,
 * detached turn-event rows, and running-turn discovery.
 * Cloudflare's named object identity binds every request's capability token.
 * Worker and DO code share TURN_STREAM_AUTH_SECRET; absent configuration fails closed.
 *
 * Sockets use hibernation attachments; products may add authenticated endpoints,
 * defer lock release during persistence, and contribute workspace sync events.
 * Product storage keys must avoid TURN_STREAM_STORAGE_KEYS.
 * With `turnRoutes`, an unnamed per-turn object runs one forwarded chat turn.
 */

import { DurableTurnCancellation, readTurnCancellationIdentity, type TurnCancellationIdentity, type TurnCancellationSocketMeta } from './cancellation-do'
import { DEFAULT_RUNNING_TURN_LEASE_MS } from '../stream/turn-buffer'
import type { ChatTurnRequestContext } from '../chat-routes/turn-route-contracts'
import type { TurnHostControlTarget } from '../chat-routes/turn-progress'
import { HostedTurn } from './hosted-turn'

import {
  ACTIVITY_TTL_MS,
  MAX_RECENT_CREATED,
  TURN_LOCK_TTL_MS,
  TURN_STREAM_PATHS,
  TURN_STREAM_STORAGE_KEYS,
  TURN_STREAM_TOKEN_HEADER,
  TURN_HOST_CANCEL_PATH,
  TURN_HOST_CONTROL_PATH,
  activeTurnLock,
  createTurnLock,
  interruptedReleaseApplies,
  pruneStaleThreads,
  turnEventStorageKey,
  turnHostChannelKey,
  turnLockMatchesRelease,
  turnLockStorageKey,
  verifyTurnStreamToken,
  type DurableTurnLock,
  type TurnLockAcquireResult,
  type TurnLockScope,
  type TurnStreamEvent,
  type TurnStreamTokenClaims,
} from './core'
import { validTurnSecret } from './lock-configuration'

// ── structural Cloudflare surface ───────────────────────────────────────────

/** The socket surface the DO touches. Cloudflare's hibernatable `WebSocket`
 *  satisfies it. */
export interface TurnStreamSocket {
  send(data: string): void
  close(code?: number, reason?: string): void
  serializeAttachment(value: unknown): void
  deserializeAttachment(): unknown
}

/** The storage surface the DO touches (Cloudflare `DurableObjectStorage`
 *  satisfies it structurally). `list` must return keys in ascending order —
 *  the turn-event rows rely on it for replay order. */
export interface TurnStreamStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put<T = unknown>(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean | void>
  list<T = unknown>(options: { prefix: string; start?: string }): Promise<Map<string, T>>
}

/** The `DurableObjectState` surface the DO uses. */
export interface TurnStreamDOState {
  storage: TurnStreamStorage
  acceptWebSocket(ws: TurnStreamSocket): void
  getWebSockets(): TurnStreamSocket[]
  /** The instance's named identity — Cloudflare's `DurableObjectState.id`
   *  satisfies this structurally (`state.id.name` for `idFromName` bindings).
   *  Capability tokens are bound to this name, so it must be present for the
   *  DO to serve any request. */
  id?: { name?: string | null }
  /** Cloudflare's `DurableObjectState.waitUntil`: a hosted turn's drain keeps the object alive through it. */
  waitUntil?(promise: Promise<unknown>): void
}

type SocketMeta = TurnCancellationSocketMeta

// ── request/response plumbing ───────────────────────────────────────────────

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const body = await request.json().catch(() => null)
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

/** The storage key a lock request names: a thread-scope request its thread's
 *  lock, anything else (including a body without a scope) the workspace-scope
 *  lock. */
function lockStorageKeyOf(body: Record<string, unknown> | null): string {
  const threadId = stringValue(body?.threadId)
  return body?.scope === 'thread' && threadId ? turnLockStorageKey('thread', threadId) : TURN_STREAM_STORAGE_KEYS.lock
}

/** Per-scope running-turn index entry (one record per buffered turn). */
interface ScopeTurnEntry {
  status: 'running' | 'complete' | 'error'
  updatedAt: number
}

/** Cap on remembered turns per scope; oldest terminal entries are pruned
 *  first, so a busy thread's index stays bounded without ever dropping a
 *  still-running turn. */
const MAX_SCOPE_TURNS = 100

// ── the DO ──────────────────────────────────────────────────────────────────

/** Define options to override default TTL and event limits for TURN stream DO operations */
export interface TurnStreamDOOptions {
  /** Override {@link TURN_LOCK_TTL_MS}. */
  lockTtlMs?: number
  /** Override {@link ACTIVITY_TTL_MS}. */
  activityTtlMs?: number
  /** How long an unrenewed running turn remains discoverable. */
  runningTurnLeaseMs?: number
  /**
   * HMAC secret for the channel-bound capability tokens every request must
   * carry (issue #746). When omitted, the DO reads `TURN_STREAM_AUTH_SECRET`
   * from its `env`. Fail-closed: absent or shorter than 32 chars, every
   * request answers 500 with the fix in the message — there is deliberately
   * no unauthenticated mode.
   */
  authSecret?: string
  /**
   * Run chat turns in this namespace. `createChatTurnRoutes`' `turnHost` sends each browser turn, unread, to a new
   * unnamed object, which runs `turnRoutes(env).turn` under its own `waitUntil`, so the turn finishes, persists and
   * releases its lock after the browser leaves. Build the same routes the Worker builds; authorization runs here on
   * the forwarded request. Pass `ctx` to `turn` unchanged: its `hosted` mark stops the routes forwarding the turn
   * again. Needs compatibility date 2026-10-01 or later, or the flag `durable_object_io_tasks_prevent_eviction`; the
   * CPU limit and the code update strategy this class needs are in `createChatTurnRoutes`' `turnHost`.
   */
  turnRoutes?(env: unknown): { turn(request: Request, ctx: ChatTurnRequestContext & { hosted: true }): Promise<Response> }
}

/** Durable turn-event storage, workspace signals, and the single-flight turn
 *  lock, on one channel-bound Durable Object. Every request — including
 *  subclass product routes — passes the capability-token gate in
 *  {@link TurnStreamDO.fetch} (issue #746). */
export class TurnStreamDO {
  protected readonly state: TurnStreamDOState
  protected readonly env: unknown
  protected readonly options: TurnStreamDOOptions
  private readonly cancellation: DurableTurnCancellation
  private readonly hostedTurn: HostedTurn

  // Workspace channel: recent thread.created markers (in-memory, best-effort)
  // + durable responding set (threadId → startedAt) that survives eviction.
  private recentCreated: TurnStreamEvent[] = []
  private activeThreads: Map<string, number> | null = null

  constructor(state: TurnStreamDOState, env?: unknown, options: TurnStreamDOOptions = {}) {
    this.state = state
    this.env = env
    this.options = options
    this.hostedTurn = new HostedTurn(state)
    this.cancellation = new DurableTurnCancellation(state,
      input => this.loadActiveLock(Date.now(), turnLockStorageKey(input.scope, input.threadId)),
      lock => this.state.storage.put(turnLockStorageKey(lock.scope, lock.threadId), lock))
  }

  /** The token-verification secret: explicit option first, then the
   *  `TURN_STREAM_AUTH_SECRET` env binding. Protected so a product subclass
   *  with its own secret store overrides ONE method instead of copying the
   *  resolution. */
  protected resolveAuthSecret(): string | undefined {
    const explicit = this.options.authSecret
    if (explicit) return explicit
    const fromEnv = (this.env as { TURN_STREAM_AUTH_SECRET?: unknown } | undefined)?.TURN_STREAM_AUTH_SECRET
    return typeof fromEnv === 'string' && fromEnv ? fromEnv : undefined
  }

  /**
   * The single authentication gate for EVERYTHING this DO serves — base
   * endpoints, the WebSocket upgrade, and subclass product routes (they are
   * dispatched from {@link fetch} after this check). A request must present a
   * capability token minted for THIS instance's channel name: cross-channel
   * replay is impossible, an unauthenticated forward gets 401, and a missing
   * secret fails closed with a 500 that names the fix (issue #746).
   */
  private async authorizeRequest(request: Request): Promise<Response | null> {
    // A per-turn object (`newUniqueId`) has no name; with `turnRoutes`, its capability names its id.
    const name = this.state.id?.name || (this.options.turnRoutes ? turnHostChannelKey(String(this.state.id)) : null)
    if (typeof name !== 'string' || !name) {
      return Response.json(
        { error: 'turn-stream DO has no channel name; bind with idFromName so capability tokens can be bound to it' },
        { status: 500 },
      )
    }
    const secret = this.resolveAuthSecret()
    if (!validTurnSecret(secret)) {
      return Response.json(
        { error: 'turn-stream DO requires authSecret (option or TURN_STREAM_AUTH_SECRET, >= 32 chars); refusing unauthenticated mode' },
        { status: 500 },
      )
    }
    const token = request.headers.get(TURN_STREAM_TOKEN_HEADER) ?? ''
    let claims: TurnStreamTokenClaims | undefined
    if (token.startsWith('v2.')) {
      const url = new URL(request.url)
      if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket' && url.searchParams.get('cancellation') === '1') {
        const identity = readTurnCancellationIdentity(Object.fromEntries(url.searchParams))
        if (identity) claims = { purpose: 'turn-control', identity }
      } else if (request.method === 'POST' && url.pathname === TURN_STREAM_PATHS.lockReleaseInterrupted) {
        const body = await jsonBody(request.clone())
        if (body?.cancel === true) {
          const identity = readTurnCancellationIdentity(body)
          if (identity) claims = { purpose: 'turn-cancel', identity }
        } else if (body?.recovery && typeof body.recovery === 'object') {
          const identity = readTurnCancellationIdentity(body.recovery as Record<string, unknown>)
          if (identity) claims = { purpose: 'turn-recovery', identity }
        }
      }
      // A purpose-bound capability never becomes a legacy channel capability,
      // including on subclass routes or an ordinary viewer upgrade.
      if (!claims) return Response.json({ error: 'turn-stream capability does not authorize this operation' }, { status: 401 })
    }
    if (await verifyTurnStreamToken(name, token, secret, undefined, claims)) return null
    return Response.json({ error: 'invalid or missing turn-stream capability token' }, { status: 401 })
  }

  private async authorizeControl(request: Request, purpose: TurnStreamTokenClaims['purpose'], identity: TurnCancellationIdentity): Promise<boolean> {
    const name = this.state.id?.name
    const secret = this.resolveAuthSecret()
    if (typeof name !== 'string' || !secret) return false
    return verifyTurnStreamToken(name, request.headers.get(TURN_STREAM_TOKEN_HEADER) ?? '', secret, undefined, { purpose, identity })
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    const unauthorized = await this.authorizeRequest(request)
    if (unauthorized) return unauthorized

    // A per-turn object runs only the browser's turn request it was sent, without its capability, under its own waitUntil.
    if (this.options.turnRoutes && !this.state.id?.name) {
      if (url.pathname === TURN_HOST_CANCEL_PATH) {
        if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
        return jsonResponse(this.hostedTurn.requestCancellation(await jsonBody(request)))
      }
      if (url.pathname === TURN_HOST_CONTROL_PATH) {
        if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return jsonResponse({ error: 'Upgrade required' }, 400)
        const target = this.hostedTurn.controlTarget(url)
        return target ? this.acceptSocket({ host: target }) : jsonResponse({ error: 'Host invocation changed' }, 409)
      }
      return this.hostedTurn.run(request, (forwarded, ctx) => this.options.turnRoutes!(this.env).turn(forwarded, ctx))
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      return this.handleWebSocketUpgrade(request, url)
    }

    if (request.method === 'POST') {
      switch (url.pathname) {
        case TURN_STREAM_PATHS.broadcast:
          return this.handleBroadcast(request)
        case TURN_STREAM_PATHS.lockAcquire:
          return this.handleLockAcquire(request)
        case TURN_STREAM_PATHS.lockPeek:
          return jsonResponse({ active: await this.loadActiveLock(Date.now(), lockStorageKeyOf(await jsonBody(request))) })
        case TURN_STREAM_PATHS.lockRelease:
          return this.handleLockRelease(request)
        case TURN_STREAM_PATHS.lockPark:
          return this.handleLockRelease(request, true)
        case TURN_STREAM_PATHS.lockReleaseInterrupted:
          return this.handleLockReleaseInterrupted(request)
        case TURN_STREAM_PATHS.turnEventsAppend:
          return this.handleTurnEventsAppend(request)
        case TURN_STREAM_PATHS.turnEventsRead:
          return this.handleTurnEventsRead(request)
        case TURN_STREAM_PATHS.turnStatusSet:
          return this.handleTurnStatusSet(request)
        case TURN_STREAM_PATHS.turnStatusGet:
          return this.handleTurnStatusGet()
        case TURN_STREAM_PATHS.scopeStatusSet:
          return this.handleScopeStatusSet(request)
        case TURN_STREAM_PATHS.scopeRunningList:
          return this.handleScopeRunningList()
      }
    }

    const product = await this.handleProductRequest(request, url)
    if (product) return product
    return request.method === 'POST'
      ? jsonResponse({ error: `Unknown turn-stream endpoint ${url.pathname}` }, 404)
      : new Response('Method not allowed', { status: 405 })
  }

  // ── product extension seam ────────────────────────────────────────────────

  /** Called for any request no base endpoint claimed (before the 404), so a
   *  subclass adds product endpoints without touching base routing. Return
   *  `null` to decline. */
  protected async handleProductRequest(_request: Request, _url: URL): Promise<Response | null> {
    return null
  }

  /** Consulted before any lock release (cooperative or interrupted). Return `true` while a product-owned
   *  post-turn task for `executionId` must keep the scope serialized (e.g.
   *  file persistence still reading the box) — the release is then parked as
   *  `releasePending` on the lock and completed via
   *  {@link completeDeferredLockRelease}. Base: never defer. */
  protected async shouldDeferLockRelease(_executionId: string): Promise<boolean> {
    return false
  }

  /** Complete a release parked by {@link shouldDeferLockRelease}. A subclass
   *  calls this when its deferred condition settles. */
  protected async completeDeferredLockRelease(executionId: string): Promise<boolean> {
    const threadLocks = await this.state.storage.list<DurableTurnLock>({ prefix: TURN_STREAM_STORAGE_KEYS.threadLockPrefix })
    for (const key of [TURN_STREAM_STORAGE_KEYS.lock, ...threadLocks.keys()]) {
      const active = await this.loadActiveLock(Date.now(), key)
      if (!active?.releasePending || active.executionId !== executionId) continue
      await this.state.storage.delete(key)
      this.cancellation.released(active)
      return true
    }
    return false
  }

  /** Extra product state replayed to a socket during its `sync`, after the
   *  base replay for its scope (e.g. an in-flight persistence status card).
   *  Base: none. */
  protected async productSyncEvents(_scope: 'thread' | 'workspace', _meta: { sessionId: string }): Promise<TurnStreamEvent[]> {
    return []
  }

  // ── WebSocket channel ─────────────────────────────────────────────────────

  private async handleWebSocketUpgrade(request: Request, url: URL): Promise<Response> {
    const control = url.searchParams.get('cancellation') === '1'
      ? readTurnCancellationIdentity(Object.fromEntries(url.searchParams)) : null
    if (url.searchParams.has('cancellation') && !control) return jsonResponse({ error: 'Missing exact cancellation identity' }, 400)
    if (control && !await this.authorizeControl(request, 'turn-control', control)) return jsonResponse({ error: 'Invalid owner control capability' }, 401)
    if (control && !await this.cancellation.owns(control)) return jsonResponse({ error: 'Turn ownership changed' }, 409)
    const sessionId = url.searchParams.get('sessionId')
    if (!sessionId) return new Response('Missing sessionId', { status: 400 })
    const scope = url.searchParams.get('scope') === 'workspace' ? 'workspace' : 'thread'

    return this.acceptSocket({ sessionId, scope, synced: false, ...(control ? { cancellation: control } : {}) } satisfies SocketMeta)
  }

  private acceptSocket(metadata: unknown): Response {
    const PairCtor = (globalThis as { WebSocketPair?: new () => Record<number, unknown> }).WebSocketPair
    if (!PairCtor) {
      return new Response('WebSocket upgrades require the Cloudflare runtime', { status: 501 })
    }
    const pair = new PairCtor()
    const client = pair[0]
    const server = pair[1] as TurnStreamSocket

    // Accept for hibernation and record routing metadata. No replay is pushed
    // here: sending before the client finishes the 101 handshake is racy
    // (frames can drop). The client issues a `sync` once open; replay happens
    // there.
    this.state.acceptWebSocket(server)
    server.serializeAttachment(metadata)

    return new Response(null, { status: 101, webSocket: client } as ResponseInit)
  }

  /**
   * First (and only) client message after open: `{ type: 'sync', afterSeq }`.
   * Replays the current state for the socket's scope, then marks it `synced`
   * so live broadcasts start flowing. Because the DO is single-threaded, the
   * replay snapshot and the synced flip are atomic w.r.t. broadcasts — every
   * event reaches the socket exactly once, in order, via replay XOR live
   * fan-out.
   */
  async webSocketMessage(ws: TurnStreamSocket, message: string | ArrayBuffer): Promise<void> {
    const host = (ws.deserializeAttachment() as { host?: TurnHostControlTarget } | null)?.host
    if (host) {
      this.hostedTurn.sync(ws, message, host)
      return
    }
    const meta = ws.deserializeAttachment() as SocketMeta | null
    if (!meta || meta.synced) return
    try {
      const parsed = JSON.parse(typeof message === 'string' ? message : '') as { type?: string }
      if (parsed.type !== 'sync') return
    } catch {
      return
    }

    if (meta.cancellation) { await this.cancellation.sync(ws, meta); return }
    {
      // Replay the current responding state and recent thread-created markers.
      const active = await this.loadActiveThreads()
      const removed = pruneStaleThreads(active, Date.now(), this.options.activityTtlMs ?? ACTIVITY_TTL_MS)
      if (removed.length > 0) await this.persistActiveThreads(active)
      for (const [threadId, startedAt] of active) {
        this.trySend(ws, {
          type: 'thread.activity',
          data: { threadId, phase: 'start', sessionId: meta.sessionId },
          timestamp: startedAt,
        })
      }
      for (const event of this.recentCreated) this.trySend(ws, event)
    }
    for (const event of await this.productSyncEvents(meta.scope, { sessionId: meta.sessionId })) {
      this.trySend(ws, event)
    }

    ws.serializeAttachment({ ...meta, synced: true } satisfies SocketMeta)
  }

  webSocketClose(ws: TurnStreamSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason)
    } catch {
      // Already closed.
    }
  }

  webSocketError(): void {
    // Socket dropped; getWebSockets() will no longer include it.
  }

  private trySend(ws: TurnStreamSocket, event: TurnStreamEvent): void {
    try {
      ws.send(JSON.stringify(event))
    } catch {
      // Client may not be ready yet, or is closing.
    }
  }

  // ── broadcast (live fanout + activity) ─────────────────────────────────────

  private async handleBroadcast(request: Request): Promise<Response> {
    const incoming = (await request.json()) as TurnStreamEvent
    const data = (incoming.data ?? {}) as Record<string, unknown>
    const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined

    if (incoming.type === 'thread.activity') {
      const threadId = typeof data.threadId === 'string' ? data.threadId : undefined
      if (threadId) {
        const active = await this.loadActiveThreads()
        if (data.phase === 'end') active.delete(threadId)
        else active.set(threadId, Date.now())
        await this.persistActiveThreads(active)
      }
    } else if (incoming.type === 'thread.created') {
      this.recentCreated.push(incoming)
      if (this.recentCreated.length > MAX_RECENT_CREATED) {
        this.recentCreated = this.recentCreated.slice(-MAX_RECENT_CREATED)
      }
    }
    // Fan out to live sockets for this session. Enumerate accepted sockets so
    // fan-out is correct after WebSocket hibernation (no in-memory socket map).
    // Only `synced` sockets receive live frames; an un-synced socket is still
    // mid-handshake and will pick this event up in its `sync` replay snapshot.
    const message = JSON.stringify(incoming)
    for (const ws of this.state.getWebSockets()) {
      const meta = ws.deserializeAttachment() as SocketMeta | null
      if (!meta?.synced) continue
      if (!sessionId || meta.sessionId === sessionId) {
        try {
          ws.send(message)
        } catch {
          // Dead/closing socket — getWebSockets() will stop returning it.
        }
      }
    }

    return new Response('OK', { status: 200 })
  }

  private async loadActiveThreads(): Promise<Map<string, number>> {
    if (this.activeThreads === null) {
      const stored = await this.state.storage.get<Record<string, number>>(TURN_STREAM_STORAGE_KEYS.activeThreads)
      this.activeThreads = new Map(Object.entries(stored ?? {}))
    }
    return this.activeThreads
  }

  private async persistActiveThreads(map: Map<string, number>): Promise<void> {
    await this.state.storage.put(TURN_STREAM_STORAGE_KEYS.activeThreads, Object.fromEntries(map))
  }

  // ── chat-turn lock ────────────────────────────────────────────────────────

  /** The live lock under `key`. Cancellation never extends TTL; an actual
   *  product child/persistence obligation still vetoes expiry deletion. */
  protected async loadActiveLock(now = Date.now(), key: string = TURN_STREAM_STORAGE_KEYS.lock): Promise<DurableTurnLock | null> {
    const stored = await this.state.storage.get<DurableTurnLock>(key)
    const lock = activeTurnLock(stored, now)
    if (stored && !lock) {
      // Read errors propagate without deleting ownership. The product reads
      // its own durable registered obligations, never inferred child absence.
      const deferred = await this.shouldDeferLockRelease(stored.executionId)
      const current = await this.state.storage.get<DurableTurnLock>(key)
      if (!current) return null
      const live = activeTurnLock(current, Date.now())
      if (live) return live
      const sameGeneration = current.workspaceId === stored.workspaceId && current.threadId === stored.threadId
        && current.scope === stored.scope && current.executionId === stored.executionId && current.lockId === stored.lockId
        && current.startedAt === stored.startedAt && current.expiresAt === stored.expiresAt
        && current.cancellation?.turnStreamId === stored.cancellation?.turnStreamId
      if (deferred || !sameGeneration) {
        // A changed generation is unknown on this observation; the next normal
        // read evaluates that owner instead of deleting it with stale evidence.
        return current.scope ? current : { ...current, scope: 'thread' }
      }
      await this.state.storage.delete(key)
      this.cancellation.expired(current)
    }
    return lock
  }

  private async releaseActiveLock(key: string, input: { executionId: string; lockId?: string }, recovery?: TurnCancellationIdentity): Promise<boolean> {
    const active = await this.loadActiveLock(Date.now(), key)
    if (!active || !turnLockMatchesRelease(active, input)) return false
    if (recovery && !this.cancellation.permitsRecovery(active, recovery)) return false
    await this.state.storage.delete(key)
    this.cancellation.released(active)
    return true
  }

  /** Park a release on the lock itself; {@link completeDeferredLockRelease}
   *  finishes it once the product's deferred condition settles. */
  private async deferLockRelease(key: string, input: { executionId: string; lockId?: string }): Promise<boolean> {
    const active = await this.loadActiveLock(Date.now(), key)
    if (!active || !turnLockMatchesRelease(active, input)) return false
    if (active.releasePending) return true
    await this.state.storage.put(key, { ...active, releasePending: true })
    return true
  }

  /** Delete expired thread locks, so a thread whose release never arrived
   *  leaves no row behind once its lock's TTL passes. */
  private async pruneExpiredThreadLocks(now: number): Promise<void> {
    const threadLocks = await this.state.storage.list<DurableTurnLock>({ prefix: TURN_STREAM_STORAGE_KEYS.threadLockPrefix })
    for (const [key, stored] of threadLocks) {
      if (!activeTurnLock(stored, now)) await this.loadActiveLock(now, key)
    }
  }

  private async handleLockAcquire(request: Request): Promise<Response> {
    const body = await jsonBody(request)
    const workspaceId = stringValue(body?.workspaceId)
    const threadId = stringValue(body?.threadId)
    const executionId = stringValue(body?.executionId)
    const lockId = stringValue(body?.lockId)
    const scope: TurnLockScope | null =
      body?.scope === 'workspace' ? 'workspace' : body?.scope === 'thread' ? 'thread' : null
    const turnId = stringValue(body?.turnId) ?? undefined
    const cancellation = body?.cancellation && typeof body.cancellation === 'object'
      ? stringValue((body.cancellation as Record<string, unknown>).turnStreamId) : null
    if (body?.cancellation !== undefined && !cancellation) return jsonResponse({ error: 'Missing cancellation turnStreamId' }, 400)
    if (!workspaceId || !threadId || !executionId || !lockId || !scope) {
      return jsonResponse({ error: 'Missing workspaceId, threadId, executionId, lockId, or scope' }, 400)
    }

    const key = turnLockStorageKey(scope, threadId)
    const now = Date.now()
    const active = await this.loadActiveLock(now, key)
    if (active) {
      return jsonResponse({ acquired: false, active } satisfies TurnLockAcquireResult, 409)
    }
    if (scope === 'thread') {
      await this.pruneExpiredThreadLocks(now)
      // Product deferral reads can yield to another acquire while pruning an
      // unrelated expired thread. Recheck the target before claiming it.
      const current = await this.loadActiveLock(Date.now(), key)
      if (current) return jsonResponse({ acquired: false, active: current } satisfies TurnLockAcquireResult, 409)
    }

    const lock = createTurnLock(
      { workspaceId, threadId, scope, executionId, lockId, ...(turnId ? { turnId } : {}),
        ...(cancellation ? { cancellation: { turnStreamId: cancellation } } : {}) },
      Date.now(),
      this.options.lockTtlMs ?? TURN_LOCK_TTL_MS,
    )
    await this.state.storage.put(key, lock)
    return jsonResponse({ acquired: true, lock } satisfies TurnLockAcquireResult)
  }

  private async handleLockRelease(request: Request, park = false): Promise<Response> {
    const body = await jsonBody(request)
    const executionId = stringValue(body?.executionId)
    const lockId = stringValue(body?.lockId)
    if (!executionId || !lockId) {
      return jsonResponse({ error: 'Missing executionId or lockId' }, 400)
    }

    const key = lockStorageKeyOf(body)
    if (park || await this.shouldDeferLockRelease(executionId)) {
      const deferred = await this.deferLockRelease(key, { executionId, lockId })
      return jsonResponse({ released: false, deferred })
    }
    const released = await this.releaseActiveLock(key, { executionId, lockId })
    return jsonResponse({ released })
  }

  private async handleLockReleaseInterrupted(request: Request): Promise<Response> {
    const body = await jsonBody(request)
    if (body?.cancel === true) {
      const identity = readTurnCancellationIdentity(body)
      if (!identity) return jsonResponse({ error: 'Missing exact cancellation identity' }, 400)
      if (!await this.authorizeControl(request, 'turn-cancel', identity)) return jsonResponse({ error: 'Invalid cancellation capability' }, 401)
      return jsonResponse(await this.cancellation.request(identity))
    }
    const threadId = stringValue(body?.threadId)
    const interruptedAt =
      typeof body?.interruptedAt === 'number' && Number.isFinite(body.interruptedAt) ? body.interruptedAt : undefined
    if (!threadId || interruptedAt === undefined) {
      return jsonResponse({ error: 'Missing threadId or interruptedAt' }, 400)
    }
    const turnId = stringValue(body?.turnId) ?? undefined
    const key = lockStorageKeyOf(body)

    const active = await this.loadActiveLock(Date.now(), key)
    if (!active) return jsonResponse({ released: false })
    const recovery = body?.recovery && typeof body.recovery === 'object'
      ? readTurnCancellationIdentity(body.recovery as Record<string, unknown>) : null
    if (body?.recovery !== undefined && (!recovery || !await this.authorizeControl(request, 'turn-recovery', recovery))) {
      return jsonResponse({ error: 'Invalid owner recovery capability' }, 401)
    }
    // Legacy native probes do not attest to a Router owner. Recovery additionally
    // needs exact positive owner evidence and must not race an owner connection.
    if (active.cancellation) {
      if (!recovery || !this.cancellation.permitsRecovery(active, recovery)) return jsonResponse({ released: false })
    }
    // A deferred product task holds the scope even against an out-of-band
    // release — the box is still being read.
    if (await this.shouldDeferLockRelease(active.executionId)) {
      return jsonResponse({ released: false })
    }
    if (!interruptedReleaseApplies(active, { threadId, interruptedAt, ...(turnId ? { turnId } : {}) })) {
      return jsonResponse({ released: false })
    }
    // Recheck this generation after a product deferral read; a successor never
    // inherits the old owner's recovery authority.
    return jsonResponse({ released: await this.releaseActiveLock(key, { executionId: active.executionId, lockId: active.lockId }, recovery ?? undefined) })
  }

  // ── durable turn-event storage (TurnEventStore backing) ───────────────────

  private async handleTurnEventsAppend(request: Request): Promise<Response> {
    const body = await jsonBody(request)
    const events = Array.isArray(body?.events) ? body.events : null
    if (!events) return jsonResponse({ error: 'Missing events' }, 400)
    for (const row of events) {
      const seq = (row as { seq?: unknown }).seq
      const event = (row as { event?: unknown }).event
      if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1 || typeof event !== 'string') {
        return jsonResponse({ error: 'Invalid turn-event row' }, 400)
      }
    }
    const status = await this.state.storage.get<string>(TURN_STREAM_STORAGE_KEYS.turnStatus)
    if (status === 'complete' || status === 'error') return jsonResponse({ appended: 0 })
    for (const row of events as Array<{ seq: number; event: string }>) {
      await this.state.storage.put(turnEventStorageKey(row.seq), row.event)
    }
    return jsonResponse({ appended: events.length })
  }

  private async handleTurnEventsRead(request: Request): Promise<Response> {
    const body = await jsonBody(request)
    const fromSeq = typeof body?.fromSeq === 'number' && Number.isFinite(body.fromSeq) ? Math.trunc(body.fromSeq) : 0
    const rows = await this.state.storage.list<string>({
      prefix: TURN_STREAM_STORAGE_KEYS.turnEventPrefix,
      start: turnEventStorageKey(fromSeq + 1),
    })
    const events: Array<{ seq: number; event: string }> = []
    for (const [key, event] of rows) {
      const seq = Number(key.slice(TURN_STREAM_STORAGE_KEYS.turnEventPrefix.length))
      if (Number.isFinite(seq) && seq > fromSeq) events.push({ seq, event })
    }
    return jsonResponse({ events })
  }

  private async handleTurnStatusSet(request: Request): Promise<Response> {
    const body = await jsonBody(request)
    const status = body?.status
    if (status !== 'running' && status !== 'complete' && status !== 'error') {
      return jsonResponse({ error: 'Invalid status' }, 400)
    }
    await this.state.storage.put(TURN_STREAM_STORAGE_KEYS.turnStatus, status)
    return jsonResponse({ ok: true })
  }

  private async handleTurnStatusGet(): Promise<Response> {
    const status = await this.state.storage.get<string>(TURN_STREAM_STORAGE_KEYS.turnStatus)
    return jsonResponse({ status: status ?? null })
  }

  // ── scope index (listRunning reconnect discovery) ─────────────────────────

  private async handleScopeStatusSet(request: Request): Promise<Response> {
    const body = await jsonBody(request)
    const turnId = stringValue(body?.turnId)
    const status = body?.status
    if (!turnId || (status !== 'running' && status !== 'complete' && status !== 'error')) {
      return jsonResponse({ error: 'Invalid scope-status request' }, 400)
    }
    const index =
      (await this.state.storage.get<Record<string, ScopeTurnEntry>>(TURN_STREAM_STORAGE_KEYS.turnScope)) ?? {}
    index[turnId] = { status, updatedAt: Date.now() }
    const entries = Object.entries(index)
    if (entries.length > MAX_SCOPE_TURNS) {
      // Prune oldest terminal entries first; a running turn is never dropped.
      const removable = entries
        .filter(([, entry]) => entry.status !== 'running')
        .sort((a, b) => a[1].updatedAt - b[1].updatedAt)
      for (const [id] of removable.slice(0, entries.length - MAX_SCOPE_TURNS)) {
        delete index[id]
      }
    }
    await this.state.storage.put(TURN_STREAM_STORAGE_KEYS.turnScope, index)
    return jsonResponse({ ok: true })
  }

  private async handleScopeRunningList(): Promise<Response> {
    const index =
      (await this.state.storage.get<Record<string, ScopeTurnEntry>>(TURN_STREAM_STORAGE_KEYS.turnScope)) ?? {}
    const cutoff = Date.now() - Math.max(
      1,
      this.options.runningTurnLeaseMs ?? DEFAULT_RUNNING_TURN_LEASE_MS,
    )
    const running = Object.entries(index)
      .filter(([, entry]) => entry.status === 'running' && entry.updatedAt >= cutoff)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .map(([turnId]) => turnId)
    return jsonResponse({ running })
  }
}
