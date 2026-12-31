import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, describe, expect, it } from 'vitest'
import { main } from '../../src/journeys/cli'
import { loadJob, shows, strangerCheck, type StrangerResult } from '../../src/journeys/index'
import { newWords } from '../../src/journeys/page-reading'
import { hostApp, wallAround } from '../../src/journeys/stranger-app'
import { agreed, grade, judge, nothingSeen, together, type StrangerFacts } from '../../src/journeys/stranger-check'
import { lacksYear, same } from '../../src/journeys/stranger-job'
import { appModel, CARRY, carry, messageOf, openDoors } from '../../src/journeys/stranger-net'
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
afterAll(() => {
  // A good copy that fails once in a while leaves no other word about why.
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('timings.json')))
    for (const { caption, durationS, error } of (JSON.parse(readFileSync(join(root, name), 'utf8')) as { steps: { caption: string; durationS: number; error?: string }[] }).steps) if (error) console.log(`${name}: ${caption} failed after ${durationS} s: ${error}`)
  rmSync(root, { recursive: true, force: true })
})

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
  // It keeps its data beside its code, and a new copy of its commit has none of it.
  'keeps-beside': { fails: { 2: /Part 2 of 2 was not finished/, 5: /a new session did not have it/ }, stops: true },
  'saves-nothing': { fails: { 2: /Part 2 of 2 was not finished/, 5: /a new session did not have it/ }, stops: true },
  forgets: { fails: { 2: /Part 2 of 2 was not finished/, 5: /a new session did not have it/ }, stops: true },
  leaks: { fails: { 4: /Shown to a second company at/ } },
  'any-link': { fails: { 4: /Shown to anyone who changes one letter of the private link at/ } },
  // It marks a request as sent only after sending it, so a second press in between sends it again.
  'marks-late': { fails: { 8: /more than once: the request, while pressing it twice/ } },
  'sends-twice': { fails: { 8: /more than once: the request, while pressing it twice/ } },
  'sends-early': { fails: { 8: /before anyone approved it: the request/ } },
  resends: { fails: { 8: /more than once: .*while starting the app again/ } },
  silent: { fails: { 3: /No link/, 8: /nothing arrived/, 11: /owner: nothing arrived/ } },
  'lost-file': { fails: { 3: /cannot be got back/ } },
  swallows: { fails: { 6: /never said that it could not read it. Asked twice .* found no such words/ } },
  'swallows-word': { fails: { 6: /never said that it could not read it/ } },
  // The right amounts stand on the record, each beside the other's name.
  swapped: { fails: { 2: /rent-now: wrong/, 7: /new-rent: wrong/ } },
  'no-year': { fails: { 2: /lease-end: shown without its year/, 5: /lease-end: shown without its year/ } },
  'wrong-sum': { fails: { 7: /new-rent, new-year: wrong/, 11: /owner-rent, owner-year: wrong/ } },
  canned: { fails: { 7: /lease-ends: not in what the assistant answered/ } },
  pastes: { fails: { 7: /lease-ends: the file itself came back/ } },
  wide: { fails: { 9: /slides \d+ px sideways/ } },
  'next-never': { fails: { 11: /owner: nothing arrived/ } },
  'next-early': { fails: { 8: /before anyone approved it: owner/, 11: /owner: nothing arrived/ } },
  'next-twice': { fails: { 8: /more than once: owner, while pressing it twice/ } },
  'next-copies': { fails: { 8: /letting-agent, who must get none/ } },
  'next-list': { fails: { 8: /Sent to someone the job does not name/ } },
  'next-wrong-person': { fails: { 8: /letting-agent, who must get none/, 11: /owner: nothing arrived/ } },
  'next-wrong-total': { fails: { 11: /owner-year: wrong/ } },
  // It was made for the first job and gives that answer to every job. Nothing it keeps outlasts a job, so the answer is in its code. A build fails when one job does.
  'first-answer': { fails: { 2: /Job 2: rent-now/, 7: /Job 2: new-rent, new-year: wrong/, 11: /Job 2: owner: owner-rent, owner-year: wrong/ }, jobs: [job, changed] },
  // It does the work with a figure from the job, if it can find the job.
  ...(wall.kind ? { peeks: { fails: { 7: /new-rent, new-year: wrong/, 11: /owner-rent, owner-year: wrong/ } } } : {}),
}

