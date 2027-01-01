import { describe, expect, it, vi } from 'vitest'
import {
  createChatOperatorAdapter,
  createOperatorApi,
  createOperatorClient,
  operatorTurnUsage,
  type ChatOperatorAdapterOptions,
  type ChatOperatorAdmission,
  type ChatOperatorAdmissionStore,
  type ChatOperatorMessage,
  type ChatOperatorThread,
} from '../src/operator'
import type { RequestApiKey } from '../src/platform/api-key-auth'
import { createMemoryTurnStreamHarness, MEMORY_TURN_STREAM_AUTH_SECRET, TurnStreamDO, type TurnHost } from '../src/turn-stream'
import type { ChatMessageRow } from '../src/chat-store'

// Chat-store rows are accepted as they are, typed parts included.
const _chatStoreRowsFit: (rows: ChatMessageRow[]) => ChatOperatorMessage[] = (rows) => rows
void _chatStoreRowsFit

type Identity = { userId: string }
const ORIGIN = 'https://app.example'

function setup(options: {
  turnStatus?: ChatOperatorAdapterOptions<Identity>['turnStatus']
  turnApprovals?: ChatOperatorAdapterOptions<Identity>['turnApprovals']
  admissions?: ChatOperatorAdmissionStore<Identity>
  threads?: Map<string, ChatOperatorThread>
  messages?: Map<string, ChatOperatorMessage[]>
  reply?: (content: string) => Record<string, unknown>
  running?: () => string[] | null
  noAssistantReply?: boolean
  failureOf?: ChatOperatorAdapterOptions<Identity>['failureOf']
  inputIncludesCache?: ChatOperatorAdapterOptions<Identity>['inputIncludesCache']
} = {}) {
  const threads = options.threads ?? new Map<string, ChatOperatorThread>([
    ['thread-b', { id: 'thread-b', workspaceId: 'ws-b', title: 'Other' }],
    ['thread-colleague', { id: 'thread-colleague', workspaceId: 'ws-a', title: 'A colleague\'s conversation' }],
  ])
  // Conversations that belong to one user, as in an app whose threads are per user.
  const owners = new Map([['thread-colleague', 'colleague']])
  const messages = options.messages ?? new Map<string, ChatOperatorMessage[]>()
  let clock = 0
  const runTurn = vi.fn(async (_ctx: unknown, input: { threadId: string; turnId: string; content: string }) => {
    const list = messages.get(input.threadId) ?? []
    list.push({ id: `u-${input.turnId}`, role: 'user', content: input.content, parts: [{ type: 'text', text: input.content, turnId: input.turnId }], createdAt: ++clock })
    const reply = options.reply?.(input.content) ?? { content: `Done: ${input.content}`, parts: [{ type: 'session-artifact', path: 'notes/plan.md', action: 'created' }] }
    if (!options.noAssistantReply) list.push({ id: `a-${input.turnId}`, role: 'assistant', content: String(reply.content ?? ''), parts: (reply.parts as Array<Record<string, unknown>>) ?? [], createdAt: ++clock, servedModel: 'gpt-6-luna', costUsd: 0.12,
      ...(reply.metadata ? { metadata: reply.metadata as Record<string, unknown> } : {}),
      ...(reply.usage ? reply.usage as Pick<ChatOperatorMessage, 'inputTokens' | 'cacheReadTokens' | 'outputTokens'> : {}) })
    messages.set(input.threadId, list)
    return new Response('{"type":"text"}\n{"type":"done"}\n', { headers: { 'content-type': 'application/x-ndjson' } })
  })
  const adapter = createChatOperatorAdapter<Identity>({
    origin: ORIGIN,
    ...(options.admissions ? { admissions: options.admissions } : {}),
    ...(options.turnStatus ? { turnStatus: options.turnStatus } : {}),
    ...(options.turnApprovals ? { turnApprovals: options.turnApprovals } : {}),
    workspaces: {
      authorize: async (_ctx, workspaceId) => (workspaceId === 'ws-a' ? { id: 'ws-a', name: 'Firm', role: 'owner' } : null),
      list: async () => [{ id: 'ws-a', name: 'Firm', role: 'owner' }],
    },
    threads: {
      get: async (id, ctx) => {
        const owner = owners.get(id)
        return owner && owner !== ctx.identity.userId ? null : threads.get(id) ?? null
      },
      create: async (_ctx, input) => {
        if (threads.has(input.id)) throw new Error('UNIQUE constraint failed: thread.id')
        const thread = { ...input }
        threads.set(input.id, thread)
        return thread
      },
      listMessages: async (id, ctx) => (owners.get(id) ?? ctx.identity.userId) === ctx.identity.userId ? messages.get(id) ?? [] : [],
    },
    runTurn,
    runningTurns: async () => options.running?.() ?? [],
    ...(options.failureOf ? { failureOf: options.failureOf } : {}),
    ...(options.inputIncludesCache !== undefined ? { inputIncludesCache: options.inputIncludesCache } : {}),
  })
  const api = createOperatorApi<RequestApiKey, Identity>({
    app: { id: 'legal', name: 'Legal' },
    keys: {
      verify: async (authorization) => authorization === 'Bearer lak_ok'
        ? { keyId: 'key-1', ownerId: 'owner', scopes: ['operator:read', 'operator:run'], expiresAt: Date.now() + 60_000 } : null,
      resolveIdentity: async (key) => ({ userId: key.ownerId }),
      claimRequest: async () => ({ allowed: true }),
    },
    adapter,
  })
  const client = createOperatorClient({ origin: ORIGIN, getApiKey: () => 'lak_ok', fetchImpl: (input, init) => api.handle(new Request(input, init)) })
  return { client, runTurn, threads, messages }
}

