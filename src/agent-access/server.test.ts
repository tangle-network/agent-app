import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeAgentCode } from './code'
import { roleOf, type AgentAccessRole } from './roles'
import { createAgentAccess, ipBucket, type AgentAccessDatabase, type AgentAccessKey, type AgentAccessKeyStore, type AgentAccessStatement } from './server'

const roles: AgentAccessRole[] = [
  { id: 'reader', label: 'Can read', line: '', card: '', scopes: ['operator:read', 'universe:read'] },
  { id: 'contributor', label: 'Can send drafts', line: '', card: '', scopes: ['operator:read', 'universe:read', 'research:submit'] },
  { id: 'operator', label: 'Can chat', line: '', card: '', scopes: ['operator:read', 'universe:read', 'research:submit', 'operator:run'] },
]
const ORIGIN = 'https://app.example'

/** The narrow D1 shape over a real SQLite, so the module's SQL runs against the engine D1 is built on. */
function d1(db: DatabaseSync): AgentAccessDatabase {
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
function keyStore(db: DatabaseSync): AgentAccessKeyStore {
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

async function sha256(raw: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

let db: DatabaseSync
let access: ReturnType<typeof createAgentAccess>
let session: { userId: string } | null
const revoked: string[] = []
const roleChanges: string[][] = []

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('owner'), ('other');
    CREATE TABLE agent_api_key (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL, scopes TEXT NOT NULL, rate_limit INTEGER, daily_limit INTEGER, last_used_at INTEGER,
      expires_at INTEGER, created_at INTEGER NOT NULL)`)
  session = { userId: 'owner' }
  revoked.length = 0
  roleChanges.length = 0
  access = createAgentAccess({
    db: d1(db), keys: keyStore(db), roles, origin: ORIGIN,
    mintKey: async () => {
      const raw = 'ak_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      return { raw, hash: await sha256(raw), prefix: raw.slice(0, 11) }
    },
    hashKey: sha256,
    claimRequest: async () => ({ allowed: true }),
    getSession: async () => session,
    account: async () => ({ handle: '@owner' }),
    onRevoked: async (_owner, keyId) => { revoked.push(keyId); return { deletedDrafts: 2 } },
    onRoleChanged: async (_owner, _keyId, before, after) => { roleChanges.push([...before].concat('→', after)) },
    apiUrl: `${ORIGIN}/api/operator/v1`, manageUrl: `${ORIGIN}/?view=settings&section=agents`,
    log: () => {},
  })
  for (const statement of access.schemaStatements) db.exec(statement)
})
afterEach(() => { db.close(); vi.useRealTimers() })

const ip = (address = '203.0.113.7') => ({ 'cf-connecting-ip': address })
async function call(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const method = init.method ?? 'POST'
  const headers: Record<string, string> = { 'content-type': 'application/json', ...ip(), ...(method !== 'GET' && { origin: ORIGIN }), ...init.headers }
  const response = await access.handle(new Request(ORIGIN + path, { method, headers, ...(init.body !== undefined && { body: JSON.stringify(init.body) }) }))
  if (!response) throw new Error(`unrouted ${path}`)
  const text = await response.text()
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null }
}
async function start(role = 'contributor', address?: string) {
  const res = await call('/api/connect/start', { body: { name: 'Claude Code', role }, headers: address ? ip(address) : {} })
  expect(res.status).toBe(200)
  return res.body as { api_key: string; user_code: string; verification_uri_complete: string; interval: number }
}
const poll = (key: string) => call('/api/connect/poll', { headers: { authorization: `Bearer ${key}` } })

describe('pairing', () => {
  it('pairs: start, owner looks up and approves, poll connects within the approved role', async () => {
    const started = await start('operator')
    expect(started.user_code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
    expect((await poll(started.api_key)).body).toEqual({ error: 'authorization_pending', interval: 5 })
    const link = new URL(started.verification_uri_complete)
    expect(link.origin + link.pathname + link.search).toBe(`${ORIGIN}/connect`)
    const found = await call('/api/connect/lookup', { body: { code: link.hash.slice(1).toLowerCase().replace('-', ' ') } })
    expect(found.status).toBe(200)
    // Reading the code from the link approves nothing.
    expect((await poll(started.api_key)).body.error).toBe('slow_down')
    expect(found.body).toMatchObject({ name: 'Claude Code', role: 'operator', sameNetwork: true })
    expect(found.body.id).toMatch(/^[0-9a-f]{32}$/)
    const approved = await call('/api/connect/approve', { body: { id: found.body.id, role: 'contributor' } })
    expect(approved.status).toBe(201)
    expect(approved.body.connection).toMatchObject({ name: 'Claude Code', role: 'contributor', source: 'code', lastUsedAt: null })
    const connected = await poll(started.api_key)
    expect(connected.status).toBe(200)
    expect(connected.body).toMatchObject({ status: 'connected', role: 'contributor', account: { handle: '@owner' } })
    expect(connected.headers.get('cache-control')).toBe('no-store')
    // The code is spent: a second lookup no longer matches and a second approval is refused.
    expect((await call('/api/connect/lookup', { body: { code: started.user_code } })).status).toBe(404)
    expect((await call('/api/connect/approve', { body: { id: found.body.id, role: 'reader' } })).status).toBe(409)
  })

  it('approves and denies only by the opaque id, never by the code', async () => {
    const started = await start()
    expect((await call('/api/connect/approve', { body: { id: started.user_code, role: 'reader' } })).status).toBe(400)
    expect((await call('/api/connect/deny', { body: { id: normalizeAgentCode(started.user_code) } })).status).toBe(400)
    const found = await call('/api/connect/lookup', { body: { code: started.user_code } })
    expect((await call('/api/connect/deny', { body: { id: found.body.id } })).status).toBe(204)
    expect((await poll(started.api_key)).body).toEqual({ error: 'access_denied' })
  })

  it('refuses a guessed code and rate-limits lookups per user', async () => {
    for (let i = 0; i < 10; i += 1) {
      expect((await call('/api/connect/lookup', { body: { code: 'ABCD-EFGH' } })).status).toBe(404)
    }
    const limited = await call('/api/connect/lookup', { body: { code: 'ABCD-EFGH' } })
    expect(limited.status).toBe(429)
    expect(limited.body).toEqual({ error: 'too_many', retryAfter: 60 })
  })

  it('refuses an expired code at lookup and at poll', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = await start()
    vi.setSystemTime(Date.now() + 905_000)
    expect((await call('/api/connect/lookup', { body: { code: started.user_code } })).status).toBe(404)
    expect((await poll(started.api_key)).body).toEqual({ error: 'expired_token' })
  })

  it('slows a fast poller by 5 seconds a time', async () => {
    const started = await start()
    await poll(started.api_key)
    expect((await poll(started.api_key)).body).toEqual({ error: 'slow_down', interval: 10 })
  })

  it('rate-limits starts per network and refuses malformed requests', async () => {
    expect((await call('/api/connect/start', { body: { name: 'Clаude', role: 'reader' } })).status).toBe(400)
    expect((await call('/api/connect/start', { body: { name: 'Claude', role: 'admin' } })).status).toBe(400)
    expect((await call('/api/connect/start', { body: { name: 'Claude', role: 'reader', scope: 'x' } })).status).toBe(400)
    for (let i = 0; i < 10; i += 1) await start('reader', '198.51.100.9')
    const limited = await call('/api/connect/start', { body: { name: 'Claude', role: 'reader' }, headers: ip('198.51.100.9') })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
  })

  it('marks a request from another network', async () => {
    const started = await start('operator', '198.51.100.20')
    const found = await call('/api/connect/lookup', { body: { code: started.user_code } })
    expect(found.body.sameNetwork).toBe(false)
  })
})

describe('limits under concurrency', () => {
  it('lets only 10 of a burst of 40 lookups run, hit or miss', async () => {
    const started = await start()
    const burst = await Promise.all(Array.from({ length: 40 }, (_, i) =>
      call('/api/connect/lookup', { body: { code: i === 39 ? started.user_code : 'ABCD-EFGH' } })))
    expect(burst.filter(res => res.status !== 429)).toHaveLength(10)
  })

  it('limits lookups to 30 an hour per user and 30 a minute per network', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    for (let minute = 0; minute < 3; minute += 1) {
      for (let i = 0; i < 10; i += 1) expect((await call('/api/connect/lookup', { body: { code: 'ABCDEFGH' } })).status).toBe(404)
      vi.setSystemTime(Date.now() + 61_000)
    }
    expect((await call('/api/connect/lookup', { body: { code: 'ABCDEFGH' } })).body).toEqual({ error: 'too_many', retryAfter: 3600 })
    vi.setSystemTime(Date.now() + 3_601_000)
    const users = ['u1', 'u2', 'u3', 'u4']
    db.exec(users.map(id => `INSERT INTO users VALUES ('${id}');`).join(''))
    let refused = 0
    for (const userId of users) {
      session = { userId }
      for (let i = 0; i < 9; i += 1) if ((await call('/api/connect/lookup', { body: { code: 'ABCDEFGH' } })).status === 429) refused += 1
    }
    expect(refused).toBe(6)
  })

  it('caps concurrent starts per network and refuses a start with no client address', async () => {
    const burst = await Promise.all(Array.from({ length: 25 }, () =>
      call('/api/connect/start', { body: { name: 'Claude', role: 'reader' }, headers: ip('192.0.2.5') })))
    expect(burst.filter(res => res.status === 200)).toHaveLength(10)
    const bare = await access.handle(new Request(ORIGIN + '/api/connect/start', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Claude' }),
    }))
    expect(bare?.status).toBe(400)
  })

  it('keeps the connection cap when two approvals race', async () => {
    for (let i = 0; i < 24; i += 1) await call('/api/agent-access/keys', { body: { name: `k${i}`, role: 'reader' } })
    const ids: string[] = []
    for (const address of ['198.51.100.1', '198.51.100.2']) {
      const started = await start('reader', address)
      ids.push((await call('/api/connect/lookup', { body: { code: started.user_code } })).body.id)
    }
    const results = await Promise.all(ids.map(id => call('/api/connect/approve', { body: { id, role: 'reader' } })))
    expect(results.map(res => res.status).sort()).toEqual([201, 409])
    expect((await call('/api/agent-access', { method: 'GET' })).body.connections).toHaveLength(25)
  })

  it('leaves no live key without its audit row when the audit write fails', async () => {
    const started = await start()
    const found = await call('/api/connect/lookup', { body: { code: started.user_code } })
    db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON agent_connection BEGIN SELECT RAISE(ABORT, 'disk'); END`)
    expect((await call('/api/connect/approve', { body: { id: found.body.id, role: 'reader' } })).status).toBe(503)
    expect((await poll(started.api_key)).body.error).toBe('authorization_pending')
    expect(db.prepare('SELECT count(*) AS n FROM agent_api_key').get()).toEqual({ n: 0 })
    db.exec('DROP TRIGGER fail_audit')
    expect((await call('/api/connect/approve', { body: { id: found.body.id, role: 'reader' } })).status).toBe(201)
  })
})

