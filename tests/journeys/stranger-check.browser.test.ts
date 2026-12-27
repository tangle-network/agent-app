import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { main } from '../../src/journeys/cli'
import { judgeStranger as judge, loadJob, shows, strangerCheck, type StrangerFacts, type StrangerResult } from '../../src/journeys/index'
// @ts-expect-error a plain script, so that it also runs as a command
import { script } from '../fixtures/stranger/script.mjs'

const folder = fileURLToPath(new URL('../fixtures/stranger/', import.meta.url))
const app = `exec "${process.execPath}" "${folder}app.mjs"`
const job = join(folder, 'job.json')
const root = mkdtempSync(join(tmpdir(), 'stranger-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Each planted fault and the rows it must fail. Every other row must pass, unless the fault stops the work itself. */
const FLAWS: Record<string, { fails: number[]; stops?: true }> = {
  empty: { fails: [1, 2], stops: true },
  'saves-nothing': { fails: [2, 5], stops: true },
  leaks: { fails: [4] },
  'sends-twice': { fails: [8] },
  'sends-early': { fails: [8] },
  'lost-file': { fails: [3] },
  swallows: { fails: [6] },
  'wrong-sum': { fails: [7] },
  wide: { fails: [9] },
  slow: { fails: [10] },
}

describe.skipIf(!existsSync(chromium.executablePath()))('the outside check in Chromium', () => {
  const results: Record<string, StrangerResult> = {}
  const broke: Record<string, string> = {}
  const resultOf = (name: string) => { if (!results[name]) throw new Error(`no result: ${broke[name]}`); return results[name] }
  let good = -1

  beforeAll(async () => {
    const runs = [
      async () => {
        good = await main(['stranger', job, '--start', app, '--out', join(root, 'good'), '--stranger', `"${process.execPath}" "${folder}script.mjs"`, '--cost', 'echo 0', '--model', 'none, the app adds up in code']).catch((error: Error) => { broke.good = error.stack ?? error.message; return -1 })
        if (existsSync(join(root, 'good', 'result.json'))) results.good = JSON.parse(readFileSync(join(root, 'good', 'result.json'), 'utf8')) as StrangerResult
      },
      ...Object.keys(FLAWS).map((flaw) => async () => {
        const lines: string[] = []
        const run = strangerCheck({ job, start: `FLAW=${flaw} ${app}`, out: join(root, flaw), stranger: script, cost: async () => 0, model: 'none', film: false, log: (line) => lines.push(line) })
        await run.then((result) => { results[flaw] = result }, (error: Error) => { broke[flaw] = `${error.stack}\n${lines.slice(-12).join('\n')}` })
      }),
    ]
    await Promise.all(Array.from({ length: 4 }, async () => { for (let run = runs.shift(); run; run = runs.shift()) await run() }))
    for (const [name, { verdict, minutes, rows }] of Object.entries(results)) console.log(`${name}: ${verdict} in ${minutes} min\n${rows.map(({ row, state, because }) => `  ${row} ${state}: ${because}`).join('\n')}`)
  }, 900_000)

  it('passes the app that works, on all ten rows, with evidence that has not changed', () => {
    const { rows, evidence } = resultOf('good')
    expect(rows.filter(({ state }) => state !== 'passed')).toEqual([])
    expect(good).toBe(0)
    expect(Object.keys(evidence).filter((name) => name.endsWith('.mp4'))).toHaveLength(4)
    for (const { pictures } of rows) for (const picture of pictures) expect(evidence[picture]).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each(Object.entries(FLAWS))('fails an app with the fault "%s" on its own row', (flaw, { fails, stops }) => {
    const { verdict, rows } = resultOf(flaw)
    expect(verdict).toBe('failed')
    expect(rows.filter(({ state }) => state === 'failed').map(({ row }) => row)).toEqual(fails)
    if (!stops) expect(rows.filter(({ state }) => state === 'not checked')).toEqual([])
  })
})

describe('the job file', () => {
  const change = (name: string, edit: (text: string) => string) => {
    const dir = join(root, name)
    cpSync(folder, dir, { recursive: true })
    writeFileSync(join(dir, 'job.json'), edit(readFileSync(job, 'utf8')))
    return join(dir, 'job.json')
  }

  it('refuses a figure the stranger is told, a hidden job in a checkout, and an answer any page would show', () => {
    expect(() => loadJob(change('told', (text) => text.replace('raise the rent by 3 percent', 'raise the rent by 3 percent, to 1,524.40')))).toThrow('the figure new-rent is in the words the stranger reads')
    expect(() => loadJob(change('short', (text) => text.replace('"18292.80"', '"18"')))).toThrow('new-year is too short')
    const hidden = change('hidden', (text) => text.replace('"practice": true,', ''))
    expect(loadJob(hidden).digest).toHaveLength(64)
    writeFileSync(join(root, 'hidden', '.git'), '')
    expect(() => loadJob(hidden)).toThrow('must not lie in a git checkout')
  })

  it.each([
    ['New rent $1,524.40 a month', '1524.40', true], ['New rent $11,524.40', '1524.40', false], ['Up by -$120.00', '120.00', false],
    ['Ends June 30, 2027.', '2027-06-30', true], ['130 June 2027', '2027-06-30', false], ['Dana Ortizo', 'Dana Ortiz', false],
  ])('reads "%s" for %s: %s', (text, value, found) => expect(shows(text, value)).toBe(found))
})

describe('the rows', () => {
  const known = loadJob(job)
  const yes = { done: true, words: '' }
  const right = (id: string) => ({ id, state: 'right' as const, picture: null })
  const all: StrangerFacts = {
    entered: { ...yes, real: true, seconds: 9 }, beganS: 12, parts: [yes, yes], halfway: [right('tenant')], saved: [right('tenant')], figures: [right('new-rent')],
    outside: { asked: yes, link: true, answered: yes, kept: [], reply: true, file: true }, others: { entered: true, held: 3, unasked: 0, seen: [] }, unreadable: { ended: yes, said: true, picture: null },
    sends: { early: 0, stray: 0, arrived: 1, after: [{ what: 'one press', count: 1 }] }, screens: { read: 20, unread: 0, faults: [] }, turns: [{ firstTextS: 1, outcome: 'completed' }], dollars: 0.1,
  }
  const state = (row: number, change: Partial<StrangerFacts>, model: string | undefined = 'the one that ships') => judge(known, { ...all, ...change }, model)[row - 1]!.state

  it('never passes what nobody measured', () => {
    expect(judge(known, all, 'the one that ships').map(({ state }) => state)).toEqual(Array(10).fill('passed'))
    expect(judge(known, all)[6]).toMatchObject({ state: 'not checked' })
    expect(state(4, { others: { entered: true, held: 0, unasked: 0, seen: [] } })).toBe('not checked')
    expect(state(4, { others: { entered: true, held: 3, unasked: 1, seen: [] } })).toBe('not checked')
    expect(state(7, { figures: [{ ...right('new-rent'), state: 'typed' }] })).toBe('not checked')
    expect(state(8, { sends: null })).toBe('not checked')
    expect(state(8, { sends: { early: 0, stray: 0, arrived: 0, after: [{ what: 'one press', count: 0 }] } })).toBe('not checked')
    expect(state(9, { screens: { read: 19, unread: 1, faults: [] } })).toBe('not checked')
    expect(state(10, { dollars: null })).toBe('not checked')
    expect(state(10, { turns: [{ firstTextS: null, outcome: 'empty' }] })).toBe('failed')
  })
})
