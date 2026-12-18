import type { SqlAdapter } from '@tangle-network/agent-gateway'
import type { WorkProductAuditEvent, WorkProductRecord } from '@tangle-network/agent-app/work-product'

interface Row { sequence: number; record: string; reviewer_id: string }
const latest = 'NOT EXISTS (SELECT 1 FROM review_snapshot newer WHERE newer.thread_id = s.thread_id AND newer.sequence > s.sequence)'
function decode(row: Row) {
  return { sequence: row.sequence, record: JSON.parse(row.record) as WorkProductRecord, reviewer: row.reviewer_id }
}

// Both reads and writes are scoped by the session subject. The only reviewable
// object is a copy approved by its author. No reviewer query reads messages.
export function reviewLedger(sql: SqlAdapter, userId: string) {
  return {
    async own(threadId: string) {
      const [row] = await sql.query<Row>(`SELECT s.* FROM review_snapshot s JOIN thread t ON t.id = s.thread_id
        WHERE s.thread_id = ? AND t.workspace_id = ? ORDER BY s.sequence DESC LIMIT 1`, [threadId, userId])
      return row ? decode(row) : null
    },
    // Receipts are durable even after a decision removes an item from the inbox.
    // The version is explicit so a retry cannot silently confirm a later copy.
    async version(id: string, version: number, reviewer: string) {
      const [row] = await sql.query<Row>(`SELECT s.* FROM review_snapshot s JOIN thread t ON t.id = s.thread_id
        WHERE s.review_id = ? AND s.reviewer_id = ? AND (t.workspace_id = ? OR s.reviewer_id = ?)
          AND json_extract(s.record, '$.version') = ? ORDER BY s.sequence DESC LIMIT 1`,
        [id, reviewer, userId, userId, version])
      return row ? decode(row).record : null
    },
    async inbox(id?: string) {
      const rows = await sql.query<Row>(`SELECT s.* FROM review_snapshot s
        WHERE reviewer_id = ? AND ${id ? 's.review_id = ?' : "json_extract(record, '$.status') = 'ready'"}
        AND ${latest} ORDER BY s.rowid LIMIT 30`, id ? [userId, id] : [userId])
      return rows.map(decode)
    },
    async append(previous: number, record: WorkProductRecord, events: WorkProductAuditEvent[],
      reviewer: string, source?: { id: string; text: string }) {
      const thread = record.threadId
      if (!thread) throw new Error('Reviews require a thread')
      // Recheck the reviewed reply at commit. The unique next sequence prevents
      // a stale decision, resubmission or second click from overwriting it.
      const condition = source
        ? `EXISTS (SELECT 1 FROM thread WHERE id = ? AND workspace_id = ?)
           AND ? = (SELECT id FROM message WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1)
           AND EXISTS (SELECT 1 FROM message WHERE id = ? AND thread_id = ? AND role = 'assistant' AND content = ?)
           AND NOT EXISTS (SELECT 1 FROM turn_status WHERE scopeId = ? AND status = 'running')`
        : 'EXISTS (SELECT 1 FROM review_snapshot WHERE thread_id = ? AND sequence = ? AND reviewer_id = ? AND review_id = ?)'
      const result = await sql.exec(`INSERT INTO review_snapshot (thread_id, sequence, review_id, reviewer_id, record, events)
        SELECT ?, ?, ?, ?, ?, ? WHERE ${condition}
        AND COALESCE((SELECT MAX(sequence) FROM review_snapshot WHERE thread_id = ?), 0) = ?
        ON CONFLICT DO NOTHING`, [
        thread, previous + 1, record.id, reviewer, JSON.stringify(record), JSON.stringify(events),
        ...(source ? [thread, userId, source.id, thread, source.id, thread, source.text, thread]
          : [thread, previous, userId, record.id]), thread, previous,
      ])
      return result.rowsAffected === 1
    },
  }
}
