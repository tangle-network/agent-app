/** A D1 binding over SQLite with this app's real migrations, and a bucket in memory. */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')

export function localD1() {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  for (const name of readdirSync(MIGRATIONS).filter((file) => /^\d+.*\.sql$/.test(file)).sort()) {
    sqlite.exec(readFileSync(join(MIGRATIONS, name), 'utf8'))
  }
  // What another person does at one exact moment: `act` runs once, right before the first statement that matches.
  const waiting: { sql: RegExp; act: () => unknown }[] = []
  const before = (sql: RegExp, act: () => unknown) => void waiting.push({ sql, act })
  const reach = async (sql: string) => {
    const at = waiting.findIndex((item) => item.sql.test(sql))
    if (at >= 0) await waiting.splice(at, 1)[0]!.act()
  }
  const statement = (sql: string, values: unknown[] = []) => {
    const run = () => ({ success: true, meta: { changes: sqlite.prepare(sql).run(...values).changes } })
    return {
      sql, run_: run,
      bind: (...next: unknown[]) => statement(sql, next),
      all: async () => { await reach(sql); return { results: sqlite.prepare(sql).all(...values), success: true, meta: {} } },
      first: async () => { await reach(sql); return sqlite.prepare(sql).get(...values) ?? null },
      raw: async () => sqlite.prepare(sql).raw().all(...values),
      run: async () => { await reach(sql); return run() },
    }
  }
  const d1 = {
    prepare: (sql: string) => statement(sql),
    // One transaction, as in D1: a failing statement undoes the whole batch.
    batch: async (statements: ReturnType<typeof statement>[]) => {
      for (const { sql } of statements) await reach(sql)
      return sqlite.transaction(() => statements.map((item) => item.run_()))()
    },
  }
  return { sqlite, before, d1: d1 as unknown as D1Database }
}

export function localBucket(): R2Bucket {
  const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; httpMetadata?: unknown }>()
  const head = (key: string) => {
    const found = objects.get(key)
    return found ? { size: found.bytes.byteLength, httpMetadata: found.httpMetadata, body: new Response(found.bytes).body } : null
  }
  return {
    put: async (key: string, value: ReadableStream | Uint8Array, options?: { httpMetadata?: unknown }) => {
      objects.set(key, { bytes: new Uint8Array(await new Response(value as BodyInit).arrayBuffer()), httpMetadata: options?.httpMetadata })
    },
    get: async (key: string) => head(key),
    head: async (key: string) => head(key),
    delete: async (key: string) => { objects.delete(key) },
  } as unknown as R2Bucket
}
