import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  aggregateNativeCompletionReceipts,
  boundNativeCompletionReceipt,
  createChatTurnRoutes,
  NATIVE_COMPLETION_RECEIPT_MAX_BYTES,
  NATIVE_DISPATCH_REFUSED_ERROR,
  nativeCompletionTranscriptParts,
  nativeFailureView,
  observeNativeCompletion,
  RUNTIME_RESTARTED_ERROR,
  TOOL_ABORTED_ERROR,
  type ChatTurnProduceArgs,
  type NativeCompletionAdmission,
  type NativeCompletionAdmissionStore,
  type NativeCompletionSessionSource,
  type NativeCompletionTurnReceipt,
} from '../../src/chat-routes/index'
import { ANSWER_NOT_ARRIVED_TEXT, FAILED_TURN_TEXT } from '../../src/chat-routes/failure-wording'
import { holdProjectionLease } from '../../src/chat-routes/turn-event-stream'
import { createChatTables } from '../../src/chat-store/schema'
import { createChatStore, type ChatDatabase } from '../../src/chat-store/store'
import { createMemoryTurnEventStore } from '../../src/stream/index'
import { openDatabase } from '../teams/db-helper'

const usageKeys = [
  'inputTokens',
  'outputTokens',
  'reasoningTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'costUsd',
] as const

const completeUsage: NativeCompletionTurnReceipt['usage'] = {
  inputTokens: 10,
  outputTokens: 20,
  reasoningTokens: 30,
  cacheReadTokens: 40,
  cacheWriteTokens: 50,
  costUsd: 0.6,
}

function completedTurn(
  turnId: string,
  usage: NativeCompletionTurnReceipt['usage'],
): NativeCompletionTurnReceipt {
  return { turnId, state: 'completed', text: '', parts: [], usage }
}

const admission = {
  executionId: 'turn-1',
  state: 'closed' as const,
  admittedTurnIds: ['turn-1'],
  ownerLeaseUntil: 0,
  closedAt: 1,
}

function store(value: NativeCompletionAdmission = admission): NativeCompletionAdmissionStore {
  return {
    read: vi.fn(async () => value),
    renew: vi.fn(async () => value),
    closeExpired: vi.fn(async () => value),
  }
}

function source(input: {
  status: Record<string, unknown>
  runs?: unknown[]
  messages?: unknown[]
  completed?: unknown
  result?: unknown
}): NativeCompletionSessionSource {
  return {
    findCompletedTurn: vi.fn(async () => input.completed ?? null),
    session: vi.fn(() => ({
      status: vi.fn(async () => input.status),
      runs: vi.fn(async () => input.runs ?? [{
        executionId: 'turn-1', sessionId: 'session-1', status: 'failed', startedAt: 1, completedAt: 2, eventCount: 3, lastEventId: '3',
      }]),
      messages: vi.fn(async () => input.messages ?? []),
      result: vi.fn(async () => input.result ?? { success: false, status: 'error', error: 'failed' }),
    })),
  } as unknown as NativeCompletionSessionSource
}

