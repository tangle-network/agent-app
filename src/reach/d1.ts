import type { TaskD1Database, TaskD1Statement } from '../tasks'
import { addressOf } from './rules'
import type { ReachChannel, ReachConsent, ReachEvent, ReachReceived, ReachRequest, ReachState } from './types'

/** Apply once through the app's migration runner. */
export const REACH_D1_SCHEMA_SQL = `
CREATE TABLE reach_request (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, state TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL,
  revision INTEGER NOT NULL, next_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, write_id TEXT NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_request_due ON reach_request (next_at) WHERE next_at IS NOT NULL;
CREATE INDEX reach_request_workspace ON reach_request (workspace_id, updated_at);
CREATE INDEX reach_request_address ON reach_request (workspace_id, channel, address);
CREATE TABLE reach_event (
  request_id TEXT NOT NULL, revision INTEGER NOT NULL, position INTEGER NOT NULL,
  workspace_id TEXT NOT NULL, at INTEGER NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (request_id, revision, position)
) WITHOUT ROWID;
CREATE INDEX reach_event_workspace ON reach_event (workspace_id, at);
CREATE TABLE reach_consent (
  seq INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_consent_address ON reach_consent (workspace_id, channel, address);
CREATE TABLE reach_received (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, request_id TEXT, state TEXT NOT NULL, at INTEGER NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_received_request ON reach_received (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX reach_received_workspace ON reach_received (workspace_id, state, at);
`

// Events and answers land only beside the write that carries this write_id, so a lost race leaves no trace.
const APPEND_EVENTS = `INSERT INTO reach_event (request_id, revision, position, workspace_id, at, record)
  SELECT r.id, r.revision, e.key, r.workspace_id, json_extract(e.value, '$.at'), e.value
  FROM reach_request r, json_each(?) e WHERE r.id = ? AND r.write_id = ?`
const SAVE_RECEIVED = `INSERT INTO reach_received (id, workspace_id, request_id, state, at, record)
  SELECT json_extract(e.value, '$.id'), json_extract(e.value, '$.workspaceId'), json_extract(e.value, '$.requestId'),
    json_extract(e.value, '$.state'), json_extract(e.value, '$.at'), e.value FROM json_each(?) e`
// A filed item is never filed again, whichever request the second press names.
const UNFILED = `NOT EXISTS (SELECT 1 FROM reach_received s JOIN json_each(?) e ON s.id = json_extract(e.value, '$.id') WHERE s.state = 'filed')`

type Value = string | number | null
export type ReachStore = ReturnType<typeof createD1ReachStore>

/** The four tables in {@link REACH_D1_SCHEMA_SQL}. */
export function createD1ReachStore<Statement extends TaskD1Statement>(db: TaskD1Database<Statement>) {
  const bind = (sql: string, ...values: Value[]) => db.prepare(sql).bind(...values) as Statement
  const read = async <T>(table: string, where: Record<string, Value | undefined>, order: string, limit = 500): Promise<T[]> => {
    const given = Object.entries(where).filter((entry): entry is [string, Value] => entry[1] !== undefined)
    const sql = `SELECT record FROM ${table} WHERE ${given.map(([test]) => test.includes('?') ? test : `${test} = ?`).join(' AND ')} ORDER BY ${order} LIMIT ?`
    return (await bind(sql, ...given.map(([, value]) => value), limit).all<{ record: string }>()).results.map((row) => JSON.parse(row.record) as T)
  }
  return {
    /** Saves the request, its events and what came back together, or nothing when `expected` is no longer the revision (null: new). */
    async commit(next: ReachRequest, expected: number | null, events: ReachEvent[], received: ReachReceived[] = []): Promise<boolean> {
      const writeId = crypto.randomUUID(), items = JSON.stringify(received), record = JSON.stringify(next)
      const columns = [next.state, next.channel, addressOf(next), next.revision, next.nextAt, next.updatedAt, writeId, record]
      const write = expected === null
        ? bind(`INSERT INTO reach_request (state, channel, address, revision, next_at, updated_at, write_id, record, id, workspace_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`, ...columns, next.id, next.workspaceId, next.createdAt)
        : bind(`UPDATE reach_request SET state = ?, channel = ?, address = ?, revision = ?, next_at = ?, updated_at = ?, write_id = ?, record = ?
            WHERE id = ? AND revision = ? AND ${UNFILED}`, ...columns, next.id, expected, items)
      const [result] = await db.batch([write, bind(APPEND_EVENTS, JSON.stringify(events), next.id, writeId),
        bind(`${SAVE_RECEIVED} WHERE EXISTS (SELECT 1 FROM reach_request WHERE id = ? AND write_id = ?)
          ON CONFLICT (id) DO UPDATE SET request_id = excluded.request_id, state = excluded.state, record = excluded.record`, items, next.id, writeId)])
      return result!.meta.changes === 1
    },
    load: async (id: string) => (await read<ReachRequest>('reach_request', { id }, 'id', 1))[0] ?? null,
    /** Newest first. `record` may name only some of the keys: `{ client }` finds every year. */
    list: ({ workspaceId, record = {}, state, limit = 100 }: { workspaceId: string; record?: Record<string, string>; state?: ReachState; limit?: number }) =>
      read<ReachRequest>('reach_request', { workspace_id: workspaceId, state,
        "NOT EXISTS (SELECT 1 FROM json_each(?) k WHERE NOT EXISTS (SELECT 1 FROM json_each(reach_request.record, '$.record') r WHERE r.key = k.key AND r.value = k.value))": JSON.stringify(record) }, 'updated_at DESC, id', limit),
    /** Requests to this address that have not ended, oldest first. Drafts are among them. */
    open: (workspaceId: string, channel: ReachChannel, address: string) =>
      read<ReachRequest>('reach_request', { workspace_id: workspaceId, channel, address, 'next_at > ?': 0 }, 'created_at, id'),
    due: (now: number, limit: number) => read<ReachRequest>('reach_request', { 'next_at <= ?': now }, 'next_at', limit),
    events: ({ workspaceId, requestId, since }: { workspaceId: string; requestId?: string; since?: number }) =>
      read<ReachEvent>('reach_event', { request_id: requestId, workspace_id: workspaceId, 'at >= ?': since }, 'at, request_id, revision, position', 50_000),
    /** Oldest first. */
    consent: (workspaceId: string, channel: ReachChannel, address: string) =>
      read<ReachConsent>('reach_consent', { workspace_id: workspaceId, channel, address }, 'seq'),
    async addConsent(row: ReachConsent): Promise<void> {
      await db.batch([bind('INSERT INTO reach_consent (workspace_id, channel, address, record) VALUES (?, ?, ?, ?)', row.workspaceId, row.channel, row.address, JSON.stringify(row))])
    },
    received: ({ workspaceId, requestId, id, state }: { workspaceId: string; requestId?: string; id?: string; state?: ReachReceived['state'] }) =>
      read<ReachReceived>('reach_received', { id, request_id: requestId, workspace_id: workspaceId, state }, 'at, id'),
    /** Keep what matches no request. False when it was already there. */
    async keep(rows: ReachReceived[]): Promise<boolean> {
      const [result] = await db.batch([bind(`${SAVE_RECEIVED} WHERE true ON CONFLICT (id) DO NOTHING`, JSON.stringify(rows))])
      return result!.meta.changes > 0
    },
  }
}
