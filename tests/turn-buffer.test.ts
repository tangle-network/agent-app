import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import {
  coalesceDeltas,
  coalesceChatStreamEvents,
  pumpBufferedTurn,
  createBufferedTurnTap,
  createD1TurnEventStore,
  replayTurnEvents,
  createMemoryTurnEventStore,
  stampReplaySeq,
  TURN_EVENTS_MIGRATION_SQL,
  TURN_STATUS_RETENTION_MIGRATION_SQL,
  type D1LikeForTurns,
  type TurnEventStore,
  type TurnEventStoreOptions,
} from '../src/stream/turn-buffer'

function d1TurnStore(options: TurnEventStoreOptions = {}) {
  const sqlite = new DatabaseSync(':memory:')
  type Prepared = ReturnType<D1LikeForTurns['prepare']>
  type Bound = ReturnType<Prepared['bind']>
  const prepared = (query: string, bound: unknown[] = []): Prepared & Bound => ({
    bind(...values: unknown[]) {
      return prepared(query, values)
    },
    async run() {
      return sqlite.prepare(query).run(...(bound as never[]))
    },
    async all<T = Record<string, unknown>>() {
      return { results: sqlite.prepare(query).all(...(bound as never[])) as T[] }
    },
    async first<T = Record<string, unknown>>() {
      return (sqlite.prepare(query).get(...(bound as never[])) as T | undefined) ?? null
    },
  })
  sqlite.exec(TURN_EVENTS_MIGRATION_SQL)
  const db: D1LikeForTurns = {
    prepare: (query) => prepared(query),
    batch: async (statements) => {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const results: unknown[] = []
        for (const statement of statements) results.push(await statement.run())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
  return {
    store: createD1TurnEventStore(db, options),
    db,
    exec: (sql: string) => sqlite.exec(sql),
    close: () => sqlite.close(),
  }
}

function text(t: string) {
  return { kind: 'event', event: { type: 'text', text: t } }
}
function reasoning(t: string) {
  return { kind: 'event', event: { type: 'reasoning', text: t } }
}

async function* gen(events: unknown[], opts?: { failAfter?: number }) {
  let i = 0
  for (const e of events) {
    if (opts?.failAfter != null && i++ >= opts.failAfter) throw new Error('model died')
    yield e
  }
}

async function collect<T>(it: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = []
  for await (const v of it) out.push(v)
  return out
}

describe('coalesceDeltas', () => {
  it('merges consecutive same-type deltas, preserving concatenation', () => {
    const out = coalesceDeltas([text('a'), text('b'), reasoning('x'), reasoning('y'), text('c')])
    expect(out).toHaveLength(3)
    expect((out[0] as any).event.text).toBe('ab')
    expect((out[1] as any).event.text).toBe('xy')
    expect((out[2] as any).event.text).toBe('c')
  })

  it('leaves non-delta events alone and does not merge across them', () => {
    const toolCall = { kind: 'event', event: { type: 'tool_call', call: { toolName: 'x', args: {} } } }
    const out = coalesceDeltas([text('a'), toolCall, text('b')])
    expect(out).toHaveLength(3)
  })
})

// ── #42: ChatStreamEvent coalescer + the pluggable coalesce seam ────────────

function partUpdate(id: string, delta: string, cumulative: string) {
  return { type: 'message.part.updated', data: { part: { id, type: 'text', text: cumulative }, delta } }
}

describe('a reasoning model\'s token stream', () => {
  // 2026-10-10, GTM: per token, the harness's raw part update, a model-processing heartbeat and the delta. Once the
  // turn was handed to its completion Workflow every event was its own row: 1.63 M rows that day, 59,659 in one turn.
  const rawPart = (id: string, type: 'text' | 'reasoning', at: number) => ({ type: 'raw', data: { type: 'raw', backend: 'opencode', event: { type, timestamp: at, part: { id, type, metadata: { at } } } } })
  const processing = (at: number) => ({ type: 'model-processing', data: { elapsedMs: at } })
  const delta = (type: 'text' | 'reasoning', value: string) => ({ type, text: value })
  const tokens = (count: number) => Array.from({ length: count }, (_, index) => [
    rawPart('prt_reasoning', 'reasoning', index), processing(index), delta('reasoning', `r${index} `),
  ]).flat()

  it('coalesces each window to one delta per run and the latest of each part update and heartbeat', () => {
    const toolCall = { type: 'tool_call', id: 'c1' }
    const out = coalesceDeltas([...tokens(3), toolCall, rawPart('prt_text', 'text', 9), delta('text', 'Do'), rawPart('prt_text', 'text', 10), delta('text', 'ne')])

    expect(out).toEqual([
      rawPart('prt_reasoning', 'reasoning', 2), processing(2), delta('reasoning', 'r0 r1 r2 '),
      toolCall,
      rawPart('prt_text', 'text', 10), delta('text', 'Done'),
    ])
  })

  it('persists a detached turn in windows, not a row per event, and replays the same text', async () => {
    let clock = 0
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const store = createMemoryTurnEventStore()
      const tap = createBufferedTurnTap({ store, turnId: 'reasoning' })
      await tap.onEvent({ type: 'turn', turnId: 'reasoning' })
      await tap.detach()
      // 600 tokens over 60 s, a tool call in the middle, then the terminal event.
      for (const [index, ev] of tokens(600).entries()) {
        clock = Math.floor(index / 3) * 100
        await tap.onEvent(ev)
        if (index === 900) await tap.onEvent({ type: 'tool_call', id: 'c1' })
      }
      await tap.onEvent({ type: 'stream.terminal', status: 'completed' })
      await tap.detach()

      const rows = (await store.read('reasoning', 0)).map((row) => JSON.parse(row.event))
      // 1,802 events become about three rows per 2 s window.
      expect(rows.length).toBeLessThan(120)
      expect(rows.filter((row) => row.type === 'reasoning').map((row) => row.text).join('')).toBe(Array.from({ length: 600 }, (_, index) => `r${index} `).join(''))
      expect(rows.at(-1)).toMatchObject({ type: 'stream.terminal' })
      expect(rows.findIndex((row) => row.type === 'tool_call')).toBeGreaterThan(0)
    } finally {
      now.mockRestore()
    }
  })
})

describe('a sandbox prompt stream', () => {
  // 2026-12-17, disco: the sandbox producer forwards the box's part update as the raw event's `data` and a `token`
  // before each text delta. Neither matched, so a detached turn awaited one store write per event: 7,193 rows in
  // one turn, and its first text reached the browser 112 s after the box produced it.
  const rawPart = (id: string, type: 'text' | 'reasoning', at: number) => ({ type: 'raw', id: String(at),
    data: { type, timestamp: at, sessionID: 'ses_1', part: { id, messageID: 'msg_1', sessionID: 'ses_1', type, time: { start: at } }, sandboxId: 'sandbox-1' } })
  const token = (value: string) => ({ type: 'token', data: { value, sandboxId: 'sandbox-1' } })
  const delta = (type: 'text' | 'reasoning', value: string) => ({ type, text: value })

  it('coalesces raw part updates in the sandbox shape and merges tokens without breaking the text run', () => {
    const out = coalesceDeltas([
      rawPart('prt_r', 'reasoning', 1), delta('reasoning', 'Should '), rawPart('prt_r', 'reasoning', 2), delta('reasoning', 'we'),
      token('Be'), delta('text', 'Be'), rawPart('prt_t', 'text', 3), token('fore'), delta('text', 'fore'), rawPart('prt_t', 'text', 4),
    ])

    expect(out).toEqual([
      rawPart('prt_r', 'reasoning', 2), delta('reasoning', 'Should we'),
      token('Before'), delta('text', 'Before'), rawPart('prt_t', 'text', 4),
    ])
  })

  it('persists a detached turn in windows and replays the same reasoning, text and tokens', async () => {
    let clock = 0
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const memory = createMemoryTurnEventStore()
      let appends = 0
      const store: TurnEventStore = { ...memory, append: async (turnId, rows) => { appends++; await memory.append(turnId, rows) } }
      const tap = createBufferedTurnTap({ store, turnId: 'sandbox' })
      await tap.onEvent({ type: 'turn', turnId: 'sandbox' })
      await tap.detach()
      // 60 s of reasoning at 20 tokens a second, then 300 tokens of answer.
      for (let index = 0; index < 1200; index++) {
        clock = index * 50
        await tap.onEvent(rawPart('prt_r', 'reasoning', clock))
        await tap.onEvent(delta('reasoning', `r${index} `))
      }
      for (let index = 0; index < 300; index++) {
        clock = 60_000 + index * 50
        await tap.onEvent(token(`t${index} `))
        await tap.onEvent(delta('text', `t${index} `))
        await tap.onEvent(rawPart('prt_t', 'text', clock))
      }
      await tap.onEvent({ type: 'stream.terminal', status: 'completed' })
      await tap.detach()

      const rows = (await memory.read('sandbox', 0)).map((row) => JSON.parse(row.event))
      // 3,302 events in 75 s: one write per 2 s window plus the first text, not one per event.
      expect(appends).toBeLessThan(50)
      expect(rows.length).toBeLessThan(200)
      const answer = Array.from({ length: 300 }, (_, index) => `t${index} `).join('')
      expect(rows.filter((row) => row.type === 'reasoning').map((row) => row.text).join('')).toBe(Array.from({ length: 1200 }, (_, index) => `r${index} `).join(''))
      expect(rows.filter((row) => row.type === 'text').map((row) => row.text).join('')).toBe(answer)
      expect(rows.filter((row) => row.type === 'token').map((row) => row.data.value).join('')).toBe(answer)
      expect(rows.at(-1)).toMatchObject({ type: 'stream.terminal' })
    } finally {
      now.mockRestore()
    }
  })
})

