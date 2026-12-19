import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { canonicalCandidateDigest } from '@tangle-network/agent-interface'
import { Sandbox } from '@tangle-network/sandbox'
import { expect, it } from 'vitest'
import { createChatTurnRoutes, steerSandboxExecution, type ChatTurnMessageStore } from '../../src/chat-routes/index'
import { createChatStore, createChatTables, type ChatDatabase } from '../../src/chat-store/index'
import { createMemoryTurnEventStore } from '../../src/stream/index'
import { openDatabase } from '../teams/db-helper'

const run = {
  runId: 'run-1', provider: 'opencode', environmentId: 'fixture-box', sessionId: 'session-1', executionId: 'execution-1',
  requestDigest: `sha256:${'a'.repeat(64)}`,
}

const cases = [
  { mode: 'queued', status: 200, delivered: 'queued', recorded: true },
  { mode: 'interrupt', status: 200, delivered: 'queued', recorded: true },
  { mode: 'another-execution', status: 200, delivered: 'not_live', recorded: false },
  { mode: 'ended', status: 200, delivered: 'not_live', recorded: false },
  { mode: 'unsupported', status: 200, delivered: 'unsupported', recorded: false },
  { mode: 'not-running-turn', status: 409, delivered: null, recorded: false },
  { mode: 'empty', status: 400, delivered: null, recorded: false },
  { mode: 'unauthenticated', status: 401, delivered: null, recorded: false },
] as const

/** Real SQLite store + the real public Sandbox SDK over loopback HTTP; the sidecar's steer route is the fixture. */
it.each(cases)('hands a message to the exact running execution and records it: $mode', async ({ mode, status, delivered, recorded }) => {
  const tables = createChatTables()
  const database = openDatabase([tables.threads, tables.messages])
  const store = createChatStore(database as unknown as ChatDatabase, tables)
  await store.createThread({ id: 'thread', workspaceId: 'workspace' })
  const steers: Array<Record<string, unknown>> = []
  const server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://source.test').pathname
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const json = (value: unknown, code = 200) => response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (path === '/v1/sandboxes/fixture-box') return json({ id: 'fixture-box', status: 'running',
        filesystemIncarnationId: 'fixture-incarnation', filesystemIncarnationProvenance: 'fresh', filesystemIncarnationReadiness: 'ready',
        connection: { runtimeUrl: `${baseUrl}/v1/sandboxes/fixture-box/runtime` } })
      if (path.endsWith('/runtime/agents/sessions/session-1')) {
        const executionId = mode === 'another-execution' ? 'execution-2' : 'execution-1'
        return json({ id: 'session-1', status: mode === 'ended' ? 'completed' : 'running',
          ...(mode === 'ended' ? {} : { activeExecutionId: executionId }), latestExecutionId: executionId,
          runControlRef: { ...run, executionId } })
      }
      if (path.endsWith('/runtime/agents/sessions/session-1/steer')) {
        if (mode === 'unsupported') return json({ error: 'not found' }, 404)
        const steer = JSON.parse(body) as Record<string, unknown>
        steers.push(steer)
        return json({ operationId: steer.operationId, run: steer.run, requestDigest: canonicalCandidateDigest(steer), status: 'queued' })
      }
      return json({ error: 'unexpected request' }, 500)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const client = new Sandbox({ apiKey: 'local-fixture', baseUrl })
  const routes = createChatTurnRoutes({ projectId: 'steer-boundary', store: store as unknown as ChatTurnMessageStore,
    turnStore: createMemoryTurnEventStore(), turnTrace: false,
    async authorize({ request, intent, threadId }) {
      expect(intent).toBe('steer')
      expect(threadId).toBe('thread')
      if (request.headers.get('authorization') !== 'Bearer member') return { ok: false as const, response: new Response(null, { status: 401 }) }
      return { ok: true as const, tenantId: 'workspace', userId: 'member', context: undefined }
    },
    produce: () => { throw new Error('A mid-turn message must never start a model producer') },
    steer: {
      target: async ({ body }) => body.turnId !== 'turn-1' || mode === 'not-running-turn'
        ? Response.json({ error: 'This turn already ended.', code: 'steer_turn_ended' }, { status: 409 })
        : { deliver: async input => steerSandboxExecution((await client.get('fixture-box'))!.session('session-1'), { ...input, executionId: 'execution-1' }) },
    },
    log: () => {},
  })
  const send = (steerId = 'steer-0001') => routes.steer(new Request('https://app.test/chat/steer', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: mode === 'unauthenticated' ? 'Bearer stranger' : 'Bearer member' },
    body: JSON.stringify({ threadId: 'thread', turnId: 'turn-1', steerId, content: mode === 'empty' ? '   ' : '  Use the 2025 figures.  ',
      ...(mode === 'interrupt' ? { interrupt: true } : {}) }),
  }))
  try {
    const response = await send()
    expect(response.status).toBe(status)
    const rows = await store.listMessages('thread')
    expect(rows.length).toBe(recorded ? 1 : 0)
    if (delivered) expect(await response.json()).toMatchObject({ status: delivered, delivered: recorded })
    if (recorded) {
      expect(rows[0]).toMatchObject({ id: 'steer:steer-0001', role: 'user', content: 'Use the 2025 figures.' })
      expect(rows[0]!.parts?.[0]).toMatchObject({ type: 'text', text: 'Use the 2025 figures.',
        steer: { turnId: 'turn-1', steerId: 'steer-0001', status: 'queued', interrupt: mode === 'interrupt' } })
      expect(steers).toHaveLength(1)
      expect(steers[0]).toMatchObject({ operationId: 'steer-steer-0001', run, interrupt: mode === 'interrupt' })
      expect(String(steers[0]!.message)).toContain('Use the 2025 figures.')
    } else {
      expect(steers).toEqual([])
    }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    database.$client.close()
  }
})

it('is unavailable without a steer capability', async () => {
  const tables = createChatTables()
  const database = openDatabase([tables.threads, tables.messages])
  const routes = createChatTurnRoutes({ projectId: 'steer-off', store: createChatStore(database as unknown as ChatDatabase, tables) as unknown as ChatTurnMessageStore,
    turnStore: createMemoryTurnEventStore(), turnTrace: false,
    authorize: async () => { throw new Error('An unconfigured steer must not authorize') },
    produce: () => { throw new Error('never') }, log: () => {} })
  const response = await routes.steer(new Request('https://app.test/chat/steer', { method: 'POST', body: '{}' }))
  expect(response.status).toBe(405)
  database.$client.close()
})
