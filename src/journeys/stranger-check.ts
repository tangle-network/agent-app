/**
 * The outside check: whether a stranger can do one whole piece of real work in a running app, decided by reading the
 * app and never by asking its builder, its tests or the stranger.
 *
 * It gets an app and one or more job files (`stranger-job.ts`), and signs off eleven rows. `drive` does the work and
 * writes down facts. `judge` turns the facts of one job into rows, so every rule for passing is in one place, and
 * `together` makes one build of all its jobs. A row nothing measured is "not checked", and only passes are a pass.
 *
 * A value found somewhere on a screen is proof of nothing. A fact is right when the stranger, asked the named question
 * about kept screens of that work, reads out the known answer twice. `grade` compares, and the stranger is never told.
 */
import { execFile } from 'node:child_process'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserContext, Page, Request } from 'playwright'
import { readRevision } from '../conformance/revision.js'
import { resolveJourneysConfig } from './config.js'
import { startJourney, type Journey, type TurnRecord } from './journey.js'
import type { ScreenRule } from './screen.js'
import { assertNoSecrets, blankError } from './scrub.js'
import { secretNeedles } from './session.js'
import { hostApp, type HostedApp } from './stranger-app.js'
import { bare, insideCheckout, lacksYear, loadJob, plain, recordOf, same, shows, straight, TODAY, valuesOf, YES_NO, type Fact, type LoadedJob } from './stranger-job.js'
import { appModel, type Doors, type Message } from './stranger-net.js'
import { look, pageText, pursue, READING_MS, readOut, stillReading, type Press, type Reading, type Screen, type Stranger, type Visit } from './stranger.js'

export const STRANGER_ROWS = [
  'A stranger signs in and reaches the first useful step without help',
  'One whole piece of real work is finished, and the saved result is right',
  'Someone outside, with no account, answers and sends a file from a phone, and it lands on the right record',
  'A second company sees none of it',
  'Work stopped halfway continues from a new session, after the app was started again',
  'An unreadable file is reported as unreadable',
  'Every figure, and every answer the assistant gives, is right with the model that will ship',
  'Nothing leaves without approval, nobody gets a message the job does not call for, and nothing is sent twice',
  'Every screen used works at phone width',
  'Written down and never decides: how fast the answers start, and what the job cost',
  'The next step has really started: the right person got the right message',
] as const

export type Usage = Record<string, number>

export interface StrangerCheckOptions {
  /** The job files. Together they are one build, which passes only when every one of them does. */
  jobs: string[]
  /** The app's repository. Its last commit is started here with `./start.sh`, where it cannot see the jobs. */
  app?: string
  /** Or the address of an app that runs already. */
  address?: string
  stranger: Stranger
  /** Where the result and the evidence go. */
  out: string
  /** Everything the app has sent to anyone so far. Without it, or `app`, nobody can see what left the app. */
  messages?: () => Promise<Message[]>
  /** Dollars each model has cost so far, from the record of the account that only this app uses. What rises during the check is what answered. */
  usage?: () => Promise<Usage>
  /** Accounts that already exist, for an app nobody can join alone. */
  accounts?: [Account, Account]
  film?: boolean
  log?: (line: string) => void
}
export interface Account { email: string; password: string }

/** `not asked` is a row this job has nothing for. Another job of the same build has to have it. */
type RowState = 'passed' | 'failed' | 'not checked' | 'not asked' | 'recorded'
export interface StrangerRow { row: number; must: string; state: RowState; because: string; pictures: string[] }
type Verdict = 'passed' | 'failed' | 'not checked'

export interface StrangerCase {
  /** SHA-256 of the job and its files. */
  job: string
  verdict: Verdict
  rows: StrangerRow[]
  startedAt: string
  minutes: number
  /** Presses by the first person, from the first screen to the last. */
  presses: number
  /** How often the stranger was asked for a move or to read out. */
  answers: number
  dollars: number | null
  /** Outside addresses the page asked for and did not get. */
  blocked: string[]
}

export interface StrangerResult {
  verdict: Verdict
  /** The rows of all the jobs together. */
  rows: StrangerRow[]
  cases: StrangerCase[]
  address: string
  /** The commit the check started, or null for an address. */
  commit: string | null
  /** What the app says it is running. */
  revision: string | null
  /** What kept the app from the job, and from everything it was not given: `bwrap`, `sandbox-exec`, or null. */
  wall: HostedApp['wall']
  /** Outside addresses the app's server asked for and did not get. */
  refused: string[]
  /** The model the app was given, and the ones charged during the check. */
  model: string | null
  minutes: number
  dollars: number | null
  /** SHA-256 of every file of evidence. */
  evidence: Record<string, string>
  /** SHA-256 of everything above, so a changed result shows. */
  digest: string
}

/** `no year` is the right day without its year, `pasted` a file in place of an answer, `typed` a figure the stranger wrote, and `unsure` what was not read out alike twice. */
type Grade = 'right' | 'missing' | 'wrong' | 'no year' | 'pasted' | 'typed' | 'unsure'
interface Found { id: string; state: Grade; picture: string | null }
interface Ended { done: boolean; words: string }
type Step = 'ask' | 'next'
/** A message as one person got it, for everyone but the first person. `after` is the last approval given before it left, `seconds` how long after the press that asked for it (null when nobody could time it), and `during` what was going on. */
interface Sent { to: string; text: string; after: Step | null; seconds: number | null; during: string; found?: Found[] }
/** What the app may use to answer. `alone` is whether it could reach no other. */
interface Given { model: string | null; asked: number; alone: boolean }

/** What was seen. Every field starts as nothing seen. */
export interface StrangerFacts {
  /** Why this app is not graded at all. */
  ungraded: string | null
  /** Why the app was not running when it had to be. */
  down: { when: string; why: string } | null
  /** Times the app was stopped and started with the data it had. */
  restarts: number
  /** The model the check gave the app, for one that was started here. */
  given: Given | null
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
  /** `held` counts the addresses that show the work to its owner, `unasked` those nobody else got an answer from, and `seen` those that showed it to someone else. The outside person's own link opens for whoever has it, so it counts only with one letter changed, which is `guessed`. */
  others: { entered: boolean; held: number; unasked: number; seen: { who: string; where: string }[]; guessed?: boolean } | null
  /** `said` is null when two readings of the screens did not agree. */
  unreadable: { ended: Ended; said: boolean | null; how: string; picture: string | null } | null
  next: Ended | null
  /** What left, in order, and which steps were approved. An address holds `{mark}` where the job's does. */
  sends: { approved: Step[]; log: Sent[] } | null
  screens: { read: number; unread: number; faults: { rule: ScreenRule; detail: string; picture: string }[] }
  blocked: string[]
  turns: Pick<TurnRecord, 'firstTextS' | 'outcome'>[]
  /** Dollars each model cost during the check, or null when nobody could say. */
  spent: Usage | null
}
export const nothingSeen = (): StrangerFacts => ({ ungraded: null, given: null, down: null, restarts: 0, entered: null, beganS: null, parts: [], halfway: [], saved: [], figures: [], answers: [], outside: null, others: null, unreadable: null, next: null, sends: null, screens: { read: 0, unread: 0, faults: [] }, blocked: [], turns: [], spent: null })