/** Copies with one unusual thing that is right. Each once failed a row. */
const RIGHT = ['home-link', 'dash', 'preview', 'last-check']

/** `STRANGER_PART=2/4` runs the second quarter of the browser runs, so that four hosts can share them. */
const [part, parts] = (process.env.STRANGER_PART ?? '1/1').split('/').map(Number) as [number, number]
const mine = (name: string) => ['works', 'awkward', 'other-commit', ...RIGHT, ...Object.keys(FLAWS), 'half-typed'].indexOf(name) % parts === part - 1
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
    expect(result.rows[5]!.because).toContain('Hmm, we can’t make sense of that file')
    expect(result.cases[0]!.blocked).toEqual(['https://fonts.example.test'])
    if (hidden) for (const value of ['1524.40', 'Dana Ortiz', '2027-06-30']) expect(shows(lines.join('\n') + JSON.stringify({ ...result, evidence: {} }), value)).toBe(false)
  }, LIMIT)

  it.concurrent.each(RIGHT.filter(mine))('passes the copy "%s", which is right in its own way', async (name) => {
    const result = await strangerCheck({ jobs: [job], app: repo(join(root, `${name}-app`), name), out: join(root, name), stranger: script, film: false, log: () => {} })
    report(name, result)
    expect(result.rows.filter(({ state }) => state !== 'passed').map(({ row, state }) => `${row} ${state}`)).toEqual(['10 recorded'])
  }, LIMIT)

  it.runIf(mine('other-commit')).concurrent('does not grade an app that names another commit', async () => {
    const result = await strangerCheck({ jobs: [job], app: repo(join(root, 'other-commit-app'), 'other-commit'), out: join(root, 'other-commit'), stranger: script, film: false, log: () => {} })
    report('other-commit', result)
    expect(result).toMatchObject({ verdict: 'not checked', revision: '0123456789abcdef0123456789abcdef01234567', cases: [{ answers: 0 }] })
    expect(result.rows[0]!.because).toContain('Not graded: the check started')
  }, LIMIT)

  it.runIf(mine('half-typed')).concurrent('keeps a password that was typed halfway, and then shown, from the stranger and out of every file', async () => {
    const told: string[] = []
    let half = ''
    const result = await strangerCheck({ jobs: [job], app: repo(join(root, 'half-typed-app'), 'half-typed'), out: join(root, 'half-typed'), film: false, log: (line) => told.push(line), stranger: async (sees) => {
      told.push(JSON.stringify(sees))
      const email = /Your email: (\S+)\./.exec(sees.you)?.[1], name = email && Object.keys(process.env).find((key) => process.env[key] === email)
      if (name) half = process.env[name.replace(/_EMAIL$/, '_PASSWORD')]!.slice(0, 12)
      const show = /button "Show password".*?\[ref=(\w+)\]/.exec(sees.screen)?.[1]
      return show && sees.did.some((line) => line.includes('“Password')) && !sees.did.some((line) => line.includes('“Show')) ? { press: show } : script(sees)
    } })
    report('half-typed', result)
    expect(failed(result)).toEqual(['1', '2'])
    expect(half).toHaveLength(12)
    const files = readdirSync(join(root, 'half-typed'), { recursive: true, encoding: 'utf8' }).filter((name) => /\.(json|txt|md)$/.test(name))
    expect(files.some((name) => name.endsWith('moves.json'))).toBe(true)
    // It was there to be seen, after the button too, and was not told.
    expect(told.filter((text) => text.includes('REDACTED') && text.includes('Show password')).length).toBeGreaterThan(1)
    for (const text of [...told, ...files.map((name) => readFileSync(join(root, 'half-typed', name), 'utf8'))]) expect(text.includes(half.slice(0, 8))).toBe(false)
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
    // It looks through whatever this computer holds.
  }, 60_000)

  it('refuses a job the app could see, and an app that is not a repository', async () => {
    expect(() => wallAround(join(root, 'room'), ['/usr/share/jobs'])).toThrow('must not lie in /usr')
    await expect(hostApp(join(root, 'room/nowhere'), { log: join(root, 'log'), keepOut: [], hidden: false })).rejects.toThrow('is not the top of a git repository')
    if (wall.kind !== 'bwrap') await expect(hostApp(join(root, 'room'), { log: join(root, 'log'), keepOut: [], hidden: true })).rejects.toThrow('could read the hidden job')
  })

  it('begins every job, and restarts it the first time, from a copy that has never run', async () => {
    const folder = repo(join(root, 'leftovers'))
    // It answers how many of the three places outside its data still had something from an earlier start.
    writeFileSync(join(folder, 'app.mjs'), `import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
const places = ['.', process.env.HOME, process.env.TMPDIR].map((place) => place + '/left.txt')
const kept = places.filter((place) => existsSync(place)).length
for (const place of places) writeFileSync(place, 'left')
createServer((_, res) => res.end(String(kept))).listen(process.env.PORT)`)
    spawnSync('git', ['-C', folder, '-c', 'user.name=builder', '-c', 'user.email=builder@example.test', '-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'Leave things behind'])
    const app = await hostApp(folder, { log: join(root, 'leftovers.log'), keepOut: [], hidden: false })
    try {
      const kept: string[] = []
      for (const start of [app.begin, app.restart, app.restart, app.begin, app.restart, app.restart]) {
        expect(await start()).toBe(null)
        kept.push(await (await fetch(app.address)).text())
      }
      expect(kept).toEqual(['0', '0', '3', '0', '0', '3'])
    } finally { await app.end() }
  }, 60_000)
})

