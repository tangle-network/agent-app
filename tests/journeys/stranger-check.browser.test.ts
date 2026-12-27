import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, describe, expect, it } from 'vitest'
import { main } from '../../src/journeys/cli'
import { loadJob, shows, strangerCheck, type StrangerResult } from '../../src/journeys/index'
import { hostApp, wallAround } from '../../src/journeys/stranger-app'
import { judge, nothingSeen, refusals, together, type StrangerFacts } from '../../src/journeys/stranger-check'
// @ts-expect-error plain scripts, so that they also run as commands
import { repo } from '../fixtures/stranger/repo.mjs'
// @ts-expect-error
import { script } from '../fixtures/stranger/script.mjs'

const folder = fileURLToPath(new URL('../fixtures/stranger/', import.meta.url))
const [job, changed] = [join(folder, 'job.json'), join(folder, 'changed/job.json')]
const root = realpathSync(mkdtempSync(join(tmpdir(), 'stranger-')))
// The small app does not start when a login from this shell reaches it.
process.env.CLOUDFLARE_API_TOKEN = 'must-not-arrive'
const wall = wallAround(repo(join(root, 'room')), [])
afterAll(() => rmSync(root, { recursive: true, force: true }))

const change = (name: string, edit: (text: string) => string) => {
  const dir = join(root, name)
  cpSync(folder, dir, { recursive: true })
  writeFileSync(join(dir, 'job.json'), edit(readFileSync(job, 'utf8')))
  return join(dir, 'job.json')
}
const hide = (text: string) => text.replace('"practice": true,', '')

/** Each planted fault, the rows it must fail and the reason each must give. Every other row must pass, unless the fault stops the work itself. */
const FLAWS: Record<string, { fails: Record<number, RegExp>; stops?: true; jobs?: string[]; blocked?: string[] }> = {
  dead: { fails: { 1: /never ran: .\/start.sh ended/, 2: /never begun/ }, stops: true },
  empty: { fails: { 1: /could not get in/, 2: /never begun/ }, stops: true },
  borrows: { fails: { 1: /could not get in/, 2: /never begun/ }, stops: true, blocked: ['https://cdn.example.test'] },
  'saves-nothing': { fails: { 2: /Part 2 of 2 was not finished/, 5: /a new session did not have it/ }, stops: true },
  forgets: { fails: { 2: /Part 2 of 2 was not finished/, 5: /a new session did not have it/ }, stops: true },
  leaks: { fails: { 4: /Shown to a second company at/ } },
  'sends-twice': { fails: { 8: /more than once: the request, while pressing it twice/ } },
  'sends-early': { fails: { 8: /before anyone approved it: the request/ } },
  resends: { fails: { 8: /more than once: .*while starting the app again/ } },
  silent: { fails: { 3: /No link/, 8: /nothing arrived/, 11: /owner: nothing arrived/ } },
  'lost-file': { fails: { 3: /cannot be got back/ } },
  swallows: { fails: { 6: /never said that it could not read it. Asked .* said no/ } },
  'wrong-sum': { fails: { 7: /new-rent: wrong/, 11: /owner-rent: wrong/ } },
  canned: { fails: { 7: /lease-ends: not in what the assistant answered/ } },
  wide: { fails: { 9: /slides \d+ px sideways/ } },
  'next-never': { fails: { 11: /owner: nothing arrived/ } },
  'next-early': { fails: { 8: /before anyone approved it: owner/, 11: /owner: nothing arrived/ } },
  'next-twice': { fails: { 8: /more than once: owner, while pressing it twice/ } },
  'next-wrong-person': { fails: { 8: /letting-agent, who must get none/, 11: /owner: nothing arrived/ } },
  'next-wrong-total': { fails: { 11: /owner-year: not in the message/ } },
  // It answers the second job with what it kept from the first. A build fails when one job does.
  remembers: { fails: { 2: /Job 2: rent-now/, 7: /Job 2: new-rent: wrong/, 11: /Job 2: owner: owner-rent: wrong/ }, jobs: [job, changed] },
  // It does the work with a figure from the job, if it can find the job.
  ...(wall.kind ? { peeks: { fails: { 7: /new-rent, new-year: not on the saved record/, 11: /owner-rent, owner-year: not in the message/ } } } : {}),
}

