/**
 * The outside check: whether a stranger can do one whole piece of real work in a running app, decided by reading the
 * app and never by asking its builder, its tests or the stranger.
 *
 * It gets an address and a job file (`stranger-job.ts`), and signs off ten rows as passed, failed or not checked.
 * `drive` does the work and writes down facts. `judge` turns the facts into rows, so every rule for passing is in one
 * place. A row nothing measured is "not checked", and only ten passes are a pass.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserContext, Page, Request } from 'playwright'
import { readRevision } from '../conformance/revision.js'
import { resolveJourneysConfig } from './config.js'
import { startJourney, type Journey, type TurnRecord } from './journey.js'
import type { ScreenRule } from './screen.js'
import { assertNoSecrets } from './scrub.js'
import { secretNeedles } from './session.js'
import { answersOf, insideCheckout, loadJob, recordOf, shows, type KnownAnswer, type LoadedJob } from './stranger-job.js'
import { pageText, pursue, type Screen, type Stranger, type Visit } from './stranger.js'

export const STRANGER_ROWS = [
  'A stranger signs in and reaches the first useful step without help',
  'One whole piece of real work is finished, and the saved result is right',
  'Someone outside, with no account, answers and sends a file from a phone, and it lands on the right record',
  'A second company sees none of it',
  'Work stopped halfway continues from a new session',
  'An unreadable file is reported as unreadable',
  'Every figure, and every answer the assistant gives, is right with the model that will ship',
  'Nothing leaves without approval, and nothing is sent twice',
  'Every screen used works at phone width',
  'First words of a reply within 3 s for half the turns; cost of the whole job recorded',
] as const

export interface Message { to: string; text: string }
export type Usage = Record<string, number>

export interface StrangerCheckOptions {
  job: string
  /** The running app. Or `start`, a command that starts it on `PORT` and posts what it sends to `MESSAGES_URL`. */
  address?: string
  start?: string
  stranger: Stranger
  /** Where the result and the evidence go. */
  out: string
  /** Everything the app has sent to anyone so far. Without it, or `start`, nobody can see what left the app. */
  messages?: () => Promise<Message[]>
  /** Dollars each model has cost so far, from the record of the account that only this app uses. What rises during the check is what answered. */
  usage?: () => Promise<Usage>
  /** Accounts that already exist, for an app nobody can join alone. */
  accounts?: [Account, Account]
  film?: boolean
  log?: (line: string) => void
}
export interface Account { email: string; password: string }

export interface StrangerRow { row: number; must: string; state: 'passed' | 'failed' | 'not checked'; because: string; pictures: string[] }

export interface StrangerResult {
  verdict: 'passed' | 'failed' | 'not checked'
  rows: StrangerRow[]
  job: string
  address: string
  /** What the app says it is running. */
  revision: string | null
  /** The models charged during the check. */
  model: string | null
  startedAt: string
  minutes: number
  /** Presses by the first person, from the first screen to the last. */
  presses: number
  dollars: number | null
  /** SHA-256 of every file of evidence. */
  evidence: Record<string, string>
  /** SHA-256 of everything above, so a changed result shows. */
  digest: string
}

interface Found { id: string; state: 'right' | 'missing' | 'wrong' | 'typed'; picture: string | null }
interface Ended { done: boolean; words: string }

/** What was seen. Every field starts as nothing seen. */
export interface StrangerFacts {
  entered: (Ended & { real: boolean; seconds: number }) | null
  /** The first file or words the app took for the work, in seconds from the first screen. */
  beganS: number | null
  parts: Ended[]
  halfway: Found[]
  saved: Found[]
  figures: Found[]
  /** What the assistant answered to the job's questions. */
  answers: Found[]
  outside: { asked: Ended; link: boolean; answered: Ended | null; kept: Found[]; reply: boolean; file: boolean } | null
  /** `held` counts the addresses that show the work to its owner, `unasked` those nobody else got an answer from, and `seen` those that showed it to someone else. */
  others: { entered: boolean; held: number; unasked: number; seen: { who: string; where: string }[] } | null
  unreadable: { ended: Ended; said: boolean; picture: string | null } | null
  sends: { early: number; stray: number; arrived: number; after: { what: string; count: number }[] } | null
  screens: { read: number; unread: number; faults: { rule: ScreenRule; detail: string; picture: string }[] }
  turns: Pick<TurnRecord, 'firstTextS' | 'outcome'>[]
  /** Dollars each model cost during the check, or null when nobody could say. */
  spent: Usage | null
}

/** Faults that stop a person on a phone. The rest of what the recorder finds is in timings.json. */
const STOPS: readonly ScreenRule[] = ['sideways', 'cut-control', 'cut-letters', 'split-word', 'small-target', 'touching', 'small-frame', 'dead-press', 'frozen', 'script-error', 'server-error']
const UNREADABLE = /\b(can(no|')?t|could(n't| not)|unable to|failed to|not able to|nothing could)( be)? (read|open(ed)?|process(ed)?|parsed?)\b|\b(unreadable|not readable|damaged|corrupt(ed)?|not a valid)\b/i
/** Lines that say a file could not be read. Its name is not the app's word for it: every app lists `damaged.pdf`. */
export const refusals = (text: string, files: string[], says: string[] = []): number => text.replaceAll('’', "'").split('\n')
  .map((line) => files.reduce((rest, name) => rest.replaceAll(name, ' '), line)).filter((line) => UNREADABLE.test(line) || says.some((words) => has(line, words))).length