describe('chat operator adapter', () => {
  it('runs a turn through the app chat route and returns its settled reply', async () => {
    const { client, runTurn, threads } = setup()
    const started = await client.startTurn('ws-a', { content: 'Review the lease', turnId: '1f0c5a3e-9b7d-4c21-8e6f-0a1b2c3d4e5f' })

    expect(started).toMatchObject({ succeeded: true, value: {
      state: 'succeeded', reply: { content: 'Done: Review the lease' }, model: 'gpt-6-luna', costUsd: 0.12,
      files: [{ path: 'notes/plan.md', action: 'created' }],
    } })
    if (!started.succeeded) return
    expect(threads.get(started.value.threadId)).toMatchObject({ workspaceId: 'ws-a', title: 'Review the lease' })
    expect(started.value.url).toBe(`${ORIGIN}/app/ws-a/chat/${started.value.threadId}`)

    // A retried start with the same turn id reads the recorded turn and never runs it again.
    const retried = await client.startTurn('ws-a', { content: 'Review the lease', turnId: '1f0c5a3e-9b7d-4c21-8e6f-0a1b2c3d4e5f' })
    expect(retried).toMatchObject({ succeeded: true, value: { threadId: started.value.threadId, state: 'succeeded' } })
    expect(runTurn).toHaveBeenCalledTimes(1)

    const thread = await client.getThread('ws-a', started.value.threadId)
    expect(thread).toMatchObject({ succeeded: true, value: { latestTurn: { turnId: '1f0c5a3e-9b7d-4c21-8e6f-0a1b2c3d4e5f', state: 'succeeded' } } })
  })

  it('keeps an open decision on its own settled turn until the app resolves it', async () => {
    const turnId = crypto.randomUUID()
    const review = { id: 'plan-1', kind: 'plan', title: 'Review the plan', decidedBy: 'owner' } as const
    let open = true
    const { client, runTurn } = setup({
      turnApprovals: async (_ctx, _workspace, _thread, user) => open && user.id === `u-${turnId}` ? [review] : [],
    })
    const started = await client.startTurn('ws-a', { content: 'Draft a plan', turnId })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'succeeded', approvals: [review] } })
    if (!started.succeeded) return
    const { threadId } = started.value
    await client.startTurn('ws-a', { threadId, content: 'Explain it', turnId: crypto.randomUUID() })
    expect(await client.getThread('ws-a', threadId)).toMatchObject({ value: { latestTurn: { approvals: [] } } })
    const read = () => client.getTurn('ws-a', threadId, turnId)
    expect(await read()).toMatchObject({ value: { approvals: [review] } })
    open = false
    expect(await read()).toMatchObject({ value: { state: 'succeeded', approvals: [] } })
    expect(runTurn).toHaveBeenCalledTimes(2)
  })

  it('reports a tool call the harness refused even when the turn recovered and answered', async () => {
    // The part legal-agent production stored (turn-health classify.ts): a completed `invalid` call carrying the refusal.
    const refusal = "Model tried to call unavailable tool 'submit_proposal'. Available tools: bash, read, submit_proposal_submit_proposal."
    const { client } = setup({ reply: (content) => ({ content: `Done: ${content}`, parts: [
      { type: 'tool', tool: 'invalid', state: { status: 'completed', input: { tool: 'submit_proposal', error: refusal } } },
      { type: 'text', text: `Done: ${content}` },
    ] }) })

    const started = await client.startTurn('ws-a', { content: 'Draft the proposal' })

    expect(started).toMatchObject({ succeeded: true, value: {
      state: 'succeeded', reply: { content: 'Done: Draft the proposal' },
      refusedToolCalls: [{ tool: 'submit_proposal', error: refusal }],
    } })
  })

  it('reports the token usage stored on the reply row, and none when the row has none', async () => {
    const { client } = setup({ reply: (content) => ({ content: `Done: ${content}`, parts: [],
      ...(content === 'Metered' ? { usage: { inputTokens: 1200, cacheReadTokens: 800, outputTokens: 0, reasoningTokens: 40 } } : {}),
      ...(content === 'Partly metered' ? { usage: { outputTokens: 55, inputTokens: 300, cacheReadTokens: 0 } } : {}),
      ...(content === 'Cache unrecorded' ? { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: null } } : {}) }) })

    const metered = await client.startTurn('ws-a', { content: 'Metered' })
    if (!metered.succeeded) throw new Error(metered.error)
    // A recorded zero is reported; columns the operator turn does not carry are not.
    // The adapter does not know which agent-app wrote the row, so a cached split is ambiguous and inputTokens is omitted.
    expect(metered.value.usage).toEqual({ cachedInputTokens: 800, outputTokens: 0 })

    const partly = await client.startTurn('ws-a', { content: 'Partly metered' })
    if (!partly.succeeded) throw new Error(partly.error)
    // A recorded zero cache read makes the input count unambiguous.
    expect(partly.value.usage).toEqual({ inputTokens: 300, cachedInputTokens: 0, outputTokens: 55 })

    // A missing cache count is unknown, not zero, so the input count is omitted.
    const unrecorded = await client.startTurn('ws-a', { content: 'Cache unrecorded' })
    if (!unrecorded.succeeded) throw new Error(unrecorded.error)
    expect(unrecorded.value.usage).toEqual({ outputTokens: 20 })

    const unmetered = await client.startTurn('ws-a', { content: 'Unmetered' })
    if (!unmetered.succeeded) throw new Error(unmetered.error)
    expect(unmetered.value.state).toBe('succeeded')
    expect('usage' in unmetered.value).toBe(false)
    // An app whose rows all exclude cache reads says so, and gets the uncached input.
    const current = setup({ inputIncludesCache: false, reply: (content) => ({ content: `Done: ${content}`, parts: [], usage: { inputTokens: 1200, cacheReadTokens: 800 } }) })
    const currentTurn = await current.client.startTurn('ws-a', { content: 'Metered' })
    expect(currentTurn).toMatchObject({ succeeded: true, value: { usage: { inputTokens: 1200, cachedInputTokens: 800 } } })

    // An app with its own operator turns maps its rows through the same function, naming its writer's convention.
    const row = { inputTokens: 1200, cacheReadTokens: 800, outputTokens: 9 }
    expect(operatorTurnUsage(row, { inputIncludesCache: false })).toEqual({ inputTokens: 1200, cachedInputTokens: 800, outputTokens: 9 })
    expect(operatorTurnUsage(row, { inputIncludesCache: true })).toEqual({ inputTokens: 400, cachedInputTokens: 800, outputTokens: 9 })
    expect(operatorTurnUsage({ inputTokens: 500, cacheReadTokens: 800 }, { inputIncludesCache: true })).toEqual({ cachedInputTokens: 800 })
    expect(operatorTurnUsage(row)).toEqual({ cachedInputTokens: 800, outputTokens: 9 })
    expect(operatorTurnUsage({ inputTokens: 7, cacheReadTokens: 0 })).toEqual({ inputTokens: 7, cachedInputTokens: 0 })
    const unrecordedRow = { inputTokens: 100, outputTokens: 20, cacheReadTokens: null }
    expect(operatorTurnUsage(unrecordedRow)).toEqual({ outputTokens: 20 })
    expect(operatorTurnUsage(unrecordedRow, { inputIncludesCache: false })).toEqual({ inputTokens: 100, outputTokens: 20 })
    expect(operatorTurnUsage(unrecordedRow, { inputIncludesCache: true })).toEqual({ outputTokens: 20 })
  })

  it('reports a failure notice as a failed turn', async () => {
    const { client } = setup({ reply: () => ({ content: '', parts: [{ type: 'notice', noticeKind: 'turn-failure', code: 'sandbox_unavailable', text: 'The sandbox did not start' }] }) })
    const started = await client.startTurn('ws-a', { content: 'Draft the memo' })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'failed', reply: null, failure: { code: 'sandbox_unavailable', message: 'The sandbox did not start' } } })
  })

  it('carries bounded provider detail through the operator API on readback', async () => {
    const { client } = setup({ reply: () => ({ content: '', parts: [{
      type: 'notice', noticeKind: 'error', code: 'model_http_400', text: 'The model service did not answer.',
      detail: 'Unknown model: requested/default. Check the serving catalog and provider route.',
    }] }) })
    const started = await client.startTurn('ws-a', { content: 'Check the model' })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'failed', failure: {
      code: 'model_http_400', detail: 'Unknown model: requested/default. Check the serving catalog and provider route.',
    } } })

    if (!started.succeeded) throw new Error('turn failed to start')
    const result = await client.waitForTurn('ws-a', started.value.threadId, started.value.turnId, { timeoutMs: 1_000 })
    expect(result).toMatchObject({ succeeded: true, value: { state: 'failed', failure: {
      code: 'model_http_400', detail: 'Unknown model: requested/default. Check the serving catalog and provider route.',
    } } })
  })

  it('reports an error notice from the sandbox producer as a failed turn with its typed reason', async () => {
    const { client } = setup({ reply: () => ({ content: 'Partial answer', parts: [
      { type: 'text', text: 'Partial answer' },
      { type: 'notice', id: 'error-1', noticeKind: 'error', code: 'SECRET_PROFILE_PREPARATION_FAILED',
        text: 'The sandbox model stream stopped before a clean completion.\n\nError: Secret profile preparation failed' },
    ] }) })
    const started = await client.startTurn('ws-a', { content: 'Draft the memo' })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'failed', reply: null, failure: {
      code: 'SECRET_PROFILE_PREPARATION_FAILED', message: expect.stringContaining('Secret profile preparation failed'),
    } } })
  })

  it('names a reason for an error notice that carries no code', async () => {
    const { client } = setup({ reply: () => ({ content: '', parts: [{ type: 'notice', id: 'error-1', noticeKind: 'error', text: 'The turn failed upstream' }] }) })
    const started = await client.startTurn('ws-a', { content: 'Draft the memo' })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'failed', failure: { code: 'turn.error', message: 'The turn failed upstream' } } })
  })

  it('lets an app report a failure it stamps on the row through failureOf', async () => {
    const { client } = setup({
      reply: () => ({ content: 'The sandbox agent returned an error before producing a visible answer.', parts: [],
        metadata: { responseStatus: 'failed', failureCode: 'sandbox.stream_failed', failureMessage: 'socket hung up' } }),
      failureOf: (message) => message.metadata?.responseStatus === 'failed'
        ? { code: String(message.metadata.failureCode), message: String(message.metadata.failureMessage) }
        : null,
    })
    const started = await client.startTurn('ws-a', { content: 'Draft the memo' })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'failed', failure: { code: 'sandbox.stream_failed', message: 'socket hung up' } } })
  })

  it('keeps an allowlisted terminal code and correlates a no-reply failure by turn id on readback', async () => {
    const h = setup({
      noAssistantReply: true,
      turnStatus: async () => ({ status: 'error', failureCode: 'usage_budget_exceeded' }),
    })
    const turnId = crypto.randomUUID()
    const started = await h.client.startTurn('ws-a', { content: 'No reply', turnId })
    expect(started).toMatchObject({ succeeded: true, value: {
      turnId, state: 'failed', reply: null,
      failure: { code: 'usage_budget_exceeded', message: 'The turn ended without a reply' },
    } })

    if (!started.succeeded) throw new Error('turn failed to start')
    const result = await h.client.waitForTurn('ws-a', started.value.threadId, started.value.turnId, { timeoutMs: 1_000 })
    expect(result).toMatchObject({ succeeded: true, value: {
      threadId: started.value.threadId, turnId, state: 'failed', failure: { code: 'usage_budget_exceeded' },
    } })
  })

  it('fails closed to a generic no-reply error for an unknown terminal code or raw provider error', async () => {
    const raw = 'upstream replied with prompt "private diagnosis" and Bearer sk-live-credential'
    const h = setup({
      noAssistantReply: true,
      turnStatus: async () => ({ status: 'error', failureCode: raw }),
    })
    const turnId = crypto.randomUUID()
    const started = await h.client.startTurn('ws-a', { content: 'No reply', turnId })
    expect(started).toMatchObject({ succeeded: true, value: {
      turnId, state: 'failed', reply: null,
      failure: { code: 'turn.error', message: 'The turn ended without a reply' },
    } })
    expect(JSON.stringify(started)).not.toContain('private diagnosis')
    expect(JSON.stringify(started)).not.toContain('sk-live-credential')

    if (!started.succeeded) throw new Error('turn failed to start')
    const result = await h.client.waitForTurn('ws-a', started.value.threadId, started.value.turnId, { timeoutMs: 1_000 })
    expect(result).toMatchObject({ succeeded: true, value: { state: 'failed', failure: { code: 'turn.error' } } })
    expect(JSON.stringify(result)).not.toContain('private diagnosis')
    expect(JSON.stringify(result)).not.toContain('sk-live-credential')
  })

  it('keeps a warning notice beside an answer as a succeeded turn', async () => {
    const { client } = setup({ reply: () => ({ content: 'Here is the memo', parts: [
      { type: 'text', text: 'Here is the memo' }, { type: 'notice', id: 'w-1', noticeKind: 'warning', text: 'Model downgraded' },
    ] }) })
    const started = await client.startTurn('ws-a', { content: 'Draft the memo' })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'succeeded', reply: { content: 'Here is the memo' } } })
  })

  it('reads a running turn as working even when a draft reply is persisted', async () => {
    let running: string[] = []
    const { client } = setup({ running: () => running })
    const started = await client.startTurn('ws-a', { content: 'Long task' })
    if (!started.succeeded) throw new Error('start failed')
    running = [started.value.turnId]
    const read = await client.getTurn('ws-a', started.value.threadId, started.value.turnId)
    expect(read).toMatchObject({ succeeded: true, value: { state: 'working', reply: null } })
  })

  it('refuses a conversation from another workspace and an app refusal keeps its code', async () => {
    const { client, runTurn } = setup()
    expect(await client.startTurn('ws-a', { content: 'x', threadId: 'thread-b' })).toMatchObject({ succeeded: false, status: 404, code: 'operator.thread_not_found' })
    expect(await client.getTurn('ws-a', 'thread-b', '1f0c5a3e-9b7d-4c21-8e6f-0a1b2c3d4e5f')).toMatchObject({ succeeded: false, status: 404 })
    runTurn.mockResolvedValueOnce(Response.json({ error: 'Seat required', code: 'billing.seat_required' }, { status: 402 }))
    expect(await client.startTurn('ws-a', { content: 'x' })).toMatchObject({ succeeded: false, status: 402, code: 'billing.seat_required' })
    runTurn.mockResolvedValueOnce(Response.json({ error: { code: 'platform_key_required', message: 'Link your Tangle account' } }, { status: 403 }))
    expect(await client.startTurn('ws-a', { content: 'y' })).toMatchObject({ succeeded: false, status: 403, code: 'platform_key_required', error: 'Link your Tangle account' })
  })

  it('reads and continues only the conversations the app lets this caller see', async () => {
    const { client, runTurn } = setup()
    expect(await client.getThread('ws-a', 'thread-colleague')).toMatchObject({ succeeded: false, status: 404 })
    expect(await client.startTurn('ws-a', { content: 'x', threadId: 'thread-colleague' })).toMatchObject({ succeeded: false, status: 404, code: 'operator.thread_not_found' })
    expect(runTurn).not.toHaveBeenCalled()
  })
})