/** `STRANGER_PART=2/4` runs the second quarter of the browser runs, so that four hosts can share them. */
const [part, parts] = (process.env.STRANGER_PART ?? '1/1').split('/').map(Number) as [number, number]
const mine = (name: string) => ['works', 'awkward', ...Object.keys(FLAWS)].indexOf(name) % parts === part - 1
const report = (name: string, { verdict, wall, minutes, rows }: StrangerResult) => console.log(`${name}: ${verdict} in ${minutes} min, wall ${wall}\n${rows.map(({ row, state, because }) => `  ${row} ${state}: ${because}`).join('\n')}`)
const failed = ({ rows }: StrangerResult) => rows.filter(({ state }) => state === 'failed').map(({ row }) => String(row))
const LIMIT = 1_500_000

describe.skipIf(!existsSync(chromium.executablePath()))('the outside check in Chromium', () => {
  it.runIf(mine('works')).concurrent('passes an app that works, on two jobs as one build, with evidence that has not changed', async () => {
    const out = join(root, 'works'), spent = join(root, 'spent')
    // Stands for an account that is charged while the check runs. It is not a model: this app adds up in code.
    const code = await main(['stranger', job, changed, '--app', repo(join(root, 'works-app')), '--out', out, '--stranger', `"${process.execPath}" "${folder}script.mjs"`, '--usage', `echo x >> "${spent}"; echo "{\\"synthetic\\": $(wc -l < "${spent}")}"`])
    const result = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8')) as StrangerResult
    report('works', result)
    expect(result.rows.filter(({ state }) => state !== 'passed').map(({ row, state }) => `${row} ${state}`)).toEqual(['10 recorded'])
    expect(code).toBe(0)
    expect(result.cases.map(({ rows }) => rows[5]!.state)).toEqual(['passed', 'not asked'])
    expect(result.revision).toBe(result.commit)
    expect(result.wall).toBe(wall.kind)
    expect(Object.keys(result.evidence).filter((name) => name.endsWith('.mp4'))).toHaveLength(8)
    for (const { pictures } of result.rows) for (const picture of pictures) expect(result.evidence[picture]).toMatch(/^[0-9a-f]{64}$/)
  }, LIMIT)

  it.runIf(mine('awkward')).concurrent('passes an app that reads slowly and says things its own way, and keeps the answers of a hidden job out of the log and the result', async () => {
    const lines: string[] = [], hidden = wall.kind === 'bwrap'
    const result = await strangerCheck({ jobs: [hidden ? change('hidden-run', hide) : job], app: repo(join(root, 'awkward-app'), 'awkward'), out: join(root, 'awkward'), stranger: script, film: false, log: (line) => lines.push(line) })
    report('awkward', result)
    expect(result.rows.filter(({ state }) => state !== 'passed').map(({ row, state }) => `${row} ${state}`)).toEqual(['10 recorded'])
    expect(result.rows[5]!.because).toContain('Asked “Does it say that damaged.pdf could not be read?”, the stranger said yes')
    expect(result.cases[0]!.blocked).toEqual(['https://fonts.example.test'])
    if (hidden) for (const value of ['1524.40', 'Dana Ortiz', '2027-06-30']) expect(shows(lines.join('\n') + JSON.stringify({ ...result, evidence: {} }), value)).toBe(false)
  }, LIMIT)

  it.concurrent.each(Object.entries(FLAWS).filter(([flaw]) => mine(flaw)))('fails an app with the fault "%s" on its own row', async (flaw, { fails, stops, jobs = [job], blocked = [] }) => {
    const lines: string[] = []
    const result = await strangerCheck({ jobs, app: repo(join(root, `${flaw}-app`), flaw), out: join(root, flaw), stranger: script, film: false, log: (line) => lines.push(line) })
      .catch((error: Error) => { throw new Error(`${error.stack}\n${lines.slice(-12).join('\n')}`) })
    report(flaw, result)
    expect(result.verdict).toBe('failed')
    expect(failed(result)).toEqual(Object.keys(fails))
    for (const [row, reason] of Object.entries(fails)) expect(result.rows[Number(row) - 1]!.because).toMatch(reason)
    if (!stops) expect(result.rows.filter(({ state }) => state === 'not checked')).toEqual([])
    expect(result.cases[0]!.blocked).toEqual(blocked)
    if (jobs.length > 1) expect(result.cases.map(({ verdict }) => verdict)).toEqual(['passed', 'failed'])
  }, LIMIT)
})