describe('coalesceChatStreamEvents', () => {
  it('merges consecutive deltas for the same part, summing delta and keeping the latest cumulative part', () => {
    const out = coalesceChatStreamEvents([
      partUpdate('p1', 'Hel', 'Hel'),
      partUpdate('p1', 'lo', 'Hello'),
      partUpdate('p1', '!', 'Hello!'),
    ])
    expect(out).toHaveLength(1)
    const data = (out[0] as any).data
    expect(data.delta).toBe('Hello!') // append-consumers reconstruct the full text
    expect(data.part.text).toBe('Hello!') // cumulative-consumers see the latest part
  })

  it('does not merge across different part ids', () => {
    const out = coalesceChatStreamEvents([
      partUpdate('p1', 'a', 'a'),
      partUpdate('p2', 'b', 'b'),
      partUpdate('p2', 'c', 'bc'),
    ])
    expect(out).toHaveLength(2)
    expect((out[1] as any).data.delta).toBe('bc')
  })

  it('leaves unrecognized shapes untouched (no silent drop)', () => {
    const other = { type: 'message.completed', data: {} }
    const out = coalesceChatStreamEvents([partUpdate('p1', 'a', 'a'), other, partUpdate('p1', 'b', 'b')])
    expect(out).toHaveLength(3)
  })
})