describe('observeNativeCompletion', () => {
  it.each(usageKeys)('keeps %s unknown when an admitted completed execution omits it', (missingKey) => {
    const partialUsage = { ...completeUsage }
    delete partialUsage[missingKey]

    const aggregated = aggregateNativeCompletionReceipts([
      completedTurn('turn-1', completeUsage),
      completedTurn('turn-2', partialUsage),
    ])

    expect(aggregated.usage).not.toHaveProperty(missingKey)
    for (const key of usageKeys) {
      if (key === missingKey) continue
      expect(aggregated.usage[key]).toBe((completeUsage[key] ?? 0) * 2)
    }
  })

  it.each(usageKeys)('preserves a measured zero for %s', (zeroKey) => {
    const firstUsage = { ...completeUsage, [zeroKey]: 0 }
    const secondUsage = { ...completeUsage, [zeroKey]: 0 }

    const aggregated = aggregateNativeCompletionReceipts([
      completedTurn('turn-1', firstUsage),
      completedTurn('turn-2', secondUsage),
    ])

    expect(aggregated.usage[zeroKey]).toBe(0)
  })

  it('uses the admission returned by renewal before deciding the turn is still running', async () => {
    const admissionStore = store({
      ...admission,
      state: 'open' as const,
      ownerLeaseUntil: 10_000,
    })
    admissionStore.renew = vi.fn(async () => ({
      ...admission,
      state: 'closed' as const,
      closedAt: 1,
    }))

    const observed = await observeNativeCompletion({
      source: source({
        status: { id: 'session-1', status: 'running', latestExecutionId: 'turn-1' },
        runs: [{ executionId: 'turn-1', sessionId: 'session-1', status: 'active', startedAt: 1, eventCount: 3, lastEventId: '3' }],
      }),
      admissionStore,
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })

    expect(admissionStore.renew).toHaveBeenCalledWith('turn-1', new Date(700_000))
    expect(admissionStore.closeExpired).not.toHaveBeenCalled()
    // The returned admission is closed, so the observer reads the ledger, where the run is still active.
    expect(observed).toEqual({ state: 'running' })
  })

  describe('a completed run whose tool call the Sandbox aborted', () => {
    // GTM f03 run 1, 2026-10-10 15:13Z: the ADC roll restarted the runtime during a bash call. The run
    // reported completed, and GTM saved the half reply ("I'll make that access limit explicit…") as a
    // completed turn.
    const f03Run1Parts = (lastTool: Record<string, unknown>) => [
      { type: 'text', text: 'I’ll inspect the live product pages first.' },
      { type: 'tool', tool: 'read', callID: 'c1', state: { status: 'error', input: {}, error: 'File not found: /home/agent/vault/style-guides/anti-slop.md' } },
      { type: 'tool', tool: 'webfetch', callID: 'c2', state: { status: 'error', input: {}, error: 'StatusCode: non 2xx status code (403 GET https://router.tangle.tools/)' } },
      { type: 'tool', tool: 'bash', callID: 'c3', state: { status: 'completed', input: {}, output: 'saved research/sources/live-home-sandbox-2026-10-10.md' } },
      { type: 'text', text: 'Router’s homepage remains blocked by HTTP 403; I’ll make that access limit explicit rather than inventing a page critique or screenshot.' },
      lastTool,
    ]
    const observe = (parts: unknown[]) => observeNativeCompletion({
      source: source({
        status: { id: 'session-1', status: 'completed', latestExecutionId: 'turn-1' },
        runs: [{ executionId: 'turn-1', sessionId: 'session-1', status: 'completed', startedAt: 1, completedAt: 2, eventCount: 3, lastEventId: '3' }],
        messages: [{
          id: 'assistant-1', role: 'assistant', timestamp: '2026-10-10T15:13:22.000Z',
          metadata: { turnId: 'turn-1', status: 'completed', completed: true },
          parts,
        }],
      }),
      admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 100,
    })

    it('settles as failed and keeps the partial reply', async () => {
      const observed = await observe(f03Run1Parts({ type: 'tool', tool: 'bash', callID: 'c4', state: { status: 'error', input: {}, error: 'Tool execution aborted' } }))

      expect(observed.state).toBe('failed')
      if (observed.state === 'running') throw new Error('expected a terminal receipt')
      expect(observed.receipt).toMatchObject({ state: 'failed', error: `${TOOL_ABORTED_ERROR} (bash)` })
      expect(observed.receipt.text).toContain('I’ll make that access limit explicit')
    })

    it('stays completed when tool calls only failed on their own', async () => {
      const observed = await observe(f03Run1Parts({ type: 'text', text: ' The pages are saved.' }))

      expect(observed.state).toBe('completed')
    })
  })

  describe('a session whose runtime restarted under its run', () => {
    // GTM b81b, 2026-10-10: the box ran out of disk mid-turn and was restored. The sidecar failed the
    // execution's event buffer ("Execution interrupted: the agent runtime restarted…") but the session kept
    // its persisted running status, so the observer renewed the admission on every pass from 16:01Z on.
    const interrupted = 'Execution interrupted: the agent runtime restarted before the run produced a terminal event. The run cannot be resumed; retry it.'
    const failedRun = { executionId: 'turn-1', sessionId: 'session-1', status: 'failed', startedAt: 1, completedAt: 2, eventCount: 6_327, lastEventId: 'interrupted-done' }
    const observe = (state: string, admissionStore: NativeCompletionAdmissionStore, run: Record<string, unknown> = failedRun) => observeNativeCompletion({
      source: source({
        status: {
          id: 'session-1', status: 'running', activeExecutionId: 'turn-1', latestExecutionId: 'turn-1',
          raw: { id: 'session-1', status: 'running', state, activeExecutionId: 'turn-1', hasActiveExecution: false },
        },
        runs: [run],
        messages: [{
          id: 'assistant-1', role: 'assistant', timestamp: '2026-10-10T09:03:00.000Z',
          metadata: { turnId: 'turn-1', status: 'interrupted', interrupted: true, interruptReason: interrupted },
          parts: [{ type: 'text', text: 'I’ll pull the latest founder list first.' }],
        }],
      }),
      admissionStore,
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })
    const openAdmission = () => {
      const admissionStore = store({ ...admission, state: 'open' as const, ownerLeaseUntil: 120_000, closedAt: undefined })
      admissionStore.closeExpired = vi.fn(async () => ({ ...admission, state: 'closed' as const, closedAt: 700_000 }))
      return admissionStore
    }

    it('settles failed with the partial reply instead of renewing the admission', async () => {
      const admissionStore = openAdmission()
      const observed = await observe('stale', admissionStore)

      expect(admissionStore.renew).not.toHaveBeenCalled()
      expect(admissionStore.closeExpired).toHaveBeenCalledWith('turn-1', new Date(700_000))
      expect(observed).toMatchObject({ state: 'failed', receipt: { state: 'failed', error: interrupted, text: 'I’ll pull the latest founder list first.' } })
    })

    it('settles a restarted run with the reply its turn had streamed, though nothing stamped it interrupted', async () => {
      const box = source({
        status: { id: 'session-1', status: 'running', activeExecutionId: 'turn-1', raw: { status: 'running', state: 'stale' } },
        runs: [{ executionId: 'turn-1', sessionId: 'session-1', status: 'failed', startedAt: 1, completedAt: 2, eventCount: 6_327, lastEventId: 'interrupted-done' }],
        messages: [
          { id: 'assistant-0', role: 'assistant', timestamp: '2026-10-10T08:00:00.000Z', metadata: { turnId: 'turn-0', status: 'completed' }, parts: [{ type: 'text', text: 'An earlier answer.' }] },
          { id: 'assistant-1', role: 'assistant', timestamp: '2026-10-10T09:03:00.000Z', metadata: { turnId: 'turn-1', status: 'streaming' }, parts: [{ type: 'text', text: 'Drafting the seven notes now.' }] },
        ],
      })
      const observed = await observeNativeCompletion({
        source: box, admissionStore: openAdmission(),
        executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
      })

      expect(observed).toMatchObject({ state: 'failed', receipt: { error: RUNTIME_RESTARTED_ERROR, text: 'Drafting the seven notes now.' } })
    })

    it('settles a restarted run that streamed nothing at once, with the restart as its reason', async () => {
      const box = source({
        status: { id: 'session-1', status: 'running', raw: { status: 'running', state: 'stale' } },
        runs: [{ executionId: 'turn-1', sessionId: 'session-1', status: 'failed', startedAt: 1, completedAt: 2, eventCount: 2, lastEventId: 'interrupted-done' }],
        messages: [],
      })
      const observed = await observeNativeCompletion({
        source: box, admissionStore: openAdmission(),
        executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
      })

      expect(observed).toMatchObject({ state: 'failed', receipt: { state: 'failed', error: RUNTIME_RESTARTED_ERROR, text: '' } })
    })

    it('settles failed when the session still says running but the ledger failed the run', async () => {
      // On 2026-10-10 the restored b81b sessions kept status running without a stale recovery state, and
      // 0.60.46 kept renewing them; only the execution ledger showed the runs had ended.
      const admissionStore = openAdmission()
      const observed = await observe('running', admissionStore)

      expect(admissionStore.renew).not.toHaveBeenCalled()
      expect(observed).toMatchObject({ state: 'failed', receipt: { error: interrupted, text: 'I’ll pull the latest founder list first.' } })
    })

    it('still renews a session whose run is live', async () => {
      const admissionStore = openAdmission()
      admissionStore.renew = vi.fn(async () => ({ ...admission, state: 'open' as const, ownerLeaseUntil: 820_000 }))
      const observed = await observe('running', admissionStore, { ...failedRun, status: 'active', completedAt: undefined, lastEventId: '9' })

      expect(admissionStore.renew).toHaveBeenCalled()
      expect(observed).toEqual({ state: 'running' })
    })

    it('still renews while a just-admitted turn is not yet in the ledger', async () => {
      const admissionStore = openAdmission()
      admissionStore.renew = vi.fn(async () => ({ ...admission, state: 'open' as const, ownerLeaseUntil: 820_000 }))
      const observed = await observeNativeCompletion({
        source: source({ status: { id: 'session-1', status: 'queued' }, runs: [] }),
        admissionStore,
        executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 690_000, now: 700_000,
      })

      expect(admissionStore.renew).toHaveBeenCalled()
      expect(observed).toEqual({ state: 'running' })
    })
  })



  it('treats a missing terminal receipt as retryable until its deadline', async () => {
    const observed = await observeNativeCompletion({
      source: source({ status: { id: 'session-1', status: 'completed', latestExecutionId: 'turn-1' } }),
      admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 100,
    })
    expect(observed).toEqual({ state: 'running' })
  })

  it('uses registration time when a closed admission has no close timestamps', async () => {
    const observed = await observeNativeCompletion({
      source: source({ status: { id: 'session-1', status: 'completed', latestExecutionId: 'turn-1' } }),
      admissionStore: store({
        ...admission,
        closedAt: undefined,
        updatedAt: undefined,
      }),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1',
      registeredAt: 100, now: 102, receiptDeadlineMs: 1,
    })

    expect(observed).toMatchObject({
      state: 'failed',
      receipt: { error: 'Admitted native execution did not produce an exact completion: turn-1' },
    })
  })

  it('recognizes a structurally reported Sandbox not-found without a runtime import', async () => {
    const session = {
      status: vi.fn(async () => { throw { name: 'NotFoundError', code: 'NOT_FOUND', status: 404 } }),
      runs: vi.fn(async () => []),
      messages: vi.fn(async () => []),
      result: vi.fn(async () => null),
    }
    const observed = await observeNativeCompletion({
      source: {
        findCompletedTurn: vi.fn(async () => null),
        session: vi.fn(() => session),
      } as unknown as NativeCompletionSessionSource,
      admissionStore: store({ ...admission, state: 'open', ownerLeaseUntil: 10_000 }),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 100,
    })

    expect(observed).toEqual({ state: 'running' })
  })

  it('does not let a different latest execution prove this admitted turn completed', async () => {
    const observed = await observeNativeCompletion({
      source: source({ status: { id: 'session-1', status: 'completed', latestExecutionId: 'other-turn' } }),
      admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })
    expect(observed).toMatchObject({
      state: 'failed',
      receipt: { error: 'Admitted native execution did not produce an exact completion: turn-1' },
    })
  })



  it('retains exact earlier partial parts when a later terminal receipt stays missing past its deadline', async () => {
    const box = source({
      status: { id: 'session-1', status: 'completed', latestExecutionId: 'turn-2' },
      runs: [
        { executionId: 'turn-2', sessionId: 'session-1', status: 'completed', startedAt: 2, completedAt: 3, eventCount: 3, lastEventId: '3' },
        { executionId: 'turn-1', sessionId: 'session-1', status: 'failed', startedAt: 1, completedAt: 2, eventCount: 2, lastEventId: '2' },
      ],
      messages: [{
        id: 'assistant-1', role: 'assistant', timestamp: '2026-09-20T00:00:00.000Z',
        metadata: { turnId: 'turn-1', status: 'interrupted', interrupted: true, interruptReason: 'base failed' },
        parts: [{ type: 'file', id: 'file-1', path: 'partial.md', filename: 'partial.md' }],
      }],
      result: { success: false, status: 'error', error: 'base failed', usage: { inputTokens: 10 } },
    })

    const observed = await observeNativeCompletion({
      source: box,
      admissionStore: store({ ...admission, admittedTurnIds: ['turn-1', 'turn-2'] }),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })

    expect(observed).toMatchObject({
      state: 'failed',
      receipt: {
        error: 'Admitted native execution did not produce an exact completion: turn-2',
        usage: {}, completedTurnIds: ['turn-1', 'turn-2'],
      },
    })
    if (observed.state === 'running') throw new Error('expected terminal receipt')
    expect(observed.receipt.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'file', path: 'partial.md' }),
    ]))
  })



  it('reads a completed turn from messages since its registration', async () => {
    const box = source({
      status: { id: 'session-1', status: 'completed', latestExecutionId: 'turn-1' },
      runs: [{ executionId: 'turn-1', sessionId: 'session-1', status: 'completed', startedAt: 1, completedAt: 2, eventCount: 3, lastEventId: '3' }],
      completed: { turnId: 'turn-1', sessionId: 'session-1', result: { response: 'answer' } },
    })

    await observeNativeCompletion({
      source: box,
      admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 1_800_000, now: 2_000_000,
    })

    const sessions = (box.session as ReturnType<typeof vi.fn>).mock.results.map((result) => result.value)
    expect(sessions.flatMap((session) => session.messages.mock.calls)).toEqual([[{ limit: 1_000, since: 1_200_000 }]])
  })

  it('refuses an oversized inline receipt without changing any native output', () => {
    const answer = 'The shortlist and four drafts are ready.'
    const receipt = {
      state: 'completed' as const,
      text: answer,
      usage: {},
      completedTurnIds: ['turn-1'],
      parts: [
        ...Array.from({ length: 300 }, (_, index) => ({
          type: 'tool', id: `tool-${index}`, tool: 'bash',
          state: { status: 'completed', input: { command: `step ${index}` }, output: 'x'.repeat(10_000) },
        })),
        { type: 'reasoning', id: 'reasoning-1', text: 'r'.repeat(50_000) },
        { type: 'text', id: 'text-1', text: answer },
      ],
    }

    const before = JSON.stringify(receipt)
    expect(() => boundNativeCompletionReceipt(receipt)).toThrow(/exact native result reference/)
    expect(JSON.stringify(receipt)).toBe(before)
  })

  it.each([
    ['five answer copies', 'a'.repeat(230_500), 4],
    ['multibyte answers', '😀'.repeat(115_250), 1],
    ['JSON-escaped answers', '\u0000'.repeat(230_500), 1],
  ] as const)('measures the aggregate serialized UTF-8 bytes for %s', (_name, text, copies) => {
    const receipt = { state: 'completed' as const, text, parts: Array.from({ length: copies }, () => ({ type: 'text', text })), usage: {}, completedTurnIds: ['turn-1'] }
    expect(new TextEncoder().encode(JSON.stringify(receipt)).byteLength).toBeGreaterThan(NATIVE_COMPLETION_RECEIPT_MAX_BYTES)
    expect(() => boundNativeCompletionReceipt(receipt)).toThrow(/exact native result reference/)
  })

  it('returns a receipt under the budget unchanged', () => {
    const receipt = { state: 'completed' as const, text: 'short', parts: [{ type: 'text', text: 'short' }], usage: {}, completedTurnIds: ['turn-1'] }
    expect(boundNativeCompletionReceipt(receipt)).toBe(receipt)
  })
})

