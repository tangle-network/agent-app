/**
 * Worker adapters for durable turn storage, single-flight locks, workspace signals, and turns hosted in an object.
 * Namespace interfaces remain structural so Cloudflare bindings and the memory harness
 * run the same authenticated request path.
 * Products provide workspace authorization and their binding's TURN_STREAM_AUTH_SECRET.
 */

import { connectDurableTurnCancellation, type TurnCancellationConnection, type TurnCancellationIdentity } from './cancellation'
import { unconfiguredLock, validTurnSecret } from './lock-configuration'
import { reconcileStaleTurnLock, type ReconcileStaleTurnLockOptions, type StaleTurnLockOwnerProbeResult } from '../chat-routes/stale-turn-lock'
import type { TurnEventStore, TurnStatus } from '../stream/turn-buffer'
import {
  TURN_STREAM_PATHS,
  TURN_STREAM_TOKEN_HEADER,
  mintTurnStreamToken,
  scopeIndexChannelKey,
  turnHostChannelKey,
  turnLockChannelKey,
  turnStorageChannelKey,
  workspaceChannelKey,
  type DurableTurnLock,
  type TurnLockAcquireResult,
  type TurnLockReleaseInput,
  type TurnLockInterruptedReleaseInput,
  type TurnLockScope,
  type TurnStreamEvent,
  type TurnStreamTokenClaims,
} from './core'

// ── structural namespace ────────────────────────────────────────────────────

/** Resolve a stub interface for handling fetch requests with optional initialization parameters */
export interface TurnStreamStubLike {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>
}

/** Cloudflare placement hints. A hint affects only a channel's first creation, never an existing object's location. */
export type TurnStreamLocationHint = 'wnam' | 'enam' | 'sam' | 'weur' | 'eeur' | 'apac' | 'apac-ne' | 'apac-se' | 'oc' | 'afr' | 'me'

/** The default matches the application D1 region unless its binding descriptor names another region. */
export const DEFAULT_TURN_LOCK_LOCATION_HINT: TurnStreamLocationHint = 'enam'

/** The surface of `DurableObjectNamespace` the adapters use. */
export interface TurnStreamNamespaceLike {
  idFromName(name: string): unknown
  get(id: unknown, options?: { locationHint?: string }): TurnStreamStubLike
}

const INTERNAL_ORIGIN = 'https://turn-stream.internal'

/** The HMAC secret shared between this worker and its `TurnStreamDO` binding.
 *  Every adapter call mints a channel-bound capability token from it; the DO
 *  refuses requests without one (issue #746). Products pass the same value
 *  the DO resolves — `env.TURN_STREAM_AUTH_SECRET`. */
export interface TurnStreamAuth {
  secret: string
}

