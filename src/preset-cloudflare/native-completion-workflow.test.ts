import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  runNativeCompletionWorkflow,
  type NativeCompletionWorkflowPayload,
} from './native-completion-workflow'
import type { CloudflareWorkflowStepLike } from './detached-turn-workflow'
import { createNativeCompletionOwner } from './native-completion-owner'
import { NATIVE_COMPLETION_PROJECTION_LEASE_MS, type NativeCompletionPayload } from './native-completion-store'
import type { NativeCompletionSessionSource } from '../chat-routes/native-completion'
import type { NativeCompletionHandoffOptions } from '../chat-routes/native-turn-timing'
import type { ChatTurnMessageStore } from '../chat-routes/turn-route-contracts'
import { TURN_EVENTS_MIGRATION_SQL } from '../stream/turn-buffer'
import { createMemoryTurnStreamHarness, MEMORY_TURN_STREAM_AUTH_SECRET } from '../turn-stream/memory'
import { createTurnTrace } from '../turn-trace/recorder'
import { sqliteD1 } from '../../tests/launch-invariants/sqlite-d1'

function workflowStep(): { step: CloudflareWorkflowStepLike; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    step: {
      do: async <T>(name: string, callback: (context: unknown) => Promise<T>) => {
        calls.push(name)
        return callback(undefined)
      },
      sleep: async (name: string) => { calls.push(name) },
    },
  }
}

function replayingWorkflowStep(): {
  step: CloudflareWorkflowStepLike
  calls: string[]
  executed: string[]
} {
  const calls: string[] = []
  const executed: string[] = []
  const cache = new Map<string, unknown>()
  return {
    calls,
    executed,
    step: {
      do: async <T>(name: string, callback: (context: unknown) => Promise<T>) => {
        calls.push(name)
        if (cache.has(name)) return cache.get(name) as T
        executed.push(name)
        const value = await callback(undefined)
        cache.set(name, value)
        return value
      },
      sleep: async (name: string) => { calls.push(name) },
    },
  }
}

const payload: NativeCompletionWorkflowPayload = {
  sessionId: 'session-1', turnId: 'turn-1', registeredAt: 1,
}

