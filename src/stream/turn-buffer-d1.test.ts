import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createD1TurnEventStore, createMemoryTurnEventStore, TURN_EVENTS_MIGRATION_SQL } from './turn-buffer'

/**
 * A D1 statement takes at most 100 bound variables. The append used one
 * multi-row insert per flush, three variables a row, so a flush of 34 or more
 * events failed outright and took the turn with it. Real SQLite enforces the
 * same cap when told to, which is what makes this test bite.
 */
function d1Like(limit = 100) {
  const sqlite = new Database(':memory:')
  sqlite.exec(TURN_EVENTS_MIGRATION_SQL)
  return {
    sqlite,
    db: {
      prepare(sql: string) {
        return {
          bind(...values: unknown[]) {
            if (values.length > limit) throw new Error(`D1_ERROR: too many SQL variables at offset 0: SQLITE_ERROR`)
            const statement = sqlite.prepare(sql)
            return {
              async run() { statement.run(...values); return { success: true } },
              async all() { return { results: statement.all(...values) } },
              async first() { return statement.get(...values) ?? null },
            }
          },
        }
      },
    },
  }
}

describe('createD1TurnEventStore.append', () => {
  it('writes a flush larger than D1 allows in one statement, in order', async () => {
    const { sqlite, db } = d1Like()
    const store = createD1TurnEventStore(db as never)
    const events = Array.from({ length: 120 }, (_, seq) => ({ seq: seq + 1, event: JSON.stringify({ type: 'text', seq: seq + 1 }) }))
    await store.append('turn-1', events)
    const rows = sqlite.prepare('SELECT seq FROM turn_events WHERE turnId = ? ORDER BY seq').all('turn-1') as Array<{ seq: number }>
    expect(rows.map((row) => row.seq)).toEqual(events.map((event) => event.seq))
  })

  it('keeps a single-statement flush for a small batch', async () => {
    const { sqlite, db } = d1Like()
    const store = createD1TurnEventStore(db as never)
    await store.append('turn-2', [{ seq: 1, event: '{}' }, { seq: 2, event: '{}' }])
    expect((sqlite.prepare('SELECT count(*) AS n FROM turn_events').get() as { n: number }).n).toBe(2)
  })

  it('ignores rows appended after terminal status', async () => {
    const { sqlite, db } = d1Like()
    const store = createD1TurnEventStore(db as never)
    await store.setStatus('terminal', 'running')
    await store.append('terminal', [{ seq: 1, event: 'before' }])
    await store.setStatus('terminal', 'complete')
    await store.append('terminal', [{ seq: 2, event: 'too-late' }])

    expect(await store.read('terminal', 0)).toEqual([{ seq: 1, event: 'before' }])
    sqlite.close()
  })

  it('keeps complete after disconnect → reconnect when a delayed running renew arrives', async () => {
    // Producer finishes, client reconnects and follows the terminal fence, then a
    // stale lease renew from the disconnected producer must not reopen the turn.
    const { sqlite, db } = d1Like()
    const store = createD1TurnEventStore(db as never)
    await store.setStatus('turn-stale', 'running', 'thread-1')
    await store.append('turn-stale', [{ seq: 1, event: JSON.stringify({ type: 'text', text: 'done' }) }])
    await store.setStatus('turn-stale', 'complete', 'thread-1')
    expect(await store.getStatus('turn-stale')).toBe('complete')

    // Reconnect reads the settled turn.
    expect(await store.read('turn-stale', 0)).toEqual([{ seq: 1, event: JSON.stringify({ type: 'text', text: 'done' }) }])
    expect(await store.listRunning('thread-1')).toEqual([])

    // Delayed stale update: a renew that raced after complete.
    await store.setStatus('turn-stale', 'running', 'thread-1')
    expect(await store.getStatus('turn-stale')).toBe('complete')
    expect(await store.listRunning('thread-1')).toEqual([])
    expect(await store.read('turn-stale', 0)).toEqual([{ seq: 1, event: JSON.stringify({ type: 'text', text: 'done' }) }])
    sqlite.close()
  })
})

describe('settling an orphaned stream', () => {
  // GTM ends a stream nothing has renewed for an hour. Its reliability report places a stream by its update time, so
  // the settlement must keep that time, and must not end a stream whose producer came back meanwhile.
  const stores = () => {
    const { sqlite, db } = d1Like()
    let clock = Date.parse('2026-10-10T20:00:00.000Z')
    const d1 = createD1TurnEventStore(db as never, { now: () => clock })
    const memory = createMemoryTurnEventStore({ now: () => clock })
    const updatedAt = async (store: 'd1' | 'memory', turnId: string) => store === 'd1'
      ? (sqlite.prepare('SELECT updatedAt FROM turn_status WHERE turnId = ?').get(turnId) as { updatedAt: string } | undefined)?.updatedAt
      : undefined
    return { d1, memory, advance: (ms: number) => { clock += ms }, at: () => clock, updatedAt }
  }

  it('ends a stale running stream and keeps its update time, in the D1 and memory stores', async () => {
    const { d1, memory, advance, at, updatedAt } = stores()
    for (const store of [d1, memory]) await store.setStatus('orphan', 'running', 'thread-1')
    const startedAt = await updatedAt('d1', 'orphan')
    advance(2 * 3_600_000)
    for (const store of [d1, memory]) {
      await store.setStatus('orphan', 'error', undefined, { preserveUpdatedAt: true, onlyIfRunningBefore: at() - 3_600_000 })
      expect(await store.getStatus('orphan')).toBe('error')
    }
    expect(await updatedAt('d1', 'orphan')).toBe(startedAt)
  })

  it('leaves a stream whose producer renewed it, and never creates one', async () => {
    const { d1, memory, advance, at } = stores()
    for (const store of [d1, memory]) await store.setStatus('live', 'running', 'thread-1')
    advance(2 * 3_600_000)
    const cutoff = at() - 3_600_000
    for (const store of [d1, memory]) {
      await store.setStatus('live', 'running', 'thread-1')
      await store.setStatus('live', 'error', undefined, { preserveUpdatedAt: true, onlyIfRunningBefore: cutoff })
      expect(await store.getStatus('live')).toBe('running')
      await store.setStatus('missing', 'error', undefined, { preserveUpdatedAt: true, onlyIfRunningBefore: cutoff })
      expect(await store.getStatus('missing')).toBeNull()
    }
  })
})
