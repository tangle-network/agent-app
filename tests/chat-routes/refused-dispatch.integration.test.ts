import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SandboxInstance } from '@tangle-network/sandbox'
import { expect, it } from 'vitest'
import { createChatTurnRoutes, type ChatTurnDefaultBackend, type ChatTurnMessageStore } from '../../src/chat-routes/index'
import { defaultChatShell } from '../../src/chat-routes/default-backend'
import { NATIVE_DISPATCH_REFUSED_ERROR } from '../../src/chat-routes/native-completion'
import { ANSWER_NOT_ARRIVED_TEXT } from '../../src/chat-routes/failure-wording'
import { FAILURE_SENTENCES } from '../../src/web/turn-failure-retry'
import { createNativeCompletionOwner } from '../../src/preset-cloudflare/native-completion-owner'
import type { NativeCompletionPayload } from '../../src/preset-cloudflare/native-completion-store'
import { runNativeCompletionWorkflow } from '../../src/preset-cloudflare/native-completion-workflow'
import { PREWARM_CLAIM_TABLE_DDL } from '../../src/sandbox/prewarm-claim-d1'
import { WARM_RECEIPT_TABLE_DDL } from '../../src/sandbox/warm-receipts'
import { createD1TurnEventStore, TURN_EVENTS_MIGRATION_SQL } from '../../src/stream/index'
import { peekDurableTurnLock, type TurnLockReleaseInput } from '../../src/turn-stream/index'
import { createMemoryTurnStreamHarness, MEMORY_TURN_STREAM_AUTH_SECRET } from '../../src/turn-stream/memory'
import { sqliteD1 } from '../launch-invariants/sqlite-d1'

/**
 * A dispatch the Sandbox refuses creates no execution (#1738). The shipped chat route and default backend, the public
 * Sandbox SDK over a loopback platform peer, the native completion owner on a migrated SQLite D1 and the authenticated
 * TurnStreamDO lock; no SDK method, store, fetch or clock is replaced. The peer refuses `agents/run/stream` with 400 for
 * a turn and answers 500 (outcome unknown) for an `unknown-` thread.
 */
const WORKSPACE = 'refused-workspace'
const REFUSAL = 'This session cannot carry runtimeSecrets; create an isolated session first.'
/** A refusal that names missing funds: it fails the same way again until the person adds funds. */
const UNFUNDED = 'Insufficient credits to run this agent.'
/** The Sandbox's answer for a subscription login its vendor no longer renews (agent-container native-credential-refresh.ts). */
const ENDED = 'The login saved as MODEL_PLAN_1 has ended and its provider does not renew it. Sign in again and save the new login as MODEL_PLAN_1.'
/** The same for a login whose renewal no answer confirmed. */
const UNCONFIRMED = 'The login saved as MODEL_PLAN_1 is due for renewal and no answer confirmed it. Try again shortly; if it repeats, sign in again and save the new login as MODEL_PLAN_1.'
const auth = { secret: MEMORY_TURN_STREAM_AUTH_SECRET }