describe('runNativeCompletionWorkflow', () => {
  it('prepares outside Workflow steps and settles before it finalizes or releases', async () => {
    const { step, calls } = workflowStep()
    const order: string[] = []
    const receipt = { state: 'completed' as const, text: '', parts: [{ type: 'file', path: 'artifact.md' }], usage: {}, completedTurnIds: ['turn-1'] }

    const prepare = vi.fn(async (_payload, inputReceipt) => {
      order.push('prepare')
      return { ...inputReceipt, text: 'prepared' }
    })

    await expect(runNativeCompletionWorkflow({
      event: { payload }, step,
      observe: vi.fn(async () => ({ state: 'completed' as const, receipt })),
      prepare,
      persistTranscript: vi.fn(async () => { order.push('persist'); return 'assistant:turn-1' }),
      settle: vi.fn(async () => { order.push('settle') }),
      finalizeBuffer: vi.fn(async () => { order.push('finalize') }),
      releaseLock: vi.fn(async () => { order.push('release') }),
    })).resolves.toMatchObject({
      state: 'completed', text: 'prepared', parts: [{ type: 'file', path: 'artifact.md' }], usage: {}, completedTurnIds: ['turn-1'],
    })

    expect(prepare).toHaveBeenCalledWith(payload, receipt)
    expect(order).toEqual(['persist', 'prepare', 'persist', 'settle', 'finalize', 'release'])
    expect(calls).toEqual([
      'native-completion:observe:drive:0',
      'native-completion:observe:settle',
      'native-completion:persist-transcript',
      'native-completion:finalize-buffer',
      'native-completion:release-lock',
    ])
  })

  it('keeps the lock held when product settlement fails', async () => {
    const { step, calls } = workflowStep()
    const releaseLock = vi.fn(async () => {})
    const error = new Error('Vault unavailable')

    await expect(runNativeCompletionWorkflow({
      event: { payload }, step,
      observe: async () => ({ state: 'failed' as const, receipt: { state: 'failed', text: '', parts: [{ type: 'tool' }], usage: {}, error: 'native failed', completedTurnIds: ['turn-1'] } }),
      persistTranscript: async () => 'assistant:turn-1',
      settle: async () => { throw error },
      releaseLock,
    })).rejects.toBe(error)

    expect(releaseLock).not.toHaveBeenCalled()
    expect(calls).not.toContain('native-completion:release-lock')
  })

  it('updates the original transcript when Vault settlement revises the receipt to failed', async () => {
    const { step, calls } = workflowStep()
    const order: string[] = []
    const initialReceipt = { state: 'completed' as const, text: 'draft', parts: [{ type: 'file', path: 'draft.md' }], usage: {}, completedTurnIds: ['turn-1'] }
    const settledReceipt = { ...initialReceipt, state: 'failed' as const, error: 'Vault unavailable' }
    const transcriptRows = new Map<string, typeof initialReceipt | typeof settledReceipt>()
    const persistTranscript = vi.fn(async (
      _payload,
      nextReceipt,
      existingMessageId?: string,
    ) => {
      const messageId = existingMessageId ?? 'assistant:turn-1'
      transcriptRows.set(messageId, nextReceipt)
      order.push(`persist:${nextReceipt.state}:${messageId}`)
      return messageId
    })
    const finalizeBuffer = vi.fn(async (_payload, nextReceipt, messageId) => {
      order.push(`finalize:${nextReceipt.state}:${messageId}`)
    })

    await expect(runNativeCompletionWorkflow({
      event: { payload }, step,
      observe: async () => ({ state: 'completed' as const, receipt: initialReceipt }),
      persistTranscript,
      settle: async () => { order.push('settle'); return settledReceipt },
      finalizeBuffer,
      releaseLock: async () => { order.push('release') },
    })).resolves.toEqual(settledReceipt)

    expect(persistTranscript).toHaveBeenNthCalledWith(1, payload, initialReceipt)
    expect(persistTranscript).toHaveBeenNthCalledWith(2, payload, initialReceipt)
    expect(persistTranscript).toHaveBeenNthCalledWith(3, payload, settledReceipt, 'assistant:turn-1')
    expect(transcriptRows).toEqual(new Map([['assistant:turn-1', settledReceipt]]))
    expect(transcriptRows.size).toBe(1)
    expect(finalizeBuffer).toHaveBeenCalledWith(payload, settledReceipt, 'assistant:turn-1')
    expect(order).toEqual([
      'persist:completed:assistant:turn-1',
      'persist:completed:assistant:turn-1',
      'settle',
      'persist:failed:assistant:turn-1',
      'finalize:failed:assistant:turn-1',
      'release',
    ])
    expect(calls).toEqual([
      'native-completion:observe:drive:0',
      'native-completion:observe:settle',
      'native-completion:persist-transcript',
      'native-completion:persist-final-transcript',
      'native-completion:finalize-buffer',
      'native-completion:release-lock',
    ])
  })

  it('replays cached observation and transcript steps after settlement failure', async () => {
    const { step, calls, executed } = replayingWorkflowStep()
    const initialReceipt = { state: 'completed' as const, text: 'draft', parts: [{ type: 'file', path: 'draft.md' }], usage: {}, completedTurnIds: ['turn-1'] }
    const settledReceipt = { ...initialReceipt, state: 'failed' as const, error: 'Vault unavailable' }
    const order: string[] = []
    let settlementAttempts = 0
    const persistTranscript = vi.fn(async (_payload, nextReceipt, existingMessageId?: string) => {
      const messageId = existingMessageId ?? 'assistant:turn-1'
      order.push(`persist:${nextReceipt.state}:${messageId}`)
      return messageId
    })
    const settle = vi.fn(async () => {
      settlementAttempts += 1
      order.push(`settle:${settlementAttempts}`)
      if (settlementAttempts === 1) throw new Error('Vault unavailable')
      return settledReceipt
    })
    const finalizeBuffer = vi.fn(async (_payload, nextReceipt, messageId) => {
      order.push(`finalize:${nextReceipt.state}:${messageId}`)
    })
    const releaseLock = vi.fn(async () => { order.push('release') })
    const options = {
      event: { payload }, step,
      observe: vi.fn(async () => ({ state: 'completed' as const, receipt: initialReceipt })),
      persistTranscript,
      settle,
      finalizeBuffer,
      releaseLock,
    }

    await expect(runNativeCompletionWorkflow(options)).rejects.toThrow('Vault unavailable')
    expect(releaseLock).not.toHaveBeenCalled()
    expect(finalizeBuffer).not.toHaveBeenCalled()

    await expect(runNativeCompletionWorkflow(options)).resolves.toEqual(settledReceipt)

    expect(options.observe).toHaveBeenCalledTimes(1)
    expect(persistTranscript).toHaveBeenCalledTimes(3)
    expect(persistTranscript).toHaveBeenNthCalledWith(1, payload, initialReceipt)
    expect(persistTranscript).toHaveBeenNthCalledWith(2, payload, initialReceipt)
    expect(persistTranscript).toHaveBeenNthCalledWith(3, payload, settledReceipt, 'assistant:turn-1')
    expect(settle).toHaveBeenCalledTimes(2)
    expect(finalizeBuffer).toHaveBeenCalledTimes(1)
    expect(finalizeBuffer).toHaveBeenCalledWith(payload, settledReceipt, 'assistant:turn-1')
    expect(releaseLock).toHaveBeenCalledTimes(1)
    expect(order).toEqual([
      'persist:completed:assistant:turn-1',
      'persist:completed:assistant:turn-1',
      'settle:1',
      'settle:2',
      'persist:failed:assistant:turn-1',
      'finalize:failed:assistant:turn-1',
      'release',
    ])
    expect(executed).toEqual([
      'native-completion:observe:drive:0',
      'native-completion:observe:settle',
      'native-completion:persist-transcript',
      'native-completion:persist-final-transcript',
      'native-completion:finalize-buffer',
      'native-completion:release-lock',
    ])
    expect(calls).toEqual([
      'native-completion:observe:drive:0',
      'native-completion:observe:settle',
      'native-completion:persist-transcript',
      'native-completion:observe:drive:0',
      'native-completion:observe:settle',
      'native-completion:persist-transcript',
      'native-completion:persist-final-transcript',
      'native-completion:finalize-buffer',
      'native-completion:release-lock',
    ])
  })

  it('keeps the observed answer when preparation and every later step fail', async () => {
    const { step } = workflowStep()
    const receipt = { state: 'completed' as const, text: 'the answer', parts: [{ type: 'text', text: 'the answer' }], usage: {}, completedTurnIds: ['turn-1'] }
    const transcriptRows = new Map<string, unknown>()
    const releaseLock = vi.fn(async () => {})

    await expect(runNativeCompletionWorkflow({
      event: { payload }, step,
      observe: async () => ({ state: 'completed' as const, receipt }),
      prepare: async () => { throw new Error('artifact promotion failed') },
      persistTranscript: async (_payload, nextReceipt) => {
        transcriptRows.set('assistant:turn-1', nextReceipt)
        return 'assistant:turn-1'
      },
      settle: async () => {},
      releaseLock,
    })).rejects.toThrow('artifact promotion failed')

    expect(transcriptRows.get('assistant:turn-1')).toEqual(receipt)
    expect(releaseLock).not.toHaveBeenCalled()
  })

  it('checkpoints the answer inside the step that observed it', async () => {
    const calls: string[] = []
    const writesByStep: string[] = []
    let currentStep = ''
    const step: CloudflareWorkflowStepLike = {
      do: async <T>(name: string, callback: (context: unknown) => Promise<T>) => {
        calls.push(name)
        currentStep = name
        try { return await callback(undefined) } finally { currentStep = '' }
      },
      sleep: async (name: string) => { calls.push(name) },
    }
    let passes = 0
    const receipt = { state: 'failed' as const, text: 'partial', parts: [], usage: {}, error: 'cancelled', completedTurnIds: ['turn-1'] }

    await runNativeCompletionWorkflow({
      event: { payload }, step,
      observe: async () => (++passes < 3 ? { state: 'running' as const } : { state: 'failed' as const, receipt }),
      persistTranscript: async () => { writesByStep.push(currentStep); return 'assistant:turn-1' },
      settle: async () => {},
      releaseLock: async () => {},
    })

    expect(writesByStep).toEqual(['native-completion:observe:drive:2', 'native-completion:persist-transcript'])
  })

  it('polls a long turn less often, so its step count stays far under the Workflow limit', async () => {
    const seconds = (duration: string | number) => (typeof duration === 'number' ? duration / 1000 : Number(duration.split(' ')[0]))
    const sleeps: number[] = []
    let elapsedSeconds = 0
    let steps = 0
    const step: CloudflareWorkflowStepLike = {
      do: async <T>(_name: string, callback: (context: unknown) => Promise<T>) => { steps += 1; return callback(undefined) },
      sleep: async (_name: string, duration) => { steps += 1; sleeps.push(seconds(duration)); elapsedSeconds += seconds(duration) },
    }
    const done = { state: 'completed' as const, receipt: { state: 'completed' as const, text: 'done', parts: [], usage: {}, completedTurnIds: ['turn-1'] } }

    // A turn that runs for six hours.
    await runNativeCompletionWorkflow({
      event: { payload }, step,
      observe: async () => (elapsedSeconds < 6 * 3600 ? { state: 'running' as const } : done),
      persistTranscript: async () => 'assistant:turn-1',
      settle: async () => {},
      releaseLock: async () => {},
    })

    expect(sleeps.slice(0, 24)).toEqual(Array(24).fill(5))
    expect(sleeps.at(-1)).toBe(30)
    // A fixed 5 s wait would take 8,640 steps here; Cloudflare allows 10,000.
    expect(steps).toBeLessThan(1_700)
  })
})

