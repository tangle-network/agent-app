import type { TaskD1Database, TaskD1Statement } from '../tasks'
import { addressKey, addressOf, hasEnded } from './rules'
import type { ReachVault } from './seal'
import type { ReachChannel, ReachConsent, ReachEvent, ReachReceived, ReachRequest, ReachState, ReachWhy } from './types'

/** Apply once through the app's migration runner. */
export const REACH_D1_SCHEMA_SQL = `
CREATE TABLE reach_request (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, state TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL,
  revision INTEGER NOT NULL, next_at INTEGER, only_key TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, write_id TEXT NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_request_due ON reach_request (next_at) WHERE next_at IS NOT NULL;
CREATE UNIQUE INDEX reach_request_only ON reach_request (only_key) WHERE only_key IS NOT NULL;
CREATE INDEX reach_request_workspace ON reach_request (workspace_id, created_at, id);
CREATE INDEX reach_request_address ON reach_request (workspace_id, channel, address, created_at);
CREATE TABLE reach_record (
  workspace_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, request_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, name, value, request_id)
) WITHOUT ROWID;
CREATE INDEX reach_record_request ON reach_record (request_id);
CREATE TABLE reach_event (
  request_id TEXT NOT NULL, revision INTEGER NOT NULL, position INTEGER NOT NULL,
  workspace_id TEXT NOT NULL, at INTEGER NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (request_id, revision, position)
) WITHOUT ROWID;
CREATE INDEX reach_event_workspace ON reach_event (workspace_id, at);
CREATE TABLE reach_consent (
  seq INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_consent_address ON reach_consent (workspace_id, channel, address, seq);
CREATE TABLE reach_received (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, request_id TEXT, state TEXT NOT NULL, at INTEGER NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_received_request ON reach_received (request_id, at) WHERE request_id IS NOT NULL;
CREATE INDEX reach_received_workspace ON reach_received (workspace_id, state, at, id);
CREATE TABLE reach_notice (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, request_id TEXT, next_at INTEGER, record TEXT NOT NULL
);
CREATE INDEX reach_notice_due ON reach_notice (next_at) WHERE next_at IS NOT NULL;
CREATE INDEX reach_notice_request ON reach_notice (request_id) WHERE request_id IS NOT NULL;
`

/** A notice still to be given. It names what it is about; the words are made when it is told, so none are kept here. */
export interface ReachPending {
  id: string
  workspaceId: string
  requestId: string | null
  why: ReachWhy
  received?: string[]
  stop?: { channel: ReachChannel; address: string }
  tries: number
  /** The hash of the link the last try carried. The next try replaces it. */
  link?: string
}
export interface ReachWrite { next: ReachRequest; expected: number | null; events: ReachEvent[]; received?: ReachReceived[] }
/** A position in a list, newest first: pass the last item of one page to get the next. */
export type ReachBefore = { at: number; id: string }

type Value = string | number | null
/** The key, unless another open request holds it. */
const FREE = 'CASE WHEN EXISTS (SELECT 1 FROM reach_request o WHERE o.only_key = ? AND o.id <> ?) THEN NULL ELSE ? END'
export type ReachStore = ReturnType<typeof createD1ReachStore>

/**
 * The six tables in {@link REACH_D1_SCHEMA_SQL}. Every `record` goes through the vault but an event's, which holds ids and
 * fixed words. The other columns stay readable, because the database searches them.
 */