async function boundary(harness: 'opencode' | 'codex' = 'opencode') {
  // The admission table as products migrate it (Disco 0013): `state` admits only open and closed.
  const db = sqliteD1(`${TURN_EVENTS_MIGRATION_SQL};${WARM_RECEIPT_TABLE_DDL};${PREWARM_CLAIM_TABLE_DDL};
    CREATE TABLE message(id TEXT PRIMARY KEY, thread TEXT, role TEXT, content TEXT, parts TEXT);
    CREATE TABLE native_completion (execution_id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, checkpoint TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')), owner_lease_until INTEGER NOT NULL,
      closed_at INTEGER, updated_at INTEGER NOT NULL, finalized_at INTEGER, vault_reconciled_at INTEGER)`)
  const requests: string[] = []
  /** The model each run was asked for: what it runs on and who pays. */
  const models: unknown[] = []
  let origin = ''
  const box = () => ({
    id: 'refused-box', name: `refused-dispatch-${WORKSPACE}`, status: 'running', metadata: { app: 'refused-dispatch', harness },
    filesystemIncarnationId: 'refused-incarnation', filesystemIncarnationProvenance: 'fresh', filesystemIncarnationReadiness: 'ready',
    connection: { runtimeUrl: `${origin}/v1/sandboxes/refused-box/runtime` },
  })
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const path = new URL(request.url!, 'http://peer').pathname
      requests.push(`${request.method} ${path}`)
      const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (path === '/v1/sandboxes') return json(200, { sandboxes: [box()], total: 1 })
      if (path === '/v1/sandboxes/refused-box') return json(200, box())
      if (path === '/v1/sandboxes/refused-box/runtime/messages/turns') return void response.writeHead(204).end()
      if (path.startsWith('/v1/sandboxes/refused-box/runtime/agents/sessions/')) return json(404, { error: { code: 'NOT_FOUND', message: 'No such session.' } })
      if (request.method === 'POST' && path === '/v1/sandboxes/refused-box/runtime/agents/run/stream') {
        const { sessionId, backend } = JSON.parse(body) as { sessionId: string; backend: { model: unknown } }
        models.push(backend.model)
        if (sessionId.startsWith('spent-')) {
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          return void response.end(`event: error\ndata: ${JSON.stringify({ code: 'provider_quota_exhausted', message: 'The usage limit has been reached.' })}\n\n`)
        }
        if (sessionId.startsWith('unknown-')) return json(500, { error: { code: 'INTERNAL_ERROR', message: 'The sidecar failed before it answered.' } })
        if (sessionId.startsWith('ended-')) return json(409, { error: { code: 'STORED_LOGIN_ENDED', message: ENDED } })
        if (sessionId.startsWith('unconfirmed-')) return json(503, { error: { code: 'STORED_LOGIN_RENEWAL_UNCONFIRMED', message: UNCONFIRMED } })
        if (sessionId.startsWith('conflict-')) return json(409, { error: { code: 'EXECUTION_CONFLICT', message: 'This execution already exists.' } })
        return json(400, { error: { code: 'VALIDATION_ERROR', message: sessionId.startsWith('unfunded-') ? UNFUNDED : REFUSAL } })
      }
      return json(404, { error: { code: 'NOT_FOUND', message: `No local route for ${request.method} ${path}.` } })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const durable = createMemoryTurnStreamHarness()
  const store: ChatTurnMessageStore = {
    async listMessages(thread) {
      return db.sqlite.prepare<[string], { id: string; role: 'user' | 'assistant'; content: string; parts: string }>(
        'SELECT id, role, content, parts FROM message WHERE thread = ? ORDER BY rowid').all(thread).map(row => ({ ...row, parts: JSON.parse(row.parts) }))
    },
    async appendMessage(input) {
      const id = input.id ?? crypto.randomUUID()
      db.sqlite.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(id, input.threadId, input.role, input.content, JSON.stringify(input.parts ?? []))
      return { id }
    },
    async updateMessage(id, patch) {
      if (patch.content !== undefined) db.sqlite.prepare('UPDATE message SET content = ? WHERE id = ?').run(patch.content, id)
      if (patch.parts !== undefined) db.sqlite.prepare('UPDATE message SET parts = ? WHERE id = ?').run(JSON.stringify(patch.parts), id)
      return { id }
    },
  }
  // The Workflow binding records each registration; the test runs the owner's Workflow itself.
  const registered: NativeCompletionPayload[] = []
  const boxes: SandboxInstance[] = []
  const owner = createNativeCompletionOwner<NativeCompletionPayload, SandboxInstance>({
    database: db.d1, table: 'native_completion', messages: store, model: () => 'native/model',
    lock: { namespace: durable.namespace, auth },
    workflow: { prefix: 'refused', binding: {
      create: async ({ params }) => { registered.push(params); return { status: async () => ({ status: 'queued' }) } },
      get: async () => { throw new Error('Each registration creates its own Workflow') },
    } },
    reconcile: async () => { throw new Error('A turn that never ran has no files to reconcile') },
  })
  // The registration Disco's completionOwner makes (src/disco/native-completion.ts), returned to the backend.
  const completionOwner: NonNullable<ChatTurnDefaultBackend<undefined>['completionOwner']> = async ({ args, box, sessionId, executionId }) => {
    boxes.push(box)
    const trace = args.trace!
    return owner.register({
      payload: { executionId: args.executionId, nativeExecutionId: executionId, turnId: executionId, sessionId,
        workspaceId: args.identity.tenantId, threadId: args.identity.sessionId, userId: args.identity.userId,
        turnStreamId: args.turnStreamId, registeredAt: Date.now(), lock: args.lock!() as TurnLockReleaseInput },
      trace, turnStartedAt: trace.startedAt, source: box,
      timing: { startedAt: trace.startedAt, phases: () => ({}), concurrent: () => ({}), queries: () => ({}) },
      handoffCompletion: () => args.handoffCompletion!(),
    })
  }
  const routes = (produce: ChatTurnDefaultBackend<undefined>) => createChatTurnRoutes<undefined>({
    projectId: 'refused-dispatch', store, turnStore: createD1TurnEventStore(db.d1), turnTrace: false, produce,
    env: {
      DB: db.d1, TURN_STREAM: durable.namespace, TURN_STREAM_AUTH_SECRET: MEMORY_TURN_STREAM_AUTH_SECRET,
      TANGLE_API_KEY: 'loopback-only-router-key', TANGLE_ROUTER_URL: origin, MODEL_NAME: 'native/model',
      SANDBOX_API_KEY: 'loopback-only-sandbox-key', SANDBOX_GATEWAY_URL: origin,
    },
    authorize: async () => ({ ok: true as const, tenantId: WORKSPACE, userId: 'member', context: undefined }),
  })
  const pending: Promise<unknown>[] = []
  /** One message, read to its end with every waitUntil settled. */
  const send = async (produce: ChatTurnDefaultBackend<undefined>, threadId: string) => {
    const response = await routes(produce).turn(new Request('http://app.local/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId, turnId: crypto.randomUUID(), content: 'Run the director.' }),
    }), { waitUntil(work: Promise<unknown>) { pending.push(work) } })
    const text = await response.text()
    for (let at = 0; at < pending.length; at++) await pending[at]
    return { status: response.status, text }
  }
  const statusOf = (threadId: string) => db.sqlite.prepare<[string], { status: string }>('SELECT status FROM turn_status WHERE scopeId = ?').all(threadId)
  const admission = (executionId: string) => {
    const row = db.sqlite.prepare<[string], { state: string; checkpoint: string; finalized_at: number | null }>(
      'SELECT state, checkpoint, finalized_at FROM native_completion WHERE execution_id = ?').get(executionId)!
    return { state: row.state, finalized: row.finalized_at !== null, refusal: (JSON.parse(row.checkpoint) as { dispatchRefusal?: { error: string } }).dispatchRefusal }
  }
  return { db, store, owner, completionOwner, registered, boxes, requests, models, origin, send, statusOf, admission,
    heldLock: () => peekDurableTurnLock(durable.namespace, { workspaceId: WORKSPACE, scope: 'workspace' }, auth),
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      db.sqlite.close()
    },
  }
}

