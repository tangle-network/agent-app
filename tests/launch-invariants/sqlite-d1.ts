/**
 * A D1 binding over better-sqlite3, with D1's 100-parameter cap and the
 * `meta.rows_read` it reports, for the launch-invariant checks' own tests.
 */
import Database from 'better-sqlite3'

export interface SqliteD1 {
  sqlite: Database.Database
  d1: {
    prepare(sql: string): SqliteStatement
    batch(statements: SqliteStatement[]): Promise<StatementResult[]>
  }
}

interface StatementResult { success: true; meta: { changes: number; rows_read: number } }

interface SqliteStatement {
  bind(...values: unknown[]): SqliteStatement
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; meta: { rows_read: number } }>
  first<T = Record<string, unknown>>(): Promise<T | null>
  run(): Promise<StatementResult>
  /** `run` without the promise, so a batch cannot interleave with another caller. */
  runSync(): StatementResult
  raw(): Promise<unknown[][]>
}

/** D1 binds `bind(a, b)` to `?1`/`?2` as well as to `?`; better-sqlite3 reads `?NNN` as a named parameter and refuses
 *  positional values for it. Rewrite each placeholder outside a quoted literal to `?`, with the values in the order
 *  SQLite numbers them (a bare `?` takes the largest index so far plus one). */
function positional(sql: string, values: unknown[]): { sql: string; values: unknown[] } {
  if (!/\?\d/.test(sql)) return { sql, values }
  const ordered: unknown[] = []
  let text = '', largest = 0, quote = ''
  for (let at = 0; at < sql.length; at++) {
    const char = sql[at]!
    if (quote) { text += char; if (char === quote) quote = ''; continue }
    if (char === '\'' || char === '"' || char === '`') { quote = char; text += char; continue }
    if (char !== '?') { text += char; continue }
    const digits = /^\d*/.exec(sql.slice(at + 1))![0]
    const index = digits ? Number(digits) : largest + 1
    largest = Math.max(largest, index)
    ordered.push(values[index - 1])
    text += '?'
    at += digits.length
  }
  return { sql: text, values: ordered }
}

export function sqliteD1(schema = ''): SqliteD1 {
  const sqlite = new Database(':memory:')
  if (schema) sqlite.exec(schema)
  const statement = (source: string, bound: unknown[] = []): SqliteStatement => {
    const { sql, values } = positional(source, bound)
    return {
      bind(...next) {
        if (next.length > 100) throw new Error('D1_ERROR: too many SQL variables')
        return statement(source, next)
      },
      async all<T>() {
        const results = sqlite.prepare(sql).all(...values) as T[]
        return { results, meta: { rows_read: results.length } }
      },
      async first<T>() {
        return (sqlite.prepare(sql).get(...values) as T | undefined) ?? null
      },
      async run() {
        return this.runSync()
      },
      runSync() {
        const info = sqlite.prepare(sql).run(...values)
        return { success: true, meta: { changes: info.changes, rows_read: 0 } }
      },
      async raw() {
        return sqlite.prepare(sql).raw().all(...values) as unknown[][]
      },
    }
  }
  return {
    sqlite,
    d1: {
      prepare: (sql) => statement(sql),
      async batch(statements) {
        // One transaction, as in D1: a failing statement undoes the whole batch.
        return sqlite.transaction(() => statements.map((stmt) => stmt.runSync()))()
      },
    },
  }
}
