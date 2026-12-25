/**
 * Connect an agent with a short code (shaped like RFC 8628, departures in
 * docs). The agent starts a request and receives its `ak_` key at once; the
 * key works only after its owner types the code in a signed-in browser and
 * approves it. Only the key's hash is stored, so nothing secret waits to be
 * redelivered and a lost poll response costs nothing.
 *
 * Owner routes refuse every bearer, need a signed-in session and, for writes,
 * the app's own Origin. Approve and deny take the opaque pairing id the lookup
 * returned, never the code, so the lookup limits cannot be bypassed.
 * Disconnecting ends the key in place and keeps its connection row as the
 * audit record.
 */
import { formatAgentCode, generateAgentCode, normalizeAgentCode } from './code.js'
import { roleOf, type AgentAccessRole } from './roles.js'
import { agentAccessSchemaStatements } from './schema.js'

/** The D1 surface this module uses; Cloudflare `D1Database` satisfies it. */
export interface AgentAccessStatement {
  bind(...values: unknown[]): AgentAccessStatement
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<{ meta: { changes: number } }>
}
export interface AgentAccessDatabase {
  prepare(sql: string): AgentAccessStatement
  /** One transaction; a SELECT's rows come back in `results`. */
  batch(statements: AgentAccessStatement[]): Promise<{ meta: { changes: number }; results?: unknown[] }[]>
}

/** The agent gateway key fields this module reads (`SqlApiKeyStore` from 1.0.1 satisfies the store). */
export interface AgentAccessKey {
  id: string
  userId: string
  name: string
  scopes: string[]
  lastUsedAt: Date | null
  expiresAt: Date | null
  createdAt: Date
}
export interface AgentAccessKeyStore {
  create(userId: string, data: {
    name: string; keyHash: string; keyPrefix: string; scopes: string[]
    rateLimit: number; dailyLimit: number; spendingLimitCents: number | null; expiresAt: Date | null
  }): Promise<{ id: string }>
  list(userId: string): Promise<AgentAccessKey[]>
  findByHash(keyHash: string): Promise<AgentAccessKey | null>
  update(userId: string, keyId: string, changes: { name?: string; scopes?: string[] }): Promise<AgentAccessKey | null>
  delete(userId: string, keyId: string): Promise<boolean>
}

export type AgentAccessEvent =
  | 'connect.start' | 'connect.lookup' | 'connect.approved' | 'connect.denied' | 'connect.first_call'
  | 'key.disconnected' | 'key.role_changed' | 'key.created'

export interface AgentAccessOptions {
  db: AgentAccessDatabase
  keys: AgentAccessKeyStore
  /** The gateway's `mintApiKey` and `hashApiKey`. */
  mintKey(): Promise<{ raw: string; hash: string; prefix: string }>
  hashKey(raw: string): Promise<string>
  /** Count one request against the key's limits (the app's operator key store). */
  claimRequest(keyId: string): Promise<{ allowed: boolean; retryAfterSeconds?: number }>
  roles: readonly AgentAccessRole[]
  /** The app's public origin, e.g. https://disco.tangle.tools. Owner writes must come from it. */
  origin: string
  getSession(request: Request): Promise<{ userId: string } | null>
  /** The app's guard against a tab whose signed-in account changed. */
  checkViewer?(request: Request, userId: string): Response | null | undefined
  /** How the agent confirms it reached the right account. */
  account(ownerId: string): Promise<{ handle?: string | null; name?: string | null } | null>
  /** Drafts waiting for review, per key. */
  pendingWork?(ownerId: string, keyIds: string[]): Promise<Record<string, number>>
  /** The key has ended: stop its running work and delete what it left waiting. */
  onRevoked?(ownerId: string, keyId: string): Promise<{ deletedDrafts?: number } | void>
  /** The key's scopes changed; drop what the new scopes no longer allow. */
  onRoleChanged?(ownerId: string, keyId: string, before: readonly string[], after: readonly string[]): Promise<void>
  log?(event: AgentAccessEvent, fields: Record<string, unknown>): void
  /** API base an agent calls once connected, e.g. https://disco.tangle.tools/api/operator/v1. */
  apiUrl: string
  /** Where the owner manages connections. */
  manageUrl: string
  /**
   * Where the owner types the code. Defaults to `${origin}/connect`. The reply's `verification_uri_complete` is this
   * address with the code after #. The page may fill the code in from there; only the owner approves.
   */
  verificationUri?: string
  idleDays?: number
  maxDays?: number
  codeSeconds?: number
  intervalSeconds?: number
  maxConnections?: number
  /** Requests per minute and per day for each connected key (gateway limits). */
  rateLimit?: number
  dailyLimit?: number
  keyTable?: string
  connectPath?: string
  accessPath?: string
}