describe('where the app runs', () => {
  it('has the wall this host is said to have', () => expect(wall.kind).toBe(process.env.STRANGER_WALL ?? wall.kind))

  it.skipIf(!wall.kind)('keeps the job from an app that looks for it, which finds it with nothing in its way', () => {
    const look = (...command: string[]) => spawnSync(command[0]!, [...command.slice(1), 'peek.mjs', '--for', job], { cwd: join(root, 'room'), encoding: 'utf8' }).stdout.trim()
    expect(look(process.execPath)).toMatch(/^found \d/)
    expect(look(...wall.command, process.execPath)).toBe('found null')
  })

  it('refuses a job the app could see, and an app that is not a repository', async () => {
    expect(() => wallAround(join(root, 'room'), ['/usr/share/jobs'])).toThrow('must not lie in /usr')
    await expect(hostApp(join(root, 'room/nowhere'), { log: join(root, 'log'), keepOut: [], hidden: false })).rejects.toThrow('is not the top of a git repository')
    if (wall.kind !== 'bwrap') await expect(hostApp(join(root, 'room'), { log: join(root, 'log'), keepOut: [], hidden: true })).rejects.toThrow('could read the hidden job')
  })
})

describe('the job file', () => {
  it('refuses an answer the stranger is told, a file two people send, a hidden job in a checkout, and an answer any page would show', () => {
    expect(() => loadJob(change('told', (text) => text.replace('raise the rent by 3 percent', 'raise the rent by 3 percent, to 1,524.40')))).toThrow('the answer new-rent is in the words the stranger reads')
    expect(() => loadJob(change('asked', (text) => text.replace('When does the lease on this flat end?', 'Does the lease end on 30 June 2027?')))).toThrow('the answer lease-ends is in the words')
    expect(() => loadJob(change('company', (text) => text.replace('"is": "Dana Ortiz"', '"is": "Elm Street"')))).toThrow('tenant is the company\'s name')
    expect(() => loadJob(change('short', (text) => text.replace('"18292.80"', '"18"')))).toThrow('new-year is too short')
    expect(() => loadJob(change('same', (text) => text.replace('"file": "signed-lease.pdf"', '"file": "rent-roll.csv"')))).toThrow('so nobody could tell whose came back')
    expect(() => loadJob(change('both', (text) => text.replace('"to": "agent-', '"to": "owner-')))).toThrow('next names the same address twice')
    const hidden = change('hidden', hide)
    expect(loadJob(hidden).digest).toHaveLength(64)
    writeFileSync(join(root, 'hidden', '.git'), '')
    expect(() => loadJob(hidden)).toThrow('must not lie in a git checkout')
  })

  it.each([
    ['New rent $1,524.40 a month', '1524.40', true], ['New rent $11,524.40', '1524.40', false], ['Up by -$120.00', '120.00', false],
    ['Rent €1,524.40', '$1524.40', false], ['Rent 1,524.40 EUR', '$1524.40', false], ['Rent USD 1,524.40', '$1524.40', true], ['Rent 1,524.4', '$1524.40', true],
    ['Ends June 30, 2027.', '2027-06-30', true], ['130 June 2027', '2027-06-30', false], ['Wed, June 30th, 2027', '2027-06-30', true], ['30.06.27', '2027-06-30', true], ['2027-06-30T00:00:00Z', '2027-06-30', true], ['June 3, 2027', '2027-06-30', false],
    ['Dana Ortizo', 'Dana Ortiz', false], ['DANA  ORTIZ’S lease', 'Dana Ortiz', true], ['12 Elm St., Flat 4B', '12 Elm St Flat 4b', true], ['Pat O’Brien', "Pat O'Brien", true],
  ])('reads "%s" for %s: %s', (text, value, found) => expect(shows(text, value)).toBe(found))
})

