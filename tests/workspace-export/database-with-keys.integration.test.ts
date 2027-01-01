import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { createSecretScanner } from '../../src/workspace-export/secrets'

/** Made-up letters of a key, different for each seed and joined from parts so that no scanner takes this file for a leak. */
function letters(seed: number, length: number): string {
  let state = seed + 1
  return Array.from({ length }, () => {
    state = (state * 48_271) % 2_147_483_647
    return 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[state % 62]
  }).join('')
}
const begin = ['-----BEGIN ', 'PRIVATE KEY-----'].join('')
const end = ['-----END ', 'PRIVATE KEY-----'].join('')
const lines = (seed: number, count: number) => Array.from({ length: count }, (_, at) => letters(seed * 100 + at, 64)).join('\n')

const mask = async (file: Uint8Array, knownSecrets: string[] = []) =>
  Buffer.from(await new Response(new Blob([file as BlobPart]).stream().pipeThrough(createSecretScanner({ knownSecrets }).maskBytes(() => {}))).arrayBuffer())

interface Row { id: number; note: string; text: string }
const tables: Array<[name: string, secret: (row: number) => string]> = [
  // Long enough to go on in a second page.
  ['whole private keys in long texts', (row) => `${'words '.repeat((row * 97) % 900)}${begin}\n${lines(row, 30)}\n${end}${' words'.repeat((row * 31) % 900)}`],
  // Rows shorter than 128 bytes: the length and the number of the next row follow the last letter as one byte each.
  ['private keys cut short in short rows', (row) => `${begin}\n${letters(row, 1 + (row % 40))}`],
  ['keys in short rows', (row) => ['sk', '-', letters(row, 22 + (row % 60))].join('')],
  // The start of a key in one row and an end line in another one.
  ['a start and an end in different rows', (row) => (row % 2 ? `${begin}\n${letters(row, 64)}, and more` : `note ${end}`)],
]

it.each(tables.flatMap(([name, secret]) => [512, 4096].map((pageSize) => [name, pageSize, secret] as const)))(
  'keeps a database with %s readable, with pages of %i bytes', async (_name, pageSize, secret) => {
    const folder = mkdtempSync(join(tmpdir(), 'database-with-keys-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const source = new DatabaseSync(join(folder, 'source.db'))
    source.exec(`PRAGMA page_size = ${pageSize}`)
    source.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, note TEXT, text TEXT)')
    const add = source.prepare('INSERT INTO messages (note, text) VALUES (?, ?)')
    for (let row = 1; row <= 200; row++) add.run(`n${row % 7}`, secret(row))
    const all = 'SELECT id, note, text FROM messages ORDER BY id'
    const before = source.prepare(all).all() as unknown as Row[]
    source.close()
    const file = readFileSync(join(folder, 'source.db'))

    const exported = await mask(file)
    expect(exported.length).toBe(file.length)
    writeFileSync(join(folder, 'copy.db'), exported)
    const copy = new DatabaseSync(join(folder, 'copy.db'))
    expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
    const after = copy.prepare(all).all() as unknown as Row[]
    copy.close()

    expect(after.map(({ id, note, text }) => [id, note, text.length])).toEqual(before.map(({ id, note, text }) => [id, note, text.length]))
    let hidden = 0
    for (const [at, { text }] of after.entries()) {
      const original = before[at]!.text
      const key = new RegExp(`(?:${begin}\\n|sk-)[A-Za-z0-9]{1,64}`).exec(original)
      expect(text.startsWith(key ? original.slice(0, key.index) : original)).toBe(true)
      // A page that ends inside these letters splits them in the file too, where no text rule can see them as one key.
      if (!key || !file.includes(key[0])) continue
      hidden += 1
      expect(text.slice(key.index, key.index + key[0].length)).toMatch(/^\*+[A-Za-z0-9]{0,2}$/)
    }
    expect(hidden).toBeGreaterThan(90)
  },
)

it('hides a known secret to its last letter before bytes that are not text, and keeps the database readable', async () => {
  const known = ['opaque', letters(7, 12)].join('-')
  const key = ['sk', '-', letters(8, 22)].join('')
  for (const secret of [known, key + known]) {
    expect((await mask(Buffer.from(`${secret}\0 and more`), [known])).toString()).toBe(`${'*'.repeat(secret.length)}\0 and more`)
  }

  const folder = mkdtempSync(join(tmpdir(), 'database-with-known-secret-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const source = new DatabaseSync(join(folder, 'source.db'))
  source.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, text TEXT)')
  const add = source.prepare('INSERT INTO messages (text) VALUES (?)')
  for (let row = 1; row <= 200; row++) add.run(known)
  source.close()

  writeFileSync(join(folder, 'copy.db'), await mask(readFileSync(join(folder, 'source.db')), [known]))
  const copy = new DatabaseSync(join(folder, 'copy.db'))
  expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
  const rows = copy.prepare('SELECT id, text FROM messages ORDER BY id').all() as unknown as Row[]
  copy.close()
  expect(rows.map(({ id, text }) => [id, text])).toEqual(rows.map((_, at) => [at + 1, '*'.repeat(known.length)]))
  expect(rows).toHaveLength(200)
})
