import { describe, expect, it, vi } from 'vitest'

import { createDurableTurnLock, createTurnStreamUpgradeHandler } from '../../src/turn-stream/adapters'
import { TURN_STREAM_TOKEN_HEADER, verifyTurnStreamToken } from '../../src/turn-stream/core'
import { createMemoryTurnStreamHarness, MEMORY_TURN_STREAM_AUTH_SECRET } from '../../src/turn-stream/memory'

function forwarding() {
  const fetch = vi.fn(async (_request: Request | string) => new Response('forwarded'))
  const namespace = { idFromName: (name: string) => name, get: () => ({ fetch }) }
  return { fetch, namespace }
}

const authSecret = MEMORY_TURN_STREAM_AUTH_SECRET

describe('custom workspace lock admission', () => {
  it('maps a signed refusal from the real lock to service unavailability, preserving a later valid turn', async () => {
    const { namespace } = createMemoryTurnStreamHarness()
    const connect = (secret: string) => createDurableTurnLock({ namespace, auth: { secret }, scopeOf: () => 'workspace' })
    const args = { identity: { tenantId: 'studio', sessionId: 'inbox' }, executionId: 'first-turn', context: undefined, body: {} }
    const rejected = await connect('different-key-with-sufficient-length').acquire(args)
    if (rejected.acquired) throw new Error('A mismatched key admitted work')
    expect(rejected.response.status).toBe(503)
    expect(await rejected.response.json()).toMatchObject({ code: 'chat.lock_not_configured' })
    const valid = connect(authSecret)
    const admitted = await valid.acquire(args)
    if (!admitted.acquired) throw new Error('The rejected request left a lock behind')
    await valid.release(admitted.handle)
  })

  it('also fails closed when the key changes between stale lock recovery and the second acquire', async () => {
    const { namespace } = createMemoryTurnStreamHarness()
    const auth = { secret: authSecret }
    const args = { identity: { tenantId: 'studio', sessionId: 'inbox' }, executionId: 'first-turn', context: undefined, body: {} }
    const owner = createDurableTurnLock({ namespace, auth, scopeOf: () => 'workspace' })
    const first = await owner.acquire(args)
    if (!first.acquired) throw new Error('Expected a held lock')
    const next = createDurableTurnLock({
      namespace, auth, scopeOf: () => 'workspace',
      reconcile: async () => {
        await owner.release(first.handle)
        auth.secret = 'different-key-with-sufficient-length'
        return { released: true }
      },
    })
    const result = await next.acquire({ ...args, executionId: 'second-turn' })
    if (result.acquired) throw new Error('A mismatched key admitted work')
    expect(result.response.status).toBe(503)
    expect(await result.response.json()).toMatchObject({ code: 'chat.lock_not_configured' })
  })

  it.each(['', 'x'.repeat(31)])('refuses an invalid signing key before dispatch or object access (%#)', async secret => {
    const { namespace, fetch } = forwarding()
    const lock = createDurableTurnLock({ namespace, auth: { secret }, scopeOf: () => 'workspace' })
    const result = await lock.acquire({
      identity: { tenantId: 'studio', sessionId: 'inbox' }, executionId: 'first-turn', context: undefined, body: {},
    })
    if (result.acquired) throw new Error('An unauthenticated lock admitted work')
    expect(result.response.status).toBe(503)
    expect(await result.response.json()).toEqual({
      code: 'chat.lock_not_configured', error: 'Durable turn locking is not configured',
    })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('workspace WebSocket forwarding', () => {
  it('authorizes first and replaces client token fields with an internal header', async () => {
    const { namespace, fetch } = forwarding()
    const authorize = vi.fn(async () => ({ ok: true as const }))
    const forward = createTurnStreamUpgradeHandler({ namespace, authSecret, authorize })
    const request = new Request('https://app.test/api/session-stream?workspaceId=customer.example&token=stale', {
      headers: { Upgrade: 'WebSocket', [TURN_STREAM_TOKEN_HEADER]: 'stale' },
    })
    const response = await forward(request)
    expect(response?.status).toBe(200)
    expect(authorize).toHaveBeenCalledWith(request, { workspaceId: 'customer.example' })
    const forwarded = fetch.mock.calls[0]?.[0]
    expect(forwarded).toBeInstanceOf(Request)
    if (!(forwarded instanceof Request)) throw new Error('Expected a forwarded request')
    expect(new URL(forwarded.url).searchParams.has('token')).toBe(false)
    expect(await verifyTurnStreamToken('customer.example', forwarded.headers.get(TURN_STREAM_TOKEN_HEADER) ?? '', authSecret)).toBe(true)
  })

  it('does not touch the Durable Object when workspace access is refused', async () => {
    const { namespace, fetch } = forwarding()
    const forward = createTurnStreamUpgradeHandler({
      namespace, authSecret, authorize: async () => ({ ok: false, response: new Response('Forbidden', { status: 403 }) }),
    })
    const response = await forward(new Request('https://app.test/api/session-stream?workspaceId=ws', {
      headers: { Upgrade: 'websocket' },
    }))
    expect(response?.status).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses the removed thread viewer route instead of subscribing to workspace signals', async () => {
    const { namespace, fetch } = forwarding()
    const forward = createTurnStreamUpgradeHandler({ namespace, authSecret, authorize: async () => ({ ok: true }) })
    const response = await forward(new Request('https://app.test/api/session-stream?workspaceId=ws&threadId=thread', {
      headers: { Upgrade: 'websocket' },
    }))
    expect(response?.status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
  })
})