export interface AgentConnection {
  id: string
  name: string
  /** The role whose scopes equal the key's, or null for Custom. */
  role: string | null
  scopes: string[]
  /** code: paired with a code; key: made on the Create a key path; api: made through /api/keys. */
  source: 'code' | 'key' | 'api'
  place: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  pendingDrafts: number
}

interface PairingRow {
  id: string; key_hash: string; key_prefix: string; user_code: string; agent_name: string
  requested_role: string; ip_bucket: string; place: string | null; state: 'pending' | 'approved' | 'denied'
  owner_id: string | null; poll_interval: number; polled_at: number | null; created_at: number; expires_at: number
}
interface ConnectionRow { key_id: string; source: AgentConnection['source']; place: string | null; requested_at: number | null; revoked_at: number | null }

const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]*$/
const PAIRING_ID = /^[0-9a-f]{32}$/
const DAY = 86_400

const noStore = { 'Cache-Control': 'no-store' }
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...noStore, ...headers } })
const now = () => Math.floor(Date.now() / 1000)
const iso = (value: Date | null) => value ? value.toISOString() : null

/** IPv4 address, or the IPv6 /64, of the caller as Cloudflare reports it. */
export function ipBucket(request: Request): string {
  const ip = request.headers.get('cf-connecting-ip')?.trim() ?? ''
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  if (mapped) return mapped
  if (!ip.includes(':')) return ip || 'unknown'
  const [head = '', tail = ''] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left
  return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

function placeOf(request: Request): string | null {
  const cf = (request as Request & { cf?: { city?: unknown; country?: unknown } }).cf
  const city = typeof cf?.city === 'string' ? cf.city : ''
  const country = typeof cf?.country === 'string' ? cf.country : ''
  return [city, country].filter(Boolean).join(', ') || null
}

function hex32(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

async function body(request: Request): Promise<Record<string, unknown> | null> {
  const value = await request.json().catch(() => null)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function sharedContext(options: AgentAccessOptions) {
  const db = options.db
  const keyTable = options.keyTable ?? 'agent_api_key'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyTable)) throw new TypeError('Unsafe key table name')
  const idle = (options.idleDays ?? 30) * DAY
  const maxLife = (options.maxDays ?? 365) * DAY
  const codeLife = options.codeSeconds ?? 900
  const interval = options.intervalSeconds ?? 5
  const maxConnections = options.maxConnections ?? 25
  const connectPath = options.connectPath ?? '/api/connect'
  const accessPath = options.accessPath ?? '/api/agent-access'
  const origin = new URL(options.origin).origin
  const verificationUri = options.verificationUri ?? `${origin}/connect`
  const roles = options.roles
  const log = options.log ?? ((event, fields) => console.log(JSON.stringify({ event, ...fields })))
  const findRole = (id: unknown) => roles.find(role => role.id === id)

  /**
   * Record this attempt, then count, in one transaction: concurrent attempts each see the others,
   * so a burst cannot all pass a check made before any of them was written. Counts include this one.
   */
  async function countAttempt(kind: 'start' | 'lookup', subjects: string[], windows: Array<[subject: string, seconds: number]>) {
    const at = now()
    const results = await db.batch([
      db.prepare('DELETE FROM agent_access_attempt WHERE at<?').bind(at - 3600),
      ...subjects.map(subject => db.prepare('INSERT INTO agent_access_attempt(subject, kind, at) VALUES (?, ?, ?)').bind(subject, kind, at)),
      ...windows.map(([subject, seconds]) => db.prepare('SELECT count(*) AS n FROM agent_access_attempt WHERE subject=? AND kind=? AND at>?')
        .bind(subject, kind, at - seconds)),
    ])
    return results.slice(1 + subjects.length).map(result => Number((result.results?.[0] as { n?: number } | undefined)?.n ?? 0))
  }

  return { db, options, keyTable, idle, maxLife, codeLife, interval, maxConnections, connectPath, accessPath, origin, verificationUri, roles, log, findRole, countAttempt }
}
type Shared = ReturnType<typeof sharedContext>

function agentRoutes(shared: Shared) {
  const { db, options, keyTable, maxLife, codeLife, interval, origin, verificationUri, roles, log, findRole, countAttempt } = shared
  // ── Agent endpoints: public, read no cookie ────────────────────────────────

  async function start(request: Request): Promise<Response> {
    const input = await body(request)
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    const role = input?.role === undefined ? roles[0] : findRole(input.role)
    const extra = input ? Object.keys(input).some(field => field !== 'name' && field !== 'role') : true
    if (extra || !role || name.length < 1 || name.length > 64 || !AGENT_NAME.test(name)) {
      return json({ error: 'invalid_request', error_description: `Send name (1-64 letters, digits, spaces and . _ ( ) -) and role (${roles.map(r => r.id).join(', ')}).` }, 400)
    }
    // Cloudflare sets this header at the edge; without it every caller would share one bucket.
    if (!request.headers.get('cf-connecting-ip')) return json({ error: 'invalid_request', error_description: 'Unknown client address.' }, 400)
    const bucket = ipBucket(request)
    const limited = () => json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' })
    const [recent = 0] = await countAttempt('start', [`ip:${bucket}`], [[`ip:${bucket}`, 60]])
    if (recent > 10) return limited()
    const key = await options.mintKey()
    const at = now()
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const code = generateAgentCode()
      let inserted: { meta: { changes: number } } | undefined
      try {
        ;[, , inserted] = await db.batch([
          db.prepare('DELETE FROM agent_pairing WHERE expires_at<=?').bind(at),
          // Revoked and expired keys stay as the audit record for a year past their end.
          db.prepare(`DELETE FROM ${keyTable} WHERE expires_at IS NOT NULL AND expires_at<?`).bind(at - maxLife),
          // The waiting cap sits in the insert, so concurrent starts cannot pass it together.
          db.prepare(`INSERT INTO agent_pairing(id, key_hash, key_prefix, user_code, agent_name, requested_role, ip_bucket, place,
            poll_interval, created_at, expires_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE (SELECT count(*) FROM agent_pairing WHERE ip_bucket=? AND state='pending' AND expires_at>?)<20`)
            .bind(hex32(), key.hash, key.prefix, code, name, role.id, bucket, placeOf(request), interval, at, at + codeLife, bucket, at),
        ])
      } catch (error) {
        if (attempt < 3 && /UNIQUE/i.test(String(error))) continue
        throw error
      }
      if (inserted?.meta.changes !== 1) return limited()
      log('connect.start', { role: role.id })
      const link = new URL(verificationUri, origin)
      // A browser never sends the part after #, so no server log or referrer holds the code.
      link.hash = formatAgentCode(code)
      return json({
        api_key: key.raw, user_code: formatAgentCode(code), verification_uri: verificationUri,
        verification_uri_complete: link.href, expires_in: codeLife, interval,
      })
    }
    return json({ error: 'temporarily_unavailable' }, 503)
  }

  async function poll(request: Request): Promise<Response> {
    const raw = /^Bearer (ak_[0-9a-f]{32})$/.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!raw) return json({ error: 'invalid_request', error_description: 'Send the api_key from start as a Bearer token.' }, 400)
    const hash = await options.hashKey(raw)
    // Approval ends the request and starts the key in one write. Read the request first: read second, it could be gone
    // while the key was still seen as inactive, and the program was told to stop just as its owner approved it.
    const row = await db.prepare('SELECT * FROM agent_pairing WHERE key_hash=?').bind(hash).first<PairingRow>()
    const key = await options.keys.findByHash(hash)
    if (key?.expiresAt && key.expiresAt.getTime() > Date.now()) {
      const claim = await options.claimRequest(key.id)
      if (!claim.allowed) return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(claim.retryAfterSeconds ?? 60) })
      const connection = await db.prepare('SELECT requested_at FROM agent_connection WHERE key_id=?').bind(key.id).first<{ requested_at: number | null }>()
      if (!key.lastUsedAt && connection?.requested_at) log('connect.first_call', { seconds: now() - connection.requested_at })
      const account = await options.account(key.userId)
      return json({
        status: 'connected', role: roleOf(roles, key.scopes)?.id ?? 'custom',
        account: account?.handle ? { handle: account.handle } : { name: account?.name ?? null },
        api: options.apiUrl, manage_url: options.manageUrl,
      })
    }
    const at = now()
    if (!row || row.expires_at <= at) return json({ error: 'expired_token' }, 400)
    if (row.state === 'denied') return json({ error: 'access_denied' }, 400)
    if (row.polled_at !== null && at - row.polled_at < row.poll_interval) {
      const next = Math.min(row.poll_interval + 5, 60)
      await db.prepare('UPDATE agent_pairing SET poll_interval=?, polled_at=? WHERE id=?').bind(next, at, row.id).run()
      return json({ error: 'slow_down', interval: next }, 400)
    }
    await db.prepare('UPDATE agent_pairing SET polled_at=? WHERE id=?').bind(at, row.id).run()
    // An approved row with no key yet is a crash between approval steps; the owner sees it waiting again.
    return json({ error: 'authorization_pending', interval: row.poll_interval }, 400)
  }

  return { start, poll }
}