describe('a failed native turn reads in plain words and says whether it offers Try again', () => {
  const failedNotice = async (options: Parameters<typeof observeNativeCompletion>[0]) => {
    const observed = await observeNativeCompletion(options)
    if (observed.state !== 'failed') throw new Error(`expected a failed observation, got ${observed.state}`)
    const notices = nativeCompletionTranscriptParts(observed.receipt, options.executionId).filter((part) => part.type === 'notice')
    return { error: observed.receipt.error, notices }
  }

  it('reads a turn the execution ledger lost as an answer that did not arrive, and offers Try again', async () => {
    // Magnetar, 19 Dec 09:24Z and 09:25Z: "no work?" and "hello" each settled with this ledger error and an empty row.
    const { error, notices } = await failedNotice({
      source: source({ status: { id: 'session-1', status: 'completed' }, runs: [] }), admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })
    expect(error).toBe('Native Sandbox execution ledger is missing the admitted turn')
    expect(notices).toEqual([{ type: 'notice', noticeKind: 'error', id: 'native-failure-turn-1', code: 'native_completion_failed',
      text: ANSWER_NOT_ARRIVED_TEXT, retryable: true }])
  })

  it('reads a dispatch never observed past its deadline the same way', async () => {
    const { error, notices } = await failedNotice({
      source: null, admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })
    expect(error).toBe('Native Sandbox dispatch was not observed before the admission deadline')
    expect(notices).toEqual([expect.objectContaining({ text: ANSWER_NOT_ARRIVED_TEXT, retryable: true })])
  })

  it("keeps the person's own Stop as it reads and offers no Try again", async () => {
    const { error, notices } = await failedNotice({
      source: source({
        status: { id: 'session-1', status: 'idle' }, messages: [],
        runs: [{ executionId: 'turn-1', sessionId: 'session-1', status: 'cancelled', startedAt: 1, completedAt: 2, eventCount: 3, lastEventId: '3' }],
        result: { executionId: 'turn-1', sessionId: 'session-1', success: false, status: 'cancelled', error: 'Execution cancelled by user' },
      }),
      admissionStore: store(),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 700_000,
    })
    expect(error).toBe('Execution cancelled by the user')
    expect(notices).toEqual([expect.objectContaining({ text: 'Execution cancelled by the user', retryable: false })])
  })

  it.each([
    ['a refusal that names missing funds', 'Insufficient credits to start this agent.', {
      kind: 'refused', retryable: false, text: 'Insufficient credits. Open billing to add funds before trying again.' }],
    ['a refusal no sentence names', 'This session cannot carry runtimeSecrets; create an isolated session first.', {
      kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }],
  ])('reads %s by its class, keeping the refusal in the receipt', async (_kind, refusal, view) => {
    const { error, notices } = await failedNotice({
      source: null, admissionStore: store({ ...admission, dispatchRefusal: refusal }),
      executionId: 'turn-1', sessionId: 'session-1', turnId: 'turn-1', registeredAt: 0, now: 1,
    })
    expect(error).toBe(`${NATIVE_DISPATCH_REFUSED_ERROR}: ${refusal}`)
    expect(notices).toEqual([{ type: 'notice', noticeKind: 'error', id: 'native-refusal-turn-1', code: 'native_dispatch_refused',
      text: view.text, retryable: view.retryable }])
    expect(nativeFailureView(error)).toEqual(view)
  })

  it.each([
    // Raw receipt errors a product stored as notice text before this view, and the fallback a product writes itself.
    ['Native Sandbox execution ledger is missing the admitted turn', { kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }],
    ['Director stopped before producing an answer.', { kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }],
    ['Native Sandbox execution failed before producing an answer.', { kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }],
    [`${NATIVE_DISPATCH_REFUSED_ERROR}.`, { kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }],
    [undefined, { kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }],
    ['write failed: ENOSPC', { kind: 'interrupted', retryable: true, text: 'The Sandbox ran out of disk space before the execution finished.' }],
    [RUNTIME_RESTARTED_ERROR, { kind: 'interrupted', retryable: true, text: RUNTIME_RESTARTED_ERROR }],
    [`${TOOL_ABORTED_ERROR} (bash)`, { kind: 'interrupted', retryable: true, text: TOOL_ABORTED_ERROR }],
    ['Execution cancelled by user', { kind: 'stopped', retryable: false, text: 'Execution cancelled by the user' }],
  ] as const)('reads %j as the person sees it', (error, view) => {
    expect(nativeFailureView(error)).toEqual(view)
  })

  it('reads a failure of ours after visible text as an answer that stopped before it finished', () => {
    expect(nativeFailureView('Native Sandbox execution ledger is missing the admitted turn', 'Here is the first half.'))
      .toEqual({ kind: 'interrupted', retryable: true, text: FAILED_TURN_TEXT })
    expect(nativeFailureView('Native Sandbox execution ledger is missing the admitted turn', '  ')).toMatchObject({ kind: 'not_arrived' })
    expect(nativeFailureView('Execution cancelled by the user', 'Here is the first half.')).toMatchObject({ kind: 'stopped', retryable: false })
  })
})

