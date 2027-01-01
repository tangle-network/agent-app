import type { TaskD1Database, TaskD1Statement } from '../tasks'
import { addressKey, addressOf, channelsOf, hasEnded, isWords, onlyKey } from './rules'
import type { ReachVault } from './seal'
import { dueAt } from './state'
import type { ReachAddress, ReachChannel, ReachConsent, ReachEvent, ReachReceived, ReachRequest, ReachState, ReachWhy } from './types'

/** Apply once through the app's migration runner. */
export const REACH_D1_SCHEMA_SQL = `
CREATE TABLE reach_request (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL,
  next_at INTEGER, only_key TEXT, created_at INTEGER NOT NULL, write_id TEXT NOT NULL, record TEXT NOT NULL
);
CREATE INDEX reach_request_due ON reach_request (next_at) WHERE next_at IS NOT NULL;
CREATE UNIQUE INDEX reach_request_only ON reach_request (only_key) WHERE only_key IS NOT NULL;
CREATE INDEX reach_request_workspace ON reach_request (workspace_id, created_at, id);
CREATE INDEX reach_request_state ON reach_request (workspace_id, state, created_at, id);
CREATE TABLE reach_address (
  workspace_id TEXT NOT NULL, channel TEXT NOT NULL, address TEXT NOT NULL, about TEXT NOT NULL,
  PRIMARY KEY (workspace_id, channel, address, about)
) WITHOUT ROWID;
CREATE INDEX reach_address_about ON reach_address (about);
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
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, request_id TEXT, state TEXT NOT NULL, pause INTEGER NOT NULL, at INTEGER NOT NULL, record TEXT NOT NULL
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
  stop?: ReachAddress
  /** The channels whose line already took the stop. */
  told?: ReachChannel[]
  tries: number
}
/** What a write rests on, beside the request being as it was read. When any of it is no longer true, nothing is saved. */
export interface ReachRests {
  /** Received items that are still held, and one that nobody has filed. */
  held?: string[]
  unfiled?: string
  /** For a send: the last thing its address said, and that nothing held stops it. */
  send?: { heard: number; pause: number }
}
export interface ReachWrite extends ReachRests { next: ReachRequest; expected: number | null; events: ReachEvent[]; received?: ReachReceived[]; notices?: ReachPending[] }
/** A position in a list, newest first: pass the last item of one page to get the next. */
export type ReachBefore = { at: number; id: string }

type Value = string | number | null
/** What held replies from an address, or about a request, stop meanwhile: 1 its reminders, 2 everything. */
const PAUSING = `state = 'held' AND id IN (SELECT about FROM reach_address WHERE workspace_id = ? AND channel = 'request' AND address = ? UNION ALL SELECT about FROM reach_address WHERE workspace_id = ? AND channel = ? AND address = ?)`, PAUSE = `COALESCE((SELECT MAX(pause) FROM reach_received WHERE ${PAUSING}), 0)`

/**
 * The seven tables in {@link REACH_D1_SCHEMA_SQL}. Every `record` goes through the vault but an event's, which holds ids and
 * fixed words. The other columns stay readable, because the database searches them. `reach_address` holds what finds a
 * request again: each address it wrote to, each provider's message id as `#id`, and each file's key. A held reply is there
 * under the addresses and the requests it pauses, and under each request it could answer.
 */
