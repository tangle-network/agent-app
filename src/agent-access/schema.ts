/**
 * Tables for connecting agents with a short code. They sit beside the agent
 * gateway's key table (`agent_api_key` by default), which still holds each key.
 */
export function agentAccessSchemaStatements(options: { keyTable?: string; userTable?: string } = {}): string[] {
  const keys = options.keyTable ?? 'agent_api_key'
  const users = options.userTable ?? 'users'
  for (const name of [keys, users]) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new TypeError(`Unsafe table name: ${name}`)
  return [
    `CREATE TABLE agent_pairing (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  user_code TEXT NOT NULL UNIQUE,
  agent_name TEXT NOT NULL CHECK (length(agent_name) BETWEEN 1 AND 64),
  requested_role TEXT NOT NULL CHECK (length(requested_role) BETWEEN 1 AND 32),
  ip_bucket TEXT NOT NULL,
  place TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','denied')),
  owner_id TEXT REFERENCES ${users}(id) ON DELETE CASCADE,
  poll_interval INTEGER NOT NULL DEFAULT 5,
  polled_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`,
    'CREATE INDEX agent_pairing_ip ON agent_pairing(ip_bucket, state, expires_at)',
    'CREATE INDEX agent_pairing_expiry ON agent_pairing(expires_at)',
    // Outlives revocation: the audit record of who connected what, from where, and when it ended.
    `CREATE TABLE agent_connection (
  key_id TEXT PRIMARY KEY REFERENCES ${keys}(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES ${users}(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('code','key','api')),
  place TEXT,
  requested_at INTEGER,
  revoked_at INTEGER
)`,
    'CREATE INDEX agent_connection_owner ON agent_connection(owner_id, revoked_at)',
    `CREATE TABLE agent_access_attempt (
  subject TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('start','lookup')),
  at INTEGER NOT NULL
)`,
    'CREATE INDEX agent_access_attempt_subject ON agent_access_attempt(subject, kind, at)',
  ]
}