/** The Workflow's first two minutes of polls are 5 s apart. */
const POLL_MS = 5_000

/**
 * The shipped owner on a migrated SQLite D1, its Workflow and the TurnStreamDO lock, observing one box run that is live
 * until `endWork`. Only `Date` is faked: each Workflow sleep moves the clock by its own duration.
 */
async function projectionHarness() {
  const db = sqliteD1(`${TURN_EVENTS_MIGRATION_SQL};
    CREATE TABLE message(id TEXT PRIMARY KEY, thread TEXT, role TEXT, content TEXT, parts TEXT);
    CREATE TABLE native_completion (execution_id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, checkpoint TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')), owner_lease_until INTEGER NOT NULL,
      closed_at INTEGER, updated_at INTEGER NOT NULL, finalized_at INTEGER, vault_reconciled_at INTEGER)`)
  const messages: ChatTurnMessageStore = {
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
      return { id }
    },
  }
  const owner = createNativeCompletionOwner<NativeCompletionPayload, NativeCompletionSessionSource>({
    database: db.d1, table: 'native_completion', messages, model: () => 'native/model',
    lock: { namespace: createMemoryTurnStreamHarness().namespace, auth: { secret: MEMORY_TURN_STREAM_AUTH_SECRET } },
    workflow: { prefix: 'projection', binding: {
      create: async () => ({ status: async () => ({ status: 'queued' }) }),
      get: async () => { throw new Error('Each registration creates its own Workflow') },
    } },
    reconcile: async () => true,
  })
  let workEndsAt = Infinity
  const live = () => Date.now() < workEndsAt
  const source = {
    findCompletedTurn: async () => live() ? null
      : { turnId: 'native-1', sessionId: 'session-1', completedAt: new Date().toISOString(), result: { text: 'The answer', success: true } },
    session: () => ({
      status: async () => ({ id: 'session-1', status: live() ? 'running' : 'idle' }),
      runs: async () => [{ executionId: 'native-1', sessionId: 'session-1', status: live() ? 'active' : 'completed',
        startedAt: 1, eventCount: 1, lastEventId: '1' }],
      messages: async () => [],
    }),
  } as unknown as NativeCompletionSessionSource
  const registeredAt = Date.now()
  const payload: NativeCompletionPayload = {
    executionId: 'turn-1', nativeExecutionId: 'native-1', turnId: 'native-1', sessionId: 'session-1', workspaceId: 'workspace',
    threadId: 'thread', userId: 'member', turnStreamId: 'stream-1', registeredAt,
    lock: { workspaceId: 'workspace', threadId: 'thread', scope: 'workspace', executionId: 'turn-1', lockId: 'lock-1' },
  }
  const trace = createTurnTrace({ startedAt: registeredAt, executionId: 'turn-1' })
  let handoff: NativeCompletionHandoffOptions | undefined
  const registration = await owner.register({ payload, trace, turnStartedAt: registeredAt, source,
    timing: { startedAt: registeredAt, phases: () => ({}), concurrent: () => ({}), queries: () => ({}) },
    handoffCompletion: async options => { handoff = options } })
  const closedAt = () => db.sqlite.prepare<[], { closed_at: number | null }>('SELECT closed_at FROM native_completion').get()!.closed_at
  return {
    owner, payload, source, registeredAt, registration,
    projection: () => handoff!.projection!,
    endWork: (afterMs: number) => { workEndsAt = registeredAt + afterMs; return workEndsAt },
    closedAt,
    answer: () => db.sqlite.prepare<[], { content: string }>("SELECT content FROM message WHERE role = 'assistant'").get()?.content,
    status: () => db.sqlite.prepare<[], { status: string }>('SELECT status FROM turn_status').get()?.status,
    /** Run the owner's Workflow to its end; `beforeEachPoll` runs at each observation's clock. */
    workflow: (beforeEachPoll: () => void | Promise<void> = () => {}) => runNativeCompletionWorkflow(owner.workflow({
      event: { payload }, initialize: () => {}, source: async () => source,
      step: {
        do: async <T>(name: string, callback: (context: unknown) => Promise<T>) => {
          if (name.includes(':observe:drive:')) await beforeEachPoll()
          return callback(undefined)
        },
        sleep: async (_name: string, duration) => {
          vi.setSystemTime(Date.now() + (typeof duration === 'number' ? duration : Number(duration.split(' ')[0]) * 1_000))
        },
      },
      settle: async () => {}, timing: async () => {}, exportTrace: async () => {},
    })),
  }
}

