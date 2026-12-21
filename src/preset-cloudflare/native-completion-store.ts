import type { NativeCompletionAdmissionStore } from '../chat-routes/native-completion'
import type { TurnTraceSummary, TurnSpanRecord } from '../turn-trace/index'
import type { TurnLockReleaseInput } from '../turn-stream/core'
import type { D1Like } from './index'

/** Server-authorized identities. Products extend this with typed settlement data, never credentials. */
export interface NativeCompletionPayload {
  executionId: string
  nativeExecutionId: string
  turnId: string
  sessionId: string
  workspaceId: string
  threadId: string
  userId: string
  turnStreamId: string
  registeredAt: number
  lock: TurnLockReleaseInput
}

/** Absolute event clocks retain both request and post-admission origins. */
export interface NativeCompletionCheckpoint {
  checkpointTruncated?: boolean
  requestStartedAt: number
  phaseStartedAt?: number
  turnStartedAt: number
  firstVisibleAt?: number
  firstTextAt?: number
  trace: {
    traceId: string
    executionId: string
    rootSpanId: string
    startedAt: number
    spans: TurnSpanRecord[]
    summary: TurnTraceSummary
    truncatedSpans?: number
  }
  phasesMs: Record<string, number>
  concurrentMs: Record<string, number>
  queries: Record<string, number>
  /** Set by `refuse`: the dispatch of native attempt `turnId` created no execution. Later checkpoints keep it. */
  dispatchRefusal?: { error: string; turnId: string; at: number }
}

interface StoredRow {
  payload: string
  checkpoint: string
  state: 'open' | 'closed'
  owner_lease_until: number
  closed_at: number | null
  updated_at: number
  finalized_at: number | null
  vault_reconciled_at: number | null
}

/**
 * How long the projection lease lasts after the request last renewed it. The lease means a request still projects the turn:
 * the request renews it while it forwards the turn's events, and nothing else does. When the request dies (a closed tab,
 * a drain Cloudflare ends 30 s after its response), its lease lapses within this time, and the Workflow writes the
 * answer at its next poll after the work ends.
 */
export const NATIVE_COMPLETION_PROJECTION_LEASE_MS = 20_000

const changed = (result: unknown) => (result as { meta?: { changes?: number } }).meta?.changes === 1

