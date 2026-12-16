import { TurnStreamDO as SharedTurnStreamDO, TURN_STREAM_STORAGE_KEYS, peekDurableTurnLock, type DurableTurnLock } from '@tangle-network/agent-app/turn-stream'
import type { AppEnv } from './env'

/** Sign a read on one dedicated channel. Ignore the result, never accept a
 * caller's channel, and never dispatch a turn or acquire a customer lock. */
export async function chatHealth(env: AppEnv) {
  let ready = false
  if (env.TURN_STREAM && env.TURN_STREAM_AUTH_SECRET) {
    try {
      await peekDurableTurnLock(env.TURN_STREAM, { workspaceId: 'agent-app-release-check', scope: 'workspace' },
        { secret: env.TURN_STREAM_AUTH_SECRET })
      ready = true
    } catch { /* The public receipt never includes lock state or credential details. */ }
  }
  return Response.json({ revision: env.CF_VERSION_METADATA?.id ?? null, chatLock: ready ? 'ready' : 'unavailable' }, {
    status: ready ? 200 : 503, headers: { 'cache-control': 'no-store' },
  })
}

/** A detached sandbox may outlive a Worker and the shared default lease.
 * Keep admission closed until cooperative release or an operator reconciles
 * the actual backend execution. Elapsed time alone never proves it stopped.
 * Auth, atomic admission, fencing and release remain owned by the shared DO.
 */
export class DetachedTurnStreamDO extends SharedTurnStreamDO {
  protected override async loadActiveLock(): Promise<DurableTurnLock | null> {
    return await this.state.storage.get<DurableTurnLock>(TURN_STREAM_STORAGE_KEYS.lock) ?? null
  }
}

// Preserve the generated Worker binding and its integration entrypoint.
export { DetachedTurnStreamDO as TurnStreamDO }