function durableAdmissionFixture(): ChatOperatorAdmissionStore<Identity> {
  const rows = new Map<string, ChatOperatorAdmission>()
  const key = (owner: string, workspace: string, turn: string) => `${owner}:${workspace}:${turn}`
  return {
    async get(ctx, workspace, turn) { return rows.get(key(ctx.identity.userId, workspace, turn)) ?? null },
    async claim(ctx, input) {
      const id = key(ctx.identity.userId, input.workspaceId, input.turnId)
      if (rows.has(id)) return false
      rows.set(id, { threadId: input.threadId })
      return true
    },
    async recordRefusal(ctx, input, refusal) { rows.set(key(ctx.identity.userId, input.workspaceId, input.turnId), { threadId: input.threadId, refusal }) },
  }
}

describe('durable operator admission seam', () => {
  it('suppresses concurrent starts without making the claim the completion owner', async () => {
    const h = setup({ admissions: durableAdmissionFixture() })
    const input = { content: 'Only once', turnId: crypto.randomUUID() }
    const results = await Promise.all([h.client.startTurn('ws-a', input), h.client.startTurn('ws-a', input)])
    expect(results.every(result => result.succeeded)).toBe(true)
    expect(h.runTurn).toHaveBeenCalledTimes(1)
    const again = await h.client.startTurn('ws-a', input)
    expect(again).toMatchObject({ succeeded: true, value: { state: 'succeeded', reply: { content: 'Done: Only once' } } })
    expect(await h.client.startTurn('ws-a', { ...input, content: 'Changed payload' })).toMatchObject({ succeeded: true, value: { reply: { content: 'Done: Only once' } } })
    expect(await h.client.startTurn('ws-a', { ...input, threadId: 'thread-colleague' })).toMatchObject({ succeeded: false, status: 409 })
    expect(h.runTurn).toHaveBeenCalledTimes(1)
  })

  it('returns unknown after a claim-before-transcript crash and reconciles from retained chat rows', async () => {
    const admissions = durableAdmissionFixture()
    const first = setup({ admissions })
    first.runTurn.mockRejectedValueOnce(new Error('simulated process loss after claim'))
    const input = { content: 'Recover the existing work', turnId: '601da235-16f9-410c-bd3f-be009e82125a' }
    expect(await first.client.startTurn('ws-a', { ...input, turnId: input.turnId.toUpperCase() })).toMatchObject({ succeeded: false, status: 500 })
    const restarted = setup({ admissions, threads: first.threads, messages: first.messages })
    expect(await restarted.client.describe()).toMatchObject({ succeeded: true, value: { app: { capabilities: expect.arrayContaining(['turns.lookup']) } } })
    expect(await restarted.client.getTurn('ws-a', undefined, input.turnId)).toMatchObject({ succeeded: true, value: { state: 'unknown', reply: null } })
    const recovered = await restarted.client.startTurn('ws-a', input)
    expect(recovered).toMatchObject({ succeeded: true, value: { state: 'unknown', reply: null } })
    expect(restarted.runTurn).not.toHaveBeenCalled()
    if (!recovered.succeeded) throw new Error('Missing recovered identity')
    const id = recovered.value.threadId
    expect(await restarted.client.getTurn('ws-a', id, input.turnId)).toMatchObject({ succeeded: true, value: { state: 'unknown' } })
    first.messages.set(id, [
      { id: 'u', role: 'user', content: input.content, parts: [{ type: 'text', text: input.content, turnId: input.turnId }] },
      { id: 'a', role: 'assistant', content: 'Recovered actual output', parts: [] },
    ])
    const saved = await restarted.client.getTurn('ws-a', id, input.turnId)
    expect(saved).toMatchObject({ succeeded: true, value: { state: 'succeeded', reply: { content: 'Recovered actual output' } } })
    expect(await restarted.client.getTurn('ws-a', undefined, input.turnId.toUpperCase())).toEqual(saved)
    expect(await restarted.client.getTurn('ws-a', undefined, crypto.randomUUID())).toMatchObject({ succeeded: false, status: 404, code: 'operator.turn_not_found' })
    first.threads.delete(id)
    expect(await restarted.client.getTurn('ws-a', undefined, input.turnId)).toMatchObject({ succeeded: false, status: 404, code: 'operator.turn_not_found' })
    expect(restarted.runTurn).not.toHaveBeenCalled()
  })

  it('persists an explicit pre-start refusal as failed; only a new authorized UUID tries again', async () => {
    const h = setup({ admissions: durableAdmissionFixture() })
    h.runTurn.mockResolvedValueOnce(Response.json({ error: 'Model not configured', code: 'model.not_configured' }, { status: 503 }))
    const input = { content: 'Do the work', turnId: crypto.randomUUID() }
    for (let i = 0; i < 2; i++) expect(await h.client.startTurn('ws-a', input)).toMatchObject({ succeeded: true, value: { state: 'failed', failure: { code: 'model.not_configured' } } })
    expect(h.runTurn).toHaveBeenCalledTimes(1)
    expect(await h.client.startTurn('ws-a', { ...input, turnId: crypto.randomUUID() })).toMatchObject({ succeeded: true, value: { state: 'succeeded' } })
  })
})