function ownerRoutes(shared: Shared) {
  const { db, options, keyTable, idle, maxConnections, origin, roles, log, findRole, countAttempt } = shared
  // ── Owner endpoints ────────────────────────────────────────────────────────

  async function lookup(request: Request, owner: string): Promise<Response> {
    const bucket = ipBucket(request)
    const user = `user:${owner}`
    // Counted hit or miss, before the code is read.
    const [hour = 0, minute = 0, network = 0] = await countAttempt('lookup', [user, `ip:${bucket}`],
      [[user, 3600], [user, 60], [`ip:${bucket}`, 60]])
    if (hour > 30) return json({ error: 'too_many', retryAfter: 3600 }, 429, { 'Retry-After': '3600' })
    if (minute > 10 || network > 30) return json({ error: 'too_many', retryAfter: 60 }, 429, { 'Retry-After': '60' })
    const input = await body(request)
    const code = normalizeAgentCode(input?.code)
    const row = code && await db.prepare(`SELECT * FROM agent_pairing WHERE user_code=? AND state='pending' AND expires_at>?`)
      .bind(code, now()).first<PairingRow>()
    log('connect.lookup', { hit: !!row })
    if (!row) return json({ error: 'no_match' }, 404)
    return json({
      id: row.id, name: row.agent_name, role: row.requested_role, askedAt: new Date(row.created_at * 1000).toISOString(),
      place: row.place, sameNetwork: row.ip_bucket === bucket,
    })
  }

  async function liveConnections(owner: string) {
    const row = await db.prepare(`SELECT count(*) AS n FROM agent_connection c JOIN ${keyTable} k ON k.id=c.key_id
      WHERE c.owner_id=? AND c.revoked_at IS NULL AND k.expires_at>?`).bind(owner, now()).first<{ n: number }>()
    return row?.n ?? 0
  }

  async function approve(request: Request, owner: string): Promise<Response> {
    const input = await body(request)
    const id = typeof input?.id === 'string' && PAIRING_ID.test(input.id) ? input.id : null
    const role = findRole(input?.role)
    if (!id || !role) return json({ error: 'invalid_request' }, 400)
    const at = now()
    const claimed = await db.prepare(`UPDATE agent_pairing SET state='approved', owner_id=? WHERE id=? AND state='pending' AND expires_at>?`)
      .bind(owner, id, at).run()
    if (claimed.meta.changes !== 1) return json({ error: 'no_longer_waiting' }, 409)
    const release = () => db.prepare(`UPDATE agent_pairing SET state='pending', owner_id=NULL WHERE id=? AND state='approved'`).bind(id).run()
    if (await liveConnections(owner) >= maxConnections) {
      await release()
      return json({ error: 'too_many_connections', limit: maxConnections }, 409)
    }
    const row = await db.prepare('SELECT * FROM agent_pairing WHERE id=?').bind(id).first<PairingRow>()
    if (!row) return json({ error: 'no_longer_waiting' }, 409)
    let keyId: string | null = null
    let capped = false
    try {
      // The key is created already ended and comes alive only in the batch that writes its audit row,
      // so a crash between the two leaves a dead key, never a live one without a record.
      // The unique key-hash index blocks a second approval of the same request.
      keyId = (await options.keys.create(owner, {
        name: row.agent_name, keyHash: row.key_hash, keyPrefix: row.key_prefix, scopes: [...role.scopes],
        rateLimit: options.rateLimit ?? 60, dailyLimit: options.dailyLimit ?? 1000, spendingLimitCents: null,
        expiresAt: new Date((at - 1) * 1000),
      })).id
      const recorded = `EXISTS(SELECT 1 FROM agent_connection WHERE key_id=? AND revoked_at IS NULL)`
      const [inserted] = await db.batch([
        // The cap sits in the insert, so two approvals at once cannot pass it together.
        db.prepare(`INSERT INTO agent_connection(key_id, owner_id, source, place, requested_at) SELECT ?, ?, 'code', ?, ?
          WHERE (SELECT count(*) FROM agent_connection c JOIN ${keyTable} k ON k.id=c.key_id
            WHERE c.owner_id=? AND c.revoked_at IS NULL AND k.expires_at>?)<?`)
          .bind(keyId, owner, row.place, row.created_at, owner, at, maxConnections),
        db.prepare(`UPDATE ${keyTable} SET expires_at=? WHERE id=? AND ${recorded}`).bind(at + idle, keyId, keyId),
        db.prepare(`DELETE FROM agent_pairing WHERE id=? AND ${recorded}`).bind(id, keyId),
      ])
      capped = inserted?.meta.changes !== 1
      if (capped) throw new Error('connection cap')
    } catch (error) {
      // A key that cannot be deleted stays ended and its request stays approved, so it is never approved twice.
      const removed = keyId ? await options.keys.delete(owner, keyId).catch(() => false) : true
      if (removed) await release()
      if (capped) return json({ error: 'too_many_connections', limit: maxConnections }, 409)
      console.error('agent access: approval did not complete', error instanceof Error ? error.message : String(error))
      return json({ error: 'temporarily_unavailable' }, 503)
    }
    log('connect.approved', { role: role.id, asked: row.requested_role, sameNetwork: row.ip_bucket === ipBucket(request) })
    const connection = (await list(owner)).find(item => item.id === keyId)
    return json({ connection }, 201)
  }

  async function deny(request: Request): Promise<Response> {
    const input = await body(request)
    const id = typeof input?.id === 'string' && PAIRING_ID.test(input.id) ? input.id : null
    if (!id) return json({ error: 'invalid_request' }, 400)
    const result = await db.prepare(`UPDATE agent_pairing SET state='denied' WHERE id=? AND state='pending'`).bind(id).run()
    if (result.meta.changes !== 1) return json({ error: 'no_longer_waiting' }, 409)
    log('connect.denied', {})
    return new Response(null, { status: 204, headers: noStore })
  }

  async function list(owner: string): Promise<AgentConnection[]> {
    const live = (await options.keys.list(owner)).filter(key => key.expiresAt && key.expiresAt.getTime() > Date.now())
    if (!live.length) return []
    const ids = live.map(key => key.id)
    const { results } = await db.prepare('SELECT key_id, source, place, requested_at, revoked_at FROM agent_connection WHERE owner_id=?')
      .bind(owner).all<ConnectionRow>()
    const rows = new Map(results.map(row => [row.key_id, row]))
    const drafts = options.pendingWork ? await options.pendingWork(owner, ids) : {}
    return live.filter(key => !rows.get(key.id)?.revoked_at)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(key => ({
        id: key.id, name: key.name, role: roleOf(roles, key.scopes)?.id ?? null, scopes: key.scopes,
        source: rows.get(key.id)?.source ?? 'api', place: rows.get(key.id)?.place ?? null,
        createdAt: key.createdAt.toISOString(), lastUsedAt: iso(key.lastUsedAt), expiresAt: iso(key.expiresAt),
        pendingDrafts: drafts[key.id] ?? 0,
      }))
  }

  async function ownedKey(owner: string, id: string) {
    return (await list(owner)).find(item => item.id === id) ?? null
  }

  async function change(request: Request, owner: string, id: string): Promise<Response> {
    const current = await ownedKey(owner, id)
    if (!current) return json({ error: 'not_found' }, 404)
    const input = await body(request)
    const name = input?.name === undefined ? undefined : typeof input.name === 'string' ? input.name.trim() : ''
    const role = input?.role === undefined ? undefined : findRole(input.role)
    if (name !== undefined && (name.length < 1 || name.length > 64)) return json({ error: 'invalid_request', field: 'name' }, 400)
    if (input?.role !== undefined && !role) return json({ error: 'invalid_request', field: 'role' }, 400)
    await options.keys.update(owner, id, { ...(name !== undefined && { name }), ...(role && { scopes: [...role.scopes] }) })
    if (role && role.id !== current.role) {
      await options.onRoleChanged?.(owner, id, current.scopes, role.scopes)
      log('key.role_changed', { from: current.role ?? 'custom', to: role.id })
    }
    return json({ connection: await ownedKey(owner, id) })
  }

  async function disconnect(owner: string, id: string): Promise<Response> {
    const current = await ownedKey(owner, id)
    if (!current) return json({ error: 'not_found' }, 404)
    const at = now()
    // One batch: the key stops verifying and the connection row records when; the row is the audit record.
    await db.batch([
      db.prepare(`UPDATE ${keyTable} SET expires_at=? WHERE id=? AND user_id=? AND (expires_at IS NULL OR expires_at>?)`).bind(at - 1, id, owner, at - 1),
      db.prepare(`INSERT INTO agent_connection(key_id, owner_id, source, revoked_at) VALUES (?, ?, 'api', ?)
        ON CONFLICT(key_id) DO UPDATE SET revoked_at=excluded.revoked_at WHERE agent_connection.revoked_at IS NULL`).bind(id, owner, at),
    ])
    const outcome = await options.onRevoked?.(owner, id)
    const deletedDrafts = (outcome && outcome.deletedDrafts) ?? 0
    log('key.disconnected', { seconds: at - Math.floor(Date.parse(current.createdAt) / 1000), deletedDrafts })
    return json({ disconnected: true, deletedDrafts })
  }

  async function createKey(request: Request, owner: string): Promise<Response> {
    const input = await body(request)
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    const role = findRole(input?.role)
    if (!role || name.length < 1 || name.length > 64) return json({ error: 'invalid_request' }, 400)
    if (await liveConnections(owner) >= maxConnections) return json({ error: 'too_many_connections', limit: maxConnections }, 409)
    const key = await options.mintKey()
    const at = now()
    const { id } = await options.keys.create(owner, {
      name, keyHash: key.hash, keyPrefix: key.prefix, scopes: [...role.scopes],
      rateLimit: options.rateLimit ?? 60, dailyLimit: options.dailyLimit ?? 1000, spendingLimitCents: null,
      expiresAt: new Date((at - 1) * 1000),
    })
    // As at approval: the key comes alive only in the batch that writes its audit row.
    await db.batch([
      db.prepare(`INSERT INTO agent_connection(key_id, owner_id, source) VALUES (?, ?, 'key')`).bind(id, owner),
      db.prepare(`UPDATE ${keyTable} SET expires_at=? WHERE id=?`).bind(at + idle, id),
    ])
    log('key.created', { role: role.id })
    return json({ connection: await ownedKey(owner, id), key: key.raw }, 201)
  }

  async function owner(request: Request): Promise<string | Response> {
    if (request.headers.has('authorization')) {
      return json({ error: 'Manage API access from your signed-in browser.' }, 401)
    }
    const session = await options.getSession(request)
    if (!session) return json({ error: 'Sign in to manage API access.' }, 401)
    const changed = options.checkViewer?.(request, session.userId)
    if (changed) {
      const headers = new Headers(changed.headers)
      headers.set('Cache-Control', 'no-store')
      return new Response(changed.body, { status: changed.status, headers })
    }
    if (request.method !== 'GET' && request.headers.get('origin') !== origin) {
      return json({ error: 'Manage API access from your signed-in browser.' }, 403)
    }
    return session.userId
  }

  return { lookup, approve, deny, list, ownedKey, change, disconnect, createKey, owner }
}