export function createD1NativeCompletionStore<TPayload extends NativeCompletionPayload>(db: D1Like, table: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error('Invalid native completion table')
  const read = async (executionId: string) => {
    const row = await db.prepare(`SELECT * FROM ${table} WHERE execution_id = ?`)
      .bind(executionId).first<StoredRow>()
    return row ? { payload: JSON.parse(row.payload) as TPayload,
      checkpoint: JSON.parse(row.checkpoint) as NativeCompletionCheckpoint,
      state: row.state, ownerLeaseUntil: row.owner_lease_until, closedAt: row.closed_at,
      updatedAt: row.updated_at, finalizedAt: row.finalized_at, vaultReconciledAt: row.vault_reconciled_at } : null
  }
  const admission = (row: Awaited<ReturnType<typeof read>>) => row ? {
    executionId: row.payload.executionId, state: row.state,
    admittedTurnIds: [row.payload.nativeExecutionId], ownerLeaseUntil: row.ownerLeaseUntil,
    closedAt: row.closedAt, updatedAt: row.updatedAt,
    ...(row.checkpoint.dispatchRefusal?.turnId === row.payload.nativeExecutionId
      ? { dispatchRefusal: row.checkpoint.dispatchRefusal.error } : {}),
  } : null
  /** Close an open admission whose lease has passed. True only for the call that closed it. */
  const closeExpired = async (id: string, now: Date) => changed(await db.prepare(`UPDATE ${table}
      SET state = 'closed', closed_at = ?, updated_at = ? WHERE execution_id = ? AND state = 'open' AND owner_lease_until <= ?`)
    .bind(now.getTime(), now.getTime(), id, now.getTime()).run())
  const admissionStore: NativeCompletionAdmissionStore = {
    read: async id => admission(await read(id)),
    // Seeing the work live does not renew the lease: only the projecting request does (`renewProjection`). When the
    // observer renewed it for 120 s, a turn whose request died was written about 120 s after its work ended (Disco #1015).
    renew: async id => admission(await read(id)),
    async closeExpired(id, now) {
      await closeExpired(id, now)
      return admission(await read(id))
    },
  }
  return {
    read, admissionStore, closeExpired,
    /** The projecting request still forwards this turn: hold its lease for another `NATIVE_COMPLETION_PROJECTION_LEASE_MS`. */
    async renewProjection(executionId: string) {
      await db.prepare(`UPDATE ${table} SET owner_lease_until = max(owner_lease_until, ?)
        WHERE execution_id = ? AND state = 'open'`).bind(Date.now() + NATIVE_COMPLETION_PROJECTION_LEASE_MS, executionId).run()
    },
    async projectionEnded(executionId: string) {
      // This relinquishes only the request's admission lease. The observer
      // still requires the exact native ledger to be terminal before closing.
      await db.prepare(`UPDATE ${table} SET owner_lease_until = ?
        WHERE execution_id = ? AND state = 'open'`).bind(Date.now(), executionId).run()
    },
    async register(payload: TPayload, checkpoint: NativeCompletionCheckpoint) {
      await db.prepare(`INSERT INTO ${table}
        (execution_id, payload, checkpoint, owner_lease_until, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(execution_id) DO NOTHING`).bind(payload.executionId, JSON.stringify(payload),
          JSON.stringify(checkpoint), payload.registeredAt + NATIVE_COMPLETION_PROJECTION_LEASE_MS, payload.registeredAt).run()
      const retained = await read(payload.executionId)
      if (!retained || retained.payload.workspaceId !== payload.workspaceId
        || retained.payload.threadId !== payload.threadId || retained.payload.userId !== payload.userId
        || retained.payload.turnStreamId !== payload.turnStreamId || retained.payload.lock.lockId !== payload.lock.lockId
        || retained.state !== 'open') {
        throw new Error('Native completion identity is already owned by another admission')
      }
      // Model failover stays under the original logical turn and lock. Only
      // its live owner can move the exact native observation to a new attempt.
      const updated = await db.prepare(`UPDATE ${table} SET payload = ?, checkpoint = ?,
        owner_lease_until = ?, updated_at = ? WHERE execution_id = ? AND state = 'open'`)
        .bind(JSON.stringify(payload), JSON.stringify(checkpoint), Date.now() + NATIVE_COMPLETION_PROJECTION_LEASE_MS,
          Date.now(), payload.executionId).run()
      if (!changed(updated)) throw new Error('Native completion admission closed before dispatch')
    },
    async checkpoint(executionId: string, value: NativeCompletionCheckpoint) {
      // Only two event transitions write after registration: first visible and
      // first text. A delayed request write cannot overwrite terminal state,
      // and a request's final snapshot keeps a recorded dispatch refusal.
      const json = JSON.stringify(value)
      await db.prepare(`UPDATE ${table} SET checkpoint = CASE WHEN json_type(checkpoint, '$.dispatchRefusal') IS NULL THEN ?
          ELSE json_set(?, '$.dispatchRefusal', json(json_extract(checkpoint, '$.dispatchRefusal'))) END, updated_at = ?
        WHERE execution_id = ? AND finalized_at IS NULL`)
        .bind(json, json, Date.now(), executionId).run()
    },
    /** Close the admission because native attempt `turnId`'s dispatch created no execution. True when it was recorded:
     *  false for a finalized admission, or one a later attempt has taken over. */
    async refuse(executionId: string, turnId: string, error: string): Promise<boolean> {
      const now = Date.now()
      const refused = await db.prepare(`UPDATE ${table} SET state = 'closed', closed_at = coalesce(closed_at, ?), updated_at = ?,
          checkpoint = json_set(checkpoint, '$.dispatchRefusal', json(?))
        WHERE execution_id = ? AND finalized_at IS NULL AND json_extract(payload, '$.nativeExecutionId') = ?`)
        .bind(now, now, JSON.stringify({ error, turnId, at: now }), executionId, turnId).run()
      return changed(refused)
    },
    async vaultReconciled(executionId: string) {
      await db.prepare(`UPDATE ${table} SET vault_reconciled_at = ?
        WHERE execution_id = ? AND finalized_at IS NULL`).bind(Date.now(), executionId).run()
    },
    async finalized(executionId: string) {
      await db.prepare(`UPDATE ${table} SET state = 'closed', finalized_at = ?,
        closed_at = coalesce(closed_at, ?), updated_at = ? WHERE execution_id = ? AND finalized_at IS NULL`)
        .bind(Date.now(), Date.now(), Date.now(), executionId).run()
    },
  }
}