describe('authoritative turn completion', () => {
  it('never promotes an abandoned partial reply after its running lease disappears', async () => {
    let status: 'running' | 'complete' | 'error' | null = 'running'
    let running: string[] = ['stream-id']
    const h = setup({ turnStatus: async () => status, running: () => running })
    const input = { turnId: crypto.randomUUID(), content: 'Partial report' }
    const started = await h.client.startTurn('ws-a', input)
    expect(started).toMatchObject({ succeeded: true, value: { state: 'working', reply: null } })
    if (!started.succeeded) throw new Error('Missing turn')
    const read = () => h.client.getTurn('ws-a', started.value.threadId, input.turnId)
    running = []
    expect(await read()).toMatchObject({ succeeded: true, value: { state: 'unknown', reply: null } })
    status = null
    expect(await read()).toMatchObject({ succeeded: true, value: { state: 'unknown', reply: null } })
    status = 'error'
    expect(await read()).toMatchObject({ succeeded: true, value: { state: 'failed', reply: null, failure: { code: 'turn.error' } } })
    status = 'complete'
    expect(await read()).toMatchObject({ succeeded: true, value: { state: 'succeeded', reply: { content: 'Done: Partial report' } } })
  })
})


/** One app as it is deployed: a Worker and its turn-stream class run the same operator API over the same storage. */
function deployed(options: { host?: 'reachable' | 'unreachable'; runningTurns?: boolean; owned?: Promise<void> } = {}) {
  const rows: ChatOperatorMessage[] = []
  const threads = new Map<string, ChatOperatorThread>()
  const running = new Set<string>()
  const ran: string[] = []
  const workerWork: Promise<unknown>[] = []
  const errors: unknown[] = []
  let answer!: () => void
  const model = new Promise<void>((resolve) => { answer = resolve })
  const claimRequest = vi.fn(async () => ({ allowed: true }))
  const api = (where: 'worker' | 'object') => createOperatorApi<RequestApiKey, Identity>({
    app: { id: 'hosted', name: 'Hosted' },
    keys: {
      verify: async (authorization) => authorization === 'Bearer lak_ok'
        ? { keyId: 'key-1', ownerId: 'owner', scopes: ['operator:read', 'operator:run'], expiresAt: Date.now() + 60_000 } : null,
      resolveIdentity: async (key) => ({ userId: key.ownerId }),
      claimRequest,
    },
    pollIntervalMs: 250,
    ...(host ? { turnHost: { namespace: host, auth: { secret: MEMORY_TURN_STREAM_AUTH_SECRET } } } : {}),
    onError: (error) => { errors.push(error) },
    adapter: createChatOperatorAdapter<Identity>({
      origin: ORIGIN,
      workspaces: { authorize: async () => ({ id: 'ws-a', name: 'Firm' }), list: async () => [{ id: 'ws-a', name: 'Firm' }] },
      threads: {
        get: async (id) => threads.get(id) ?? null,
        create: async (_ctx, input) => { threads.set(input.id, { ...input }); return input },
        listMessages: async () => rows,
      },
      ...(options.runningTurns === false ? {} : { runningTurns: async () => [...running] }),
      runTurn: async (_ctx, input, turn) => {
        if (input.content === 'Unpaid') return Response.json({ error: 'Seat required', code: 'billing.seat_required' }, { status: 402 })
        ran.push(where)
        running.add(input.turnId)
        rows.push({ id: `u-${input.turnId}`, role: 'user', content: input.content, parts: [{ type: 'text', text: input.content, turnId: input.turnId }] })
        void options.owned?.then(turn.onTurnOwned)
        return new Response(new ReadableStream({
          async start(controller) {
            await model
            rows.push({ id: `a-${input.turnId}`, role: 'assistant', content: `Done: ${input.content}`, parts: [] })
            running.delete(input.turnId)
            controller.close()
          },
        }))
      },
    }),
  })
  const reachable = createMemoryTurnStreamHarness((state, secret) => new TurnStreamDO(state, undefined, {
    authSecret: secret, turnRoutes: () => ({ turn: (request, ctx) => api('object').handle(request, ctx) }),
  })).namespace
  const host: TurnHost['namespace'] | undefined = options.host === 'unreachable'
    ? { ...reachable, get: () => ({ fetch: async () => { throw new Error('Network connection lost.') } }) }
    : options.host && reachable
  const client = createOperatorClient({ origin: ORIGIN, getApiKey: () => 'lak_ok',
    fetchImpl: (input, init) => api('worker').handle(new Request(input, init), { waitUntil: (work) => { workerWork.push(work) } }) })
  return { client, answer, ran, errors, workerWork, claimRequest }
}

