import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { main } from '../../src/journeys/cli'
import { judgeStranger as judge, loadJob, shows, strangerCheck, type StrangerFacts, type StrangerResult } from '../../src/journeys/index'
import { refusals } from '../../src/journeys/stranger-check'
// @ts-expect-error a plain script, so that it also runs as a command
import { script } from '../fixtures/stranger/script.mjs'

const folder = fileURLToPath(new URL('../fixtures/stranger/', import.meta.url))
// It does not start when a login from this shell reaches it.
process.env.CLOUDFLARE_API_TOKEN = 'must-not-arrive'
const app = `test -z "$CLOUDFLARE_API_TOKEN" && exec "${process.execPath}" "${folder}app.mjs"`
const job = join(folder, 'job.json')
const root = mkdtempSync(join(tmpdir(), 'stranger-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Each planted fault, the rows it must fail and the reason each must give. Every other row must pass, unless the fault stops the work itself. */
const FLAWS: Record<string, { fails: Record<number, RegExp>; stops?: true }> = {
  empty: { fails: { 1: /could not get in/, 2: /never begun/ }, stops: true },
  'saves-nothing': { fails: { 2: /Part 2 of 2 was not finished/, 5: /a new session did not have it/ }, stops: true },
  leaks: { fails: { 4: /Shown to a second company at/ } },
  'sends-twice': { fails: { 8: /Sent more than once/ } },
  'sends-early': { fails: { 8: /before anyone approved/ } },
  silent: { fails: { 3: /No link/, 8: /nothing arrived/ } },
  'lost-file': { fails: { 3: /cannot be got back/ } },
  swallows: { fails: { 6: /never said that it could not read/ } },
  'wrong-sum': { fails: { 7: /new-rent: wrong/ } },
  canned: { fails: { 7: /lease-ends: not in what the assistant answered/ } },
  wide: { fails: { 9: /slides \d+ px sideways/ } },
  slow: { fails: { 10: /First words after [45]/ } },
}
/** Stands for an account that is charged while the check runs. It is not a model: this app adds up in code. */
const charged = () => { let calls = 0; return async () => ({ synthetic: (calls += 1) / 100 }) }

describe.skipIf(!existsSync(chromium.executablePath()))('the outside check in Chromium', () => {
  const results: Record<string, StrangerResult> = {}
  const broke: Record<string, string> = {}
  const resultOf = (name: string) => { if (!results[name]) throw new Error(`no result: ${broke[name]}`); return results[name] }
  let good = -1

  beforeAll(async () => {
    const runs = [
      async () => {
        good = await main(['stranger', job, '--start', app, '--out', join(root, 'good'), '--stranger', `"${process.execPath}" "${folder}script.mjs"`, '--usage', `echo x >> "${root}/spent"; echo "{\\"synthetic\\": $(wc -l < "${root}/spent")}"`]).catch((error: Error) => { broke.good = error.stack ?? error.message; return -1 })
        if (existsSync(join(root, 'good', 'result.json'))) results.good = JSON.parse(readFileSync(join(root, 'good', 'result.json'), 'utf8')) as StrangerResult
      },
      ...Object.keys(FLAWS).map((flaw) => async () => {
        const lines: string[] = []
        const run = strangerCheck({ job, start: `export FLAW=${flaw}; ${app}`, out: join(root, flaw), stranger: script, usage: charged(), film: false, log: (line) => lines.push(line) })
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
    expect(rows.filter(({ state }) => state === 'failed').map(({ row }) => String(row))).toEqual(Object.keys(fails))
    for (const [row, reason] of Object.entries(fails)) expect(rows[Number(row) - 1]!.because).toMatch(reason)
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

  it('refuses an answer the stranger is told, a file two people send, a hidden job in a checkout, and an answer any page would show', () => {
    expect(() => loadJob(change('told', (text) => text.replace('raise the rent by 3 percent', 'raise the rent by 3 percent, to 1,524.40')))).toThrow('the answer new-rent is in the words the stranger reads')
    expect(() => loadJob(change('asked', (text) => text.replace('When does the lease on this flat end?', 'Does the lease end on 30 June 2027?')))).toThrow('the answer lease-ends is in the words')
    expect(() => loadJob(change('company', (text) => text.replace('"is": "Dana Ortiz"', '"is": "Elm Street"')))).toThrow('tenant is the company\'s name')
    expect(() => loadJob(change('short', (text) => text.replace('"18292.80"', '"18"')))).toThrow('new-year is too short')
    expect(() => loadJob(change('same', (text) => text.replace('"file": "signed-lease.pdf"', '"file": "rent-roll.csv"')))).toThrow('so nobody could tell whose came back')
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
    entered: { ...yes, real: true, seconds: 9 }, beganS: 12, parts: [yes, yes], halfway: [right('tenant')], saved: [right('tenant')], figures: [right('new-rent')], answers: [right('lease-ends')],
    outside: { asked: yes, link: true, answered: yes, kept: [], reply: true, file: true }, others: { entered: true, held: 3, unasked: 0, seen: [] }, unreadable: { ended: yes, said: true, picture: null },
    sends: { early: 0, stray: 0, arrived: 1, after: [{ what: 'one press', count: 1 }] }, screens: { read: 20, unread: 0, faults: [] }, turns: [{ firstTextS: 1, outcome: 'completed' }], spent: { ships: 0.1 },
  }
  const state = (row: number, change: Partial<StrangerFacts>) => judge(known, { ...all, ...change })[row - 1]!.state

  it('never passes what nobody measured', () => {
    expect(judge(known, all).map(({ state }) => state)).toEqual(Array(10).fill('passed'))
    expect(state(7, { spent: null })).toBe('not checked')
    expect(state(7, { spent: {} })).toBe('not checked')
    expect(state(4, { others: { entered: true, held: 0, unasked: 0, seen: [] } })).toBe('not checked')
    expect(state(4, { others: { entered: true, held: 3, unasked: 1, seen: [] } })).toBe('not checked')
    expect(state(7, { figures: [{ ...right('new-rent'), state: 'typed' }] })).toBe('not checked')
    expect(state(8, { sends: null })).toBe('not checked')
    expect(state(9, { screens: { read: 19, unread: 1, faults: [] } })).toBe('not checked')
    expect(state(10, { spent: null })).toBe('not checked')
  })

  it('fails what the app got wrong, so that its builder hears of it', () => {
    expect(state(7, { answers: [{ ...right('lease-ends'), state: 'missing' }] })).toBe('failed')
    expect(state(8, { sends: { early: 0, stray: 0, arrived: 0, after: [{ what: 'one press', count: 0 }] } })).toBe('failed')
    expect(state(10, { turns: [{ firstTextS: null, outcome: 'empty' }] })).toBe('failed')
    expect(state(10, { turns: [] })).toBe('failed')
  })

  it.each([
    ['damaged.pdf was added.', 0], ['2 unread messages', 0], ['Status: unprocessed', 0], ['An unopened request', 0],
    ['damaged.pdf could not be read. Nothing from it was used.', 1], ['We can’t open this file', 1], ['This file is damaged', 1], ['Unable to process it', 1],
  ])('counts "%s" as %s lines that say a file cannot be read', (text, count) => expect(refusals(text, ['damaged.pdf'])).toBe(count))
})