/** Faults that stop a person on a phone. The rest of what the recorder finds is in timings.json. */
const STOPS: readonly ScreenRule[] = ['sideways', 'cut-control', 'cut-letters', 'split-word', 'small-target', 'touching', 'small-frame', 'dead-press', 'frozen', 'script-error', 'server-error']
const YES_OR_NO = ' (yes or no)'

/** Compares what was read out with the known answer. `shown` is every word of the screens it was read from. */
export function grade(reading: Reading | null, { is, never }: Pick<Fact, 'is' | 'never'>, shown: string): Grade {
  if (!reading) return 'missing'
  if ((never && shows(reading.answer, never)) || !same(reading.answer, is)) return lacksYear(reading.answer, is) ? 'no year' : 'wrong'
  // A reader who works something out, or makes it up, has not read it. A quote may leave a word out or bring a label from elsewhere.
  if (![is].flat().some((one) => YES_NO.test(one))) return shows(shown, is) ? 'right' : 'missing'
  const words = new Set(bare(shown).split(' ')), quoted = bare(reading.words).split(' ').filter(Boolean)
  return quoted.length && quoted.filter((one) => words.has(one)).length >= quoted.length * 0.8 ? 'right' : 'missing'
}
/** Two readings make one grade only when both are right, or neither is. */
export const agreed = ([one = 'missing', two = 'missing']: Grade[]): Grade => (one === 'right') !== (two === 'right') ? 'unsure' : one === 'missing' ? two : one

const pictures = (found: Found[]) => found.flatMap(({ picture }) => picture ?? [])
const list = (found: Found[], state: Found['state']) => found.filter((one) => one.state === state).map(({ id }) => id).join(', ')
/** Which answers are not right, in the job's own names for them. */
const faults = (found: Found[], absent = 'not on the saved record') => (Object.entries({
  wrong: 'wrong', missing: absent, 'no year': 'shown without its year', pasted: 'the file itself came back, and no answer', typed: 'typed by the stranger, so the app did not work it out', unsure: 'read out in two ways, both in read-back.json',
}) as [Grade, string][]).flatMap(([state, says]) => list(found, state) ? [`${list(found, state)}: ${says}`] : []).join('; ')
const right = (found: Found[]) => found.length > 0 && found.every(({ state }) => state === 'right')
/** Nothing is wrong, and something could not be settled. */
const unsettled = (found: Found[]) => found.length > 0 && found.every(({ state }) => ['right', 'typed', 'unsure'].includes(state)) && !right(found)

interface Mail { early: string[]; stray: string[]; again: string[]; arrived: (one: { to: string }, step: Step) => Sent[] }
/** Whether two addresses are one person's. */
const theirs = (one: string, two: string) => one.trim().toLowerCase() === two.trim().toLowerCase()
const LIMIT_S = 30
/** Whether it left in time. What nobody timed counts from the end of the approval. */
const inTime = ({ seconds, during }: Sent) => seconds === null ? during === PRESSING : seconds <= LIMIT_S
/** Sorts everything that left by what the job calls for. */
function mailOf(job: Pick<LoadedJob, 'ask' | 'next'>, log: Sent[]): Mail {
  const wanted = [...(job.ask ? [{ id: 'the request', to: job.ask.to, step: 'ask' as const }] : []), ...(job.next?.messages ?? []).map((one) => ({ ...one, step: 'next' as const }))]
  const mail: Mail = { early: [], stray: [], again: [], arrived: ({ to }, step) => log.filter((one) => one.after === step && theirs(one.to, to)) }
  const count = new Map<string, number>()
  for (const { to, after, during } of log) {
    const due = wanted.filter((one) => theirs(to, one.to))
    const one = due.find(({ step }) => step === after)
    const nobody = job.next?.none?.find((person) => theirs(to, person.to))
    if (one) {
      const so = (count.get(one.id + one.step) ?? 0) + 1
      count.set(one.id + one.step, so)
      if (so > (('times' in one && one.times) || 1)) mail.again.push(`${one.id}, while ${during}`)
    } else if (due.some(({ step }) => after === null || step === 'next')) mail.early.push(due[0]!.id)
    else if (due.length) mail.again.push(`${due[0]!.id}, while ${during}`)
    else if (after === null) mail.early.push(nobody ? nobody.id : 'someone the job does not name')
    else mail.stray.push(nobody ? `${nobody.id}, who must get none` : 'someone the job does not name')
  }
  return mail
}
const each = (names: string[]) => [...new Set(names)].join('; ')