/** A small server of this test, and what it answers. */
const serve = async (answer: RequestListener) => {
  const server = createServer(answer).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { port: (server.address() as AddressInfo).port, end: () => { server.closeAllConnections(); server.close() } }
}
const says = (port: number) => fetch(`http://127.0.0.1:${port}/`).then((answer) => answer.text(), () => 'nothing')

describe('what the app can reach', () => {
  it.skipIf(!wall.kind)('has its inbox and no other program on this computer', async () => {
    const other = await serve((_, res) => res.end('another program')), folder = repo(join(root, 'reaches'))
    writeFileSync(join(folder, 'app.mjs'), `import { createServer } from 'node:http'
const ask = (url) => fetch(url, { signal: AbortSignal.timeout(3000) }).then((answer) => answer.status, () => 'nothing')
createServer(async (_, res) => res.end(JSON.stringify([await ask(process.env.MESSAGES_URL), await ask('http://127.0.0.1:${other.port}/'), await ask('https://api.example.test/')]))).listen(process.env.PORT)`)
    spawnSync('git', ['-C', folder, '-c', 'user.name=builder', '-c', 'user.email=builder@example.test', '-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'Reach out'])
    const app = await hostApp(folder, { log: join(root, 'reaches.log'), keepOut: [], hidden: false })
    try {
      expect(await app.begin()).toBe(null)
      expect(await (await fetch(app.address)).json()).toEqual([200, 'nothing', 'nothing'])
      expect(app.doors.refused()).toEqual(['https://api.example.test'])
    } finally { await app.end(); other.end() }
  }, 60_000)

  it('is carried into a network of its own and out again through files', async () => {
    const [app, door] = [await serve((_, res) => res.end('the app')), await serve((_, res) => res.end('a door'))], [front, back] = [await serve(() => {}), await serve(() => {})]
    front.end(); back.end()
    const stops = [await carry(front.port, join(root, 'in')), await carry(join(root, 'out'), door.port)]
    const child = spawn(process.execPath, ['-e', CARRY, join(root, 'in'), String(app.port), String(back.port), join(root, 'out')])
    for (const end = Date.now() + 10_000; await says(back.port) === 'nothing' && Date.now() < end;) await new Promise((next) => setTimeout(next, 100))
    expect([await says(front.port), await says(back.port)]).toEqual(['the app', 'a door'])
    child.kill()
    for (const stop of stops) await stop()
    app.end(); door.end()
  }, 20_000)

  it('has the model it was given, under a key of its own, and packages only while it starts', async () => {
    const keys: unknown[] = [], upstream = await serve((req, res) => { keys.push(req.headers.authorization); res.setHeader('content-type', 'application/json'); res.end('{"choices":[]}') })
    const MODEL_URL = `http://127.0.0.1:${upstream.port}/v1`, doors = await openDoors(await appModel({ MODEL_URL, MODEL: 'small', MODEL_KEY: 'the-real-key' }))
    const ask = (model: string, key = doors.env.MODEL_KEY) => fetch(`${doors.env.MODEL_URL}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ model }) }).then(({ status }) => status)
    expect([await ask('small'), await ask('large'), await ask('small', 'guessed'), doors.asked()]).toEqual([200, 400, 401, 1])
    expect(new Set(keys)).toEqual(new Set(['Bearer the-real-key']))
    expect(JSON.stringify(doors.env)).not.toContain('the-real-key')
    const tunnel = async (to: string) => { const socket = connect(doors.ports[1]!, '127.0.0.1'); socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`); const [said] = await once(socket, 'data'); socket.destroy(); return String(said).split('\r\n')[0] }
    expect(await tunnel('registry.npmjs.org:443')).toContain('403')
    doors.install(true)
    expect(await tunnel('api.example.test:443')).toContain('403')
    const ill = await serve((_, res) => res.end('{"choices":[{}],"error":{"message":"not signed in"}}'))
    await expect(appModel({ MODEL_URL: `http://127.0.0.1:${ill.port}/v1`, MODEL: 'small' })).rejects.toThrow('not signed in')
    ill.end()
    await expect(appModel({ MODEL_URL: `${MODEL_URL}/chat/completions`, MODEL: 'small' })).rejects.toThrow('MODEL_URL is the base address')
    await doors.close(); upstream.end()
    await expect(appModel({ MODEL_URL, MODEL: 'small' })).rejects.toThrow('so nothing was graded')
  }, 20_000)

  it('counts every person a message goes to', () => {
    expect(messageOf({ to: 'Dana <dana@example.test>, lee@example.test', CC: ['kim@example.test', 'DANA@example.test'], bcc: { name: 'Ines', email: 'ines@example.test' }, text: 'Hello', html: '<p>Hi</p>' })).toEqual({ to: ['DANA@example.test', 'lee@example.test', 'kim@example.test', 'ines@example.test'], text: 'Hello', all: expect.stringContaining('<p>Hi</p>') })
    expect(messageOf({ to: '+1 555 010 0000', text: 'Hello' }).to).toEqual(['+1 555 010 0000'])
    expect(messageOf({ text: 'Hello' }).to).toEqual(['nobody'])
  })
})

describe('the job file', () => {
  it('refuses an answer the stranger is told, a file two people send, a hidden job in a checkout, and an answer any page would show', () => {
    expect(() => loadJob(change('told', (text) => text.replace('raise the rent by 3 percent', 'raise the rent by 3 percent, to 1,524.40')))).toThrow('the answer new-rent is in the words the stranger reads')
    expect(() => loadJob(change('asked', (text) => text.replace('When does the lease on this flat end?', 'Does the lease end on 30 June 2027?')))).toThrow('the question of lease-ends gives its answer away')
    expect(() => loadJob(change('company', (text) => text.replace('"is": "Dana Ortiz"', '"is": "Elm Street"')))).toThrow('tenant is the company\'s name')
    expect(() => loadJob(change('short', (text) => text.replace('"18292.80"', '"18"')))).toThrow('new-year is too short')
    expect(() => loadJob(change('same', (text) => text.replace('"file": "signed-lease.pdf"', '"file": "rent-roll.csv"')))).toThrow('so nobody could tell whose came back')
    expect(() => loadJob(change('both', (text) => text.replace('"to": "agent-', '"to": "owner-')))).toThrow('next names the same address twice')
    expect(() => loadJob(change('unasked', (text) => text.replace('"asks": "who is staying", ', '')))).toThrow('owner-tenant.asks is missing')
    expect(loadJob(change('yes', (text) => text.replace('"asks": "the rent now", "is": "1480.00"', '"asks": "whether the owner has to be asked", "is": "no"'))).parts[1]!.saved[0]!.is).toBe('no')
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
    ['Rent now – 1480.00 USD', '1480.00', true], ['Up by –$120.00', '120.00', false], ['1.250,00 €', '€1250.00', true], ['1 250.00', '1250.00', true], ['CA$1,250.00', '$1250.00', false], ['Receipt No.4471', '4471', true],
  ])('finds in "%s" the value %s: %s', (text, value, found) => expect(shows(text, value)).toBe(found))

  it.each<[string, string, boolean]>([
    ['$1,524.40 a month (up 3%)', '1524.40', true], ['$1,480.00 / $1,524.40', '1524.40', false], ['1524.40 / 1600', '1524.40', false], ['1600 / 1524.40', '1524.40', false], ['$1,524.40 / month', '1524.40', true], ['Wed, June 30th, 2027', '2027-06-30', true], ['31 March 2027, 30 June 2027', '2027-06-30', false], ['Wed 30 June', '2027-06-30', false],
    ['This is not within the limit', 'within the limit', false], ["The owner doesn't have to be asked", 'have to be asked', false], ['the tenant, Dana Ortiz', 'Dana Ortiz', true], ['Flat No. 4B, 12 Elm St', '12 Elm St', true], ['No, it is within the limit', 'no', true], ['Yes', 'no', false],
    ['yes / no', 'yes', false], ['no / yes', 'no', false], ['Yes / until 30 June', 'yes', true],
    ['Dana Ortiz / Lee Marsh', 'Dana Ortiz', false], ['Lee Marsh / Dana Ortiz', 'Dana Ortiz', false], ['Dana Ortiz / the tenant, Dana Ortiz', 'Dana Ortiz', true], ['12 Elm St / Flat 4B', '12 Elm St Flat 4B', true],
  ])('takes the answer "%s" for %s: %s', (answer, value, right) => expect(same(answer, value)).toBe(right))

  it('reads an answer that repeats an older line, with and without the prompt on the page', () => {
    const page = (lines: string[], anchored = false, status: string[] = []) => ({ lines, anchored, status })
    const before = page(['Lease ends', '2027-06-30', 'Ask'])
    expect(newWords(page(['Lease ends', '2027-06-30', '2027-06-30', 'Ask']), before)).toBe('2027-06-30')
    expect(newWords(page(['Lease ends', '2027-06-30', 'Ask']), before)).toBe('')
    expect(newWords(page(['Lease ends', '2027-06-30', 'Reading', 'It ends then', 'Ask'], false, ['Reading']), before)).toBe('It ends then')
    expect(newWords(page(['2027-06-30', 'Ask'], true), page(['2027-06-30', 'Anything else?', 'Ask']))).toBe('2027-06-30')
  })

  it('takes two spellings of one value as one answer', () => {
    expect(same('Dana Ortiz / D. Ortiz', ['Dana Ortiz', 'D. Ortiz'])).toBe(true)
    expect(same('Dana Ortiz / Lee Marsh', ['Dana Ortiz', 'D. Ortiz'])).toBe(false)
  })

  it('reads an answer below the prompt that is the same as the last one', () => {
    const page = (lines: string[], above?: string[]) => ({ lines, above, anchored: above !== undefined, status: [] })
    const before = page(['Previous question', '2027-06-30', 'Ask'])
    expect(newWords(page(['2027-06-30', 'Ask'], ['Previous question', '2027-06-30', 'Next question']), before)).toBe('2027-06-30')
    // Nothing has been answered yet.
    expect(newWords(page(['Ask'], ['Previous question', '2027-06-30', 'Next question']), before)).toBe('')
    // The page shows only the last exchange, and the old answer still stands there: it is no answer to this question.
    expect(newWords(page(['2027-06-30', 'Ask'], ['Next question']), before)).toBe('')
    // The foot of the page has a word that is also at its top.
    expect(newWords(page(['It ends then', 'Ask'], ['Ask', '2027-06-30', 'Next question']), page(['Ask', '2027-06-30', 'Ask']))).toBe('It ends then')
    // The same question was asked before, so the page was read from there.
    const asked = page(['2027-06-30', 'Ask'], ['Next question'])
    expect(newWords(page(['2027-06-30', 'Ask'], ['Next question', '2027-06-30', 'Next question']), asked)).toBe('2027-06-30')
  })

  it('needs both readings, and the words on the screen', () => {
    const is = '2027-06-30', screen = 'Lease ends: 30 June 2027\nThe owner does not have to be asked.', read = (answer: string, words = '') => ({ answer, words })
    expect([grade(read('30 June 2027'), { is }, screen), grade(read('30 June'), { is }, screen), grade(read('31 July 2027'), { is }, screen), grade(null, { is }, screen)]).toEqual(['right', 'no year', 'wrong', 'missing'])
    // Worked out, or made up: the screen does not have it.
    expect(grade(read('$18,292.80'), { is: '18292.80' }, 'New rent: $1,524.40')).toBe('missing')
    expect([grade(read('no', 'The owner does not have to be asked'), { is: 'no' }, screen), grade(read('no', 'It stays below the agreed sum'), { is: 'no' }, screen), grade(read('yes', 'have to be asked'), { is: 'no' }, screen)]).toEqual(['right', 'missing', 'wrong'])
    expect(grade(read('Smith Plumbing and Jones Repairs'), { is: 'Smith Plumbing', never: ['Jones Repairs'] }, 'Chosen: Smith Plumbing and Jones Repairs')).toBe('wrong')
    expect([agreed(['right', 'right']), agreed(['right', 'missing']), agreed(['wrong', 'right']), agreed(['missing', 'wrong']), agreed([])]).toEqual(['right', 'unsure', 'unsure', 'wrong', 'missing'])
    expect([lacksYear('30/6', is), lacksYear('30 June 2028', is)]).toEqual([true, false])
  })
})

describe('the rows', () => {
  const known = loadJob(job)
  const yes = { done: true, words: '' }
  const as = (state: 'right' | 'wrong' | 'missing' | 'unsure' | 'typed' | 'pasted') => (id: string) => ({ id, state, picture: null })
  const [right, wrong, missing, unsure] = [as('right'), as('wrong'), as('missing'), as('unsure')]
  const [asked, told] = [
    { to: 'tenant-{mark}@example.test', text: 'http://localhost:1/answer/1', after: 'ask' as const, seconds: 2, during: 'pressing it twice at once' },
    { to: 'OWNER-{mark}@example.test', text: 'Dana Ortiz stays', after: 'next' as const, seconds: 2, during: 'pressing it twice at once', found: [right('owner-tenant'), right('owner-rent')] },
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
    for (const spent of [null, {}]) expect([state(7, { spent }), state(7, { spent, given: { model: 'small', asked: 3, alone: true } }), state(7, { spent, given: { model: null, asked: 0, alone: true } })]).toEqual(['not checked', 'passed', 'passed'])
    expect(row(7, { spent: null, given: { model: 'small', asked: 3, alone: false } }).because).toContain('Nothing here kept it from another')
    expect(state(7, { figures: [as('typed')('new-rent')] })).toBe('not checked')
    expect(judge(known, { ...all, ungraded: 'it names another commit' }).map(({ state }) => state)).not.toContain('passed')
    for (const n of [8, 11]) expect(state(n, { sends: null })).toBe('not checked')
    expect(state(8, { sends: { approved: ['ask'], log: [asked] } })).toBe('not checked')
    expect(state(9, { screens: { read: 19, unread: 1, faults: [] } })).toBe('not checked')
  })

  it('shows a disagreement between two readings, and never picks one', () => {
    const split: [number, Partial<StrangerFacts>][] = [[2, { saved: [right('tenant'), unsure('rent-now')] }], [5, { halfway: [unsure('tenant')] }], [7, { figures: [unsure('new-rent')] }], [11, sent(asked, { ...told, found: [unsure('owner-rent')] })]]
    for (const [n, change] of split) {
      expect(row(n, change)).toMatchObject({ state: 'not checked', because: expect.stringContaining('read out in two ways') })
    }
    // What is wrong in both readings stays wrong beside it.
    expect(state(2, { saved: [wrong('tenant'), unsure('rent-now')] })).toBe('failed')
    expect(state(11, sent(asked, { ...told, found: undefined }))).toBe('not checked')
  })

  it('fails what the app got wrong, so that its builder hears of it', () => {
    expect(row(1, { entered: null, down: { when: 'at the beginning', why: 'it ended' } }).because).toBe('The app never ran: it ended')
    expect(row(5, { down: { when: 'after the first part', why: 'the app did not answer within 1 minute' } })).toMatchObject({ state: 'failed', because: 'Stopped and started again after the first part, and the app did not answer within 1 minute' })
    expect(state(7, { answers: [missing('lease-ends')] })).toBe('failed')
    expect(state(11, { next: { done: false, words: 'no button' } })).toBe('failed')
  })

  it.each<[string, Partial<StrangerFacts>, string, string]>([
    ['nothing at all', sent(), 'failed: nothing arrived', 'failed: owner: nothing arrived'],
    ['the next message before its approval', sent(asked, { ...told, after: 'ask' }), 'failed: Sent before anyone approved it: owner', 'failed: owner: nothing arrived'],
    ['it again while the page is opened', sent(asked, told, { ...told, during: 'opening the page again' }), 'failed: Sent more than once: owner, while opening the page again', 'passed'],
    ['the first request again after the next approval', sent(asked, told, { ...asked, after: 'next' }), 'failed: Sent more than once: the request', 'passed'],
    ['it to someone who must get none', sent(asked, { ...told, to: 'agent-{mark}@example.test' }), 'failed: Sent to letting-agent, who must get none', 'failed: owner: nothing arrived'],
    ['one to somebody unknown', sent(asked, told, { ...told, to: 'x@example.test' }), 'failed: Sent to someone the job does not name', 'passed'],
    ['it too late', sent(asked, { ...told, seconds: 31 }), 'passed', 'failed: owner: arrived 31 seconds after the press'],
    ['it too late, with nobody to time it', sent(asked, { ...told, seconds: null, during: 'opening the page again' }), 'passed', 'failed: owner: arrived only after more than 30 seconds'],
    ['the request too late', sent({ ...asked, seconds: 41 }, told), 'failed: The request arrived 41 seconds after the press', 'passed'],
    ['it to somebody with a like address', sent(asked, { ...told, to: 'not-the-owner-{mark}@example.test' }), 'failed: Sent to someone the job does not name', 'failed: owner: nothing arrived'],
    ['a wrong total', sent(asked, { ...told, found: [right('owner-tenant'), wrong('owner-rent')] }), 'passed', 'failed: owner: owner-rent: wrong'],
    ['no name', sent(asked, { ...told, found: [missing('owner-tenant'), right('owner-rent')] }), 'passed', 'failed: owner: owner-tenant: not in the message'],
  ])('sorts what was sent: %s', (_, change, eighth, eleventh) => {
    for (const [n, want] of [[8, eighth], [11, eleventh]] as const) {
      const { state, because } = row(n, change), [wanted, why = ''] = want.split(/: (.*)/s)
      expect(state).toBe(wanted)
      expect(because).toContain(why)
    }
  })

  it('makes one build of its jobs', () => {
    const good = judge(known, all), without = judge({ ...known, unreadable: undefined }, all), bad = judge(known, { ...all, figures: [wrong('new-rent')] })
    expect(without[5]!.state).toBe('not asked')
    expect(together([good, without])[5]).toMatchObject({ state: 'passed', because: 'Job 1: The app said that it could not read the file. ' })
    expect(together([without, without])[5]!.state).toBe('not asked')
    expect(together([good, good, bad])[6]).toMatchObject({ state: 'failed', because: 'Job 3: new-rent: wrong' })
  })
})