describe('native completion projection lease', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  // Disco #1015: the operator API's request died 33 s in, the box finished at 35 s and the answer was written at 159 s,
  // because each observation of the live run renewed the lease for 120 s.
  it.each<[string, number]>([
    ['inside the lease its registration took', 12_000],
    ['after that lease lapsed', 35_000],
  ])('writes the answer of a turn whose request stopped projecting within one lease and one poll when its work ends %s', async (_case, workMs) => {
    const peer = await projectionHarness()
    const workEndedAt = peer.endWork(workMs)

    const receipt = await peer.workflow()

    expect(receipt).toMatchObject({ state: 'completed', text: 'The answer' })
    expect(peer.answer()).toBe('The answer')
    expect(peer.status()).toBe('complete')
    expect(peer.closedAt()! - workEndedAt).toBeLessThanOrEqual(NATIVE_COMPLETION_PROJECTION_LEASE_MS + POLL_MS)
    // Until the lease lapsed, the request could still have released the turn early: the Workflow left it alone.
    expect(peer.closedAt()).toBeGreaterThanOrEqual(peer.registeredAt + NATIVE_COMPLETION_PROJECTION_LEASE_MS)
  })

  it('never closes the admission under a request that keeps projecting, and takes it over once the request lets go', async () => {
    const peer = await projectionHarness()
    peer.endWork(35_000)
    let letGoAt: number | undefined

    // The route's keepalive, here once per poll: 5 s apart for two minutes, then 15 s.
    await peer.workflow(async () => {
      if (Date.now() - peer.registeredAt < 200_000) return peer.projection().renew()
      if (letGoAt !== undefined) return
      letGoAt = Date.now()
      await peer.projection().end()
    })

    expect(letGoAt).toBeDefined()
    expect(peer.closedAt()).toBeGreaterThanOrEqual(letGoAt!)
    expect(peer.closedAt()! - letGoAt!).toBeLessThanOrEqual(POLL_MS)
    expect(peer.answer()).toBe('The answer')
  })

  it("writes the answer in the request's early release only when the request closed the admission itself", async () => {
    // The request sees the turn finish while it projects: its early release writes the answer at once.
    const first = await projectionHarness()
    first.endWork(10_000)
    vi.setSystemTime(first.registeredAt + 10_000)
    await first.registration.projectionEnded(true)
    expect(first.answer()).toBe('The answer')
    expect(first.status()).toBe('complete')

    // The request stopped renewing; the Workflow closed the admission and owns the answer. A late early release writes nothing.
    vi.setSystemTime(new Date('2026-12-20T13:00:00Z'))
    const late = await projectionHarness()
    late.endWork(30_000)
    vi.setSystemTime(late.registeredAt + 30_000)
    expect(await late.owner.observe(late.payload, late.source)).toMatchObject({ state: 'completed' })
    expect(late.closedAt()).toBe(late.registeredAt + 30_000)
    await late.registration.projectionEnded(true)
    expect(late.answer()).toBeUndefined()
    expect(late.status()).toBe('running')
  })
})