describe('pumpBufferedTurn — pluggable coalesce + scope discovery', () => {
  it('uses the supplied coalescer so ChatStreamEvent deltas persist as one row, not per-token', async () => {
    const store = createMemoryTurnEventStore()
    await pumpBufferedTurn({
      source: gen([partUpdate('p1', 'Hel', 'Hel'), partUpdate('p1', 'lo', 'Hello')]),
      store,
      turnId: 'c1',
      // Wide window so both deltas accumulate and the final flush coalesces them
      // (flushIntervalMs:0 would flush each event alone — no batch to coalesce).
      flushIntervalMs: 10_000,
      coalesce: coalesceChatStreamEvents,
    })
    const rows = await store.read('c1', 0)
    expect(rows).toHaveLength(1) // would be 2 with the default tool-loop coalescer
    expect(JSON.parse(rows[0]!.event).data.delta).toBe('Hello')
  })

  it('listRunning finds an in-flight turn by scope and drops it once complete', async () => {
    const store = createMemoryTurnEventStore()
    await store.setStatus('a', 'running', 'thread-9')
    await store.setStatus('b', 'running', 'thread-9')
    await store.setStatus('c', 'running', 'thread-other')
    expect(await store.listRunning!('thread-9')).toEqual(['b', 'a']) // newest first
    await store.setStatus('a', 'complete')
    expect(await store.listRunning!('thread-9')).toEqual(['b'])
  })

  it('never overwrites complete or error with a delayed running renew', async () => {
    const store = createMemoryTurnEventStore()
    await store.setStatus('settled', 'running', 'thread-9')
    await store.setStatus('settled', 'complete', 'thread-9')
    await store.setStatus('settled', 'running', 'thread-9')
    expect(await store.getStatus('settled')).toBe('complete')
    expect(await store.listRunning!('thread-9')).toEqual([])

    await store.setStatus('failed', 'running', 'thread-9')
    await store.setStatus('failed', 'error', 'thread-9')
    await store.setStatus('failed', 'running', 'thread-9')
    expect(await store.getStatus('failed')).toBe('error')
  })

  it('expires an abandoned running lease without hiding a concurrent live turn', async () => {
    let now = 0
    const options = { runningTurnLeaseMs: 100, now: () => now }
    const memory = createMemoryTurnEventStore(options)
    const d1 = d1TurnStore(options)

    try {
      const results: Record<string, string[]> = {}
      for (const [name, store] of [
        ['memory', memory],
        ['d1', d1.store],
      ] as const) {
        now = 0
        await store.setStatus('older-live-turn', 'running', 'thread-9')
        now = 10
        await store.setStatus('later-turn', 'running', 'thread-9')
        now = 20
        await store.setStatus('later-turn', 'complete', 'thread-9')
        results[name] = await store.listRunning!('thread-9')
      }
      expect(results).toEqual({ memory: ['older-live-turn'], d1: ['older-live-turn'] })

      now = 101
      expect(await memory.listRunning!('thread-9')).toEqual([])
      expect(await d1.store.listRunning!('thread-9')).toEqual([])
    } finally {
      d1.close()
    }
  })

  it('records the pump scopeId so a reloaded client can rediscover the turn', async () => {
    const store = createMemoryTurnEventStore()
    await pumpBufferedTurn({ source: gen([text('x')]), store, turnId: 'd1', flushIntervalMs: 0, scopeId: 'sess-1' })
    // turn finished, so it is no longer "running"
    expect(await store.listRunning!('sess-1')).toEqual([])
    expect(await store.getStatus('d1')).toBe('complete')
  })
})