export function createD1ReachStore<Statement extends TaskD1Statement>(db: TaskD1Database<Statement>, vault: ReachVault) {
  const bind = (sql: string, ...values: Value[]) => db.prepare(sql).bind(...values) as Statement
  const run = async (...statements: Statement[]) => (await db.batch(statements)).map((result) => result.meta.changes)
  /** Each test is a column, or SQL with its own `?`s. Undefined leaves it out. */
  const read = async <T>(table: string, where: [test: string, ...values: (Value | undefined)[]][], order: string, limit: number): Promise<T[]> => {
    const given = where.filter(([, ...values]) => !values.includes(undefined))
    const sql = `SELECT * FROM ${table} WHERE ${given.map(([test]) => /[?]| /.test(test) ? test : `${test} = ?`).join(' AND ')} ORDER BY ${order} LIMIT ?`
    const { results } = await bind(sql, ...given.flatMap(([, ...values]) => values as Value[]), limit).all<{ record: string; request_id: string | null; state: string }>()
    // What came back can move to the request that replaces its own, so the columns say where it is.
    return Promise.all(results.map(async (row) => ({ ...await vault.read<T>(row.record), ...table === 'reach_received' && { requestId: row.request_id, state: row.state } })))
  }
  const saveReceived = async (rows: ReachReceived[], guard: string, ...values: Value[]) => bind(`INSERT INTO reach_received (id, workspace_id, request_id, state, at, record)
    SELECT e.value ->> 0, e.value ->> 1, e.value ->> 2, e.value ->> 3, e.value ->> 4, e.value ->> 5 FROM json_each(?) e WHERE ${guard}
    ON CONFLICT (id) DO UPDATE SET request_id = excluded.request_id, state = excluded.state, record = excluded.record`,
  JSON.stringify(await Promise.all(rows.map(async (row) => [row.id, row.workspaceId, row.requestId, row.state, row.at, await vault.write(row)]))), ...values)
  const saveNotices = async (notices: ReachPending[], at: number, guard: string, ...values: Value[]) => bind(`INSERT INTO reach_notice (id, workspace_id, request_id, next_at, record)
    SELECT e.value ->> 0, e.value ->> 1, e.value ->> 2, ?, e.value ->> 3 FROM json_each(?) e WHERE ${guard}`,
  at, JSON.stringify(await Promise.all(notices.map(async (notice) => [notice.id, notice.workspaceId, notice.requestId, await vault.write(notice)]))), ...values)

  return {
    /**
     * Saves every write with its events, what came back and its notices, or nothing. It saves nothing when a request has
     * moved on, when an item in `fresh` is already filed, when the address has said something newer than `heard`, or when
     * `only` is set and this person already has an open request for the record. The last write is the one these are about.
     */
    async commit(writes: ReachWrite[], { fresh = [], notices = [], heard, only = false }: { fresh?: string[]; notices?: ReachPending[]; heard?: number; only?: boolean } = {}): Promise<boolean> {
      const writeId = crypto.randomUUID(), first = writes[0]!, about = writes.at(-1)!.next, mine = 'EXISTS (SELECT 1 FROM reach_request WHERE id = ? AND write_id = ?)', own: [string, string] = [first.next.id, writeId]
      const records = await Promise.all(writes.map(({ next }) => vault.write(next)))
      const statements = writes.flatMap(({ next, expected, events }, index) => {
        const { workspaceId, channel, state, revision } = next, key = hasEnded(next) ? null : next.only
        // A request that replaces an open one gets its place when that one ends, and not before.
        const columns = [state, channel, addressKey(channel, addressOf(next)) ?? '', revision, next.nextAt, next.updatedAt, writeId, records[index]!, key, next.id, key]
        // The first write stands only if everything it rests on still holds. The rest stand only beside it.
        const tests: [string, ...Value[]][] = index ? [[mine, ...own]] : [
          ...writes.slice(1).map((other): [string, ...Value[]] => ['EXISTS (SELECT 1 FROM reach_request o WHERE o.id = ? AND o.revision = ?)', other.next.id, other.expected]),
          ...fresh.length ? [[`NOT EXISTS (SELECT 1 FROM reach_received s JOIN json_each(?) e ON s.id = e.value WHERE s.state = 'filed')`, JSON.stringify(fresh)] as [string, ...Value[]]] : [],
          ...heard === undefined ? [] : [['COALESCE((SELECT MAX(seq) FROM reach_consent WHERE workspace_id = ? AND channel = ? AND address = ?), 0) = ?', about.workspaceId, about.channel, addressKey(about.channel, addressOf(about)) ?? '', heard] as [string, ...Value[]]],
          ...only && about.only ? [['NOT EXISTS (SELECT 1 FROM reach_request o WHERE o.only_key = ? AND o.id <> ?)', about.only, about.id] as [string, ...Value[]]] : [],
        ]
        const where = tests.map(([test]) => ` AND ${test}`).join(''), given = tests.flatMap(([, ...values]) => values)
        const write = expected === null
          ? bind(`INSERT INTO reach_request (state, channel, address, revision, next_at, updated_at, write_id, record, only_key, id, workspace_id, created_at)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ${FREE}, ?, ?, ? WHERE true${where} ON CONFLICT (id) DO NOTHING`, ...columns, next.id, workspaceId, next.createdAt, ...given)
          : bind(`UPDATE reach_request SET state = ?, channel = ?, address = ?, revision = ?, next_at = ?, updated_at = ?, write_id = ?, record = ?, only_key = ${FREE}
              WHERE id = ? AND revision = ?${where}`, ...columns, next.id, expected, ...given)
        const saved = bind(`INSERT INTO reach_event (request_id, revision, position, workspace_id, at, record)
          SELECT r.id, r.revision, e.key, r.workspace_id, e.value ->> '$.at', e.value FROM reach_request r, json_each(?) e WHERE r.id = ? AND r.write_id = ?`, JSON.stringify(events), next.id, writeId)
        if (state !== 'draft') return [write, saved]
        // Only a draft can change its record.
        return [write, saved, bind(`DELETE FROM reach_record WHERE request_id = ? AND ${mine}`, next.id, ...own),
          bind(`INSERT INTO reach_record (workspace_id, name, value, request_id) SELECT ?, e.key, e.value, ? FROM json_each(?) e WHERE ${mine}`, workspaceId, next.id, JSON.stringify(next.record), ...own)]
      })
      const received = writes.flatMap((write) => write.received ?? [])
      const [changed] = await run(...statements, ...received.length ? [await saveReceived(received, mine, ...own)] : [], ...notices.length ? [await saveNotices(notices, first.next.updatedAt, mine, ...own)] : [])
      return changed === 1
    },
    load: async (id: string) => (await read<ReachRequest>('reach_request', [['id', id]], 'id', 1))[0] ?? null,
    /** The open request that holds a place. */
    holder: async (only: string) => (await read<ReachRequest>('reach_request', [['only_key', only]], 'id', 1))[0] ?? null,
    /** Newest first. `record` may name only some of the keys: `{ client }` finds every year. */
    list: ({ workspaceId, record = {}, state, limit = 100, before }: { workspaceId: string; record?: Record<string, string>; state?: ReachState; limit?: number; before?: { createdAt: number; id: string } }) =>
      read<ReachRequest>('reach_request', [[Object.keys(record).length ? '+workspace_id = ?' : 'workspace_id', workspaceId], ['state', state], ['(created_at, id) < (?, ?)', before?.createdAt, before?.id],
        ...Object.entries(record).map(([name, value]): [string, ...Value[]] => ['id IN (SELECT request_id FROM reach_record WHERE workspace_id = ? AND name = ? AND value = ?)', workspaceId, name, value])], 'created_at DESC, id DESC', limit),
    /** Requests to this address, newest first. */
    at: (workspaceId: string, channel: ReachChannel, address: string, open: boolean) =>
      read<ReachRequest>('reach_request', [['workspace_id', workspaceId], ['channel', channel], ['address', address], [open ? 'next_at > ?' : 'created_at > ?', 0]], 'created_at DESC', open ? 200 : 1),
    due: (now: number, limit: number) => read<ReachRequest>('reach_request', [['next_at <= ?', now]], 'next_at', limit),
    /** One request's steps, oldest first. */
    trace: ({ workspaceId, id }: { workspaceId: string; id: string }) => read<ReachEvent>('reach_event', [['request_id', id], ['+workspace_id = ?', workspaceId]], 'revision, position', 10_000),
    /** A company's newest steps. */
    events: ({ workspaceId, since }: { workspaceId: string; since?: number }, limit: number) => read<ReachEvent>('reach_event', [['workspace_id', workspaceId], ['at >= ?', since]], 'at DESC', limit),
    /** The newest things an address said. The last yes or stop is always among them, because a repeat of a yes is not saved. */
    async consent(workspaceId: string, channel: ReachChannel, address: string): Promise<{ rows: ReachConsent[]; heard: number }> {
      const { results } = await bind('SELECT seq, record FROM reach_consent WHERE workspace_id = ? AND channel = ? AND address = ? ORDER BY seq DESC LIMIT 20', workspaceId, channel, address).all<{ seq: number; record: string }>()
      return { rows: await Promise.all(results.map((row) => vault.read<ReachConsent>(row.record))), heard: results[0]?.seq ?? 0 }
    },
    async addConsent(row: ReachConsent, address: string, notice?: ReachPending): Promise<void> {
      await run(bind('INSERT INTO reach_consent (workspace_id, channel, address, record) VALUES (?, ?, ?, ?)', row.workspaceId, row.channel, address, await vault.write(row)), ...notice ? [await saveNotices([notice], row.at, 'true')] : [])
    },
    /** What came back for one request, oldest first. */
    receivedFor: (request: { workspaceId: string; id: string }, state?: ReachReceived['state']) =>
      read<ReachReceived>('reach_received', [['request_id', request.id], ['+workspace_id = ?', request.workspaceId], ['+state = ?', state]], 'at, rowid', 10_000),
    item: async (workspaceId: string, id: string) => (await read<ReachReceived>('reach_received', [['id', id], ['+workspace_id = ?', workspaceId]], 'id', 1))[0] ?? null,
    /** Newest first. */
    held: (workspaceId: string, { limit = 100, before }: { limit?: number; before?: ReachBefore } = {}) =>
      read<ReachReceived>('reach_received', [['workspace_id', workspaceId], ['state', 'held'], ['(at, id) < (?, ?)', before?.at, before?.id]], 'at DESC, id DESC', limit),
    /** Keep what matches no request. False when it was already there. */
    async keep(rows: ReachReceived[], notices: ReachPending[], now: number): Promise<boolean> {
      const fresh = 'NOT EXISTS (SELECT 1 FROM reach_received WHERE id = ?)', first = rows[0]!.id, [told, kept] = await run(await saveNotices(notices, now, fresh, first), await saveReceived(rows, fresh, first))
      return told! + kept! > 0
    },
    /** Settles a held item that belongs to no request. */
    settle: async (row: ReachReceived) => (await run(bind(`UPDATE reach_received SET state = ?, record = ? WHERE id = ? AND request_id IS NULL AND state = 'held'`, row.state, await vault.write(row), row.id)))[0] === 1,
    dueNotices: (now: number, limit: number) => read<ReachPending>('reach_notice', [['next_at <= ?', now]], 'next_at', limit),
    /** Takes a notice, so two workers never tell the same one. */
    async takeNotice(id: string, now: number, until: number): Promise<ReachPending | null> {
      const [taken] = await run(bind('UPDATE reach_notice SET next_at = ? WHERE id = ? AND next_at <= ?', until, id, now))
      return taken ? (await read<ReachPending>('reach_notice', [['id', id]], 'id', 1))[0] ?? null : null
    },
    async putNotice(notice: ReachPending, nextAt: number | null): Promise<void> {
      await run(bind('UPDATE reach_notice SET next_at = ?, record = ? WHERE id = ?', nextAt, await vault.write(notice), notice.id))
    },
    async dropNotice(id: string): Promise<void> { await run(bind('DELETE FROM reach_notice WHERE id = ?', id)) },
    /** Removes a request and everything kept for it, or one received item. What an address said stays, so a stop still counts. */
    async erase(id: string): Promise<void> {
      await run(...['reach_request WHERE id', 'reach_record WHERE request_id', 'reach_event WHERE request_id', 'reach_received WHERE request_id', 'reach_received WHERE id', 'reach_notice WHERE request_id'].map((rows) => bind(`DELETE FROM ${rows} = ?`, id)))
    },
  }
}