it('settles a dispatch the Sandbox refused at once: the person reads the refusal, the turn ends as error and the workspace is free', async () => {
  const peer = await boundary()
  try {
    const refused = await peer.send({ router: false, completionOwner: peer.completionOwner }, 'refused')
    // The live request still carries the refusal to the person.
    expect(refused.status).toBe(200)
    expect(refused.text).toContain('"noticeKind":"error"')
    expect(peer.requests.filter(request => request.endsWith('/agents/run/stream'))).toEqual(['POST /v1/sandboxes/refused-box/runtime/agents/run/stream'])
    const [payload] = peer.registered
    expect(peer.registered).toHaveLength(1)
    // The owner wrote a running row at registration (#1740); the refusal ends it as error, and frees the lock now.
    expect(peer.statusOf('refused')).toEqual([{ status: 'error' }])
    expect(await peer.heldLock()).toBeNull()
    expect(peer.admission(payload!.executionId)).toMatchObject({ state: 'closed', finalized: false,
      refusal: { error: expect.stringContaining(REFUSAL) } })
    const answer = (await peer.store.listMessages('refused')).find(message => message.role === 'assistant')
    // No sentence names this refusal, so the person reads that the answer did not arrive, with Try again.
    expect(answer?.parts).toEqual([expect.objectContaining({ type: 'notice', noticeKind: 'error', code: 'native_dispatch_refused',
      text: ANSWER_NOT_ARRIVED_TEXT, retryable: true })])
    // The request's last snapshot (`projectionEnded`) replaces the checkpoint but keeps the refusal.
    const { dispatchRefusal: _recorded, ...snapshot } = (await peer.owner.store.read(payload!.executionId))!.checkpoint
    await peer.owner.store.checkpoint(payload!.executionId, { ...snapshot, firstVisibleAt: snapshot.requestStartedAt })
    expect(peer.admission(payload!.executionId).refusal).toMatchObject({ error: expect.stringContaining(REFUSAL), turnId: payload!.nativeExecutionId })
    expect((await peer.owner.store.read(payload!.executionId))!.checkpoint.firstVisibleAt).toBe(snapshot.requestStartedAt)

    // The owner's Workflow settles the refusal on its first observation: it never sleeps for a second one.
    const steps: string[] = []
    const result = await runNativeCompletionWorkflow(peer.owner.workflow({
      event: { payload: payload! }, initialize: () => {}, source: async () => peer.boxes[0]!,
      step: {
        do: async <T>(name: string, callback: (context: unknown) => Promise<T>) => { steps.push(name); return callback(undefined) },
        sleep: async (name: string) => { throw new Error(`${name}: a refused dispatch waited for another observation`) },
      },
      settle: async () => {}, timing: async () => {}, exportTrace: async () => {},
    }))
    expect(result.state).toBe('failed')
    expect(result.error?.startsWith(`${NATIVE_DISPATCH_REFUSED_ERROR}: `)).toBe(true)
    expect(result.error).toContain(REFUSAL)
    expect(steps.filter(step => step.includes(':observe:drive:'))).toEqual(['native-completion:observe:drive:0'])
    expect(steps).toEqual(expect.arrayContaining(['native-completion:finalize-buffer', 'native-completion:release-lock', 'refused:finalized']))
    expect(peer.statusOf('refused')).toEqual([{ status: 'error' }])
    expect(peer.admission(payload!.executionId)).toMatchObject({ state: 'closed', finalized: true })

    // The workspace's next message is admitted, not answered `workspace_turn_in_flight`.
    expect((await peer.send({ router: false, completionOwner: peer.completionOwner }, 'next')).status).toBe(200)
  } finally { await peer.close() }
}, 15_000)

