/** What an app gives `createAgentAccess`: its tables, database and key store, over a real SQLite. */
import type { DatabaseSync } from 'node:sqlite'
import type { AgentAccessDatabase, AgentAccessKey, AgentAccessKeyStore, AgentAccessStatement } from '../../src/agent-access/server'

export const AGENT_ACCESS_HOST_TABLES = `CREATE TABLE users (id TEXT PRIMARY KEY);
  INSERT INTO users VALUES ('owner'), ('other');
  CREATE TABLE agent_api_key (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
    key_prefix TEXT NOT NULL, scopes TEXT NOT NULL, rate_limit INTEGER, daily_limit INTEGER, last_used_at INTEGER,
    expires_at INTEGER, created_at INTEGER NOT NULL)`

/** The narrow D1 shape over a real SQLite, so the module's SQL runs against the engine D1 is built on. */
export function d1(db: DatabaseSync): AgentAccessDatabase {
  const statement = (sql: string, values: unknown[] = []): AgentAccessStatement & { exec(): { changes: number; results?: unknown[] } } => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async <T,>() => (db.prepare(sql).get(...values as never[]) ?? null) as T | null,
    all: async <T,>() => ({ results: db.prepare(sql).all(...values as never[]) as T[] }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values as never[]).changes) } }),
    exec: () => /^\s*SELECT/i.test(sql)
      ? { changes: 0, results: db.prepare(sql).all(...values as never[]) }
      : { changes: Number(db.prepare(sql).run(...values as never[]).changes) },
  })
  return {
    prepare: sql => statement(sql),
    async batch(statements) {
      db.exec('BEGIN')
      try {
        const out = statements.map(s => {
          const { changes, results } = (s as ReturnType<typeof statement>).exec()
          return { meta: { changes }, ...(results && { results }) }
        })
        db.exec('COMMIT')
        return out
      } catch (error) { db.exec('ROLLBACK'); throw error }
    },
  }
}

/** The agent gateway's key table and the store calls this module makes, over the same database. */
export function keyStore(db: DatabaseSync): AgentAccessKeyStore {
  type Row = { id: string; user_id: string; name: string; scopes: string; last_used_at: number | null; expires_at: number | null; created_at: number }
  const toKey = (row: Row): AgentAccessKey => ({
    id: row.id, userId: row.user_id, name: row.name, scopes: JSON.parse(row.scopes),
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at * 1000) : null,
    expiresAt: row.expires_at ? new Date(row.expires_at * 1000) : null, createdAt: new Date(row.created_at * 1000),
  })
  return {
    async create(userId, data) {
      const id = crypto.randomUUID().replaceAll('-', '')
      db.prepare(`INSERT INTO agent_api_key(id, user_id, name, key_hash, key_prefix, scopes, rate_limit, daily_limit, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, userId, data.name, data.keyHash, data.keyPrefix, JSON.stringify(data.scopes),
        data.rateLimit, data.dailyLimit, data.expiresAt ? Math.floor(data.expiresAt.getTime() / 1000) : null, Math.floor(Date.now() / 1000))
      return { id }
    },
    async list(userId) { return (db.prepare('SELECT * FROM agent_api_key WHERE user_id=?').all(userId) as Row[]).map(toKey) },
    async findByHash(hash) { const row = db.prepare('SELECT * FROM agent_api_key WHERE key_hash=?').get(hash) as Row | undefined; return row ? toKey(row) : null },
    async update(userId, keyId, changes) {
      if (changes.name) db.prepare('UPDATE agent_api_key SET name=? WHERE id=? AND user_id=?').run(changes.name, keyId, userId)
      if (changes.scopes) db.prepare('UPDATE agent_api_key SET scopes=? WHERE id=? AND user_id=?').run(JSON.stringify(changes.scopes), keyId, userId)
      return null
    },
    async delete(userId, keyId) { return db.prepare('DELETE FROM agent_api_key WHERE id=? AND user_id=?').run(keyId, userId).changes > 0 },
  }
}

export async function sha256(raw: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export async function mintKey() {
  const raw = 'ak_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
  return { raw, hash: await sha256(raw), prefix: raw.slice(0, 11) }
}