describe('pumpBufferedTurn + replayTurnEvents', () => {
  it('buffers the full turn and marks complete; replay reproduces the text', async () => {
    const store = createMemoryTurnEventStore()
    await pumpBufferedTurn({
      source: gen([text('Hel'), text('lo'), { kind: 'tool_result', label: 't', outcome: { ok: true } }, text('!')]),
      store,
      turnId: 't1',
      flushIntervalMs: 0,
    })
    expect(await store.getStatus('t1')).toBe('complete')

    const rows = await collect(replayTurnEvents({ store, turnId: 't1', pollMs: 1 }))
    const events = rows.filter((r) => r.seq > 0).map((r) => JSON.parse(r.event))
    const textOut = events
      .filter((e) => e.kind === 'event' && e.event.type === 'text')
      .map((e) => e.event.text)
      .join('')
    expect(textOut).toBe('Hello!')
    expect(rows[rows.length - 1]).toEqual({ seq: -1, event: JSON.stringify({ type: 'turn_status', status: 'complete' }) })
  })

  it('keeps buffering after the live client write starts failing', async () => {
    const store = createMemoryTurnEventStore()
    let writes = 0
    await pumpBufferedTurn({
      source: gen([text('a'), text('b'), text('c'), text('d')]),
      store,
      turnId: 't2',
      flushIntervalMs: 0,
      write: () => {
        writes++
        if (writes > 1) throw new Error('client disconnected')
      },
    })
    expect(await store.getStatus('t2')).toBe('complete')
    const rows = await store.read('t2', 0)
    const all = rows.map((r) => JSON.parse(r.event).event.text).join('')
    expect(all).toBe('abcd') // nothing lost after the disconnect at write #2
  })

  it('resumes strictly after fromSeq', async () => {
    const store = createMemoryTurnEventStore()
    // Disable coalescing effects by interleaving types so each event keeps its own seq
    await pumpBufferedTurn({
      source: gen([text('one'), reasoning('r'), text('two'), reasoning('s'), text('three')]),
      store,
      turnId: 't3',
      flushIntervalMs: 0,
    })
    const all = await collect(replayTurnEvents({ store, turnId: 't3', pollMs: 1 }))
    const dataRows = all.filter((r) => r.seq > 0)
    const resumeFrom = dataRows[1]!.seq
    const tail = await collect(replayTurnEvents({ store, turnId: 't3', fromSeq: resumeFrom, pollMs: 1 }))
    expect(tail.filter((r) => r.seq > 0).map((r) => r.seq)).toEqual(dataRows.slice(2).map((r) => r.seq))
  })

  it.each(['complete', 'error'] as const)('drains final events committed between the batch read and %s status', async (status) => {
    const store = createMemoryTurnEventStore()
    await store.setStatus('terminal-race', 'running')
    const initial = { seq: 1, event: JSON.stringify(text('partial')) }
    const finalText = { seq: 2, event: JSON.stringify(text(' final')) }
    const terminal = { seq: 3, event: JSON.stringify({ type: status === 'complete' ? 'session.run.completed' : 'session.run.failed' }) }
    await store.append('terminal-race', [initial])
    const read = store.read.bind(store)
    let firstRead = true
    store.read = async (turnId, fromSeq) => {
      const batch = await read(turnId, fromSeq)
      if (firstRead) {
        firstRead = false
        await store.append(turnId, [finalText, terminal])
        await store.setStatus(turnId, status)
      }
      return batch
    }

    const rows = await collect(replayTurnEvents({ store, turnId: 'terminal-race' }))
    expect(rows).toEqual([
      initial, finalText, terminal,
      { seq: -1, event: JSON.stringify({ type: 'turn_status', status }) },
    ])
  })

  it('flushes detached events before terminal status and fences later appends', async () => {
    const store = createMemoryTurnEventStore()
    const tap = createBufferedTurnTap({ store, turnId: 'handoff-race' })

    await tap.onEvent(text('before'))
    await tap.detach()
    await tap.onEvent(text('after'))
    // Observation ends: the final detach flushes the live progress still inside the window.
    await tap.detach()
    await store.setStatus('handoff-race', 'complete')
    await tap.onEvent(text('too late'))
    await tap.detach()

    const rows = await collect(replayTurnEvents({ store, turnId: 'handoff-race', pollMs: 1 }))
    expect(rows.filter((row) => row.seq > 0).map((row) => JSON.parse(row.event).event.text)).toEqual(['before', 'after'])
    expect(JSON.parse(rows.at(-1)!.event)).toEqual({ type: 'turn_status', status: 'complete' })
  })

  it('follows a still-running turn until it completes', async () => {
    const store = createMemoryTurnEventStore()
    await store.setStatus('t4', 'running')
    await store.append('t4', [{ seq: 1, event: JSON.stringify(text('partial')) }])

    const follower = collect(replayTurnEvents({ store, turnId: 't4', pollMs: 5, timeoutMs: 2_000 }))
    // Simulate the pump finishing concurrently
    setTimeout(async () => {
      await store.append('t4', [{ seq: 2, event: JSON.stringify(text(' done')) }])
      await store.setStatus('t4', 'complete')
    }, 25)

    const rows = await follower
    const texts = rows.filter((r) => r.seq > 0).map((r) => JSON.parse(r.event).event.text)
    expect(texts.join('')).toBe('partial done')
    expect(JSON.parse(rows[rows.length - 1]!.event)).toEqual({ type: 'turn_status', status: 'complete' })
  })

  it('a source error flushes what was produced and marks the turn error', async () => {
    const store = createMemoryTurnEventStore()
    await expect(
      pumpBufferedTurn({
        source: gen([text('partial '), text('output'), text('never')], { failAfter: 2 }),
        store,
        turnId: 't5',
        flushIntervalMs: 0,
      }),
    ).rejects.toThrow('model died')
    expect(await store.getStatus('t5')).toBe('error')
    const rows = await store.read('t5', 0)
    expect(rows.length).toBeGreaterThan(0)
  })
})