async function postJson<T>(
  namespace: TurnStreamNamespaceLike,
  channelKey: string,
  path: string,
  body: unknown,
  auth: TurnStreamAuth,
  claims?: TurnStreamTokenClaims,
): Promise<{ status: number; body: T }> {
  const stub = namespace.get(namespace.idFromName(channelKey))
  const response = await stub.fetch(`${INTERNAL_ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [TURN_STREAM_TOKEN_HEADER]: await mintTurnStreamToken(channelKey, auth.secret, undefined, undefined, claims),
    },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as T }
}

async function postJsonOk<T>(
  namespace: TurnStreamNamespaceLike,
  channelKey: string,
  path: string,
  body: unknown,
  auth: TurnStreamAuth,
  claims?: TurnStreamTokenClaims,
): Promise<T> {
  const result = await postJson<T>(namespace, channelKey, path, body, auth, claims)
  if (result.status !== 200) {
    throw new Error(`turn-stream ${path} failed with status ${result.status}`)
  }
  return result.body
}

// ── TurnEventStore adapter (the real turnStore) ─────────────────────────────

/**
 * Optional Durable Object backend for {@link TurnEventStore}.
 * Each turn has its own named instance; a per-scope index tracks running turns.
 * Products choose this adapter or the D1 backend independently of their lock
 * and workspace-signal transport.
 */
export function createDurableObjectTurnEventStore(
  namespace: TurnStreamNamespaceLike,
  auth: TurnStreamAuth,
): TurnEventStore {
  return {
    async append(turnId, events) {
      if (!events.length) return
      await postJsonOk(namespace, turnStorageChannelKey(turnId), TURN_STREAM_PATHS.turnEventsAppend, { events }, auth)
    },
    async read(turnId, fromSeq) {
      const body = await postJsonOk<{ events: Array<{ seq: number; event: string }> }>(
        namespace,
        turnStorageChannelKey(turnId),
        TURN_STREAM_PATHS.turnEventsRead,
        { fromSeq },
        auth,
      )
      return body.events
    },
    async setStatus(turnId, status, scopeId, options) {
      // This store keeps no update time to preserve or compare; refuse rather than write unguarded.
      if (options?.preserveUpdatedAt || options?.onlyIfRunningBefore !== undefined) {
        throw new Error('The turn-stream Durable Object store does not support guarded or time-preserving status writes')
      }
      await postJsonOk(namespace, turnStorageChannelKey(turnId), TURN_STREAM_PATHS.turnStatusSet, { status }, auth)
      if (scopeId) {
        await postJsonOk(namespace, scopeIndexChannelKey(scopeId), TURN_STREAM_PATHS.scopeStatusSet, {
          turnId,
          status,
        }, auth)
      }
    },
    async getStatus(turnId) {
      const body = await postJsonOk<{ status: TurnStatus | null }>(
        namespace,
        turnStorageChannelKey(turnId),
        TURN_STREAM_PATHS.turnStatusGet,
        {},
        auth,
      )
      return body.status
    },
    async listRunning(scopeId) {
      const body = await postJsonOk<{ running: string[] }>(
        namespace,
        scopeIndexChannelKey(scopeId),
        TURN_STREAM_PATHS.scopeRunningList,
        {},
        auth,
      )
      return body.running
    },
  }
}

// ── lock primitives (usable outside the route seam too) ─────────────────────

/** Define input parameters required to acquire a durable turn lock in a workspace thread context */
export interface AcquireDurableTurnLockInput {
  workspaceId: string
  threadId: string
  scope: TurnLockScope
  executionId: string
  turnId?: string
  /** Supply to reclaim/retry with a stable id; default mints a UUID. */
  lockId?: string
  cancellation?: { turnStreamId: string }
}

class LockAuthenticationError extends Error {}

/** Acquire a durable turn lock in the specified namespace with given input parameters */
export async function acquireDurableTurnLock(
  namespace: TurnStreamNamespaceLike,
  input: AcquireDurableTurnLockInput,
  auth: TurnStreamAuth,
): Promise<TurnLockAcquireResult> {
  const lockId = input.lockId ?? crypto.randomUUID()
  const key = turnLockChannelKey(input.workspaceId, input.threadId, input.scope)
  const result = await postJson<TurnLockAcquireResult>(namespace, key, TURN_STREAM_PATHS.lockAcquire, {
    ...input,
    lockId,
  }, auth)
  if (result.status === 401) throw new LockAuthenticationError('turn-stream lock acquire failed with status 401')
  if (result.status !== 200 && result.status !== 409) {
    throw new Error(`turn-stream lock acquire failed with status ${result.status}`)
  }
  return result.body
}

/**
 * Read a channel's active turn lock without changing it.
 *
 * The first request to a Durable Object that has never been used creates it,
 * which measured 1.3-2.4 s for a thread's first turn in GTM production
 * against 0.05-0.33 s once it exists; every lock now lives on the
 * workspace channel, which exists after the workspace's first turn. A peek
 * sent as soon as a turn is admitted wakes that object if it was evicted.
 */
export async function peekDurableTurnLock(
  namespace: TurnStreamNamespaceLike,
  input: { workspaceId: string } & ({ scope: 'workspace'; threadId?: string } | { scope: TurnLockScope; threadId: string }),
  auth: TurnStreamAuth,
): Promise<DurableTurnLock | null> {
  const key = turnLockChannelKey(input.workspaceId, input.threadId ?? '', input.scope)
  const result = await postJson<{ active?: DurableTurnLock | null }>(namespace, key, TURN_STREAM_PATHS.lockPeek, {
    scope: input.scope,
    threadId: input.threadId,
  }, auth)
  if (result.status !== 200) throw new Error(`turn-stream lock peek failed with status ${result.status}`)
  return result.body.active ?? null
}

/** Release a durable turn lock and indicate if the release was successful or deferred */
export async function releaseDurableTurnLock(
  namespace: TurnStreamNamespaceLike,
  input: TurnLockReleaseInput,
  auth: TurnStreamAuth,
): Promise<{ released: boolean; deferred?: boolean }> {
  const key = turnLockChannelKey(input.workspaceId, input.threadId, input.scope)
  return postJsonOk(namespace, key, TURN_STREAM_PATHS.lockRelease, input, auth)
}

/** Park the exact lock's release for its durable owner; any answer but a parked 200 leaves the lock held. */
export async function parkDurableTurnLock(namespace: TurnStreamNamespaceLike, input: TurnLockReleaseInput, auth: TurnStreamAuth): Promise<boolean> {
  const key = turnLockChannelKey(input.workspaceId, input.threadId, input.scope)
  return (await postJsonOk<{ deferred?: boolean }>(namespace, key, TURN_STREAM_PATHS.lockPark, input, auth)).deferred === true
}

/** Fenced out-of-band release — the DO refuses a successor lock (started
 *  after `interruptedAt`) and a turnId mismatch. Returns whether any scope
 *  released. */
export async function releaseInterruptedDurableTurnLock(
  namespace: TurnStreamNamespaceLike,
  input: TurnLockInterruptedReleaseInput,
  auth: TurnStreamAuth,
): Promise<boolean> {
  const scopes: readonly TurnLockScope[] = input.scope ? [input.scope] : ['workspace', 'thread']
  for (const scope of scopes) {
    const key = turnLockChannelKey(input.workspaceId, input.threadId, scope)
    const result = await postJsonOk<{ released: boolean }>(namespace, key, TURN_STREAM_PATHS.lockReleaseInterrupted, {
      scope,
      threadId: input.threadId,
      interruptedAt: input.interruptedAt,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      ...(input.recovery ? { recovery: input.recovery } : {}),
    }, auth, input.recovery ? { purpose: 'turn-recovery', identity: input.recovery } : undefined)
    if (result.released) return true
  }
  return false
}

// ── stale-lock reconciliation against the DO ────────────────────────────────

/** Define options to reconcile stale durable turn locks with context, namespace, workspace, and active lock details */
export interface ReconcileStaleDurableTurnLockOptions
  extends Pick<
    ReconcileStaleTurnLockOptions,
    'probeSandbox' | 'probeSession' | 'unknownEvidencePolicy' | 'graceMs' | 'terminalGraceMs' | 'context' | 'log' | 'now'
  > {
  namespace: TurnStreamNamespaceLike
  auth: TurnStreamAuth
  workspaceId: string
  threadId: string
  /** The lock the acquire attempt was refused on. */
  active: DurableTurnLock
  /** Cancellable Router locks require positive exact outer + child quiescence; native-only probes cannot attest it. */
  probeOwner?(identity: TurnCancellationIdentity): Promise<StaleTurnLockOwnerProbeResult>
}

/**
 * `/chat-routes`' `reconcileStaleTurnLock` policy wired to the DO: the
 * product supplies the probes (which box, what its session says), the policy
 * decides, and a release lands as a FENCED interrupted release —
 * `interruptedAt` is the policy's `fence.observedAt`, so a successor lock
 * acquired while the probes were in flight survives by construction.
 */
export async function reconcileStaleDurableTurnLock(
  options: ReconcileStaleDurableTurnLockOptions,
): Promise<{ released: boolean; diagnostics: Record<string, unknown> }> {
  const { namespace, auth, workspaceId, threadId, active, probeOwner, ...policy } = options
  const owner = active.cancellation ? { workspaceId: active.workspaceId, threadId: active.threadId, scope: active.scope,
    executionId: active.executionId, lockId: active.lockId, turnStreamId: active.cancellation.turnStreamId } : undefined
  return reconcileStaleTurnLock({
    ...policy,
    lockStartedAt: active.startedAt,
    ...(owner ? { owner: { identity: owner,
      probe: probeOwner ?? (async (identity: TurnCancellationIdentity) => ({ identity, status: 'unknown' as const })) } } : {}),
    release: (fence) =>
      releaseInterruptedDurableTurnLock(namespace, {
        workspaceId,
        threadId: active.threadId,
        scope: active.scope,
        interruptedAt: fence.observedAt,
        ...(active.turnId ? { turnId: active.turnId } : {}),
        ...(owner ? { recovery: owner } : {}),
      }, auth),
  })
}

/** What the box a held lock's turn ran work on reports: executions still active and sessions seen, or no answer. */
export type HolderBoxReport = { live: number; sessions: number } | 'unreachable' | 'timeout'

/** Whether a held lock's turn still runs, in the owner rule's terms; diagnostics are counts and classes only. */
type HolderEvidence = { status: 'live' | 'abandoned' | 'unknown'; diagnostics: Record<string, unknown> }

/**
 * The reclaim for a lock whose turn died with its invocation (a closed tab, a runtime limit), which releases nothing,
 * so without it the lock refuses every turn in its scope until its TTL. A live turn renews its running row every 30 s,
 * so a holder thread with an unexpired running turn holds. Box work a turn started (a sandbox turn, a detached computer
 * step) outlives the invocation, so with no running row the box answers next: an active execution there holds. Without
 * `readHolderBox` no box is read. A holder with neither is released past the policy's terminal grace, so a turn must
 * write its running row within that grace of taking the lock. A parked release and a store that cannot answer hold. A
 * box that does not answer sends a native lock to the policy's unreachable bound by default;
 * `unknownEvidencePolicy: 'hold'` keeps that unknown evidence held instead. A durable-Stop lock always uses the owner
 * rule on the same evidence, where an unanswered read is `unknown` and holds. The 409 carries counts and classes only.
 * Enable it through `createDurableTurnLock`'s `turnStore` rather than as a product `reconcile`: only that lock makes the
 * routes write the early running row and hold a handed-off lock, which this evidence relies on.
 */
export async function reconcileTurnLockFromStoreAndBox(input: {
  namespace: TurnStreamNamespaceLike
  auth: TurnStreamAuth
  turnStore: Required<Pick<TurnEventStore, 'listRunning'>>
  readHolderBox?(active: DurableTurnLock): Promise<HolderBoxReport>
  active: DurableTurnLock
  /** Native unknown-evidence behavior; Router owner behavior is unchanged. */
  unknownEvidencePolicy?: ReconcileStaleTurnLockOptions['unknownEvidencePolicy']
  /** The policy's clock. Default `Date.now`. */
  now?(): number
}): Promise<{ released: boolean; diagnostics: Record<string, unknown> }> {
  const { active, turnStore, readHolderBox } = input
  const unknown = (probeError: string): HolderEvidence => ({ status: 'unknown', diagnostics: { probeError } })
  // A failed read is logged here by class; its message never reaches the 409.
  const unreadable = (probeError: string, error: unknown) => {
    console.warn('[turn-lock] held lock evidence unreadable', { class: probeError, error: error instanceof Error ? error.name : typeof error,
      workspaceId: active.workspaceId, lockId: active.lockId })
    return unknown(probeError)
  }
  const evidence = async (): Promise<HolderEvidence> => {
    if (active.releasePending) return { status: 'live', diagnostics: { releasePending: true } }
    let running: string[]
    try { running = await turnStore.listRunning(active.threadId) }
    catch (error) { return unreadable('turn_store_unreadable', error) }
    if (running.length > 0) return { status: 'live', diagnostics: { runningTurns: running.length } }
    let box: HolderBoxReport
    try { box = readHolderBox ? await readHolderBox(active) : { live: 0, sessions: 0 } }
    catch (error) { return unreadable('box_unreachable', error) }
    if (box === 'unreachable' || box === 'timeout') return unknown(box === 'timeout' ? 'box_read_timeout' : 'box_unreachable')
    if (box.live > 0) return { status: 'live', diagnostics: { liveBoxSessions: box.live, boxSessions: box.sessions } }
    return { status: 'abandoned', diagnostics: { runningTurns: 0, liveBoxSessions: 0, boxSessions: box.sessions } }
  }
  return reconcileStaleDurableTurnLock({
    namespace: input.namespace, auth: input.auth, workspaceId: active.workspaceId, threadId: active.threadId, active, now: input.now,
    unknownEvidencePolicy: input.unknownEvidencePolicy,
    context: { workspaceId: active.workspaceId, threadId: active.threadId, executionId: active.executionId, lockId: active.lockId },
    probeSandbox: async () => ({ status: 'running' }),
    // A native lock: an unreadable store holds; unknown box evidence follows the selected shared policy.
    probeSession: async () => {
      const { status, diagnostics } = await evidence()
      if (status === 'unknown' && diagnostics.probeError !== 'turn_store_unreadable') return { reachable: false, reason: String(diagnostics.probeError) }
      return { reachable: true, terminal: status === 'abandoned', diagnostics }
    },
    // A durable-Stop lock: the owner rule judges the same evidence; unknown holds.
    probeOwner: async identity => ({ identity, ...await evidence() }),
  })
}

// ── ChatTurnLock adapter (the turnLock seam) ────────────────────────────────

/** The subset of `ChatTurnProduceArgs` the lock adapter reads — structural,
 *  so this module needs no import from `/chat-routes/turn-routes` (which
 *  would drag the `agent-runtime` peer into every `/turn-stream` consumer). */
export interface TurnLockSeamArgs<TContext> {
  identity: { tenantId: string; sessionId: string }
  executionId: string
  turnStreamId?: string
  context: TContext
  body: { turnId?: string }
}

/** Verdict shape of the vertical's `turnLock.acquire`. */
export type TurnLockSeamResult =
  | { acquired: true; handle?: unknown; cancellation?: TurnCancellationConnection }
  | { acquired: false; response: Response }

/** Define options for creating a durable turn lock with customizable scope and identification methods */
export interface CreateDurableTurnLockOptions<TContext> {
  /** New channels use this hint; existing channel IDs and locations are preserved. */
  locationHint?: TurnStreamLocationHint
  namespace: TurnStreamNamespaceLike
  /** Capability tokens for the DO; pass the worker's
   *  `env.TURN_STREAM_AUTH_SECRET`. The DO validates every request. */
  auth: TurnStreamAuth
  /** Which lane serializes this turn: `'workspace'` (shared sandbox — one
   *  turn per workspace) or `'thread'` (router lane — one turn per thread). */
  scopeOf(args: TurnLockSeamArgs<TContext>): TurnLockScope
  /** Opt the existing lock into durable Stop. Leave native/durable completion lanes on their existing owner. */
  cancellationOf?(args: TurnLockSeamArgs<TContext>): boolean
  /** The store the routes renew running turns in. Given it and no `reconcile`, a dead holder is reclaimed
   *  ({@link reconcileTurnLockFromStoreAndBox}). */
  turnStore?: Required<Pick<TurnEventStore, 'listRunning'>>
  /** Read the box the holder's turn ran work on (`readHolderBoxSessions` from `/sandbox`). Omit when turns run no box
   *  work: the default reclaim then reads the turn store alone. */
  readHolderBox?(active: DurableTurnLock): Promise<HolderBoxReport>
  /** Select the shared native unknown-evidence policy for the default reclaim. Custom `reconcile` owns its own policy. */
  unknownEvidencePolicy?: ReconcileStaleTurnLockOptions['unknownEvidencePolicy']
  /** The stale-lock policy's clock for the default reclaim, for tests and simulations; the lock's own start stays the
   *  Durable Object's wall clock. Default `Date.now`. */
  now?(): number
  /** Override the execution id the lock records (e.g. a follow-up reclaiming
   *  the execution it already dispatched). Default: the turn's own. */
  lockExecutionIdOf?(args: TurnLockSeamArgs<TContext>): string | undefined
  /** Client turn id recorded on the lock (fences interrupted releases to the
   *  right turn). Default: the request body's `turnId`. */
  clientTurnIdOf?(args: TurnLockSeamArgs<TContext>): string | undefined
  /**
   * Attempt stale-lock recovery after a refused acquire. Return whether the
   * held lock was released (the adapter then retries the acquire once).
   * Products wire {@link reconcileStaleDurableTurnLock} with their sandbox +
   * session probes here. Omit → {@link reconcileTurnLockFromStoreAndBox} when `turnStore` is given, else a refused
   * acquire is final.
   */
  reconcile?(
    args: TurnLockSeamArgs<TContext>,
    active: DurableTurnLock,
  ): Promise<{ released: boolean; diagnostics?: Record<string, unknown> }>
  /** Build the refusal `Response`. Default: a 409 with the shared body shape
   *  (`code`, `message`, lock identity + age, reconcile diagnostics). */
  onRefused?(active: DurableTurnLock, diagnostics: Record<string, unknown> | undefined): Response
}

function defaultRefusalResponse(
  active: DurableTurnLock,
  diagnostics: Record<string, unknown> | undefined,
): Response {
  const workspaceConflict = active.scope === 'workspace'
  return Response.json(
    {
      error: {
        code: workspaceConflict ? 'workspace_turn_in_flight' : 'chat_turn_in_flight',
        message: workspaceConflict
          ? 'A chat turn is already running for this workspace. Wait for it to finish before starting another.'
          : 'A chat turn is already running for this thread. Reconnect to the active response or wait for it to finish.',
        threadId: active.threadId,
        executionId: active.executionId,
        ...(active.turnId ? { turnId: active.turnId } : {}),
        lockStartedAt: active.startedAt,
        lockAgeMs: Date.now() - active.startedAt,
        ...(diagnostics ? { diagnostics } : {}),
      },
    },
    { status: 409 },
  )
}

/**
 * The vertical's `turnLock` seam on the shared DO: dual-scope single-flight
 * acquire (with one reconcile-then-retry pass when the product supplies a
 * stale-lock reconciler) and cooperative release on settle. The returned
 * object satisfies `createChatTurnRoutes`' `ChatTurnLock<TContext>`
 * structurally.
 */
export function createDurableTurnLock<TContext>(options: CreateDurableTurnLockOptions<TContext>): {
  acquire(args: TurnLockSeamArgs<TContext>): Promise<TurnLockSeamResult>
  release(handle: unknown): Promise<void>
  park(handle: unknown): Promise<boolean>
  /** Present only with the default reclaim: a handed-off turn's lock is parked so the reclaim reads it as held. */
  holdForHandoff?(handle: unknown): Promise<boolean>
  warm(target: { tenantId: string; threadId?: string }): Promise<void>
} {
  const namespace: TurnStreamNamespaceLike = {
    idFromName: name => options.namespace.idFromName(name),
    get: (id, init) => options.namespace.get(id, {
      ...init, locationHint: options.locationHint ?? DEFAULT_TURN_LOCK_LOCATION_HINT,
    }),
  }
  const { turnStore } = options
  const reconcile = options.reconcile ?? (turnStore
    ? (_args: TurnLockSeamArgs<TContext>, active: DurableTurnLock) => reconcileTurnLockFromStoreAndBox({
      namespace, auth: options.auth, turnStore, readHolderBox: options.readHolderBox, active, now: options.now,
      unknownEvidencePolicy: options.unknownEvidencePolicy })
    : undefined)
  return {
    // Every lock lives on the workspace channel, so this wakes that object
    // (evicted after idle) before the turn's acquire reaches it.
    async warm(target) {
      await peekDurableTurnLock(namespace, target.threadId
        ? { workspaceId: target.tenantId, threadId: target.threadId, scope: 'thread' }
        : { workspaceId: target.tenantId, scope: 'workspace' }, options.auth)
    },
    async acquire(args) {
      if (!validTurnSecret(options.auth?.secret)) return unconfiguredLock()
      const workspaceId = args.identity.tenantId
      const threadId = args.identity.sessionId
      const scope = options.scopeOf(args)
      const executionId = options.lockExecutionIdOf?.(args) ?? args.executionId
      const turnId = options.clientTurnIdOf ? options.clientTurnIdOf(args) : args.body.turnId
      const cancellable = options.cancellationOf?.(args) === true
      if (cancellable && !args.turnStreamId) throw new Error('Durable cancellation requires the route turnStreamId')
      const input: AcquireDurableTurnLockInput = {
        workspaceId,
        threadId,
        scope,
        executionId,
        ...(turnId ? { turnId } : {}),
        ...(cancellable ? { cancellation: { turnStreamId: args.turnStreamId! } } : {}),
      }

      let acquired: TurnLockAcquireResult
      let diagnostics: Record<string, unknown> | undefined
      try {
        acquired = await acquireDurableTurnLock(namespace, input, options.auth)
        if (!acquired.acquired && reconcile) {
          const reconciled = await reconcile(args, acquired.active)
          diagnostics = reconciled.diagnostics
          if (reconciled.released) {
            acquired = await acquireDurableTurnLock(namespace, input, options.auth)
          }
        }
      } catch (error) {
        if (error instanceof LockAuthenticationError) return unconfiguredLock()
        throw error
      }
      if (!acquired.acquired) {
        return {
          acquired: false,
          response: (options.onRefused ?? defaultRefusalResponse)(acquired.active, diagnostics),
        }
      }
      const handle: TurnLockReleaseInput = {
        workspaceId,
        threadId,
        scope,
        executionId,
        lockId: acquired.lock.lockId,
      }
      if (!cancellable) return { acquired: true, handle }
      try {
        const cancellation = await connectDurableTurnCancellation(options.namespace,
          { ...handle, turnStreamId: args.turnStreamId! }, options.auth)
        return { acquired: true, handle, cancellation }
      } catch (error) {
        // No producer may run without its control connection. Release only this newly acquired generation.
        await releaseDurableTurnLock(options.namespace, handle, options.auth)
        throw error
      }
    },
    async release(handle) {
      if (!handle) return
      await releaseDurableTurnLock(namespace, handle as TurnLockReleaseInput, options.auth)
    },
    async park(handle) {
      return Boolean(handle) && parkDurableTurnLock(namespace, handle as TurnLockReleaseInput, options.auth)
    },
    // A product reconciler or a lock without the default reads `releasePending` its own way; leave it untouched.
    ...(turnStore && !options.reconcile
      ? { holdForHandoff: async (handle: unknown) => Boolean(handle) && parkDurableTurnLock(namespace, handle as TurnLockReleaseInput, options.auth) }
      : {}),
  }
}

// ── broadcast helpers (products wire these into onEvent) ────────────────────

/** Coarse per-workspace marker that a thread's turn started / ended — drives
 *  a sidebar "agent responding" indicator subscribed once per workspace. */
export async function broadcastWorkspaceActivity(
  namespace: TurnStreamNamespaceLike,
  workspaceId: string,
  threadId: string,
  phase: 'start' | 'end',
  auth: TurnStreamAuth,
): Promise<void> {
  try {
    await postJson(namespace, workspaceChannelKey(workspaceId), TURN_STREAM_PATHS.broadcast, {
      type: 'thread.activity',
      timestamp: Date.now(),
      data: { threadId, phase, workspaceId, sessionId: workspaceId },
    } satisfies TurnStreamEvent, auth)
  } catch {
    // Best-effort: the indicator is non-critical UI.
  }
}

/** Per-workspace marker that a new thread was created, so an already-open
 *  history list prepends it without a reload. */
export async function broadcastThreadCreated(
  namespace: TurnStreamNamespaceLike,
  workspaceId: string,
  thread: { threadId: string; title: string },
  auth: TurnStreamAuth,
): Promise<void> {
  try {
    await postJson(namespace, workspaceChannelKey(workspaceId), TURN_STREAM_PATHS.broadcast, {
      type: 'thread.created',
      timestamp: Date.now(),
      data: { threadId: thread.threadId, title: thread.title, workspaceId, sessionId: workspaceId },
    } satisfies TurnStreamEvent, auth)
  } catch {
    // Best-effort: the loader reconciles on the next revalidation.
  }
}

// ── WebSocket upgrade forwarder (worker entry) ──────────────────────────────

/** Represent success or failure of a TURN stream upgrade authorization with optional response data */
export type TurnStreamUpgradeAuthorization = { ok: true } | { ok: false; response: Response }

/** Define options for creating a TURN stream upgrade handler including namespace, path, and authorization logic */
export interface CreateTurnStreamUpgradeHandlerOptions {
  namespace: TurnStreamNamespaceLike
  /** HMAC secret shared with the DO binding (`env.TURN_STREAM_AUTH_SECRET`).
   *  After the product `authorize` passes, the handler mints a channel-bound
   *  capability token and the DO verifies it — the browser never holds it. */
  authSecret: string
  /** The worker route serving the stream. Default `/api/session-stream`. */
  path?: string
  /** Viewer access check (session cookie → workspace membership). */
  authorize(
    request: Request,
    target: { workspaceId: string },
  ): Promise<TurnStreamUpgradeAuthorization>
}

/**
 * The worker-entry WebSocket forwarder — WORKSPACE channel only; a thread's
 * live turn replay is the sandbox session gateway's job. Call BEFORE the
 * app router (a router loader cannot return a 101); returns `null` for
 * requests that are not a WebSocket upgrade on the configured path.
 *
 *   GET {path}?workspaceId=... → workspace channel (sidebar signals)
 *
 * After the 101, the client sends `{type:'sync'}` and receives the
 * current-activity + recent-threads snapshot, then live signals.
 *
 * Security: the product's `authorize` decides whether THIS caller may see the
 * workspace's signals; the channel-bound token this handler then mints is
 * what the DO itself verifies — two independent gates, and the browser never
 * learns the token (it rides the forwarded upgrade request only).
 */
export function createTurnStreamUpgradeHandler(
  options: CreateTurnStreamUpgradeHandlerOptions,
): (request: Request) => Promise<Response | null> {
  const path = options.path ?? '/api/session-stream'
  if (!validTurnSecret(options.authSecret)) {
    throw new Error('createTurnStreamUpgradeHandler requires authSecret (>= 32 chars) — the DO fails closed without tokens')
  }
  return async (request) => {
    const url = new URL(request.url)
    if (url.pathname !== path || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return null

    if (url.searchParams.has('threadId')) {
      return new Response('Thread replay uses the sandbox session gateway or chat replay route', { status: 400 })
    }
    const workspaceId = url.searchParams.get('workspaceId')
    if (!workspaceId) return new Response('Missing workspaceId', { status: 400 })

    const auth = await options.authorize(request, { workspaceId })
    if (!auth.ok) return auth.response

    const key = workspaceChannelKey(workspaceId)
    const stub = options.namespace.get(options.namespace.idFromName(key))

    const forwardUrl = new URL(request.url)
    forwardUrl.searchParams.set('sessionId', workspaceId)
    forwardUrl.searchParams.set('scope', 'workspace')
    forwardUrl.searchParams.delete('token')
    const headers = new Headers(request.headers)
    headers.set(TURN_STREAM_TOKEN_HEADER, await mintTurnStreamToken(key, options.authSecret))
    return stub.fetch(new Request(new Request(forwardUrl, request), { headers }))
  }
}

// ── turn host forwarder (worker entry) ──────────────────────────────────────

/** The turn-stream binding chat turns run in (`createChatTurnRoutes`' `turnHost`); its `TurnStreamDO` subclass passes
 *  `turnRoutes`. */
export interface TurnHost {
  namespace: TurnStreamNamespaceLike & { newUniqueId(): unknown }
  auth: TurnStreamAuth
  /** Placement of each turn's object. Default: the turn lock's region. */
  locationHint?: TurnStreamLocationHint
}

/** Send a turn request, unread and with its credentials, to a new object of the host binding, and return that object's
 *  streamed response. The object's capability names its id, so only this Worker can start a turn there. */
export async function forwardTurnToHost(host: TurnHost, request: Request): Promise<Response> {
  const id = host.namespace.newUniqueId()
  const headers = new Headers(request.headers)
  headers.set(TURN_STREAM_TOKEN_HEADER, await mintTurnStreamToken(turnHostChannelKey(String(id)), host.auth.secret))
  return host.namespace.get(id, { locationHint: host.locationHint ?? DEFAULT_TURN_LOCK_LOCATION_HINT }).fetch(new Request(request, { headers }))
}

/** Answer a turn request from a new object of the host binding. `unreachable` answers for an object that cannot be
 *  reached, with the request's body still unread; a throw from the turn's own code in the object stays a throw. */
export async function runOnTurnHost(host: TurnHost, request: Request, unreachable: (error: unknown) => Promise<Response>): Promise<Response> {
  try {
    const response = await forwardTurnToHost(host, request.clone())
    void request.body?.cancel().catch(() => {})
    // A Durable Object stub's response has immutable headers. Product Workers set security and CORS headers on
    // every route response, so return the stream in a response this Worker owns (legal-agent POST /api/chat
    // answered 500 "Can't modify immutable headers." on 2026-12-06 while its hosted turn ran to completion).
    return new Response(response.body, response)
  } catch (error) {
    if ((error as { remote?: unknown } | null)?.remote === true) throw error
    return unreachable(error)
  }
}