export function createD1ReachStore<Statement extends TaskD1Statement>(db: TaskD1Database<Statement>, vault: ReachVault) {
  const bind = (sql: string, ...values: Value[]) => db.prepare(sql).bind(...values) as Statement
  const run = async (...statements: Statement[]) => (await db.batch(statements)).map((result) => result.meta.changes)
  /** Each test is a column, or SQL with its own `?`s. Undefined leaves it out. */
  const read = async <T>(table: string, where: [test: string, ...values: (Value | undefined)[]][], order: string, limit: number): Promise<T[]> => {
    const given = where.filter(([, ...values]) => !values.includes(undefined))
    const sql = `SELECT record FROM ${table} WHERE ${given.map(([test]) => /[?]| /.test(test) ? test : `${test} = ?`).join(' AND ')} ORDER BY ${order} LIMIT ?`
    return Promise.all((await bind(sql, ...given.flatMap(([, ...values]) => values as Value[]), limit).all<{ record: string }>()).results.map((row) => vault.read<T>(row.record)))
  }
  const find = (rows: { workspaceId: string; channel: string; address: string; about: string }[], guard = 'true', ...values: Value[]) => bind(`INSERT OR IGNORE INTO reach_address (workspace_id, channel, address, about)
    SELECT e.value ->> 0, e.value ->> 1, e.value ->> 2, e.value ->> 3 FROM json_each(?) e WHERE ${guard}`, JSON.stringify(rows.map((row) => [row.workspaceId, row.channel, row.address, row.about])), ...values)
  /** What a held reply stops: its request, or each it could answer, and every channel of its addresses. Once it was read for another message, only the requests that still wait for it. */
  const findsHeld = (row: ReachReceived) => {
    const about = row.requestId ? [row.requestId] : row.could ?? [], at = (channel: string, addresses: string[]) => addresses.map((address) => ({ workspaceId: row.workspaceId, channel, address, about: row.id }))
    return [...at('could', row.could ?? []), ...row.pauses ? at('request', about.filter((id) => !row.readFor?.includes(id))) : [],
      ...row.readFor ? [] : (row.pauses ?? []).flatMap((one) => { const { address } = key(one); return channelsOf(address).flatMap((channel) => at(channel, [address])) })]
  }
  const key = ({ channel, address }: ReachAddress) => ({ channel, address: addressKey(channel, address) ?? '' })
  const saveReceived = async (rows: ReachReceived[], guard: string, ...values: Value[]) => [bind(`INSERT INTO reach_received (id, workspace_id, request_id, state, pause, at, record)
    SELECT e.value ->> 0, e.value ->> 1, e.value ->> 2, e.value ->> 3, e.value ->> 4, e.value ->> 5, e.value ->> 6 FROM json_each(?) e WHERE ${guard}
    ON CONFLICT (id) DO UPDATE SET request_id = excluded.request_id, state = excluded.state, record = excluded.record`,
  JSON.stringify(await Promise.all(rows.map(async (row) => [row.id, row.workspaceId, row.requestId, row.state, row.pauses ? isWords(row) ? 2 : 1 : 0, row.at, await vault.write(row)]))), ...values),
  bind(`DELETE FROM reach_address WHERE about IN (SELECT value FROM json_each(?)) AND channel <> 'file' AND ${guard}`, JSON.stringify(rows.map((row) => row.id)), ...values), find(rows.flatMap(findsHeld), guard, ...values)]
  const saveNotices = async (notices: ReachPending[], at: number, guard = 'true', ...values: Value[]) => bind(`INSERT INTO reach_notice (id, workspace_id, request_id, next_at, record)
    SELECT e.value ->> 0, e.value ->> 1, e.value ->> 2, ?, e.value ->> 3 FROM json_each(?) e WHERE ${guard}`,
  // A stop outlives its request, so it does not go when that is erased.
  at, JSON.stringify(await Promise.all(notices.map(async (notice) => [notice.id, notice.workspaceId, notice.why === 'stopped' ? null : notice.requestId, await vault.write(notice)]))), ...values)

  return {
    /** Saves a request with its events, what came back and its notices, or nothing. Only one open request holds a person's place for a record. */
    async commit({ next, expected, events, received = [], notices = [], held, unfiled, send }: ReachWrite): Promise<boolean> {
      const writeId = crypto.randomUUID(), { id, workspaceId, state } = next, here = key({ channel: next.channel, address: addressOf(next) })
      const place = !hasEnded(next) || next.change && next.change.state !== 'failed' ? onlyKey(next) : null, mine = 'EXISTS (SELECT 1 FROM reach_request WHERE id = ? AND write_id = ?)', own: [string, string] = [id, writeId]
      const tests: [string, ...Value[]][] = [
        ...place ? [['NOT EXISTS (SELECT 1 FROM reach_request o WHERE o.only_key = ? AND o.id <> ?)', place, id] as [string, ...Value[]]] : [],
        ...held ? [[`(SELECT COUNT(*) FROM reach_received WHERE state = 'held' AND id IN (SELECT value FROM json_each(?))) = ?`, JSON.stringify(held), held.length] as [string, ...Value[]]] : [],
        ...unfiled ? [[`EXISTS (SELECT 1 FROM reach_received WHERE id = ? AND state <> 'filed')`, unfiled] as [string, ...Value[]]] : [],
        ...send ? [['COALESCE((SELECT MAX(seq) FROM reach_consent WHERE workspace_id = ? AND channel = ? AND address = ?), 0) = ?', workspaceId, here.channel, here.address, send.heard] as [string, ...Value[]],
          [`${PAUSE} < ?`, workspaceId, id, workspaceId, here.channel, here.address, send.pause] as [string, ...Value[]]] : [],
      ]
      const where = tests.map(([test]) => ` AND ${test}`).join(''), given = tests.flatMap(([, ...values]) => values), columns = [state, next.revision, dueAt(next), place, writeId, await vault.write(next), id]
      const write = expected === null
        ? bind(`INSERT INTO reach_request (state, revision, next_at, only_key, write_id, record, id, workspace_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE true${where} ON CONFLICT (id) DO NOTHING`, ...columns, workspaceId, next.createdAt, ...given)
        : bind(`UPDATE reach_request SET state = ?, revision = ?, next_at = ?, only_key = ?, write_id = ?, record = ? WHERE id = ? AND revision = ?${where}`, ...columns, expected, ...given)
      const known = [...here.channel === 'link' ? [] : [here], ...next.messages.flatMap((message) => [key(message), ...message.providerId ? [{ channel: message.channel, address: `#${message.providerId}` }] : []])]
      const [changed] = await run(write, bind(`INSERT INTO reach_event (request_id, revision, position, workspace_id, at, record)
          SELECT r.id, r.revision, e.key, r.workspace_id, e.value ->> '$.at', e.value FROM reach_request r, json_each(?) e WHERE r.id = ? AND r.write_id = ?`, JSON.stringify(events), ...own),
      find(known.map((one) => ({ workspaceId, ...one, about: id })), mine, ...own),
      // Only a draft can change its record.
      ...state === 'draft' ? [bind(`DELETE FROM reach_record WHERE request_id = ? AND ${mine}`, id, ...own),
        bind(`INSERT INTO reach_record (workspace_id, name, value, request_id) SELECT ?, e.key, e.value, ? FROM json_each(?) e WHERE ${mine}`, workspaceId, id, JSON.stringify(next.record), ...own)] : [],
      ...received.length ? await saveReceived(received, mine, ...own) : [], ...notices.length ? [await saveNotices(notices, next.updatedAt, mine, ...own)] : [])
      return changed === 1
    },
    load: async (id: string) => (await read<ReachRequest>('reach_request', [['id', id]], 'id', 1))[0] ?? null,
    /** The open request that holds a place. */
    holder: async (place: string) => (await read<ReachRequest>('reach_request', [['only_key', place]], 'id', 1))[0] ?? null,
    /** Newest first. `record` may name only some of the keys: `{ client }` finds every year. */
    list: ({ workspaceId, record = {}, state, limit = 100, before }: { workspaceId: string; record?: Record<string, string>; state?: ReachState; limit?: number; before?: { createdAt: number; id: string } }) =>
      read<ReachRequest>('reach_request', [[Object.keys(record).length ? '+workspace_id = ?' : 'workspace_id', workspaceId], ['state', state], ['(created_at, id) < (?, ?)', before?.createdAt, before?.id],
        ...Object.entries(record).map(([name, value]): [string, ...Value[]] => ['id IN (SELECT request_id FROM reach_record WHERE workspace_id = ? AND name = ? AND value = ?)', workspaceId, name, value])], 'created_at DESC, id DESC', limit),
    /** Requests that wrote to this address, or whose message has this `#id`, newest first. */
    at: (workspaceId: string, channel: ReachChannel, address: string, open: boolean) =>
      read<ReachRequest>('reach_request', [['id IN (SELECT about FROM reach_address WHERE workspace_id = ? AND channel = ? AND address = ?)', workspaceId, channel, address], [open ? 'next_at > ?' : 'created_at > ?', 0]], 'created_at DESC, id DESC', open ? 10_000 : 20),
    due: (now: number, limit: number) => read<ReachRequest>('reach_request', [['next_at <= ?', now]], 'next_at', limit),
    /** One request's steps, oldest first. */
    trace: ({ workspaceId, id }: { workspaceId: string; id: string }) => read<ReachEvent>('reach_event', [['request_id', id], ['+workspace_id = ?', workspaceId]], 'revision, position', 10_000),
    /** A company's newest steps. */
    events: ({ workspaceId, since }: { workspaceId: string; since?: number }, limit: number) => read<ReachEvent>('reach_event', [['workspace_id', workspaceId], ['at >= ?', since]], 'at DESC', limit),
    /** The newest things an address said, and what is paused there. The last yes or stop is always among them, because a repeat of a yes is not saved. */
    async consent(workspaceId: string, channel: ReachChannel, address: string, requestId = ''): Promise<{ rows: ReachConsent[]; heard: number; pause: number }> {
      const { results } = await bind(`SELECT seq, record, 0 AS pause FROM (SELECT * FROM reach_consent WHERE workspace_id = ? AND channel = ? AND address = ? ORDER BY seq DESC LIMIT 20) UNION ALL SELECT 0, '', ${PAUSE} ORDER BY seq DESC`,
        workspaceId, channel, address, workspaceId, requestId, workspaceId, channel, address).all<{ seq: number; record: string; pause: number }>()
      return { rows: await Promise.all(results.slice(0, -1).map((row) => vault.read<ReachConsent>(row.record))), heard: results[0]!.seq, pause: results.at(-1)!.pause }
    },
    /**
     * Adds what an address said, in order, with its notice. `heard` is the last thing read on each channel it was decided on: when
     * anything was said since, nothing is saved and this is false. Without it, it is saved whatever was said.
     */
    async addConsent(rows: ReachConsent[], address: string, { heard = [], notice }: { heard?: { channel: ReachChannel; seq: number }[]; notice?: ReachPending } = {}): Promise<boolean> {
      const { workspaceId, at } = rows[0]!, unchanged = `NOT EXISTS (SELECT 1 FROM json_each(?) h WHERE COALESCE((SELECT MAX(seq) FROM reach_consent WHERE workspace_id = ? AND channel = h.value ->> 0 AND address = ?), 0) <> h.value ->> 1)`
      const given: Value[] = [JSON.stringify(heard.map(({ channel, seq }) => [channel, seq])), workspaceId, address]
      const add = bind(`INSERT INTO reach_consent (workspace_id, channel, address, record) SELECT ?, e.value ->> 0, ?, e.value ->> 1 FROM json_each(?) e WHERE ${unchanged} ORDER BY e.key`,
        workspaceId, address, JSON.stringify(await Promise.all(rows.map(async (row) => [row.channel, await vault.write(row)]))), ...given)
      // The notice goes first, because the rows themselves change what was last said.
      return (await run(...notice ? [await saveNotices([notice], at, unchanged, ...given)] : [], add)).at(-1)! > 0
    },
    /** What came back for one request, oldest first. */
    receivedFor: (request: { workspaceId: string; id: string }, state?: ReachReceived['state']) =>
      read<ReachReceived>('reach_received', [['request_id', request.id], ['+workspace_id = ?', request.workspaceId], ['+state = ?', state]], 'at, id', 10_000),
    /** What could answer it, or another. */
    couldAnswer: (workspaceId: string, id: string) => read<ReachReceived>('reach_received', [['id IN (SELECT about FROM reach_address WHERE workspace_id = ? AND channel = ? AND address = ?)', workspaceId, 'could', id], ['request_id IS NULL AND 0 = ?', 0]], 'at, id', 1_000),
    /** Which of these requests exist. */
    async known(ids: string[]): Promise<string[]> {
      const found: string[] = []
      for (let from = 0; from < Math.min(ids.length, 50_000); from += 5_000) found.push(...(await bind('SELECT e.value AS id FROM json_each(?) e WHERE EXISTS (SELECT 1 FROM reach_request WHERE id = e.value)', JSON.stringify(ids.slice(from, from + 5_000))).all<{ id: string }>()).results.map((row) => row.id))
      return found
    },
    item: async (workspaceId: string, id: string) => (await read<ReachReceived>('reach_received', [['id', id], ['+workspace_id = ?', workspaceId]], 'id', 1))[0] ?? null,
    /** Newest first. */
    held: (workspaceId: string, { limit = 100, before }: { limit?: number; before?: ReachBefore } = {}) =>
      read<ReachReceived>('reach_received', [['workspace_id', workspaceId], ['state', 'held'], ['(at, id) < (?, ?)', before?.at, before?.id]], 'at DESC, id DESC', limit),
    /** The words that stop everything to an address, whichever request they are about, oldest first. */
    unread: (workspaceId: string, id: string, channel: ReachChannel, address: string) => read<ReachReceived>('reach_received', [[`pause = 2 AND ${PAUSING}`, workspaceId, id, workspaceId, channel, address]], 'at, id', 1_000),
    /** Keep what matches no request. False when it was already there. */
    async keep(rows: ReachReceived[], notices: ReachPending[], now: number): Promise<boolean> {
      const fresh = 'NOT EXISTS (SELECT 1 FROM reach_received WHERE id = ?)', first = rows[0]!.id, [kept, , found] = await saveReceived(rows, fresh, first)
      return (await run(await saveNotices(notices, now, fresh, first), found!, kept!))[2]! > 0
    },
    /** Settles a held item that belongs to no request. */
    settle: async (row: ReachReceived) => (await run(bind(`UPDATE reach_received SET state = ?, record = ? WHERE id = ? AND request_id IS NULL AND state = 'held'`, row.state, await vault.write(row), row.id)))[0] === 1,
    /** Written down before a file is kept, so erasing finds it even when nothing else was saved. */
    async note(workspaceId: string, file: string, about: string): Promise<void> { await run(find([{ workspaceId, channel: 'file', address: file, about }])) },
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
    /** Removes a request and everything kept for it, or one received item, and says which files were noted for it. What an address said stays, so a stop still counts. */
    async erase(id: string): Promise<string[]> {
      const { results } = await bind(`SELECT address FROM reach_address WHERE about = ? AND channel = 'file'`, id).all<{ address: string }>()
      await run(bind('DELETE FROM reach_address WHERE about = ? OR about IN (SELECT id FROM reach_received WHERE request_id = ?)', id, id),
        ...['reach_request WHERE id', 'reach_record WHERE request_id', 'reach_event WHERE request_id', 'reach_received WHERE request_id', 'reach_received WHERE id', 'reach_notice WHERE request_id'].map((rows) => bind(`DELETE FROM ${rows} = ?`, id)))
      return results.map((row) => row.address)
    },
  }
}