export function createAgentAccess(options: AgentAccessOptions) {
  const shared = sharedContext(options)
  const { db, keyTable, idle, maxLife, connectPath, accessPath } = shared
  const { start, poll } = agentRoutes(shared)
  const { lookup, approve, deny, list, change, disconnect, createKey, owner } = ownerRoutes(shared)

  /** Answers this module's routes and null for any other path. */
  async function handle(request: Request): Promise<Response | null> {
    const { pathname } = new URL(request.url)
    const method = request.method
    if (pathname === `${connectPath}/start` && method === 'POST') return start(request)
    if (pathname === `${connectPath}/poll` && method === 'POST') return poll(request)
    const ownerRoute = pathname.startsWith(`${connectPath}/`) || pathname === accessPath || pathname.startsWith(`${accessPath}/`)
    if (!ownerRoute) return null
    const who = await owner(request)
    if (who instanceof Response) return who
    if (pathname === `${connectPath}/lookup` && method === 'POST') return lookup(request, who)
    if (pathname === `${connectPath}/approve` && method === 'POST') return approve(request, who)
    if (pathname === `${connectPath}/deny` && method === 'POST') return deny(request)
    if (pathname === accessPath && method === 'GET') return json({ connections: await list(who) })
    if (pathname === `${accessPath}/keys` && method === 'POST') return createKey(request, who)
    const tail = pathname.startsWith(`${accessPath}/`) ? pathname.slice(accessPath.length + 1) : ''
    const id = /^[0-9a-f]{32}$/.test(tail) ? tail : undefined
    if (id && method === 'PATCH') return change(request, who, id)
    if (id && method === 'DELETE') return disconnect(who, id)
    return json({ error: 'not_found' }, 404)
  }

  /**
   * Wrap the app's operator key store so each allowed request renews a paired
   * key's 30-day idle life, never past 365 days from creation. At most one
   * write per key per day, and never for a disconnected key: revoking sets
   * `expires_at` in the past in its own batch, and this only extends a live one.
   */
  function connectionKeys<K extends { keyId: string }, S extends { claimRequest(key: K, requestId: string): Promise<{ allowed: boolean }> }>(base: S): S {
    return {
      ...base,
      async claimRequest(key: K, requestId: string) {
        const result = await base.claimRequest(key, requestId)
        if (result.allowed) {
          await db.prepare(`UPDATE ${keyTable} SET expires_at=MIN(unixepoch()+?, created_at+?)
            WHERE id=? AND expires_at>unixepoch() AND expires_at<unixepoch()+?
              AND EXISTS(SELECT 1 FROM agent_connection c WHERE c.key_id=${keyTable}.id AND c.revoked_at IS NULL)`)
            .bind(idle, maxLife, key.keyId, idle - DAY).run()
            .catch((error: unknown) => console.error('agent access: renewal failed', error instanceof Error ? error.message : String(error)))
        }
        return result
      },
    }
  }

  return { handle, connectionKeys, list, schemaStatements: agentAccessSchemaStatements({ keyTable }) }
}