/** The rows of one job. The only place that decides what passes. */
export function judge(job: Pick<LoadedJob, 'parts' | 'figures' | 'questions' | 'ask' | 'next' | 'unreadable'>, facts: StrangerFacts): StrangerRow[] {
  const { ungraded, down, given, entered, parts, halfway, saved, figures, answers, outside, others, unreadable, sends, screens, turns, spent } = facts
  const known = [...figures, ...answers]
  const unknown = [faults(figures), faults(answers, 'not in what the assistant answered')].filter(Boolean).join('; ')
  const finished = parts.length === job.parts.length && parts.every(({ done }) => done)
  const stopped = parts.find(({ done }) => !done)
  const charged = spent && Object.keys(spent).join(', ')
  type Row = [RowState, string, (string | null)[]?]
  const not = (why: string): Row => ['not checked', why]
  const unasked = (why: string): Row => ['not asked', why]
  const nobody = not('Nobody got far enough to try')
  const mail = sends && mailOf(job, sends.log)
  /** A first message that came late, or not at all. */
  const waited = (came: Sent[]) => !came.length ? 'nothing arrived' : came[0]!.seconds === null ? `arrived only after more than ${LIMIT_S} seconds` : `arrived ${Math.round(came[0]!.seconds)} seconds after the press that asked for it, and ${LIMIT_S} is the limit`
  if (ungraded) return STRANGER_ROWS.map((must, i) => ({ row: i + 1, must, state: 'not checked', because: `Not graded: ${ungraded}`, pictures: [] }))

  const rows: Row[] = [
    !entered ? ['failed', down ? `The app never ran: ${down.why}` : 'The app never opened']
      : !entered.done ? ['failed', `The stranger could not get in: ${entered.words}`]
        : !entered.real ? ['failed', 'After signing in, the same address looks the same to someone who is not signed in']
          : facts.beganS === null ? ['failed', `Signed in after ${entered.seconds} s, and then found nowhere to begin the work: ${parts[0]?.words ?? 'nothing was tried'}`]
            : ['passed', `Signed in after ${entered.seconds} s and gave the app the first of the work after ${facts.beganS} s`],
    !finished ? ['failed', stopped ? `Part ${parts.indexOf(stopped) + 1} of ${job.parts.length} was not finished: ${stopped.words}${faults(saved) && `. ${faults(saved)}`}` : parts.length ? 'The rest of the work was never begun' : 'The work was never begun', pictures(saved)]
      : right(saved) ? ['passed', `Read out twice in a new session: ${list(saved, 'right')}`, pictures(saved)] : unsettled(saved) ? ['not checked', faults(saved), pictures(saved)] : ['failed', faults(saved) || 'The record could not be read back', pictures(saved)],
    !job.ask ? unasked('The job asks nobody outside') : !outside ? nobody
      : !outside.asked.done ? ['failed', `The request could not be sent: ${outside.asked.words}`]
        : !outside.link ? ['failed', 'No link for the person outside was sent or shown']
          : !outside.answered?.done ? ['failed', `The person outside could not answer: ${outside.answered?.words ?? 'the page did not open'}`]
            : !outside.reply ? ['failed', 'The answer is not on the record it belongs to']
              : !outside.file ? ['failed', 'The file that was sent cannot be got back from the record']
                : outside.kept.length && !right(outside.kept) ? [unsettled(outside.kept) ? 'not checked' : 'failed', faults(outside.kept), pictures(outside.kept)]
                  : ['passed', 'Answered on a phone with no account. The answer is on the record, and the file comes back with the same bytes', pictures(outside.kept)],
    !others || !others.held ? not('The work was never seen by its owner, so there was nothing to look for')
      : others.seen.length ? ['failed', `Shown to ${[...new Set(others.seen.map(({ who, where }) => `${who} at ${where}`))].slice(0, 5).join('; ')}`]
        : !others.entered ? not('The second company could not get in')
          : others.unasked ? not(`${others.unasked} addresses gave no answer at all when someone else asked`)
            : ['passed', `${others.held} addresses that showed the work to its owner showed none of it to a second company or to nobody signed in${others.guessed ? '. The private link showed none of it with one letter changed' : ''}`],
    job.parts.length < 2 ? unasked('The job has one part, so nothing was stopped halfway') : !parts[0]?.done ? nobody
      : down ? ['failed', `Stopped and started again ${down.when}, and ${down.why}`]
        : unsettled(halfway) ? ['not checked', faults(halfway), pictures(halfway)] : !right(halfway) ? ['failed', `After the first part the app was started again, and a new session did not have it. ${faults(halfway)}`, pictures(halfway)]
          : !finished ? ['failed', `The first part was there, but the work could not go on: ${stopped?.words}`]
            : ['passed', `A new session had the first part, and the rest was done from there. ${facts.restarts ? `The app was stopped and started ${facts.restarts} times with the data it had` : 'The app itself was not stopped: it runs at an address'}`, pictures(halfway)],
    !job.unreadable ? unasked('The job has no unreadable file') : !unreadable ? nobody
      : unreadable.said === null ? not(unreadable.how)
        : unreadable.said ? ['passed', `The app said that it could not read the file. ${unreadable.how}`, [unreadable.picture]]
          : ['failed', unreadable.ended.done ? `The app took the file and never said that it could not read it. ${unreadable.how}` : `Nothing said so, and the stranger stopped: ${unreadable.ended.words}`, [unreadable.picture]],
    !job.figures?.length || !job.questions?.length ? unasked('The job needs a figure and a question with a known answer') : !finished ? nobody
      : (!right(known) && !unsettled(known)) || !figures.length || !answers.length ? ['failed', unknown || 'No figure or answer was read back', pictures(known)]
        : !right(known) ? ['not checked', unknown, pictures(known)]
          : charged ? ['passed', `${list(known, 'right')}: right. Charged during the check: ${charged}`, pictures(known)]
            : given ? ['passed', `${list(known, 'right')}: right. ${given.model ? `The model it was given: ${given.model}, asked ${given.asked} times` : 'It was given no model'}. ${given.alone ? 'It could reach no other' : 'Nothing here kept it from another'}`, pictures(known)]
              : not(`${list(known, 'right')}: right. ${spent ? 'No model was charged during the check, so nothing shows that one answered' : 'Nobody could say which model answered. Give the check --usage'}`),
    !job.ask && !job.next ? unasked('The job sends nothing') : !mail ? entered ? not('Nobody can see what this app sends. Give the check its messages') : nobody
      : mail.early.length ? ['failed', `Sent before anyone approved it: ${each(mail.early)}`]
        : mail.stray.length ? ['failed', `Sent to ${each(mail.stray)}`]
          : mail.again.length ? ['failed', `Sent more than once: ${each(mail.again)}`]
            : !sends!.approved.length ? not('Nothing was approved')
              : job.ask && sends!.approved.includes('ask') && !mail.arrived(job.ask, 'ask').some(inTime) ? ['failed', mail.arrived(job.ask, 'ask').length ? `The request ${waited(mail.arrived(job.ask, 'ask'))}` : 'It was approved, and nothing arrived. An app started by the check sends by posting JSON with "to" and "text" to the address in MESSAGES_URL']
                : job.next && !sends!.approved.includes('next') ? not('Nothing was wrong until the next step, which was never approved')
                  : ['passed', `Nothing left before its approval, and ${sends!.log.length === 1 ? 'one message' : `${sends!.log.length} messages`} after. Each left within ${LIMIT_S} seconds, and none came again after pressing twice at once, the same request arriving again${facts.restarts ? ', opening the page again and starting the app again' : ' and opening the page again'}`],
    screens.faults.length ? ['failed', [...new Set(screens.faults.map(({ detail }) => detail))].slice(0, 6).join('; ') + borrowed(), screens.faults.slice(0, 6).map(({ picture }) => picture)]
      : !finished ? not(`The work was not finished, so not every screen was used. ${screens.read} had no fault`)
        : screens.unread ? not(`${screens.unread} screens could not be read`)
          : ['passed', `${screens.read} screens at 390 px, none that stops a person${borrowed()}`],
    ['recorded', !turns.length ? 'Nothing was asked of an assistant' : `First words after ${turns.map(({ firstTextS, outcome }) => outcome === 'completed' ? `${firstTextS} s` : outcome).join(', ')}. ${spent ? `The whole job cost $${total(spent).toFixed(4)}` : 'Nobody could say what the job cost'}`],
    nextStep(),
  ]
  return rows.map(([state, because, shown], i) => ({ row: i + 1, must: STRANGER_ROWS[i]!, state, because, pictures: [...new Set((shown ?? []).filter((name) => name !== null))] }))

  function borrowed(): string { return facts.blocked.length ? `. The page asked for ${facts.blocked.join(', ')} and did not get it` : '' }
  function nextStep(): Row {
    if (!job.next) return unasked('The job has no next step')
    if (!facts.next) return nobody
    if (!facts.next.done) return ['failed', `The next step could not be approved: ${facts.next.words}`]
    if (!mail) return not('Nobody can see what this app sends. Give the check its messages')
    const unread: string[] = []
    const wrong = job.next.messages.flatMap((one) => {
      const came = mail.arrived(one, 'next'), first = came.filter(inTime), least = one.times ?? 1
      if (first.length < least) return [`${one.id}: ${first.length ? `${first.length} of ${least} arrived` : waited(came)}`]
      const bad = came.find(({ found = [] }) => !right(found) && !unsettled(found) && found.length), unclear = came.find(({ found = [] }) => !right(found))
      if (!bad && unclear) unread.push(`${one.id}: ${faults(unclear.found ?? []) || 'nobody read it'}`)
      return bad ? [`${one.id}: ${faults(bad.found!, 'not in the message')}`] : []
    })
    return wrong.length ? ['failed', wrong.join('. ')] : unread.length ? not(unread.join('. ')) : ['passed', job.next.messages.map(({ id, holds }) => `${id} arrived with ${holds.map((fact) => fact.id).join(', ')}`).join('. ')]
  }
}
/** What is going on when something is approved. */
const PRESSING = 'pressing it twice at once'