describe('owner routes', () => {
  it('refuse every bearer, a signed-out caller and a foreign origin', async () => {
    for (const authorization of ['Bearer ak_' + '0'.repeat(32), 'Bearer sk-tan-x', 'Bearer dd2.x']) {
      for (const path of ['/api/agent-access', '/api/connect/approve', '/api/connect/lookup']) {
        expect((await call(path, { method: path === '/api/agent-access' ? 'GET' : 'POST', body: path === '/api/agent-access' ? undefined : {}, headers: { authorization } })).status).toBe(401)
      }
    }
    session = null
    expect((await call('/api/agent-access', { method: 'GET' })).status).toBe(401)
    session = { userId: 'owner' }
    expect((await call('/api/connect/lookup', { body: { code: 'ABCDEFGH' }, headers: { origin: 'https://evil.example' } })).status).toBe(403)
  })

  it('disconnects in place: the key stops, the poll expires, and the audit row stays', async () => {
    const started = await start('operator')
    const found = await call('/api/connect/lookup', { body: { code: started.user_code } })
    const { body } = await call('/api/connect/approve', { body: { id: found.body.id, role: 'operator' } })
    const id = body.connection.id
    expect((await call(`/api/agent-access/${id}`, { method: 'DELETE' })).body).toEqual({ disconnected: true, deletedDrafts: 2 })
    expect(revoked).toEqual([id])
    expect((await poll(started.api_key)).body).toEqual({ error: 'expired_token' })
    expect((await call('/api/agent-access', { method: 'GET' })).body.connections).toEqual([])
    const audit = db.prepare('SELECT source, revoked_at FROM agent_connection WHERE key_id=?').get(id) as { source: string; revoked_at: number }
    expect(audit.source).toBe('code')
    expect(audit.revoked_at).toBeGreaterThan(0)
    // Renewal cannot revive it.
    const keys = access.connectionKeys({ claimRequest: async (_key: { keyId: string }, _requestId: string) => ({ allowed: true }) })
    await keys.claimRequest({ keyId: id }, 'r1')
    const row = db.prepare('SELECT expires_at FROM agent_api_key WHERE id=?').get(id) as { expires_at: number }
    expect(row.expires_at).toBeLessThan(Date.now() / 1000)
  })

  it('changes role through the hook and lists a key made elsewhere as Custom', async () => {
    const created = await call('/api/agent-access/keys', { body: { name: 'Nightly digest', role: 'operator' } })
    expect(created.status).toBe(201)
    expect(created.body.key).toMatch(/^ak_[0-9a-f]{32}$/)
    const id = created.body.connection.id
    const changed = await call(`/api/agent-access/${id}`, { method: 'PATCH', body: { role: 'reader', name: 'Digest' } })
    expect(changed.body.connection).toMatchObject({ role: 'reader', name: 'Digest', source: 'key' })
    expect(roleChanges).toHaveLength(1)
    db.prepare(`INSERT INTO agent_api_key(id, user_id, name, key_hash, key_prefix, scopes, created_at, expires_at)
      VALUES ('c0ffee00c0ffee00c0ffee00c0ffee00', 'owner', 'conformance', 'h', 'ak_', '["operator:read","operator:run"]', 1, ?)`).run(Math.floor(Date.now() / 1000) + 3600)
    const listed = (await call('/api/agent-access', { method: 'GET' })).body.connections
    expect(listed.find((c: { id: string }) => c.id === 'c0ffee00c0ffee00c0ffee00c0ffee00')).toMatchObject({ role: null, source: 'api' })
    // Another owner cannot see or change it.
    session = { userId: 'other' }
    expect((await call(`/api/agent-access/${id}`, { method: 'DELETE' })).status).toBe(404)
  })

  it('caps live connections per owner', async () => {
    for (let i = 0; i < 25; i += 1) await call('/api/agent-access/keys', { body: { name: `k${i}`, role: 'reader' } })
    const started = await start()
    const found = await call('/api/connect/lookup', { body: { code: started.user_code } })
    expect((await call('/api/connect/approve', { body: { id: found.body.id, role: 'reader' } })).body).toEqual({ error: 'too_many_connections', limit: 25 })
    // The request goes back to waiting, so freeing a slot lets the same code connect.
    expect((await call('/api/connect/lookup', { body: { code: started.user_code } })).status).toBe(200)
  })
})

