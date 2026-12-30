import type { TaskEvent, TaskRecord, TaskStore } from './types'

/** Structural subset of Cloudflare D1; `batch` must be one transaction, as D1's is. */
export interface TaskD1Statement {
  bind(...values: (string | number | null)[]): TaskD1Statement
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
}

export interface TaskD1Database<Statement extends TaskD1Statement = TaskD1Statement> {
  prepare(sql: string): Statement
  batch(statements: Statement[]): Promise<{ meta: { changes: number } }[]>
}

/** Apply once through the app's migration runner. */
export const TASKS_D1_SCHEMA_SQL = `
CREATE TABLE agent_task (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  owner_id TEXT,
  parent_id TEXT,
  revision INTEGER NOT NULL,
  next_wake_at INTEGER,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  write_id TEXT NOT NULL,
  record TEXT NOT NULL
);
CREATE INDEX agent_task_due ON agent_task (next_wake_at) WHERE next_wake_at IS NOT NULL;
CREATE INDEX agent_task_workspace ON agent_task (workspace_id, updated_at);
CREATE INDEX agent_task_parent ON agent_task (parent_id) WHERE parent_id IS NOT NULL;
CREATE TABLE agent_task_event (
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  position INTEGER NOT NULL,
  workspace_id TEXT NOT NULL,
  idempotency_key TEXT,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  PRIMARY KEY (task_id, revision, position)
) WITHOUT ROWID;
CREATE UNIQUE INDEX agent_task_event_key ON agent_task_event (task_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
`

// The lines land only beside the write that carries this write_id, so a lost race leaves no trace.
const APPEND_EVENTS = `INSERT INTO agent_task_event (task_id, revision, position, workspace_id, idempotency_key, at, event)
  SELECT t.id, t.revision, json_extract(e.value, '$.index'), t.workspace_id, json_extract(e.value, '$.idempotencyKey'), json_extract(e.value, '$.at'), e.value
  FROM agent_task t, json_each(?) e WHERE t.id = ? AND t.write_id = ?`

/** {@link TaskStore} over D1, using the tables in {@link TASKS_D1_SCHEMA_SQL}. */
export function createD1TaskStore<Statement extends TaskD1Statement>(db: TaskD1Database<Statement>): TaskStore {
  const bind = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(...values) as Statement
  const records = async (sql: string, ...values: (string | number | null)[]) =>
    (await bind(sql, ...values).all<{ record: string }>()).results.map((row) => JSON.parse(row.record) as TaskRecord)
  const write = async (statement: (writeId: string) => Statement, task: TaskRecord, events: TaskEvent[]) => {
    const writeId = crypto.randomUUID()
    const [result] = await db.batch([statement(writeId), bind(APPEND_EVENTS, JSON.stringify(events), task.id, writeId)])
    return result!.meta.changes === 1
  }
  return {
    insert: (task, events) => write((writeId) => bind(`INSERT INTO agent_task
      (id, workspace_id, kind, state, owner_id, parent_id, revision, next_wake_at, updated_at, completed_at, write_id, record)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      task.id, task.workspaceId, task.kind, task.state, task.ownerId, task.parentId, task.revision, task.nextWakeAt,
      task.updatedAt, task.completedAt, writeId, JSON.stringify(task)), task, events),
    commit: (task, expectedRevision, events) => write((writeId) => bind(`UPDATE agent_task SET
      state = ?, owner_id = ?, revision = ?, next_wake_at = ?, updated_at = ?, completed_at = ?, write_id = ?, record = ?
      WHERE id = ? AND revision = ?`,
      task.state, task.ownerId, task.revision, task.nextWakeAt, task.updatedAt, task.completedAt, writeId,
      JSON.stringify(task), task.id, expectedRevision), task, events),
    async load(id) {
      return (await records('SELECT record FROM agent_task WHERE id = ?', id))[0] ?? null
    },
    async eventByKey(id, key) {
      const row = await bind('SELECT event FROM agent_task_event WHERE task_id = ? AND idempotency_key = ?', id, key).first<{ event: string }>()
      return row ? JSON.parse(row.event) as TaskEvent : null
    },
    async history(id) {
      const { results } = await bind('SELECT event FROM agent_task_event WHERE task_id = ? ORDER BY revision, position', id).all<{ event: string }>()
      return results.map((row) => JSON.parse(row.event) as TaskEvent)
    },
    list(filter) {
      const where = ['workspace_id = ?']
      const values: (string | number)[] = [filter.workspaceId]
      for (const [column, value] of [['kind', filter.kind], ['state', filter.state], ['owner_id', filter.ownerId], ['parent_id', filter.parentId]] as const) {
        if (value === undefined) continue
        where.push(`${column} = ?`)
        values.push(value)
      }
      if (filter.open !== undefined) where.push(`completed_at IS ${filter.open ? '' : 'NOT '}NULL`)
      if (filter.before) {
        where.push('(updated_at < ? OR (updated_at = ? AND id > ?))')
        values.push(filter.before.updatedAt, filter.before.updatedAt, filter.before.id)
      }
      return records(`SELECT record FROM agent_task WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id LIMIT ?`, ...values, filter.limit ?? 100)
    },
    due({ now, limit, kinds, workspaceId, taskId }) {
      const where = ['next_wake_at <= ?', 'kind IN (SELECT value FROM json_each(?))']
      const values: (string | number)[] = [now, JSON.stringify(kinds)]
      for (const [column, value] of [['workspace_id', workspaceId], ['id', taskId]] as const) {
        if (value === undefined) continue
        where.push(`${column} = ?`)
        values.push(value)
      }
      return records(`SELECT record FROM agent_task WHERE ${where.join(' AND ')} ORDER BY next_wake_at LIMIT ?`, ...values, limit)
    },
  }
}
