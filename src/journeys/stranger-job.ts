/**
 * The job file: one page about a piece of real work, its files and its known answers, written by someone who has never
 * seen the app. The stranger who drives the app is told the work and is given the files. It is never given an answer.
 *
 * A job is hidden unless it says `practice: true`: its answers are kept out of the result and the log, and neither the
 * job nor the evidence may lie inside a git checkout.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

export interface Fact {
  /** Names the answer in the result, so choose a word that does not give it away. */
  id: string
  /** The right value. A date is written `2027-06-30` and matches in any form. An amount matches to the cent, and not in another currency. A list is any of them. An answer on the record may be `{today}`, the day of the run. */
  is: string | string[]
  /** Values that only a known mistake gives. One of them on the saved record, or in the message, is a wrong answer. */
  never?: string[]
}
export interface KnownAnswer extends Fact {
  /** What to look for, in words the stranger may read: "the new monthly rent". */
  asks: string
}
/** A message that has to go out: to whom, how often (once), and what it must say. */
export interface ExpectedMessage { id: string; to: string; times?: number; holds: Fact[] }

/** `{mark}` in any text becomes a word made for this run. It names the record, so an older one cannot pass for it. */
export interface StrangerJob {
  practice?: true
  title: string
  /** Who the stranger is and what they know. */
  who: string
  company: string
  /** Paths beside the job file. The rest of the job names a file by its last part. */
  files?: string[]
  /** The work, in the order it is done. After the first part the browser is closed and the app is started again, so two are needed to check row 5. */
  parts: { do: string; files?: string[]; saved: KnownAnswer[] }[]
  /** What the app has to work out. A figure the stranger is told, or types, proves nothing and is refused. */
  figures?: KnownAnswer[]
  /** What to ask the app's assistant, word for word in `asks`. The answer may only be in a file, so a canned reply cannot have it. */
  questions?: KnownAnswer[]
  /** A file nobody can read. The stranger is not told. */
  unreadable?: { do: string; file: string }
  /** The request to someone outside. `do` ends before anything is sent. */
  ask?: { do: string; approve: string; to: string; person: string; answer: string; file: string; saved?: KnownAnswer[] }
  /**
   * What has to start once the work is done. `do` ends before anything is approved. `messages` are the only ones that
   * may follow `approve`, and `none` names the people who might wrongly get one.
   */
  next?: { do: string; approve: string; messages: ExpectedMessage[]; none?: { id: string; to: string }[] }
}

export interface LoadedJob extends StrangerJob {
  files: string[]
  /** SHA-256 of the job and every file, to show later which job was run. */
  digest: string
  /** Where each file is, by name. */
  paths: Record<string, string>
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Curly quotes made straight, so that nothing depends on which kind an app writes. */
export const straight = (text: string) => text.replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"')
const plain = (text: string) => straight(text.normalize('NFKC')).toLowerCase().replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ').trim()
/** Words and numbers only, with one space between them: "12 Elm St., Flat 4B" and "12 elm st flat 4b" are the same. */
const bare = (text: string) => plain(text).replace(/(\d{4}-\d\d-\d\d)t(?=\d)/g, '$1 ').replace(/\b(\d{1,2})(st|nd|rd|th)\b/g, '$1').replace(/'s\b/g, '').replace(/'/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function spellings(value: string): string[] {
  const [, y, mm, dd] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value) ?? []
  const month = MONTHS[Number(mm) - 1]
  if (!y || !mm || !dd || !month) return [value]
  const [yy, m, d] = [y.slice(2), String(Number(mm)), String(Number(dd))]
  const names = [month, month.slice(0, 3), ...(m === '9' ? ['Sept'] : [])]
  return [value, ...[y, yy].flatMap((year) => [
    ...names.flatMap((name) => [d, dd].flatMap((day) => [`${day} ${name} ${year}`, `${name} ${day} ${year}`])),
    ...[`${m} ${d}`, `${mm} ${dd}`, `${d} ${m}`, `${dd} ${mm}`].map((day) => `${day} ${year}`)])]
}

const MONEY = '(us\\$|usd|eur|gbp|[$€£])?'
const CURRENCY: Record<string, string> = { us$: 'usd', $: 'usd', '€': 'eur', '£': 'gbp' }
const AMOUNTS = new RegExp(`(?<![\\w.,])(-?)${MONEY}\\s?(\\d[\\d,]*(?:\\.\\d+)?)(?!\\d)(?:\\s?${MONEY}(?!\\w))?`, 'g')
const AMOUNT = new RegExp(`^(-?)${MONEY}\\s?(\\d[\\d,]*(?:\\.\\d+)?)\\s?(?:${MONEY}|%)$`)
const amount = ([, minus, before, size, after]: RegExpExecArray | RegExpMatchArray) => ({ size: Number(`${minus}${size!.replace(/,/g, '')}`), money: CURRENCY[before ?? after ?? ''] ?? before ?? after })

/** Whether a text holds the value as whole words or a whole number, never as part of a longer one. */
export function shows(text: string, value: string | string[]): boolean {
  const [page, words] = [plain(text), ` ${bare(text)} `]
  return [value].flat().some((one) => {
    const number = AMOUNT.exec(plain(one))
    if (!number) return spellings(one).some((spelling) => words.includes(` ${bare(spelling)} `))
    const want = amount(number)
    return [...page.matchAll(AMOUNTS)].map(amount).some(({ size, money }) => size === want.size && (!want.money || !money || money === want.money))
  })
}

/** Every answer the saved record has to show. */
export const recordOf = (job: StrangerJob): KnownAnswer[] => [...job.parts.flatMap((part) => part.saved), ...(job.figures ?? []), ...(job.ask?.saved ?? [])]
/** Every answer the stranger is asked about. */
const answersOf = (job: StrangerJob): KnownAnswer[] => [...recordOf(job), ...(job.questions ?? [])]
export const TODAY = '{today}'
/** Every value that gives the job away. */
export const valuesOf = (job: StrangerJob): string[] => [...answersOf(job), ...(job.next?.messages ?? []).flatMap(({ holds }) => holds)].flatMap(({ is, never = [] }) => [is, never].flat()).filter((value) => value !== TODAY)

/** Everything the stranger is told. */
const told = (job: StrangerJob): string => [job.who, job.company, ...job.parts.map((part) => part.do), job.unreadable?.do, job.ask?.do, job.ask?.approve, job.ask?.person, job.ask?.answer, job.next?.do, job.next?.approve, ...answersOf(job).map((answer) => answer.asks)].join('\n')

export function insideCheckout(path: string): boolean {
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true
    if (dir === dirname(dir)) return false
  }
}