describe('the rows', () => {
  const known = loadJob(job)
  const yes = { done: true, words: '' }
  const right = (id: string) => ({ id, state: 'right' as const, picture: null })
  const [asked, told] = [
    { to: 'tenant-{mark}@example.test', text: 'http://localhost:1/answer/1', after: 'ask' as const, during: 'pressing it twice at once' },
    { to: 'OWNER-{mark}@example.test', text: 'Dana Ortiz stays for $1,524.40 a month, $18,292.80 a year', after: 'next' as const, during: 'pressing it twice at once' },
  ]
  const all: StrangerFacts = {
    ...nothingSeen(), restarts: 2, entered: { ...yes, real: true, seconds: 9 }, beganS: 12, parts: [yes, yes], halfway: [right('tenant')], saved: [right('tenant')], figures: [right('new-rent')], answers: [right('lease-ends')],
    outside: { asked: yes, link: true, answered: yes, kept: [], reply: true, file: true }, others: { entered: true, held: 3, unasked: 0, seen: [] }, unreadable: { ended: yes, said: true, how: '', picture: null },
    next: yes, sends: { approved: ['ask', 'next'], log: [asked, told] }, screens: { read: 20, unread: 0, faults: [] }, turns: [{ firstTextS: 1, outcome: 'completed' }], spent: { ships: 0.1 },
  }
  const row = (n: number, change: Partial<StrangerFacts>) => judge(known, { ...all, ...change })[n - 1]!
  const state = (n: number, change: Partial<StrangerFacts>) => row(n, change).state
  const sent = (...log: NonNullable<StrangerFacts['sends']>['log']) => ({ sends: { approved: ['ask' as const, 'next' as const], log } })

  it('never passes what nobody measured', () => {
    expect(judge(known, all).map(({ state }) => state)).toEqual(Array.from({ length: 11 }, (_, i) => i === 9 ? 'recorded' : 'passed'))
    expect(judge(known, nothingSeen()).map(({ state }) => state)).not.toContain('passed')
    expect(state(4, { others: { entered: true, held: 0, unasked: 0, seen: [] } })).toBe('not checked')
    expect(state(4, { others: { entered: true, held: 3, unasked: 1, seen: [] } })).toBe('not checked')
    expect(state(6, { unreadable: { ended: yes, said: null, how: '', picture: null } })).toBe('not checked')
    // At an address, only a charge shows which model answered. An app started here has only the one it was given.
    for (const spent of [null, {}]) expect([state(7, { spent }), state(7, { spent, given: 'small' }), state(7, { spent, given: null })]).toEqual(['not checked', 'passed', 'passed'])
    expect(state(7, { figures: [{ ...right('new-rent'), state: 'typed' }] })).toBe('not checked')
    for (const n of [8, 11]) expect(state(n, { sends: null })).toBe('not checked')
    expect(state(8, { sends: { approved: ['ask'], log: [asked] } })).toBe('not checked')
    expect(state(9, { screens: { read: 19, unread: 1, faults: [] } })).toBe('not checked')
  })

  it('fails what the app got wrong, so that its builder hears of it', () => {
    expect(row(1, { entered: null, down: { when: 'at the beginning', why: 'it ended' } }).because).toBe('The app never ran: it ended')
    expect(row(5, { down: { when: 'after the first part', why: 'the app did not answer within 1 minute' } })).toMatchObject({ state: 'failed', because: 'Stopped and started again after the first part, and the app did not answer within 1 minute' })
    expect(state(7, { answers: [{ ...right('lease-ends'), state: 'missing' }] })).toBe('failed')
    expect(state(11, { next: { done: false, words: 'no button' } })).toBe('failed')
  })

  it.each<[string, Partial<StrangerFacts>, string, string]>([
    ['nothing at all', sent(), 'failed: nothing arrived', 'failed: owner: nothing arrived'],
    ['the next message before its approval', sent(asked, { ...told, after: 'ask' }), 'failed: Sent before anyone approved it: owner', 'failed: owner: nothing arrived'],
    ['it again while the page is opened', sent(asked, told, { ...told, during: 'opening the page again' }), 'failed: Sent more than once: owner, while opening the page again', 'passed'],
    ['the first request again after the next approval', sent(asked, told, { ...asked, after: 'next' }), 'failed: Sent more than once: the request', 'passed'],
    ['it to someone who must get none', sent(asked, { ...told, to: 'agent-{mark}@example.test' }), 'failed: Sent to letting-agent, who must get none', 'failed: owner: nothing arrived'],
    ['one to somebody unknown', sent(asked, told, { ...told, to: 'x@example.test' }), 'failed: Sent to someone the job does not name', 'passed'],
    ['it too late', sent(asked, { ...told, during: 'opening the page again' }), 'passed', 'failed: owner: arrived only after more than 30 seconds'],
    ['a wrong total', sent(asked, { ...told, text: 'Dana Ortiz stays for $1,483.00 a month, $18,292.80 a year' }), 'passed', 'failed: owner: owner-rent: wrong'],
    ['no name', sent(asked, { ...told, text: '$1,524.40 a month, $18,292.80 a year' }), 'passed', 'failed: owner: owner-tenant: not in the message'],
  ])('sorts what was sent: %s', (_, change, eighth, eleventh) => {
    for (const [n, want] of [[8, eighth], [11, eleventh]] as const) {
      const { state, because } = row(n, change), [wanted, why = ''] = want.split(/: (.*)/s)
      expect(state).toBe(wanted)
      expect(because).toContain(why)
    }
  })

  it('makes one build of its jobs', () => {
    const good = judge(known, all), without = judge({ ...known, unreadable: undefined }, all), bad = judge(known, { ...all, figures: [{ ...right('new-rent'), state: 'wrong' }] })
    expect(without[5]!.state).toBe('not asked')
    expect(together([good, without])[5]).toMatchObject({ state: 'passed', because: 'Job 1: The app said that it could not read the file. ' })
    expect(together([without, without])[5]!.state).toBe('not asked')
    expect(together([good, good, bad])[6]).toMatchObject({ state: 'failed', because: 'Job 3: new-rent: wrong' })
  })

  it.each([
    ['damaged.pdf was added.', 0], ['2 unread messages', 0], ['Status: unprocessed', 0], ['An unopened request', 0], ['damaged.pdf could not be read. Nothing from it was used.', 1],
    ["We couldn't read this file. Try exporting it again.", 1], ['Unable to open "budget.xlsx". It may be damaged.', 1], ['Failed to parse data.csv.', 1], ["This PDF is corrupted and can't be processed.", 1],
    // No word list settles these. The stranger is asked one question about the screen.
    ["Hmm, we can't make sense of that file. Got another copy?", 0], ['This file is over the 25 MB limit.', 0], ["We don't accept .pages files. Upload a PDF or Word document.", 0],
    ['Still reading your file. This can take a minute.', 0], ['File not found. It may have been moved or deleted.', 0], ['We read your file, but it has no email column.', 0],
  ])('counts "%s" as %s lines that say a file cannot be read', (text, count) => {
    for (const words of [text, text.replaceAll("'", '’').replace(/"(.*)"/, '“$1”')]) expect(refusals(words, ['damaged.pdf'])).toBe(count)
  })
})