it('reads a refusal that names missing funds as its fixed sentence, with no Try again', async () => {
  const peer = await boundary()
  try {
    await peer.send({ router: false, completionOwner: peer.completionOwner }, 'unfunded-thread')
    const [payload] = peer.registered
    expect(peer.admission(payload!.executionId)).toMatchObject({ state: 'closed', refusal: { error: expect.stringContaining(UNFUNDED) } })
    const answer = (await peer.store.listMessages('unfunded-thread')).find(message => message.role === 'assistant')
    expect(answer?.parts).toEqual([expect.objectContaining({ type: 'notice', noticeKind: 'error', code: 'native_dispatch_refused',
      text: 'Insufficient credits. Open billing to add funds before trying again.', retryable: false })])
    expect(JSON.stringify(answer?.parts)).not.toContain(UNFUNDED)
  } finally { await peer.close() }
}, 15_000)

it('settles a turn at once whose subscription login ended: the Sandbox answers 409 before any run, unlike other conflicts', async () => {
  const peer = await boundary()
  try {
    await peer.send({ router: false, completionOwner: peer.completionOwner }, 'ended-thread')
    const [payload] = peer.registered
    expect(peer.admission(payload!.executionId)).toMatchObject({ state: 'closed', refusal: { error: expect.stringContaining(ENDED) } })
    expect(await peer.heldLock()).toBeNull()
    const answer = (await peer.store.listMessages('ended-thread')).find(message => message.role === 'assistant')
    expect(answer?.parts).toEqual([expect.objectContaining({ type: 'notice', noticeKind: 'error', code: 'native_dispatch_refused',
      text: FAILURE_SENTENCES.subscription_ended, retryable: false })])
    expect(JSON.stringify(answer?.parts)).not.toContain('MODEL_PLAN')

    // An unconfirmed renewal ends the turn just as fast, and sending again can help.
    const runs = () => peer.requests.filter(request => request.endsWith('/agents/run/stream')).length
    const before = runs()
    await peer.send({ router: false, completionOwner: peer.completionOwner }, 'unconfirmed-thread')
    // The SDK sends a 503 four times within seconds. Nothing waits on, as it would for a computer that is restarting.
    expect(runs() - before).toBeLessThanOrEqual(4)
    expect(peer.admission(peer.registered[1]!.executionId)).toMatchObject({ state: 'closed', refusal: { error: expect.stringContaining(UNCONFIRMED) } })
    expect(await peer.heldLock()).toBeNull()
    const unconfirmed = (await peer.store.listMessages('unconfirmed-thread')).find(message => message.role === 'assistant')
    expect(unconfirmed?.parts).toEqual([expect.objectContaining({ type: 'notice', noticeKind: 'error', code: 'native_dispatch_refused',
      text: FAILURE_SENTENCES.subscription_unconfirmed, retryable: true })])
    expect(JSON.stringify(unconfirmed?.parts)).not.toContain('MODEL_PLAN')

    await peer.send({ router: false, completionOwner: peer.completionOwner }, 'conflict-thread')
    expect(peer.admission(peer.registered[2]!.executionId)).toMatchObject({ state: 'open', refusal: undefined })
    expect(await peer.heldLock()).toMatchObject({ executionId: peer.registered[2]!.executionId })
  } finally { await peer.close() }
}, 15_000)