describe('turn-event retention', () => {
  it('ships the retention index in fresh and additive migrations', async () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(TURN_EVENTS_MIGRATION_SQL)
      const freshIndexes = sqlite.prepare("PRAGMA index_list('turn_status')").all() as Array<{ name: string }>
      expect(freshIndexes.map((index) => index.name)).toContain('idx_turn_status_retention')

      const legacy = new DatabaseSync(':memory:')
      try {
        legacy.exec(`
          CREATE TABLE turn_status (
            turnId TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            updatedAt TEXT NOT NULL
          );
        `)
        legacy.exec(TURN_STATUS_RETENTION_MIGRATION_SQL)
        const additiveIndexes = legacy.prepare("PRAGMA index_list('turn_status')").all() as Array<{ name: string }>
        expect(additiveIndexes.map((index) => index.name)).toContain('idx_turn_status_retention')
      } finally {
        legacy.close()
      }
    } finally {
      sqlite.close()
    }
  })

  async function seed(store: TurnEventStore, now: { value: number }) {
    now.value = 100
    await store.setStatus('old-complete', 'running', 'thread-1')
    await store.append('old-complete', [{ seq: 1, event: 'old-complete-event' }])
    await store.setStatus('old-complete', 'complete', 'thread-1')

    now.value = 200
    await store.setStatus('old-error', 'running', 'thread-1')
    await store.append('old-error', [{ seq: 1, event: 'old-error-event' }])
    await store.setStatus('old-error', 'error', 'thread-1')

    now.value = 300
    await store.setStatus('at-cutoff', 'running', 'thread-1')
    await store.append('at-cutoff', [{ seq: 1, event: 'at-cutoff-event' }])
    await store.setStatus('at-cutoff', 'complete', 'thread-1')

    now.value = 400
    await store.setStatus('new-complete', 'running', 'thread-1')
    await store.append('new-complete', [{ seq: 1, event: 'new-complete-event' }])
    await store.setStatus('new-complete', 'complete', 'thread-1')

    now.value = 0
    await store.setStatus('old-running', 'running', 'thread-1')
    await store.append('old-running', [{ seq: 1, event: 'old-running-event' }])
  }

  it('deletes one turn atomically and leaves its peers untouched', async () => {
    const memory = createMemoryTurnEventStore()
    const d1 = d1TurnStore()
    try {
      for (const store of [memory, d1.store]) {
        await store.setStatus('delete-me', 'running', 'thread-1')
        await store.append('delete-me', [{ seq: 1, event: 'delete-me-event' }])
        await store.setStatus('delete-me', 'complete', 'thread-1')
        await store.setStatus('keep-me', 'running', 'thread-1')
        await store.append('keep-me', [{ seq: 1, event: 'keep-me-event' }])
        await store.setStatus('keep-me', 'complete', 'thread-1')

        await store.deleteTurn!('delete-me')

        expect(await store.getStatus('delete-me')).toBeNull()
        expect(await store.read('delete-me', 0)).toEqual([])
        expect(await store.getStatus('keep-me')).toBe('complete')
        expect(await store.read('keep-me', 0)).toEqual([{ seq: 1, event: 'keep-me-event' }])
      }
    } finally {
      d1.close()
    }
  })

  it('resets one running turn\'s events for a clean re-stream and keeps its status', async () => {
    const memory = createMemoryTurnEventStore()
    const d1 = d1TurnStore()
    try {
      for (const store of [memory, d1.store]) {
        await store.setStatus('crashed', 'running', 'thread-1')
        await store.append('crashed', [{ seq: 7, event: 'orphaned' }])
        await store.setStatus('peer', 'running', 'thread-1')
        await store.append('peer', [{ seq: 1, event: 'peer-event' }])

        await store.resetEvents!('crashed')
        await store.append('crashed', [{ seq: 0, event: 'fresh' }])

        expect(await store.getStatus('crashed')).toBe('running')
        expect(await store.read('crashed', -1)).toEqual([{ seq: 0, event: 'fresh' }])
        expect(await store.read('peer', 0)).toEqual([{ seq: 1, event: 'peer-event' }])
      }
    } finally {
      d1.close()
    }
  })

  it('prunes only terminal turns strictly before the cutoff and never a running turn', async () => {
    const now = { value: 0 }
    const memory = createMemoryTurnEventStore({ now: () => now.value })
    const d1 = d1TurnStore({ now: () => now.value })
    try {
      for (const store of [memory, d1.store]) {
        await seed(store, now)

        now.value = 500
        expect(await store.pruneTerminalTurns!(300)).toBe(2)

        expect(await store.getStatus('old-complete')).toBeNull()
        expect(await store.read('old-complete', 0)).toEqual([])
        expect(await store.getStatus('old-error')).toBeNull()
        expect(await store.read('old-error', 0)).toEqual([])
        expect(await store.getStatus('at-cutoff')).toBe('complete')
        expect(await store.read('at-cutoff', 0)).toEqual([{ seq: 1, event: 'at-cutoff-event' }])
        expect(await store.getStatus('new-complete')).toBe('complete')
        expect(await store.getStatus('old-running')).toBe('running')
        expect(await store.read('old-running', 0)).toEqual([{ seq: 1, event: 'old-running-event' }])
      }
    } finally {
      d1.close()
    }
  })

  it('uses the D1 batch primitive instead of an unsafe two-request fallback', async () => {
    const d1 = d1TurnStore()
    try {
      const withoutBatch = { prepare: d1.db.prepare }
      const store = createD1TurnEventStore(withoutBatch)
      await expect(store.deleteTurn!('turn-1')).rejects.toThrow(/batch/i)
      await expect(store.pruneTerminalTurns!(0)).rejects.toThrow(/batch/i)
    } finally {
      d1.close()
    }
  })

  it('rolls back event deletion when the status deletion fails', async () => {
    const d1 = d1TurnStore()
    try {
      await d1.store.setStatus('atomic-turn', 'running', 'thread-1')
      await d1.store.append('atomic-turn', [{ seq: 1, event: 'atomic-event' }])
      await d1.store.setStatus('atomic-turn', 'complete', 'thread-1')
      d1.exec(`
        CREATE TRIGGER fail_turn_status_delete
        BEFORE DELETE ON turn_status
        BEGIN
          SELECT RAISE(ABORT, 'retention test failure');
        END;
      `)

      await expect(d1.store.deleteTurn!('atomic-turn')).rejects.toThrow('retention test failure')
      expect(await d1.store.getStatus('atomic-turn')).toBe('complete')
      expect(await d1.store.read('atomic-turn', 0)).toEqual([{ seq: 1, event: 'atomic-event' }])
    } finally {
      d1.close()
    }
  })

  it('rolls back pruning when terminal status deletion fails', async () => {
    const d1 = d1TurnStore()
    try {
      await d1.store.setStatus('prune-atomic-turn', 'running', 'thread-1')
      await d1.store.append('prune-atomic-turn', [{ seq: 1, event: 'prune-atomic-event' }])
      await d1.store.setStatus('prune-atomic-turn', 'error', 'thread-1')
      d1.exec(`
        CREATE TRIGGER fail_terminal_status_delete
        BEFORE DELETE ON turn_status
        BEGIN
          SELECT RAISE(ABORT, 'prune retention test failure');
        END;
      `)

      await expect(d1.store.pruneTerminalTurns!(Date.now() + 1)).rejects.toThrow('prune retention test failure')
      expect(await d1.store.getStatus('prune-atomic-turn')).toBe('error')
      expect(await d1.store.read('prune-atomic-turn', 0)).toEqual([{ seq: 1, event: 'prune-atomic-event' }])
    } finally {
      d1.close()
    }
  })
})