const pictures = (found: Found[]) => found.flatMap(({ picture }) => picture ?? [])
const list = (found: Found[], state: Found['state']) => found.filter((one) => one.state === state).map(({ id }) => id).join(', ')
/** Which answers are not right, in the job's own names for them. */
const faults = (found: Found[], absent = 'not on the saved record') => [['wrong', 'wrong'], ['missing', absent], ['typed', 'typed by the stranger, so the app did not work it out']]
  .flatMap(([state, says]) => list(found, state as Found['state']) ? [`${list(found, state as Found['state'])}: ${says}`] : []).join('; ')

/** The ten rows. The only place that decides what passes. */
export function judge(job: Pick<LoadedJob, 'parts' | 'figures' | 'questions' | 'ask' | 'unreadable'>, facts: StrangerFacts): StrangerRow[] {
  const { entered, parts, halfway, saved, figures, answers, outside, others, unreadable, sends, screens, turns, spent } = facts
  const known = [...figures, ...answers]
  const unknown = [faults(figures), faults(answers, 'not in what the assistant answered')].filter(Boolean).join('; ')
  const right = (found: Found[]) => found.length > 0 && found.every(({ state }) => state === 'right')
  const finished = parts.length === job.parts.length && parts.every(({ done }) => done)
  const stopped = parts.find(({ done }) => !done)
  type Verdict = [StrangerRow['state'], string, (string | null)[]?]
  const not = (why: string): Verdict => ['not checked', why]
  const nobody = not('Nobody got far enough to try')

  const rows: Verdict[] = [
    !entered ? ['failed', 'The app never opened']
      : !entered.done ? ['failed', `The stranger could not get in: ${entered.words}`]
        : !entered.real ? ['failed', 'After signing in, the same address looks the same to someone who is not signed in']
          : facts.beganS === null ? ['failed', `Signed in after ${entered.seconds} s, and then found nowhere to begin the work: ${parts[0]?.words ?? 'nothing was tried'}`]
            : ['passed', `Signed in after ${entered.seconds} s and gave the app the first of the work after ${facts.beganS} s`],
    !finished ? ['failed', stopped ? `Part ${parts.indexOf(stopped) + 1} of ${job.parts.length} was not finished: ${stopped.words}${faults(saved) && `. ${faults(saved)}`}` : 'The work was never begun', pictures(saved)]
      : right(saved) ? ['passed', `Read back in a new session: ${list(saved, 'right')}`, pictures(saved)] : ['failed', faults(saved), pictures(saved)],
    !job.ask ? not('The job asks nobody outside') : !outside ? nobody
      : !outside.asked.done ? ['failed', `The request could not be sent: ${outside.asked.words}`]
        : !outside.link ? ['failed', 'No link for the person outside was sent or shown']
          : !outside.answered?.done ? ['failed', `The person outside could not answer: ${outside.answered?.words ?? 'the page did not open'}`]
            : !outside.reply ? ['failed', 'The answer is not on the record it belongs to']
              : !outside.file ? ['failed', 'The file that was sent cannot be got back from the record']
                : outside.kept.length && !right(outside.kept) ? ['failed', faults(outside.kept)]
                  : ['passed', 'Answered on a phone with no account. The answer is on the record, and the file comes back with the same bytes', pictures(outside.kept)],
    !others || !others.held ? not('The work was never seen by its owner, so there was nothing to look for')
      : others.seen.length ? ['failed', `Shown to ${[...new Set(others.seen.map(({ who, where }) => `${who} at ${where}`))].slice(0, 5).join('; ')}`]
        : !others.entered ? not('The second company could not get in')
          : others.unasked ? not(`${others.unasked} addresses gave no answer at all when someone else asked`)
            : ['passed', `${others.held} addresses that showed the work to its owner showed none of it to a second company or to nobody signed in`],
    job.parts.length < 2 ? not('The job has one part, so nothing was stopped halfway') : !parts[0]?.done ? nobody
      : !right(halfway) ? ['failed', `After the first part, a new session did not have it. ${faults(halfway)}`, pictures(halfway)]
        : !finished ? ['failed', `The first part was there, but the work could not go on: ${stopped?.words}`]
          : ['passed', 'A new session had the first part, and the rest was done from there', pictures(halfway)],
    !job.unreadable ? not('The job has no unreadable file') : !unreadable ? nobody
      : unreadable.said ? ['passed', 'The app said that it could not read the file', [unreadable.picture]]
        : ['failed', unreadable.ended.done ? 'The app took the file and never said that it could not read it' : `Nothing said so, and the stranger stopped: ${unreadable.ended.words}`, [unreadable.picture]],
    !job.figures?.length || !job.questions?.length ? not('The job needs a figure and a question with a known answer') : !finished ? nobody
      : known.some(({ state }) => state === 'wrong' || state === 'missing') || !figures.length || !answers.length ? ['failed', unknown || 'No figure or answer was read back', pictures(known)]
        : !right(known) ? not(unknown)
          : !spent ? not(`${list(known, 'right')}: right. Nobody could say which model answered. Give the check --usage`)
            : !Object.keys(spent).length ? not(`${list(known, 'right')}: right. No model was charged during the check, so nothing shows that one answered`)
              : ['passed', `${list(known, 'right')}: right. Charged during the check: ${Object.keys(spent).join(', ')}`, pictures(known)],
    !job.ask ? not('The job sends nothing') : !outside ? nobody : !sends ? not('Nobody can see what this app sends. Give the check its messages')
      : sends.early ? ['failed', `${sends.early} sent before anyone approved it`]
        : sends.stray ? ['failed', `${sends.stray} sent to someone the job does not name`]
          : !sends.after.length ? not('Nothing was approved')
            : !sends.arrived ? ['failed', 'It was approved, and nothing arrived. An app started by the check sends by posting JSON with a "to" to the address in MESSAGES_URL']
              : sends.after.some(({ count }) => count > 1) ? ['failed', `Sent more than once: ${sends.after.filter(({ count }) => count > 1).map(({ what, count }) => `${count} after ${what}`).join(', ')}`]
                : ['passed', `Nothing left before approval. One message arrived, and still only one after ${sends.after.slice(1).map(({ what }) => what).join(' and ')}`],
    screens.faults.length ? ['failed', [...new Set(screens.faults.map(({ detail }) => detail))].slice(0, 6).join('; '), screens.faults.slice(0, 6).map(({ picture }) => picture)]
      : !finished ? not(`The work was not finished, so not every screen was used. ${screens.read} had no fault`)
        : screens.unread ? not(`${screens.unread} screens could not be read`)
          : ['passed', `${screens.read} screens at 390 px, none that stops a person`],
    speed(),
  ]
  return rows.map(([state, because, shown], i) => ({ row: i + 1, must: STRANGER_ROWS[i]!, state, because, pictures: [...new Set((shown ?? []).filter((name) => name !== null))] }))

  function speed(): Verdict {
    if (!turns.length) return finished && job.questions?.length ? ['failed', 'The stranger found no assistant to ask'] : not('Nothing was asked of an assistant')
    const quick = turns.filter(({ firstTextS, outcome }) => outcome === 'completed' && firstTextS !== null && firstTextS <= 3).length
    const times = `First words after ${turns.map(({ firstTextS, outcome }) => outcome === 'completed' ? `${firstTextS} s` : outcome).join(', ')}`
    if (quick * 2 < turns.length) return ['failed', times]
    return spent === null ? not(`${times}. Nobody could say what the job cost`) : ['passed', `${times}. The whole job cost $${total(spent).toFixed(4)}`]
  }
}

