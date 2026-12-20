import { createOperatorClient } from '../operator/client.js'
import type { OperatorWorkspace } from '../operator/contract.js'
import { Failure, type MemberSession } from './session.js'

/** Historical receipt type retained for consumers that read previous results. */
export type ComputerProof = 'digest' | 'file'

const REQUEST_MS = 30_000
const KEY_LIFETIME_MS = 60 * 60_000

interface OperatorAccess {
  workspace: OperatorWorkspace
  /** The app's own account of what the key may do. */
  scopes: readonly string[]
}

/** An expiring key for the signed-in member, through the route every app's API access page uses. */
export async function mintKey(session: MemberSession): Promise<{ id: string; key: string }> {
  const response = await session.fetch('/api/keys', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(REQUEST_MS),
    body: JSON.stringify({
      name: `conformance ${new Date().toISOString()}`, scopes: ['operator:read'],
      expiresAt: new Date(Date.now() + KEY_LIFETIME_MS).toISOString(), workspaceIds: [],
    }),
  })
  if (response.status === 404) {
    throw new Failure('the app has no key route (POST /api/keys answered 404), give the runner a read-only operator key')
  }
  const body = await response.json().catch(() => null) as { id?: unknown; key?: unknown; error?: unknown } | null
  if (!response.ok || typeof body?.id !== 'string' || typeof body.key !== 'string') {
    throw new Failure(`POST /api/keys answered ${response.status}: ${typeof body?.error === 'string' ? body.error.slice(0, 160) : 'no key in the response'}`)
  }
  return { id: body.id, key: body.key }
}

/** Revokes a key this run created. Apps accept the id in the path, or in the body of the collection route. */
export async function revokeKey(session: MemberSession, id: string): Promise<void> {
  const byPath = await session.fetch(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(REQUEST_MS) })
  if (byPath.ok) return
  const byBody = await session.fetch('/api/keys', {
    method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(REQUEST_MS),
  })
  if (byBody.ok) return
  throw new Failure(`the minted key ${id} was not revoked: DELETE /api/keys/:id answered ${byPath.status}, DELETE /api/keys ${byBody.status} (it expires within the hour)`)
}

/** Resolve exactly one workspace through read-only operator routes. */
export async function openOperatorAccess(
  { origin, key, workspace, allowHttpLoopback }: {
    origin: string; key: string; workspace: string | undefined; allowHttpLoopback: boolean
  },
): Promise<OperatorAccess> {
  const client = createOperatorClient({
    origin, allowHttpLoopback,
    getApiKey: () => key,
    fetchImpl: (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_MS)]) : AbortSignal.timeout(REQUEST_MS) }),
  })
  const described = await client.describe()
  if (!described.succeeded) throw new Failure(`GET /api/operator/v1 answered ${described.status} ${described.code}: ${described.error.slice(0, 160)}`)
  const scopes = described.value.principal.scopes
  if (!scopes.includes('operator:read') && !scopes.includes('*')) throw new Failure('the operator key lacks operator:read')
  const listed = await client.listWorkspaces()
  if (!listed.succeeded) throw new Failure(`GET /api/operator/v1/workspaces answered ${listed.status} ${listed.code}: ${listed.error.slice(0, 160)}`)
  const chosen = workspace
    ? listed.value.filter(candidate => candidate.id === workspace || candidate.name === workspace)
    : listed.value.length === 1 ? listed.value : []
  if (chosen.length !== 1) {
    const names = listed.value.slice(0, 12).map(candidate => `${candidate.name} (${candidate.id.slice(0, 8)})`).join(', ')
    throw new Failure(workspace
      ? `${chosen.length} of the key's ${listed.value.length} workspaces match "${workspace}": ${names}`
      : `the key reaches ${listed.value.length} workspaces; name the canary workspace: ${names}`)
  }
  return { workspace: chosen[0]!, scopes }
}