describe('a handed-off turn\'s projection lease on the chat route', () => {
  afterEach(() => { vi.useRealTimers() })

  it('renews the lease on each event and while the stream is quiet, and never once the stream has ended', async () => {
    vi.useFakeTimers()
    let renewals = 0
    let resume!: () => void
    const quiet = new Promise<void>(resolve => { resume = resolve })
    const source = (async function* () {
      yield { type: 'text', text: 'First' }
      await quiet
      yield { type: 'text', text: 'Second' }
    })()
    const seen: unknown[] = []
    const drained = (async () => {
      for await (const event of holdProjectionLease(source, () => ({ renew: async () => { renewals += 1 } }), 5_000, () => {})) seen.push(event)
    })()
    await vi.advanceTimersByTimeAsync(0)
    expect(renewals).toBe(1)
    // The box is quiet for 12 s, as during a long tool call: two keepalive renewals.
    await vi.advanceTimersByTimeAsync(12_000)
    expect(renewals).toBe(3)
    resume()
    await drained
    expect(seen).toHaveLength(2)
    expect(renewals).toBe(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(renewals).toBe(4)
  })

  it('renews the lease the owner hands it while it forwards the turn, then ends it when its stream ends', async () => {
    const lease: string[] = []
    const tables = createChatTables()
    const store = createChatStore(openDatabase([tables.threads, tables.messages]) as unknown as ChatDatabase, tables)
    await store.createThread({ id: 'thread', workspaceId: 'workspace' })
    const produce = async (args: ChatTurnProduceArgs<Record<string, never>>) => {
      // What preset-cloudflare's owner passes when the product forwards its `handoffCompletion` options.
      await args.handoffCompletion!({ projection: {
        renew: async () => { lease.push('renew') },
        end: async () => { lease.push('end') },
      } })
      return { finalText: () => 'Answer', stream: (async function* () {
        yield { type: 'reasoning', text: 'Considering' }
        yield { type: 'text', text: 'Answer' }
      })() }
    }
    const pending: Promise<unknown>[] = []
    const response = await createChatTurnRoutes({
      projectId: 'projection-lease', store, turnStore: createMemoryTurnEventStore(), turnTrace: false, log: () => {}, produce,
      authorize: async () => ({ ok: true as const, tenantId: 'workspace', userId: 'member', context: {} }),
    }).turn(new Request('http://app.test/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 'thread', content: 'Continue' }) }), { waitUntil: promise => { pending.push(promise) } })
    expect(response.status).toBe(200)
    await response.text()
    for (let at = 0; at < pending.length; at++) await pending[at]
    expect(lease).toEqual(['renew', 'renew', 'end'])
  })
})