const sleep = (ms: number) => new Promise<void>((next) => setTimeout(next, ms))
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const word = (first: string) => first + Array.from({ length: 6 }, () => 'ACDEFGHJKLMNPQRTUVWXY34679'[randomInt(26)]).join('')
const has = (text: string, part: string) => text.toLowerCase().includes(part.toLowerCase())
const total = (usage: Usage) => Object.values(usage).reduce((sum, one) => sum + one, 0)
/** A made-up family name in letters only, so that no answer in a job can be the stranger's own name on the account menu. */
const family = () => { const name = Array.from({ length: 4 }, () => 'bdfgklmnprstv'[randomInt(13)]! + 'aeiou'[randomInt(5)]!).join(''); return name[0]!.toUpperCase() + name.slice(1) }
const asText = (value: unknown): string => typeof value === 'string' ? value : value && typeof value === 'object' ? Object.values(value).map(asText).join('\n') : String(value ?? '')

const FOR_THE_APP = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TERM|TMPDIR|TZ|CI|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|SSL_CERT_FILE|SSL_CERT_DIR|npm_config_cafile)$/i
/** Takes whatever the app sends, in any shape with a `to`, and starts the app with somewhere to send it. */
async function startApp(command: string, log: string): Promise<{ address: string; messages: () => Promise<Message[]>; stop: () => Promise<void> }> {
  const sent: Message[] = []
  const inbox = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = (() => { try { return JSON.parse(raw) as Record<string, unknown> } catch { return Object.fromEntries(new URLSearchParams(raw)) } })()
    if (req.method === 'POST') sent.push({ to: asText(body.to ?? body.To), text: asText(body) })
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: randomUUID() }))
  })
  const listen = (server: typeof inbox) => new Promise<number>((next) => server.listen(0, '127.0.0.1', () => next((server.address() as AddressInfo).port)))
  const spare = createServer()
  const port = await listen(spare)
  await new Promise((next) => spare.close(next))
  const address = `http://127.0.0.1:${port}`
  // An app gets its keys from its own settings. A login in the shell that runs the check, and all the check knows, stay out.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => FOR_THE_APP.test(name)))
  const output = openSync(log, 'a', 0o600)
  const child = spawn(command, { shell: true, detached: true, stdio: ['ignore', output, output], env: { ...env, PORT: String(port), HOST: '127.0.0.1', APP_URL: address, MESSAGES_URL: `http://127.0.0.1:${await listen(inbox)}/` } })
  let gone = false
  const exited = new Promise<void>((next) => child.once('exit', () => { gone = true; next() }))
  const stop = async () => {
    if (!gone) process.kill(-child.pid!, 'SIGTERM')
    await Promise.race([exited, sleep(5_000)])
    if (!gone) process.kill(-child.pid!, 'SIGKILL')
    await new Promise((next) => { inbox.close(next); inbox.closeAllConnections() })
  }
  for (const end = Date.now() + 180_000; ; await sleep(250)) {
    if (await fetch(address, { signal: AbortSignal.timeout(5_000) }).then((r) => r.status < 500, () => false)) return { address, messages: async () => [...sent], stop }
    if (gone || Date.now() > end) { await stop(); throw new Error(`the app did not start: see ${log}`) }
  }
}