// ── #42: the push-driven tap (handleChatTurn hooks.onEvent path) ────────────

describe('createBufferedTurnTap', () => {
  it('buffers pushed events and completes via done(); replay reproduces the text', async () => {
    const store = createMemoryTurnEventStore()
    // Simulate agent-runtime handleChatTurn: it owns iteration and pushes to a
    // hook. We DON'T own an AsyncIterable here — only the per-event callback.
    const tap = createBufferedTurnTap({ store, turnId: 'k1', flushIntervalMs: 0, scopeId: 'thread-1' })
    async function handleChatTurn(hooks: { onEvent: (e: unknown) => Promise<void> }) {
      for (const t of ['Hel', 'lo', '!']) await hooks.onEvent(text(t))
    }
    try {
      await handleChatTurn({ onEvent: tap.onEvent })
      await tap.done('complete')
    } catch {
      await tap.done('error')
    }
    expect(await store.getStatus('k1')).toBe('complete')
    const rows = await collect(replayTurnEvents({ store, turnId: 'k1', pollMs: 1 }))
    const out = rows
      .filter((r) => r.seq > 0)
      .map((r) => JSON.parse(r.event).event.text)
      .join('')
    expect(out).toBe('Hello!')
  })

  it('marks the turn running on first event so listRunning can find it mid-flight', async () => {
    const store = createMemoryTurnEventStore()
    const tap = createBufferedTurnTap({ store, turnId: 'k2', flushIntervalMs: 10_000, scopeId: 'sess-A' })
    expect(await store.getStatus('k2')).toBeNull() // nothing until first event
    await tap.onEvent(text('mid'))
    expect(await store.getStatus('k2')).toBe('running')
    expect(await store.listRunning!('sess-A')).toEqual(['k2'])
    await tap.done('complete')
    expect(await store.listRunning!('sess-A')).toEqual([])
  })

  it('renews the running lease until the turn settles', async () => {
    vi.useFakeTimers()
    try {
      const base = createMemoryTurnEventStore()
      const setStatus = vi.fn(base.setStatus.bind(base))
      const tap = createBufferedTurnTap({
        store: { ...base, setStatus },
        turnId: 'lease-turn',
        scopeId: 'lease-thread',
        runningTurnRenewIntervalMs: 50,
      })

      await tap.onEvent(text('working'))
      await vi.advanceTimersByTimeAsync(50)
      expect(setStatus.mock.calls.map((call) => call[1])).toEqual(['running', 'running'])

      await tap.done('complete')
      await vi.advanceTimersByTimeAsync(100)
      expect(setStatus.mock.calls.map((call) => call[1])).toEqual(['running', 'running', 'complete'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('renews from a later event when the runtime did not wake the scheduled timer', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      const base = createMemoryTurnEventStore()
      const setStatus = vi.fn(base.setStatus.bind(base))
      const tap = createBufferedTurnTap({
        store: { ...base, setStatus },
        turnId: 'frozen-timer-turn',
        scopeId: 'frozen-timer-thread',
        runningTurnRenewIntervalMs: 50,
      })

      await tap.onEvent(text('started'))
      vi.setSystemTime(50)
      await tap.onEvent({ type: 'keepalive' })

      expect(setStatus.mock.calls.map((call) => call[1])).toEqual([
        'running',
        'running',
      ])
      await tap.done('complete')
    } finally {
      vi.useRealTimers()
    }
  })

  it('done("error") flushes what was produced and marks error', async () => {
    const store = createMemoryTurnEventStore()
    const tap = createBufferedTurnTap({ store, turnId: 'k3', flushIntervalMs: 10_000 })
    await tap.onEvent(text('partial'))
    await tap.done('error')
    expect(await store.getStatus('k3')).toBe('error')
    expect((await store.read('k3', 0)).length).toBeGreaterThan(0)
  })

  it('coalesces ChatStreamEvent deltas pushed through onEvent (no per-token rows)', async () => {
    const store = createMemoryTurnEventStore()
    const tap = createBufferedTurnTap({ store, turnId: 'k4', flushIntervalMs: 10_000, coalesce: coalesceChatStreamEvents })
    await tap.onEvent(partUpdate('p1', 'Hel', 'Hel'))
    await tap.onEvent(partUpdate('p1', 'lo', 'Hello'))
    await tap.done('complete')
    const rows = await store.read('k4', 0)
    expect(rows).toHaveLength(1)
    expect(JSON.parse(rows[0]!.event).data.delta).toBe('Hello')
  })
})

describe('stampReplaySeq', () => {
  it('stamps the buffer ordinal onto a replayed line without disturbing it', () => {
    const line = JSON.stringify({ kind: 'event', event: { type: 'text', text: 'hi' } })
    const stamped = stampReplaySeq({ seq: 7, event: line })
    const parsed = JSON.parse(stamped) as Record<string, unknown>
    expect(parsed.seq).toBe(7)
    expect(parsed.kind).toBe('event')
    expect(parsed.event).toEqual({ type: 'text', text: 'hi' })
  })

  it('leaves the turn_status sentinel unstamped — it is a terminator, not a cursor', () => {
    const line = JSON.stringify({ type: 'turn_status', status: 'complete' })
    expect(stampReplaySeq({ seq: -1, event: line })).toBe(line)
  })

  it('handles an empty object payload', () => {
    expect(JSON.parse(stampReplaySeq({ seq: 3, event: '{}' }))).toEqual({ seq: 3 })
  })

  it('passes a non-object line through verbatim rather than corrupting it', () => {
    // Fail-soft: a stamping bug must degrade to today's behaviour, never break
    // a replay.
    expect(stampReplaySeq({ seq: 4, event: '"just a string"' })).toBe('"just a string"')
    expect(stampReplaySeq({ seq: 4, event: 'not json' })).toBe('not json')
  })

  it('round-trips through the real tap + replay path with usable cursors', async () => {
    const store = createMemoryTurnEventStore()
    const tap = createBufferedTurnTap({ store, turnId: 'k-seq', flushIntervalMs: 0 })
    await tap.onEvent(text('a '))
    await tap.onEvent(text('b'))
    await tap.done('complete')

    const wire: Array<Record<string, unknown>> = []
    for await (const row of replayTurnEvents({ store, turnId: 'k-seq' })) {
      wire.push(JSON.parse(stampReplaySeq(row)) as Record<string, unknown>)
    }
    const events = wire.slice(0, -1)
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((e) => typeof e.seq === 'number' && (e.seq as number) > 0)).toBe(true)
    expect(wire.at(-1)).toEqual({ type: 'turn_status', status: 'complete' })

    // Resuming past the last stamped seq yields only the sentinel.
    const last = events.at(-1)!.seq as number
    const resumed: unknown[] = []
    for await (const row of replayTurnEvents({ store, turnId: 'k-seq', fromSeq: last })) {
      resumed.push(JSON.parse(stampReplaySeq(row)))
    }
    expect(resumed).toEqual([{ type: 'turn_status', status: 'complete' }])
  })
})

it('keeps thought and speaker boundaries through one replay write', () => {
  const part = (speaker: string, partId: string, text: string) => ({ type: 'reasoning', speaker, partId, text })
  expect(coalesceDeltas([
    part('one', 'a', 'First '), part('one', 'a', 'thought.'),
    part('one', 'b', 'Second thought.'), part('two', 'b', 'Another speaker.'),
  ])).toEqual([
    part('one', 'a', 'First thought.'), part('one', 'b', 'Second thought.'), part('two', 'b', 'Another speaker.'),
  ])
})