describe('renewal and helpers', () => {
  it('renews a paired key\'s idle life on use, at most once a day', async () => {
    const created = await call('/api/agent-access/keys', { body: { name: 'job', role: 'reader' } })
    const id = created.body.connection.id
    db.prepare('UPDATE agent_api_key SET expires_at=? WHERE id=?').run(Math.floor(Date.now() / 1000) + 10 * 86_400, id)
    const keys = access.connectionKeys({ claimRequest: async (_key: { keyId: string }, _requestId: string) => ({ allowed: true }) })
    await keys.claimRequest({ keyId: id }, 'r1')
    const renewed = (db.prepare('SELECT expires_at FROM agent_api_key WHERE id=?').get(id) as { expires_at: number }).expires_at
    expect(renewed).toBeGreaterThan(Date.now() / 1000 + 29 * 86_400)
  })

  it('names roles by exact scope sets and buckets IPv6 by /64', () => {
    expect(roleOf(roles, ['universe:read', 'operator:read'])?.id).toBe('reader')
    expect(roleOf(roles, ['operator:read'])).toBeNull()
    expect(ipBucket(new Request(ORIGIN, { headers: { 'cf-connecting-ip': '2001:db8:85a3::8a2e:370:7334' } }))).toBe('2001:db8:85a3:0::/64')
    expect(ipBucket(new Request(ORIGIN, { headers: { 'cf-connecting-ip': '::ffff:203.0.113.9' } }))).toBe('203.0.113.9')
    expect(normalizeAgentCode('wdjb mjht')).toBe('WDJBMJHT')
    expect(normalizeAgentCode('WDJB-MJH0')).toBeNull()
  })
})