/** Reads a job and says everything that is wrong with it at once. The messages name answers by `id`, never by value. */
export function loadJob(file: string): LoadedJob {
  const job = JSON.parse(readFileSync(file, 'utf8')) as StrangerJob
  const wrong: string[] = []
  const need = (value: unknown, name: string) => { if (typeof value !== 'string' || !value.trim()) wrong.push(`${name} is missing`) }
  for (const name of ['title', 'who', 'company'] as const) need(job[name], name)
  if (!Array.isArray(job.parts) || !job.parts.length) throw new Error('job: parts is missing')
  job.parts.forEach((part, i) => { need(part.do, `parts[${i}].do`); if (!part.saved?.length) wrong.push(`parts[${i}].saved needs an answer to check`) })
  if (!job.parts[0]!.do?.includes('{mark}')) wrong.push('parts[0].do must name the record with {mark}')
  if (job.ask) for (const name of ['do', 'approve', 'to', 'person', 'answer', 'file'] as const) need(job.ask[name], `ask.${name}`)
  if (job.ask && !job.ask.answer?.includes('{reply}')) wrong.push('ask.answer must hold {reply}, a word made for this run that shows the answer arrived')
  if (job.unreadable) { need(job.unreadable.do, 'unreadable.do'); need(job.unreadable.file, 'unreadable.file') }
  if (job.next) {
    for (const name of ['do', 'approve'] as const) need(job.next[name], `next.${name}`)
    if (!job.next.messages?.length) wrong.push('next.messages needs the message that shows the next step has started')
    const people = [...(job.next.messages ?? []), ...(job.next.none ?? [])]
    for (const { id, to } of people) { need(id, 'next: an id'); need(to, `${id}.to`) }
    if (new Set(people.map(({ to }) => String(to).toLowerCase())).size !== people.length) wrong.push('next names the same address twice, so nobody could tell what it may get')
    for (const { id, holds } of job.next.messages ?? []) if (!holds?.length) wrong.push(`${id}.holds needs a fact the message must carry`)
  }

  const paths = Object.fromEntries((job.files ?? []).map((path) => [basename(path), resolve(dirname(file), path)]))
  for (const [name, path] of Object.entries(paths)) if (!existsSync(path)) wrong.push(`the file ${name} is not there`)
  for (const name of [...job.parts.flatMap((part) => part.files ?? []), job.ask?.file, job.unreadable?.file]) if (name && !paths[name]) wrong.push(`${name} is not in files`)

  // The check knows the outside person's file by its bytes, so nobody else may add the same one.
  const theirs = job.ask && paths[job.ask.file]
  if (theirs && existsSync(theirs)) for (const name of job.parts.flatMap((part) => part.files ?? [])) if (paths[name] && existsSync(paths[name]) && readFileSync(paths[name]).equals(readFileSync(theirs))) wrong.push(`the person outside sends the same file the stranger adds, ${name}, so nobody could tell whose came back`)

  const words = told(job)
  const ids = new Set<string>()
  const facts: (Fact & { asks?: string })[] = [...answersOf(job), ...(job.next?.messages ?? []).flatMap(({ holds }) => (holds ?? []).map((fact) => ({ asks: 'a message', ...fact })))]
  for (const { id, asks, is } of facts) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id ?? '') || ids.has(id)) wrong.push(`the answer "${id}" needs its own lower-case id`)
    ids.add(id)
    need(asks, `${id}.asks`)
    if (![is].flat().length || [is].flat().some((value) => typeof value !== 'string' || value.replace(/[^\p{L}\p{N}]/gu, '').length < 3)) wrong.push(`${id} is too short: it would be found on any page`)
    else if ([is].flat().some((value) => shows(String(job.company), value))) wrong.push(`${id} is the company's name: it would be found on any page`)
  }
  if (!wrong.length) for (const { id, is } of [...(job.figures ?? []), ...(job.questions ?? [])]) if (shows(words, is)) wrong.push(`the answer ${id} is in the words the stranger reads`)
  if (!job.practice && insideCheckout(file)) wrong.push('a hidden job must not lie in a git checkout. Move it, or set practice: true if anyone may read it')
  if (wrong.length) throw new Error(`job: ${wrong.join('; ')}`)

  const digest = createHash('sha256').update(readFileSync(file))
  for (const name of Object.keys(paths).sort()) digest.update(name).update(readFileSync(paths[name]!))
  return { ...job, files: Object.keys(paths), paths, digest: digest.digest('hex') }
}