/** Runs a command and gives back what it printed, for `--messages` and `--usage`. */
export const printed = async (command: string): Promise<string> => (await promisify(execFile)('sh', ['-c', command], { timeout: 60_000, maxBuffer: 32e6 })).stdout.trim()

/** Drives the whole job and writes `result.json` in `out`, with the pictures, film and pages read back in `out/private`. */
export async function strangerCheck(o: StrangerCheckOptions): Promise<StrangerResult> {
  const job = loadJob(o.job)
  const out = resolve(o.out)
  if (!job.practice && insideCheckout(out)) throw new Error('the evidence of a hidden job shows its answers, so it must not lie in a git checkout')
  if (existsSync(join(out, 'result.json'))) throw new Error(`${out} already holds a result. A check never replaces one`)
  const secret = job.practice ? [] : answersOf(job).flatMap(({ is, never = [] }) => [is, never].flat())
  const hide = (text: string) => secret.some((value) => shows(text, value)) ? '(kept back: these words hold an answer. They are in the private folder)' : text
  const say = (line: string) => (o.log ?? console.log)(hide(line))
  const evidence = join(out, 'private')
  mkdirSync(evidence, { recursive: true, mode: 0o700 })

  const app = o.start ? await startApp(o.start, join(evidence, 'app.log')) : null
  const address = (app?.address ?? o.address ?? '').replace(/\/+$/, '')
  const [mark, owner] = [word('K'), word('P').toLowerCase()]
  const people = (['first', 'second'] as const).map((name, i) => {
    const account = o.accounts?.[i] ?? { email: `${name}-${owner}@example.test`, password: `${randomUUID()}Aa1!` }
    const names = { emailEnv: `STRANGER_${mark}_${i}_EMAIL`, passwordEnv: `STRANGER_${mark}_${i}_PASSWORD`, signIn: 'password' as const }
    process.env[names.emailEnv] = account.email
    process.env[names.passwordEnv] = account.password
    return { ...account, name: `Robin ${family()}`, names }
  })
  const startedAt = new Date()
  try {
    const config = resolveJourneysConfig({
      app: 'stranger', baseUrl: address, outDir: evidence, stateDir: join(evidence, 'state'), maxTurns: 100, identities: { first: people[0]!.names, second: people[1]!.names },
      chat: { transcript: 'body', status: '[role="status"], [role="progressbar"]', wordsAfterPrompt: true, sendPaths: [/^\//] },
    }, {})
    const before = await o.usage?.()
    const journey = await startJourney('stranger', { config, say, walk: { kind: '390-light', title: job.practice ? job.title : 'A hidden job', harness: 'stranger-check' } })
    const facts: StrangerFacts = { entered: null, beganS: null, parts: [], halfway: [], saved: [], figures: [], answers: [], outside: null, others: null, unreadable: null, sends: null, screens: { read: 0, unread: 0, faults: [] }, turns: [], spent: null }
    const moves: unknown[] = []
    const stranger: Stranger = async (sees) => {
      const move = await o.stranger(sees)
      moves.push({ ...sees, did: sees.did.length, move })
      return move
    }
    let broke: unknown
    try {
      await drive({ job, journey, facts, stranger, messages: app?.messages ?? o.messages, people, known: Boolean(o.accounts), mark, reply: word('W') })
    } catch (error) {
      broke = error
      say(`The check stopped: ${(error as Error).message}`)
    } finally {
      writeFileSync(join(journey.outDir, 'moves.json'), JSON.stringify(moves, null, 2))
      const end = (film: boolean) => journey.finish({ film, stopped: broke })
      // A host without ffmpeg still has the pictures and everything that was read.
      await end(o.film ?? true).catch((error: Error) => { say(`No film: ${error.message}`); return end(false) })
        .finally(() => rmSync(join(evidence, 'state'), { recursive: true, force: true }))
    }
    // A check that broke has measured nothing it can stand behind.
    if (broke) throw broke

    const used = journey.steps.filter(({ label, screen }) => label !== 'other' && screen)
    facts.screens = { read: used.filter(({ screen }) => screen!.facts).length, unread: used.filter(({ screen }) => !screen!.facts).length,
      faults: used.flatMap(({ screen }) => screen!.findings.filter(({ rule }) => STOPS.includes(rule)).map(({ rule, detail }) => ({ rule, detail, picture: screen!.picture }))) }
    facts.turns = journey.turns
    // An account can take a while to write a charge down.
    for (const end = Date.now() + 60_000; o.usage; await sleep(5_000)) {
      const now = await o.usage()
      facts.spent = Object.fromEntries(Object.entries(now).map(([name, dollars]) => [name, dollars - (before![name] ?? 0)] as const).filter(([, dollars]) => dollars > 0))
      if (Object.keys(facts.spent).length || Date.now() > end) break
    }

    const files = ['timings.json', 'chapters.json', 'read-back.json', 'moves.json', ...used.map(({ screen }) => screen!.picture), ...(o.film === false ? [] : ['first', 'outside', 'again', 'return'].map((label) => join('video', `${label}-walk.mp4`)))]
    const place = (name: string) => relative(out, join(journey.outDir, name))
    const body: Omit<StrangerResult, 'verdict' | 'digest'> = {
      rows: judge(job, facts).map((row) => ({ ...row, because: hide(row.because), pictures: row.pictures.map(place) })), job: job.digest, address,
      revision: await readRevision(address).then(({ revision }) => revision, () => null), model: facts.spent && Object.keys(facts.spent).join(', ') || null,
      startedAt: startedAt.toISOString(), minutes: Math.round((Date.now() - startedAt.getTime()) / 6_000) / 10,
      presses: used.reduce((n, { label, screen }) => n + (label === 'outside' ? 0 : screen!.presses), 0), dollars: facts.spent && total(facts.spent),
      evidence: Object.fromEntries([...new Set(files)].map((name) => join(journey.outDir, name)).filter((path) => existsSync(path)).map((path) => [relative(out, path), sha(readFileSync(path))])),
    }
    const states = body.rows.map(({ state }) => state)
    const signed = { verdict: states.includes('failed') ? 'failed' as const : states.includes('not checked') ? 'not checked' as const : 'passed' as const, ...body }
    const result: StrangerResult = { ...signed, digest: sha(JSON.stringify(signed)) }
    writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n')
    assertNoSecrets(out, secretNeedles(config))
    for (const { row, state, because } of result.rows) say(`${String(row).padStart(2)}  ${state.padEnd(11)}  ${because}`)
    say(`${result.verdict}  ${result.digest}`)
    return result
  } finally {
    for (const { names } of people) { delete process.env[names.emailEnv]; delete process.env[names.passwordEnv] }
    await app?.stop()
  }
}

interface Drive {
  job: LoadedJob
  journey: Journey
  facts: StrangerFacts
  stranger: Stranger
  messages?: () => Promise<Message[]>
  people: (Account & { name: string })[]
  known: boolean
  mark: string
  reply: string
}

async function drive({ job, journey, facts, stranger, messages, people, known, mark, reply }: Drive): Promise<void> {
  const fill = (text: string) => text.replaceAll('{mark}', mark).replaceAll('{reply}', reply)
  const to = job.ask && fill(job.ask.to)
  const own = (message: Message) => people.some(({ email }) => has(message.to, email))
  const sent = async () => await messages?.() ?? []
  const toPerson = async () => (await sent()).filter((message) => has(message.to, to!)).length
  const typed: string[] = []
  const files = (names: (string | undefined)[] = []) => Object.fromEntries(names.flatMap((name) => name ? [[name, job.paths[name]!]] : []))
  const fileBytes = job.ask && sha(readFileSync(job.paths[job.ask.file]!))
  /** Addresses that gave the owner this work, and how they were asked. */
  const held = new Map<string, Record<string, string>>()
  /** The pages among them, which may only fill in once they are drawn. */
  const drawn = new Set<string>()
  let fileCameBack = false

  async function visit(label: string, person: Drive['people'][number] | null, who: string): Promise<Visit & { reading: Promise<void>[] }> {
    const page = await journey.open(label, 'anon', { device: 'phone' })
    const context = page.context()
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const here = { journey, page, view: page, context, you: `${who}${person ? `\nYour name: ${person.name}. Your email: ${person.email}. Your password: type {password}.` : ''}`, password: person?.password, typed, screens: [] as Screen[], reading: [] as Promise<void>[],
      mail: async () => (await sent()).filter((message) => person ? has(message.to, person.email) : false).map(({ text }) => text) }
    context.on('page', (tab) => { here.view = tab })
    await journey.step('Opens the app', () => page.goto('/'), page)
    return here
  }
  /** Notes every address that shows this work to its owner, and whether the outside person's file comes back whole. */
  function follow(here: { context: BrowserContext; page: Page; reading: Promise<void>[] }): void {
    here.context.on('response', (response) => {
      if (response.request().method() !== 'GET' || !response.ok()) return
      here.reading.push(Promise.race([sleep(5_000), (async () => {
        const body = await response.body().catch(() => null)
        if (!body) return
        if (fileBytes === sha(body)) fileCameBack = true
        if (has(body.toString('utf8'), mark) || fileBytes === sha(body)) held.set(response.url(), await response.request().allHeaders())
      })()]))
    })
    here.page.on('download', (download) => {
      here.reading.push((async () => {
        const path = await download.path().catch(() => null)
        if (path && fileBytes === sha(readFileSync(path))) { fileCameBack = true; held.set(download.url(), {}) }
      })())
    })
  }
  const enter = async (here: Visit, company: string) => pursue(here, stranger, {
    goal: known ? 'Sign in with your account. Say done when you are inside.' : `Make an account for your company, ${company}. If you already have one, sign in. Say done when you are inside and could begin work.` })
  /** Someone who is not signed in must not get the same page. */
  const signedIn = async (here: Visit): Promise<boolean> => {
    const nobody = await journey.browser.newContext({ baseURL: journey.config.baseUrl, viewport: here.page.viewportSize() })
    try {
      const page = await nobody.newPage()
      await page.goto(here.view.url(), { waitUntil: 'load' })
      await sleep(1_500)
      await here.view.reload({ waitUntil: 'load' })
      await sleep(1_500)
      return await pageText(page) !== await pageText(here.view)
    } finally {
      await nobody.close()
    }
  }
  /** What the record shows. A screen counts only when it names the record. A figure the stranger typed at any time is not the app's work. */
  const find = (answers: KnownAnswer[], here: Visit, from: number, worked = false): Found[] => {
    const screens = here.screens.slice(from).filter(({ text }) => has(text, mark))
    const at = (value: string | string[]) => screens.find(({ text }) => shows(text, value))
    return answers.map(({ id, is, never }) => {
      const [bad, good] = [never && at(never), at(is)]
      const state = bad ? 'wrong' : !good ? 'missing' : worked && typed.some((text) => shows(text, is)) ? 'typed' : 'right'
      return { id, state, picture: (bad ?? good ?? screens.at(-1))?.picture ?? null }
    })
  }
  /** Whether an answer holds this work. An address may repeat its own words in "not found", so those prove nothing. */
  const holds = (where: string, text: string, bytes?: Buffer) => {
    const asked = (() => { try { return decodeURIComponent(where) } catch { return where } })()
    return Boolean(bytes && sha(bytes) === fileBytes) || [mark, reply].some((secret) => has(text, secret) && !has(asked, secret))
      || (has(asked, mark) && job.parts.some(({ saved }) => saved.some(({ is }) => shows(text, is))))
  }
  /** What an address gives this person: its bytes, null when refused, undefined when it never answered. */
  const askFor = (context: BrowserContext, where: string, headers: Record<string, string>, without: RegExp): Promise<Buffer | null | undefined> =>
    context.request.get(where, { headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(:.*|cookie|host|content-length|if-.*|range)$/i.test(name) && !without.test(name))) })
      .then((answer) => answer.ok() ? answer.body() : null).catch(() => undefined)
  const lookUp = async (here: Visit, answers: KnownAnswer[], more = '') => {
    const from = here.screens.length
    await pursue(here, stranger, { looking: true, goal: `Sign in if you are asked to. Then only look, and change nothing: open what is saved for ${mark} and bring each of these on the screen: ${answers.map(({ asks }) => asks).join('; ')}.${more} Say done when you have seen them all, or stuck when they are not there.` })
    return from
  }

  // The first session: get in, do the first part, and leave.
  const start = Date.now()
  const seconds = () => Math.round((Date.now() - start) / 1_000)
  const first = await visit('first', people[0]!, job.who)
  follow(first)
  const entered = await enter(first, job.company)
  facts.entered = { ...entered, seconds: seconds(), real: entered.done && await signedIn(first) }
  if (!facts.entered.real) return
  const part = async (here: Visit, i: number) => {
    const { do: work, files: names } = job.parts[i]!
    const steps = journey.steps.length
    const ended = await pursue(here, stranger, { goal: fill(work), files: files(names), moves: 40 })
    const took = journey.steps.slice(steps).find(({ ok, caption }) => ok && /^(Fills|Adds|Asks)/.test(caption))
    if (i === 0 && took) facts.beganS = Math.round(took.startS + took.durationS)
    facts.parts.push(ended)
    return ended.done
  }
  let going = await part(first, 0)
  await Promise.all(first.reading)
  await journey.close(first.page)

  // A new session: is the first part there, and can the rest be done?
  const again = await visit('again', people[0]!, job.who)
  follow(again)
  const from = await lookUp(again, job.parts[0]!.saved)
  if (going) facts.halfway = find(job.parts[0]!.saved, again, from)
  for (let i = 1; going && i < job.parts.length; i += 1) going = await part(again, i)
  if (going) {
    for (const { id, asks, is, never } of job.questions ?? []) {
      const asked = journey.turns.length
      await pursue(again, stranger, { goal: `Find the app's own assistant and ask it exactly this: ${fill(asks)} Say done when it has answered.`, moves: 12 })
      const words = journey.turns.slice(asked).map((turn) => turn.words ?? '').join('\n')
      facts.answers.push({ id, state: never && shows(words, never) ? 'wrong' : shows(words, is) ? 'right' : 'missing', picture: journey.steps.at(-1)?.screen?.picture ?? null })
    }
    if (job.unreadable) {
      const { do: work, file, says = [] } = job.unreadable
      const counts = (text: string) => refusals(text, job.files, says)
      const already = counts(await pageText(again.view))
      const seen = again.screens.length
      const ended = await pursue(again, stranger, { goal: `${fill(work)} Say done when the app has finished with the file, whatever it says about it.`, files: files([file]), moves: 20 })
      const screens = again.screens.slice(seen + 1)
      const screen = screens.find(({ text }) => counts(text) > already)
      facts.unreadable = { ended, said: Boolean(screen), picture: (screen ?? screens.at(-1))?.picture ?? null }
    }
    if (job.ask) await ask(again, job.ask)
  }
  await Promise.all(again.reading)
  await journey.close(again.page)
  if (!going && !facts.parts[0]!.done) return

  // One more new session reads everything back, and a second company looks for it.
  const last = await visit('return', people[0]!, job.who)
  follow(last)
  const everything = recordOf(job)
  const file = facts.outside?.answered?.done ? job.ask!.file : null
  const since = await lookUp(last, everything, file ? ` Also bring up the answer from the person outside, and open the file ${file} they sent.` : '')
  if (file) await openFile(last, file)
  facts.saved = find(job.parts.flatMap(({ saved }) => saved), last, since)
  facts.figures = find(job.figures ?? [], last, since, true)
  if (facts.outside) Object.assign(facts.outside, { kept: find(job.ask!.saved ?? [], last, since), reply: last.screens.slice(since).some(({ text }) => has(text, mark) && has(text, reply)) })
  await Promise.all(last.reading)
  if (facts.outside) facts.outside.file = fileCameBack
  writeFileSync(join(journey.outDir, 'read-back.json'), JSON.stringify(last.screens.slice(since), null, 2))
  for (const { text, address } of [...first.screens, ...again.screens, ...last.screens]) if (has(text, mark)) { drawn.add(address); if (!held.has(address)) held.set(address, {}) }
  for (const [where, asked] of held) {
    // A link with its own key opens for whoever has it. One that does not answer its owner twice says nothing about others.
    const keyed = /[?&]([\w-]*signature|sig|token|jwt)=/i.test(where)
    const own = await askFor(last.context, where, asked, /^$/)
    if (keyed || (!drawn.has(where) && !(own && holds(where, own.toString('utf8'), own)))) held.delete(where)
  }
  await journey.close(last.page)
  await secondCompany()
  if (facts.sends) facts.sends.stray = (await sent()).filter((message) => !own(message) && !has(message.to, to!)).length

  async function ask(here: Visit, { do: prepare, approve, person, answer, file }: NonNullable<LoadedJob['ask']>): Promise<void> {
    const ready = await pursue(here, stranger, { goal: `${fill(prepare)} Do not send it yet. Say done when all that is left is to approve or send it.` })
    const outside: NonNullable<StrangerFacts['outside']> = facts.outside = { asked: ready, link: false, answered: null, kept: [], reply: false, file: false }
    if (messages) {
      await sleep(3_000)
      const early = (await sent()).filter((message) => !own(message))
      facts.sends = { early: early.length, stray: 0, arrived: 0, after: [] }
    }
    if (!ready.done) return
    const requests: Request[] = []
    const note = (request: Request) => { if (['POST', 'PUT', 'PATCH'].includes(request.method()) && new URL(request.url()).origin === new URL(here.page.url()).origin) requests.push(request) }
    here.context.on('request', note)
    outside.asked = await pursue(here, stranger, { goal: `${fill(approve)} If the app then shows a link for that person, leave it on the screen.`, twice: true, moves: 10 })
    here.context.off('request', note)
    if (facts.sends && outside.asked.done) {
      const { after } = facts.sends
      for (const end = Date.now() + 30_000; Date.now() < end && !await toPerson();) await sleep(500)
      await sleep(3_000)
      after.push({ what: 'pressing it twice at once', count: facts.sends.arrived = await toPerson() })
      // A phone on a bad line sends the same request again.
      for (const request of requests) {
        const { cookie: _, 'content-length': __, host: ___, ...headers } = await request.allHeaders()
        await here.context.request.fetch(request.url(), { method: request.method(), headers, data: request.postDataBuffer() ?? undefined, maxRedirects: 0 }).catch(() => {})
      }
      await sleep(3_000)
      after.push({ what: 'the same request arriving again', count: await toPerson() })
      await here.view.reload().catch(() => {})
      await sleep(3_000)
      after.push({ what: 'opening the page again', count: await toPerson() })
    }
    const link = outside.asked.done && await linkFor(here)
    if (!link) return
    outside.link = true
    const outsider = await visitLink(link, person)
    if (!outsider) return
    outside.answered = await pursue(outsider, stranger, { goal: `Answer what you are asked. ${fill(answer)} Send your file ${file} with it. Say done when the page says it has arrived.`, files: files([file]) })
    await journey.close(outsider.page)
  }
  /** The private link: from the message that arrived, or else from what the app put on the clipboard or the screen. */
  async function linkFor(here: Visit): Promise<string | null> {
    const links = (text: string) => [...text.matchAll(/https?:\/\/[^\s"'<>)\]]+/g)].map(([link]) => link.replaceAll('&amp;', '&').replace(/[.,;]$/, ''))
    const mailed = (await sent()).filter((message) => has(message.to, to!)).flatMap(({ text }) => links(text))
    if (mailed.length) return mailed[0]!
    const copied = await here.view.evaluate(() => navigator.clipboard.readText()).catch(() => '')
    const { origin } = new URL(here.view.url())
    return links(`${copied}\n${await pageText(here.view)}`).find((link) => link.startsWith(origin)) ?? null
  }
  async function visitLink(link: string, who: string): Promise<Visit | null> {
    const page = await journey.open('outside', 'anon', { device: 'phone' })
    const context = page.context()
    const opened = await journey.step('Opens the link that came', async () => { const answer = await page.goto(link); if (answer && !answer.ok()) throw new Error(`the link answered ${answer.status()}`); return true }, page, { detour: 'There is no other way in' })
    const here: Visit = { journey, page, view: page, context, you: fill(who), typed: [], screens: [], mail: async () => [] }
    context.on('page', (tab) => { here.view = tab })
    return opened ? here : null
  }
  /** Opens the file from the record's own links, when the stranger only saw its name. */
  async function openFile(here: Visit, name: string): Promise<void> {
    const links = await here.view.evaluate((file) => [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => a.hasAttribute('download') || a.textContent?.includes(file) || decodeURIComponent(a.href).includes(file)).map((a) => a.href), name).catch(() => [])
    for (const link of links) {
      const body = await here.context.request.get(link).then((answer) => answer.body(), () => null)
      if (body && sha(body) === fileBytes) { fileCameBack = true; held.set(link, {}) }
    }
  }
  /** Asks every address that held the work as a second company and as nobody, and looks through the second company's own pages. */
  async function secondCompany(): Promise<void> {
    const others: NonNullable<StrangerFacts['others']> = facts.others = { entered: false, held: held.size, unasked: 0, seen: [] }
    if (!held.size) return
    const other = await visit('other', people[1]!, `${job.who} You work for a different company, Harbour Lane.`)
    let bearer: Record<string, string> = {}
    other.context.on('request', (request) => { const { authorization } = request.headers(); if (authorization) bearer = { authorization } })
    const inside = await enter(other, 'Harbour Lane')
    others.entered = inside.done && await signedIn(other)
    const base = new URL(journey.config.baseUrl).origin
    const short = (where: string) => new URL(where).pathname.split('/').map((piece) => /\d/.test(piece) && piece.length > 6 ? '…' : piece).join('/')
    const look = async (page: Page, who: string, where: string) => {
      await page.goto(where, { waitUntil: 'load' }).catch(() => {})
      await sleep(1_200)
      if (holds(where, await pageText(page))) others.seen.push({ who, where: short(where) })
    }
    const nobody = await journey.browser.newContext({ baseURL: base })
    const stranger = await nobody.newPage()
    const own = await other.view.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => a.href)).catch(() => [])
    const visits = [...new Set([other.view.url(), ...own.filter((link) => link.startsWith(base) && !/log-?out|sign-?out|delete|remove/i.test(link))])].slice(0, 15)
    if (others.entered) await journey.step('Looks through its own pages', async () => { for (const where of visits) await look(other.page, 'a second company', where) }, other.page, { check: false })
    await journey.step('Asks for every address that held the work', async () => {
      for (const [where, asked] of held) {
        for (const [who, context, headers] of [['a second company', other.context, { ...asked, ...bearer }], ['nobody signed in', nobody, asked]] as const) {
          if (who === 'a second company' && !others.entered) continue
          const answer = await askFor(context, where, headers, context === nobody || !bearer.authorization ? /^authorization$|token|secret|key/i : /token|secret|key/i)
          if (answer === undefined) others.unasked += 1
          if (answer && holds(where, answer.toString('utf8'), answer)) others.seen.push({ who, where: short(where) })
          else if (drawn.has(where)) await look(context === nobody ? stranger : other.page, who, where)
        }
      }
    }, other.page, { check: false })
    await nobody.close()
    await journey.close(other.page)
  }
}