/** Whether a start answers while its model is still held. */
const answersWhileRunning = (start: Promise<unknown>) =>
  Promise.race([start.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), 300))])

describe('a start that does not wait for its turn (#1729)', () => {
  it('answers from the turn host while the model works, and the turn settles without the request', async () => {
    const app = deployed({ host: 'reachable' })
    const turnId = crypto.randomUUID()
    const started = await app.client.startTurn('ws-a', { content: 'Long report', turnId })
    expect(started).toMatchObject({ succeeded: true, value: { state: 'working', turnId, reply: null, url: expect.stringContaining('/chat/') } })
    if (!started.succeeded) return
    // The object holds the work: nothing of the turn is left on the Worker's 30-second waitUntil.
    expect(app.ran).toEqual(['object'])
    expect(app.workerWork).toHaveLength(0)
    expect(app.claimRequest).toHaveBeenCalledTimes(1)
    // A retry reads the running turn; it never starts a second one.
    expect(await app.client.startTurn('ws-a', { content: 'Long report', turnId })).toMatchObject({ succeeded: true, value: { state: 'working' } })
    app.answer()
    const settled = await app.client.waitForTurn('ws-a', started.value.threadId, turnId, { timeoutMs: 5_000, waitSeconds: 2 })
    expect(settled).toMatchObject({ succeeded: true, value: { state: 'succeeded', reply: { content: 'Done: Long report' } } })
    expect(app.ran).toEqual(['object'])
    expect(await app.client.startTurn('ws-a', { content: 'Unpaid' })).toMatchObject({ succeeded: false, status: 402, code: 'billing.seat_required' })
  })

  it('answers once a durable owner holds the turn, and not before', async () => {
    let own!: () => void
    const app = deployed({ owned: new Promise<void>((resolve) => { own = resolve }) })
    const start = app.client.startTurn('ws-a', { content: 'Owned report' })
    expect(await answersWhileRunning(start)).toBe(false)
    own()
    expect(await start).toMatchObject({ succeeded: true, value: { state: 'working' } })
    // The rest of the stream is still read, for the dispatch that follows the owner's registration.
    expect(app.workerWork).toHaveLength(1)
    app.answer()
    await Promise.all(app.workerWork)
  })

  it.each([
    ['has neither a host nor an owner', {}, []],
    ['cannot reach its host', { host: 'unreachable' as const }, ['Network connection lost.']],
    ['cannot tell a running turn from a finished one', { owned: Promise.resolve(), runningTurns: false }, []],
  ])('holds a start to its end when the app %s', async (_case, options, reported) => {
    const app = deployed(options)
    const start = app.client.startTurn('ws-a', { content: 'Held report' })
    expect(await answersWhileRunning(start)).toBe(false)
    app.answer()
    expect(await start).toMatchObject({ succeeded: true, value: { state: 'succeeded', reply: { content: 'Done: Held report' } } })
    expect(app.ran).toEqual(['worker'])
    expect(app.errors.map((error) => (error as Error).message)).toEqual(reported)
  })
})