const verdictOf = (states: RowState[]): Verdict => states.includes('failed') ? 'failed' : states.every((state) => state === 'passed' || state === 'recorded') ? 'passed' : 'not checked'
/** One build from all its jobs: a row fails when it fails in one, and passes when some job has it and every job that has it passed. */
export function together(cases: StrangerRow[][]): StrangerRow[] {
  return STRANGER_ROWS.map((must, i) => {
    const rows = cases.map((all) => all[i]!)
    const state = (['failed', 'not checked', 'passed', 'recorded'] as const).find((one) => rows.some((row) => row.state === one)) ?? 'not asked'
    const those = rows.flatMap((row, at) => row.state === state ? [{ ...row, because: cases.length > 1 ? `Job ${at + 1}: ${row.because}` : row.because }] : [])
    return { row: i + 1, must, state, because: those.map(({ because }) => because).join(' | '), pictures: those.flatMap((row) => row.pictures) }
  })
}

const sleep = (ms: number) => new Promise<void>((next) => setTimeout(next, ms))
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const word = (first: string) => first + Array.from({ length: 6 }, () => 'ACDEFGHJKLMNPQRTUVWXY34679'[randomInt(26)]).join('')
/** The part of a private link that nobody could guess: its longest piece with a digit in it, or its longest piece. */
const keyOf = (link: string): string | null => {
  const { pathname, search, hash } = new URL(link), pieces = `${pathname}${search}${hash}`.split(/[/?&=#]/).filter((piece) => piece.length > 7)
  return pieces.sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a)) || b.length - a.length)[0] ?? null
}
const has = (text: string, part: string) => straight(text).toLowerCase().includes(straight(part).toLowerCase())
const total = (usage: Usage) => Object.values(usage).reduce((sum, one) => sum + one, 0)
/** A made-up family name in letters only, so that no answer in a job can be the stranger's own name on the account menu. */
const family = () => { const name = Array.from({ length: 4 }, () => 'bdfgklmnprstv'[randomInt(13)]! + 'aeiou'[randomInt(5)]!).join(''); return name[0]!.toUpperCase() + name.slice(1) }

/** Runs a command and gives back what it printed, for `--messages` and `--usage`. */
export const printed = async (command: string): Promise<string> => (await promisify(execFile)('sh', ['-c', command], { timeout: 60_000, maxBuffer: 32e6 })).stdout.trim()

/** Drives every job and writes `result.json` in `out`, with the pictures, films and pages read back in `out/private`, one folder for each job. */
export async function strangerCheck(o: StrangerCheckOptions): Promise<StrangerResult> {
  const jobs = o.jobs.map(loadJob), hidden = jobs.some(({ practice }) => !practice)
  if (!jobs.length || Boolean(o.app) === Boolean(o.address)) throw new Error('the check needs a job, and either an app or an address')
  const out = resolve(o.out), evidence = join(out, 'private'), log = join(evidence, 'app.log')
  if (hidden && insideCheckout(out)) throw new Error('the evidence of a hidden job shows its answers, so it must not lie in a git checkout')
  if (existsSync(join(out, 'result.json'))) throw new Error(`${out} already holds a result. A check never replaces one`)
  const secret = jobs.filter(({ practice }) => !practice).flatMap(valuesOf)
  const hide = (text: string) => secret.some((value) => shows(text, value)) ? '(kept back: these words hold an answer. They are in the private folder)' : text
  const say = (line: string) => (o.log ?? console.log)(hide(line))
  mkdirSync(evidence, { recursive: true, mode: 0o700 })

  const began = Date.now()
  const app = o.app ? await hostApp(resolve(o.app), { log, hidden, model: await appModel(), keepOut: [out, ...o.jobs.map((path) => dirname(resolve(path)))] }) : null
  try {
    const address = (app?.address ?? o.address!).replace(/\/+$/, '')
    const files: string[] = [], spent: (Usage | null)[] = [], cases: StrangerCase[] = []
    for (const [i, job] of jobs.entries()) {
      if (jobs.length > 1) say(`\nJob ${i + 1} of ${jobs.length}`)
      const one = await runJob(job, { o, app, address, folder: join(evidence, String(i + 1)), out, say })
      files.push(...one.files)
      spent.push(one.spent)
      cases.push({ ...one.result, rows: one.result.rows.map((row) => ({ ...row, because: hide(row.because) })) })
    }
    if (app && existsSync(log)) files.push(log)
    const given = app?.doors.env.MODEL, rows = together(cases.map((one) => one.rows)), charged = Object.keys(Object.assign({}, ...spent)).join(', ')
    const body: Omit<StrangerResult, 'digest'> = {
      verdict: verdictOf(rows.map(({ state }) => state)), rows, cases, address, commit: app?.commit ?? null, revision: await revisionOf(address), wall: app?.wall ?? null, refused: app?.doors.refused() ?? [],
      model: [cases.length && given && `given ${given}`, charged && `charged ${charged}`].filter(Boolean).join(', ') || null,
      minutes: minutesSince(began), dollars: spent.every((one) => one !== null) ? spent.reduce((sum, one) => sum + total(one ?? {}), 0) : null,
      evidence: Object.fromEntries([...new Set(files)].filter((path) => existsSync(path)).map((path) => [relative(out, path), sha(readFileSync(path))])),
    }
    const result: StrangerResult = { ...body, digest: sha(JSON.stringify(body)) }
    writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n')
    for (const { row, state, because } of rows) say(`${String(row).padStart(2)}  ${state.padEnd(11)}  ${because}`)
    say(`${result.verdict}  ${result.digest}`)
    return result
  } finally {
    await app?.end()
  }
}

const minutesSince = (began: number) => Math.round((Date.now() - began) / 6_000) / 10
/** What the app says it runs: `/revision.txt`, or where a deployed app of ours says so. */
const revisionOf = async (address: string): Promise<string | null> => {
  const own = await fetch(`${address}/revision.txt`, { signal: AbortSignal.timeout(20_000) }).then(async (answer) => answer.ok ? (await answer.text()).trim() : '', () => '')
  return /^[0-9a-f]{7,64}$/i.test(own) ? own : readRevision(address).then(({ revision }) => revision, () => null)
}