// A plan that can't pay ends the turn in its own words. Nothing else is asked to pay: not the app's key, a balance or a minted key.
it.each([
  ['its limit is used up', 'spent-thread', FAILURE_SENTENCES.provider_quota],
  ['its login ended', 'ended-plan', FAILURE_SENTENCES.subscription_ended],
])("asks nobody else to pay when a person's plan can't: %s", async (_why, threadId, shown) => {
  const peer = await boundary('codex')
  try {
    const cliAuth = { account: 'plan-1', secretEnv: 'MODEL_PLAN_1', format: 'bundle' as const }
    const shell = defaultChatShell('refused-dispatch', { SANDBOX_API_KEY: 'loopback-only-sandbox-key', SANDBOX_GATEWAY_URL: peer.origin }, {})
    const answer = await peer.send({ router: false, completionOwner: peer.completionOwner, resolveSandboxBinding: async () => ({
      harness: 'codex', model: 'gpt-6.2-sol',
      shell: { ...shell, provider: { providerName: 'openai', modelName: 'gpt-6.2-sol', defaultModel: 'gpt-6.2-sol', cliAuth } },
    }) }, threadId)
    expect(answer.text).toContain(shown)
    expect(peer.models).toEqual([{ model: 'gpt-6.2-sol', provider: 'openai', authMode: 'oauth', cliAuth }])
    expect(peer.requests.filter(request => /completions|\/keys|billing/.test(request))).toEqual([])
    expect(answer.text).not.toMatch(/MODEL_PLAN|loopback-only/)
  } finally { await peer.close() }
}, 15_000)

it('answers a plain message in the sandbox when the app runs on a login, with the router option left out', async () => {
  const peer = await boundary('codex')
  try {
    const cliAuth = { account: 'plan-1', secretEnv: 'MODEL_PLAN_1', format: 'bundle' as const }
    const shell = defaultChatShell('refused-dispatch', { SANDBOX_API_KEY: 'loopback-only-sandbox-key', SANDBOX_GATEWAY_URL: peer.origin }, {})
    const answer = await peer.send({ harness: 'codex', completionOwner: peer.completionOwner,
      shell: { ...shell, provider: { providerName: 'openai', modelName: 'native/model', cliAuth } } }, 'spent-router-left-out')
    expect(answer.text).toContain(FAILURE_SENTENCES.provider_quota)
    expect(peer.models).toEqual([{ model: 'native/model', provider: 'openai', authMode: 'oauth', cliAuth }])
    expect(peer.requests.filter(request => /completions|\/keys|billing/.test(request))).toEqual([])
  } finally { await peer.close() }
}, 15_000)

it('keeps a dispatch whose outcome is unknown with its owner: a 500 may have admitted the run, so the workspace stays held', async () => {
  const peer = await boundary()
  try {
    await peer.send({ router: false, completionOwner: peer.completionOwner }, 'unknown-outcome')
    const [payload] = peer.registered
    expect(peer.admission(payload!.executionId)).toMatchObject({ state: 'open', refusal: undefined })
    expect(await peer.owner.observe(payload!, peer.boxes[0]!)).toEqual({ state: 'running' })
    expect(peer.statusOf('unknown-outcome')).toEqual([{ status: 'running' }])
    expect(await peer.heldLock()).toMatchObject({ executionId: payload!.executionId })
    const contender = await peer.send({ router: false, completionOwner: peer.completionOwner }, 'contender')
    expect(contender.status).toBe(409)
    expect(JSON.parse(contender.text)).toMatchObject({ error: { code: 'workspace_turn_in_flight', threadId: 'unknown-outcome' } })
  } finally { await peer.close() }
}, 15_000)

it('releases a turn with no durable owner when the Sandbox refused its run, rather than parking the lock', async () => {
  const peer = await boundary()
  try {
    const refused = await peer.send({ router: false }, 'unowned')
    expect(refused.text).toContain('"noticeKind":"error"')
    expect(peer.statusOf('unowned')).toEqual([{ status: 'error' }])
    expect(await peer.heldLock()).toBeNull()
    expect((await peer.send({ router: false }, 'unowned-next')).status).toBe(200)
  } finally { await peer.close() }
}, 15_000)