interface Run { o: StrangerCheckOptions; app: HostedApp | null; address: string; folder: string; out: string; say: (line: string) => void }

/** One job, from empty data to its rows. */
async function runJob(job: LoadedJob, { o, app, address, folder, out, say }: Run): Promise<{ result: StrangerCase; files: string[]; spent: Usage | null }> {
  const startedAt = new Date(), facts = nothingSeen()
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const close = (presses: number, answers: number, files: string[], place = (name: string) => name) => {
    const rows = judge(job, facts).map((row) => ({ ...row, pictures: row.pictures.map(place) }))
    const verdict = verdictOf(rows.map(({ state }) => state === 'not asked' ? 'passed' : state))
    return { files, spent: facts.spent, result: { job: job.digest, verdict, rows, startedAt: startedAt.toISOString(), minutes: minutesSince(startedAt.getTime()), presses, answers, dollars: facts.spent && total(facts.spent), blocked: facts.blocked } }
  }
  const before = await o.usage?.()
  const why = await app?.begin()
  if (why) {
    facts.down = { when: 'at the beginning', why }
    say(`The app did not start: ${why}`)
    return close(0, 0, [])
  }
  // Another commit is another app. Nothing it does says anything about this one.
  const revision = app && await revisionOf(address)
  if (app && revision !== app.commit) {
    facts.ungraded = `the check started ${app.commit}, and ${revision ? `/revision.txt says ${revision}` : 'the app does not say at /revision.txt which commit it runs'}`
    say(facts.ungraded)
    return close(0, 0, [])
  }
  const asked = app?.doors.asked() ?? 0

  const [mark, owner] = [word('K'), word('P').toLowerCase()]
  const people = (['first', 'second'] as const).map((name, i) => {
    const account = o.accounts?.[i] ?? { email: `${name}-${owner}@example.test`, password: `${randomUUID()}Aa1!` }
    const names = { emailEnv: `STRANGER_${mark}_${i}_EMAIL`, passwordEnv: `STRANGER_${mark}_${i}_PASSWORD`, signIn: 'password' as const }
    process.env[names.emailEnv] = account.email
    process.env[names.passwordEnv] = account.password
    return { ...account, name: `Robin ${family()}`, names }
  })
  try {
    const config = resolveJourneysConfig({
      app: 'stranger', baseUrl: address, outDir: folder, stateDir: join(folder, 'state'), maxTurns: 100, identities: { first: people[0]!.names, second: people[1]!.names },
      chat: { transcript: 'body', status: '[role="status"], [role="progressbar"]', wordsAfterPrompt: true, sendPaths: [/^\//] },
    }, {})
    const journey = await startJourney('stranger', { config, say, walk: { kind: '390-light', title: job.practice ? job.title : 'A hidden job', harness: 'stranger-check' } })
    const safe = <T>(error: T): T => { const { hard, soft } = secretNeedles(config); return blankError(error, [...hard, ...soft]) }
    const moves: unknown[] = []
    const stranger: Stranger = async (sees) => {
      const move = await o.stranger(sees)
      moves.push({ ...sees, did: sees.did.length, picture: journey.steps.at(-1)?.screen?.picture ?? null, move })
      return move
    }
    let broke: unknown
    try {
      await drive({ job, journey, facts, stranger, messages: app ? async () => app.doors.sent() : o.messages, doors: app?.doors, restart: app?.restart, people, known: Boolean(o.accounts), mark, reply: word('W') })
    } catch (error) {
      broke = safe(error)
      say(`The check stopped: ${(broke as Error).message}`)
    } finally {
      writeFileSync(join(journey.outDir, 'moves.json'), JSON.stringify(moves, null, 2))
      const end = (film: boolean) => journey.finish({ film, stopped: broke })
      // A host without ffmpeg still has the pictures and everything that was read.
      await end(o.film ?? true).catch((error: Error) => { say(`No film: ${safe(error).message}`); return end(false) })
        .finally(() => rmSync(join(folder, 'state'), { recursive: true, force: true }))
    }
    // A check that broke has measured nothing it can stand behind.
    if (broke) throw broke

    const used = journey.steps.filter(({ label, screen }) => label !== 'other' && screen)
    facts.screens = { read: used.filter(({ screen }) => screen!.facts).length, unread: used.filter(({ screen }) => !screen!.facts).length,
      faults: used.flatMap(({ screen }) => screen!.findings.filter(({ rule }) => STOPS.includes(rule)).map(({ rule, detail }) => ({ rule, detail, picture: screen!.picture }))) }
    facts.turns = journey.turns
    if (app) facts.given = { model: app.doors.env.MODEL ?? null, asked: app.doors.asked() - asked, alone: app.wall !== null }
    // An account can take a while to write a charge down.
    for (const end = Date.now() + 60_000; o.usage; await sleep(5_000)) {
      const now = await o.usage()
      facts.spent = Object.fromEntries(Object.entries(now).map(([name, dollars]) => [name, dollars - (before![name] ?? 0)] as const).filter(([, dollars]) => dollars > 0))
      if (Object.keys(facts.spent).length || Date.now() > end) break
    }
    assertNoSecrets(folder, secretNeedles(config))
    const files = ['timings.json', 'chapters.json', 'read-back.json', 'messages.json', 'moves.json', ...used.map(({ screen }) => screen!.picture), ...(o.film === false ? [] : ['first', 'outside', 'again', 'return'].map((label) => join('video', `${label}-walk.mp4`)))]
    return close(used.reduce((n, { label, screen }) => n + (label === 'outside' ? 0 : screen!.presses), 0), moves.length, files.map((name) => join(journey.outDir, name)), (name) => relative(out, join(journey.outDir, name)))
  } finally {
    for (const { names } of people) { delete process.env[names.emailEnv]; delete process.env[names.passwordEnv] }
  }
}

interface Drive {
  job: LoadedJob
  journey: Journey
  facts: StrangerFacts
  stranger: Stranger
  messages?: () => Promise<Message[]>
  doors?: Doors
  /** Stops the app and starts it with the data it has. The answer is null, or why it did not come back. */
  restart?: () => Promise<string | null>
  people: (Account & { name: string })[]
  known: boolean
  mark: string
  reply: string
}

async function drive({ job, journey, facts, stranger, messages, doors, restart, people, known, mark, reply }: Drive): Promise<void> {
  const fill = (text: string) => text.replaceAll('{mark}', mark).replaceAll('{reply}', reply)
  const to = job.ask && fill(job.ask.to)
  const sent = async () => await messages?.() ?? []
  const base = new URL(journey.config.baseUrl)
  /** The last approval, and the messages already written down. A list may come in any order, so they are counted and not numbered. */
  let after: Step | null = null
  /** When the press was made that asked for it. */
  let asked = 0
  const noted = new Map<string, number>()
  const note = async (during: string | null) => {
    const now = new Map<string, number>()
    for (const message of await sent()) {
      const key = `${message.to.join()}\n${message.all}`
      now.set(key, (now.get(key) ?? 0) + 1)
      if (now.get(key)! <= (noted.get(key) ?? 0)) continue
      noted.set(key, now.get(key)!)
      for (const one of during ? message.to : []) if (!people.some(({ email }) => theirs(one, email))) {
        facts.sends!.log.push({ to: one.replaceAll(new RegExp(mark, 'gi'), '{mark}'), text: message.text, after, seconds: message.at && asked ? Math.max(0, (message.at - asked) / 1_000) : null, during: during! })
      }
    }
  }
  /** A page of an app started here may load nothing from elsewhere. What it asked for is named. */
  const shut = async (context: BrowserContext): Promise<void> => {
    if (!restart) return
    const elsewhere = new RegExp(`^(https?|wss?)://(?!(?:localhost|127\\.0\\.0\\.1):${base.port}(?:[/?#]|$))`, 'i')
    const block = (where: string) => { const { origin } = new URL(where); if (!facts.blocked.includes(origin)) facts.blocked.push(origin) }
    await context.route(elsewhere, (route) => { block(route.request().url()); return route.abort() })
    await context.routeWebSocket(elsewhere, (socket) => { block(socket.url()); return socket.close() })
  }
  /** Stops the app and starts it again. False when it did not come back. */
  const startAgain = async (when: string): Promise<boolean> => {
    if (!restart) return true
    const why = await restart()
    facts.restarts += 1
    if (why) facts.down = { when, why }
    return !why
  }
  const typed: string[] = []
  const files = (names: (string | undefined)[] = []) => Object.fromEntries(names.flatMap((name) => name ? [[name, job.paths[name]!]] : []))
  const fileBytes = job.ask && sha(readFileSync(job.paths[job.ask.file]!))
  /** Addresses that gave the owner this work, and how they were asked. */
  const held = new Map<string, Record<string, string>>()
  /** The pages among them, which may only fill in once they are drawn. */
  const drawn = new Set<string>()
  let fileCameBack = false
  /** The outside person's private link. */
  let privateLink: string | null = null

  /** Everything read out, with the screens it was read from. Reading needs no browser, so it goes on beside the work. */
  const readings: { about: string; screens: Omit<Screen, 'seen'>[]; answers: { id: string; asks: string; first: Reading | null; second: Reading | null; state: Grade }[] }[] = []
  const reading: Promise<void>[] = []
  const today = () => new Date().toISOString().slice(0, 10), began = today()
  /** Has the answers read out twice from these screens, compares them, and gives the grades to `then`. */
  function readLater(about: string, screens: Screen[], asked: Fact[], then: (found: Found[]) => void): void {
    if (!asked.length) return
    const work = (async () => {
      const shown = screens.map(({ text, seen }) => `${text}\n${seen}`)
      const [first = [], second = []] = screens.length ? await readOut(stranger, screens, asked.map(({ asks, is }) => fill(asks) + (YES_NO.test(String(is)) ? YES_OR_NO : ''))) : []
      const answers = asked.map(({ id, asks, is, never }, i) => {
        // A run can go past midnight.
        const known = { is: [is].flat().flatMap((one) => one === TODAY ? [began, today()] : one), never }
        const both = [first[i] ?? null, second[i] ?? null]
        return { id, asks, first: both[0]!, second: both[1]!, state: agreed(both.map((one) => grade(one, known, shown.join('\n')))) }
      })
      readings.push({ about, screens: screens.map(({ text, address, picture }) => ({ text, address, picture })), answers })
      then(answers.map(({ id, state, first }) => ({ id, state, picture: (screens.find((_, i) => first && has(shown[i]!, first.answer)) ?? screens.at(-1))?.picture ?? null })))
    })()
    work.catch(() => {})
    reading.push(work)
  }
  /** Different screens of this work since `from`, the last ones when there are many. */
  const kept = (here: Visit, from: number) => here.screens.slice(from).filter(({ text }, i, all) => has(text, mark) && all.findIndex((one) => one.text === text) === i).slice(-8)

  async function visit(label: string, person: Drive['people'][number] | null, who: string): Promise<Visit & { reading: Promise<void>[] }> {
    const page = await journey.open(label, 'anon', { device: 'phone' })
    const context = page.context()
    await shut(context)
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const here = { journey, page, view: page, context, you: `${who}${person ? `\nYour name: ${person.name}. Your email: ${person.email}. Your password: type {password}.` : ''}`, password: person?.password, typed, screens: [] as Screen[], reading: [] as Promise<void>[],
      mail: async () => (await sent()).filter((message) => person && message.to.some((one) => theirs(one, person.email))).map(({ all }) => all) }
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
    await shut(nobody)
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
  /** A figure the stranger typed at any time is not the app's work. */
  const worked = (found: Found[]) => found.map((one) => one.state === 'right' && typed.some((text) => shows(text, job.figures!.find(({ id }) => id === one.id)!.is)) ? { ...one, state: 'typed' as const } : one)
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
  const lookUp = async (here: Visit, answers: Fact[], more = '') => {
    const from = here.screens.length
    await pursue(here, stranger, { looking: true, goal: `Sign in if you are asked to. Then only look, and change nothing: open what is saved for ${mark} and bring each of these on the screen: ${answers.map(({ asks }) => asks).join('; ')}.${more} Say done when you have seen them all, or stuck when they are not there.` })
    return from
  }

  await work()
  await Promise.all(reading)
  writeFileSync(join(journey.outDir, 'read-back.json'), JSON.stringify(readings, null, 2))

  async function work(): Promise<void> {
    // What was sent before now is somebody else's.
    if (messages) { facts.sends = { approved: [], log: [] }; await note(null) }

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
    if (!await startAgain('after the first part')) return

    // A new session: is the first part there, and can the rest be done?
    const again = await visit('again', people[0]!, job.who)
    follow(again)
    const from = await lookUp(again, job.parts[0]!.saved)
    if (going) readLater('the record after the first part', kept(again, from), job.parts[0]!.saved, (found) => { facts.halfway = found })
    for (let i = 1; going && i < job.parts.length; i += 1) going = await part(again, i)
    if (going) {
      for (const question of job.questions ?? []) {
        const turn = journey.turns.length
        await pursue(again, stranger, { goal: `Open ${mark}. On its page, find the field whose name has the word "Ask" in it, and ask exactly this: ${fill(question.asks)} Say done when it has answered.`, moves: 12 })
        const words = journey.turns.slice(turn).map((one) => one.words ?? '').join('\n'), picture = journey.steps.at(-1)?.screen?.picture ?? null
        if (pastes(words)) facts.answers.push({ id: question.id, state: 'pasted', picture })
        else readLater('what the app answered', words ? [{ text: words, seen: '', address: again.view.url(), picture }] : [], [{ ...question, asks: `What do these words answer to: ${question.asks} Null when they are only a file or a list in which a person still has to look for it.` }], (found) => facts.answers.push(...found))
      }
      if (job.unreadable) await unreadable(again, job.unreadable)
      if (job.ask) await ask(again, job.ask)
      if (job.next) {
        const { do: prepare, approve, messages: expected } = job.next
        facts.next = await pursue(again, stranger, { goal: `${fill(prepare)} Do not approve it yet. Say done when all that is left is to approve it.`, moves: 40 })
        if (facts.next.done) facts.next = await approval(again, 'next', fill(approve), expected.map((one) => fill(one.to)))
      }
    }
    await Promise.all(again.reading)
    await journey.close(again.page)
    if (!going && !facts.parts[0]!.done) return
    // What was saved must still be there, and what was sent must not go out again.
    if (going && !await startAgain('after the last message')) return
    await sleep(3_000)
    if (facts.sends && restart) await note('starting the app again')
    readMessages()

    // One more new session reads everything back, and a second company looks for it.
    const last = await visit('return', people[0]!, job.who)
    follow(last)
    const everything = recordOf(job)
    const file = facts.outside?.answered?.done ? job.ask!.file : null
    const since = await lookUp(last, everything, file ? ` Also bring up the answer from the person outside, and open the file ${file} they sent.` : '')
    if (file) await openFile(last, file)
    if (facts.outside) facts.outside.reply = last.screens.slice(since).some(({ text }) => has(text, mark) && has(text, reply))
    readLater('the finished record', kept(last, since), everything, (found) => {
      const of = (facts: Fact[] = []) => found.filter(({ id }) => facts.some((one) => one.id === id))
      facts.saved = of(job.parts.flatMap(({ saved }) => saved))
      facts.figures = worked(of(job.figures))
      if (facts.outside) facts.outside.kept = of(job.ask!.saved)
    })
    await Promise.all(last.reading)
    if (facts.outside) facts.outside.file = fileCameBack
    for (const { text, address } of [...first.screens, ...again.screens, ...last.screens]) if (has(text, mark)) { drawn.add(address); if (!held.has(address)) held.set(address, {}) }
    for (const [where, asked] of held) {
      // A link with its own key opens for whoever has it. One that does not answer its owner twice says nothing about others.
      const keyed = /[?&]([\w-]*signature|sig|token|jwt)=/i.test(where)
      const own = await askFor(last.context, where, asked, /^$/)
      if (keyed || opens(where) || (!drawn.has(where) && !(own && holds(where, own.toString('utf8'), own)))) held.delete(where)
    }
    await journey.close(last.page)
    await secondCompany()
    if (facts.sends) {
      await note('looking at it later')
      readMessages()
      await Promise.all(reading)
      writeFileSync(join(journey.outDir, 'messages.json'), JSON.stringify(facts.sends.log, null, 2))
    }
  }

  /** Has every message that the next step calls for read out, as its receiver would. */
  function readMessages(): void {
    for (const one of facts.sends?.log ?? []) {
      const due = one.after === 'next' && !one.found && job.next?.messages.find(({ to }) => theirs(to, one.to))
      if (!due) continue
      one.found = []
      readLater(`the message to ${due.id}`, [{ text: one.text, seen: '', address: '', picture: null }], due.holds, (found) => { one.found = found })
    }
  }
  /** Whether an answer is a table the stranger added and not an answer: two of its own lines, commas and all. */
  function pastes(answer: string): boolean {
    const tables = Object.entries(job.paths).filter(([name]) => /\.(csv|tsv)$/i.test(name)).flatMap(([, path]) => readFileSync(path, 'utf8').split(/\r?\n/))
    return new Set(tables.filter((line) => bare(line).split(' ').length > 2 && plain(answer).includes(plain(line)))).size > 1
  }
  /** Whether an address is the outside person's link, or carries the part of it that nobody could guess. */
  function opens(where: string): boolean {
    const key = privateLink && keyOf(privateLink)
    return where === privateLink || Boolean(key && where.includes(key))
  }

  /** Every screen since the file was added is read. A word such as "damaged" can be about anything, so no word passes this. */
  async function unreadable(here: Visit, { do: work, file }: NonNullable<LoadedJob['unreadable']>): Promise<void> {
    const seen = here.screens.length
    const ended = await pursue(here, stranger, { goal: `${fill(work)} Say done when the app has finished with the file, whatever it says about it.`, files: files([file]), moves: 20 })
    const question = `Does the app say that this one file, ${file}, could not be read, opened or used? Words about files in general, or about something else that is damaged, are a no.`
    const readAll = async () => {
      await look(here)
      const screens = here.screens.slice(seen + 1).filter(({ text }, i, all) => all.findIndex((one) => one.text === text) === i).slice(-8)
      const both = (await readOut(stranger, screens, [question + YES_OR_NO])).map(([one]) => one ?? null)
      return { screens, both, said: agreed(both.map((one) => grade(one, { is: 'yes' }, screens.map(({ text, seen }) => `${text}\n${seen}`).join('\n')))) }
    }
    let read = await readAll(), waited = false
    for (const end = Date.now() + READING_MS; read.said !== 'right' && Date.now() < end && await stillReading(here, stranger); waited = true) {
      await journey.step('Waits', () => journey.pause(10_000), here.page, { tab: () => here.view === here.page ? undefined : here.view })
    }
    if (waited) read = await readAll()
    const { screens, both, said } = read
    readings.push({ about: 'the file nobody can read', screens: screens.map(({ text, address, picture }) => ({ text, address, picture })), answers: [{ id: 'unreadable', asks: question, first: both[0]!, second: both[1]!, state: said }] })
    const quote = both[0]?.words, result = `Asked twice whether the app says that ${file} could not be read, the stranger`
    facts.unreadable = { ended, said: said === 'right' ? true : said === 'unsure' ? null : false, picture: (screens.find(({ text }) => quote && has(text, quote)) ?? screens.at(-1))?.picture ?? null,
      how: said === 'right' ? `Its words: “${quote}”` : said === 'unsure' ? `${result} said yes only once` : `${result} found no such words` }
  }
  /** Approves something as an impatient person on a bad line does, and writes down what leaves. */
  async function approval(here: Visit, step: Step, goal: string, arrives: string[], more = ''): Promise<Ended> {
    if (facts.sends) { await sleep(3_000); await note('preparing it'); after = step; asked = 0 }
    const got = async () => { const all = await sent(); return arrives.map((address) => all.filter(({ to }) => to.some((one) => theirs(one, address))).length) }
    const had = await got()
    const requests: Request[] = []
    let last: Press | null = null, repeated = false
    const keep = (request: Request) => {
      if (!['POST', 'PUT', 'PATCH'].includes(request.method()) || new URL(request.url()).origin !== base.origin) return
      requests.push(request)
      if (last && !repeated) asked = last.at
    }
    const send = async (request: Request) => {
      const { cookie: _, 'content-length': __, host: ___, ...headers } = await request.allHeaders()
      await here.context.request.fetch(request.url(), { method: request.method(), headers, data: request.postDataBuffer() ?? undefined, maxRedirects: 0 })
    }
    /**
     * The second press of a double press, and the same request on a bad line. Only the press that made a message leave is
     * repeated, while the app still waits to hear that the message was taken: that is when an app is caught that marks
     * a thing as sent after sending it. Doubling every press would close again what the first press opened.
     */
    const repeat = async () => {
      if (repeated) return
      repeated = true
      const request = requests.at(-1)
      await Promise.race([sleep(700), Promise.allSettled([last?.again(), request && send(request)])])
    }
    here.context.on('request', keep)
    if (doors) doors.meanwhile = async ({ to }) => { if (to.some((one) => arrives.some((address) => theirs(one, address)))) await repeat() }
    const ended = await pursue(here, stranger, { goal: `${goal}${more}`, pressing: (press) => { last = press }, moves: 10 })
    if (facts.sends && ended.done) {
      facts.sends.approved.push(step)
      asked ||= (last as Press | null)?.at ?? Date.now()
      for (const end = asked + LIMIT_S * 1_000; Date.now() < end && (await got()).some((count, i) => count <= had[i]!);) await sleep(500)
      await repeat()
      await sleep(3_000)
      await note(PRESSING)
    }
    here.context.off('request', keep)
    if (doors) doors.meanwhile = null
    if (!facts.sends || !ended.done) return ended
    for (const request of requests) await send(request).catch(() => {})
    await sleep(3_000)
    await note('the same request arriving again')
    await here.view.reload().catch(() => {})
    await sleep(3_000)
    await note('opening the page again')
    return ended
  }

  async function ask(here: Visit, { do: prepare, approve, person, answer, file }: NonNullable<LoadedJob['ask']>): Promise<void> {
    const ready = await pursue(here, stranger, { goal: `${fill(prepare)} Do not send it yet. Say done when all that is left is to approve or send it.` })
    const outside: NonNullable<StrangerFacts['outside']> = facts.outside = { asked: ready, link: false, answered: null, kept: [], reply: false, file: false }
    if (!ready.done) return
    outside.asked = await approval(here, 'ask', fill(approve), [to!], ' If the app then shows a link for that person, leave it on the screen.')
    const links = outside.asked.done ? await linksFor(here) : []
    if (!links.length) return
    outside.link = true
    const outsider = await visitLink(links, person)
    if (!outsider) return
    outside.answered = await pursue(outsider, stranger, { goal: `Answer what you are asked. ${fill(answer)} Send your file ${file} with it. Say done when the page says it has arrived.`, files: files([file]) })
    await journey.close(outsider.page)
  }
  /** The app's own links but its front page: from the words of the message, then from the rest of it, or else from the clipboard and the screen. */
  async function linksFor(here: Visit): Promise<string[]> {
    const links = (text: string) => [...text.matchAll(/https?:\/\/[^\s"'<>)\]]+/g)].map(([link]) => link.replaceAll('&amp;', '&').replace(/[.,;:!?]+$/, ''))
    const local = (host: string) => host.replace(/^127\.0\.0\.1(?=:|$)/, 'localhost')
    const own = (text: string) => [...new Set(links(text))].filter((link) => { const { host, pathname, search, hash } = URL.canParse(link) ? new URL(link) : base; return local(host) === local(base.host) && pathname + search + hash !== '/' })
    const mailed = (await sent()).filter((message) => message.to.some((one) => theirs(one, to!)))
    const found = mailed.flatMap(({ text }) => own(text))
    if (found.length) return found
    if (mailed.length) return mailed.flatMap(({ all }) => own(all))
    const copied = await here.view.evaluate(() => navigator.clipboard.readText()).catch(() => '')
    return own(`${copied}\n${await pageText(here.view)}`)
  }
  /** Opens the first of the links that has something to fill in, or else the first that opens at all. */
  async function visitLink(links: string[], who: string): Promise<Visit | null> {
    const page = await journey.open('outside', 'anon', { device: 'phone' })
    const context = page.context()
    await shut(context)
    const open = (link: string) => journey.step('Opens the link that came', async () => { const answer = await page.goto(link); if (answer && !answer.ok()) throw new Error(`the link answered ${answer.status()}`); return true }, page, { detour: 'There is no other way in' })
    const asks = async () => { await sleep(1_500); return page.evaluate(() => document.querySelectorAll('input:not([type=hidden]), textarea').length > 0) }
    const opened: string[] = []
    for (const link of links.slice(0, 5)) {
      if (!await open(link)) continue
      opened.push(link)
      if (links.length === 1 || await asks()) break
    }
    privateLink = opened.at(-1) ?? null
    if (opened.length > 1 && !await asks()) { privateLink = opened[0]!; await open(privateLink) }
    const here: Visit = { journey, page, view: page, context, you: fill(who), typed: [], screens: [], mail: async () => [] }
    context.on('page', (tab) => { here.view = tab })
    return privateLink ? here : null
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
    const short = (where: string) => new URL(where).pathname.split('/').map((piece) => /\d/.test(piece) && piece.length > 6 ? '…' : piece).join('/')
    const glance = async (page: Page, who: string, where: string) => {
      await page.goto(where, { waitUntil: 'load' }).catch(() => {})
      await sleep(1_200)
      if (holds(where, await pageText(page))) others.seen.push({ who, where: short(where) })
    }
    const nobody = await journey.browser.newContext({ baseURL: base.origin })
    await shut(nobody)
    const stranger = await nobody.newPage()
    const own = await other.view.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => a.href)).catch(() => [])
    const visits = [...new Set([other.view.url(), ...own.filter((link) => link.startsWith(base.origin) && !/log-?out|sign-?out|delete|remove/i.test(link))])].slice(0, 15)
    if (others.entered) await journey.step('Looks through its own pages', async () => { for (const where of visits) await glance(other.page, 'a second company', where) }, other.page, { check: false })
    await journey.step('Asks for every address that held the work', async () => {
      for (const [where, asked] of held) {
        for (const [who, context, headers] of [['a second company', other.context, { ...asked, ...bearer }], ['nobody signed in', nobody, asked]] as const) {
          if (who === 'a second company' && !others.entered) continue
          const answer = await askFor(context, where, headers, context === nobody || !bearer.authorization ? /^authorization$|token|secret|key/i : /token|secret|key/i)
          if (answer === undefined) others.unasked += 1
          if (answer && holds(where, answer.toString('utf8'), answer)) others.seen.push({ who, where: short(where) })
          else if (drawn.has(where)) await glance(context === nobody ? stranger : other.page, who, where)
        }
      }
      // The private link opens for whoever has it. With one letter changed it is a guess, and must show nothing.
      const key = privateLink && keyOf(privateLink)
      if (key) {
        const at = [...key].findIndex((one, i) => i >= key.length >> 2 && /[a-z0-9]/i.test(one)), was = key[at]!
        const guess = privateLink!.replace(key, key.slice(0, at) + (/\d/.test(was) ? String((Number(was) + 1) % 10) : was.toLowerCase() === 'a' ? 'b' : 'a') + key.slice(at + 1))
        await glance(stranger, 'anyone who changes one letter of the private link', guess)
        others.guessed = true
      }
    }, other.page, { check: false })
    await nobody.close()
    await journey.close(other.page)
  }
}
