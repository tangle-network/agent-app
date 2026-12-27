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

export interface KnownAnswer {
  /** Names the answer in the result, so choose a word that does not give it away. */
  id: string
  /** What to look for, in words the stranger may read: "the new monthly rent". */
  asks: string
  /** The right value. Money and numbers match in any spelling, and `2027-06-30` in the usual ones. A list is any of them. */
  is: string | string[]
  /** Values that only a known mistake gives. One of them on the saved record is a wrong answer. */
  never?: string[]
}

/** `{mark}` in any text becomes a word made for this run. It names the record, so an older one cannot pass for it. */
export interface StrangerJob {
  practice?: true
  title: string
  /** Who the stranger is and what they know. */
  who: string
  company: string
  /** Paths beside the job file. The rest of the job names a file by its last part. */
  files?: string[]
  /** The work, in the order it is done. The browser is closed after the first part, so two are needed to check row 5. */
  parts: { do: string; files?: string[]; saved: KnownAnswer[] }[]
  /** What the app has to work out. A figure the stranger is told, or types, proves nothing and is refused. */
  figures?: KnownAnswer[]
  /** What to ask the app's assistant, word for word in `asks`. The answer may only be in a file, so a canned reply cannot have it. */
  questions?: KnownAnswer[]
  /** A file nobody can read. The stranger is not told. `says` adds words that count as saying so. */
  unreadable?: { do: string; file: string; says?: string[] }
  /** The request to someone outside. `do` ends before anything is sent. */
  ask?: { do: string; approve: string; to: string; person: string; answer: string; file: string; saved?: KnownAnswer[] }
}

export interface LoadedJob extends StrangerJob {
  files: string[]
  /** SHA-256 of the job and every file, to show later which job was run. */
  digest: string
  /** Where each file is, by name. */
  paths: Record<string, string>
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const plain = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ').trim()

function spellings(value: string): string[] {
  const date = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  const month = date && MONTHS[Number(date[2]) - 1]
  if (!date || !month) return [value]
  const [y, m, d] = [date[1]!, Number(date[2]), Number(date[3])]
  const names = [month, month.slice(0, 3)]
  return [value, ...names.flatMap((name) => [`${d} ${name} ${y}`, `${name} ${d}, ${y}`, `${name} ${d} ${y}`]), `${m}/${d}/${y}`, `${date[2]}/${date[3]}/${y}`, `${date[3]}/${date[2]}/${y}`, `${date[3]}.${date[2]}.${y}`]
}

/** Whether a page's text holds the value as a whole word or number, never as part of a longer one. */
export function shows(text: string, value: string | string[]): boolean {
  const page = plain(text)
  return [value].flat().flatMap(spellings).some((spelling) => {
    const want = plain(spelling)
    const amount = /^(-?)[^\w-]*(\d[\d,]*(?:\.\d+)?)\s*%?$/.exec(want)
    if (amount) {
      const [negative, size] = [amount[1] === '-', Number(amount[2]!.replace(/,/g, ''))]
      return [...page.matchAll(/(?<![\w.,])(-?)[$£€]?\s?(\d[\d,]*(?:\.\d+)?)(?![\d])/g)].some((found) => Number(found[2]!.replace(/,/g, '')) === size && (found[1] === '-') === negative)
    }
    for (let at = page.indexOf(want); at >= 0; at = page.indexOf(want, at + 1)) {
      if (!/[\p{L}\p{N}]/u.test(page[at - 1] ?? '') && !/[\p{L}\p{N}]/u.test(page[at + want.length] ?? '')) return true
    }
    return false
  })
}

/** Every answer the saved record has to show. */
export const recordOf = (job: StrangerJob): KnownAnswer[] => [...job.parts.flatMap((part) => part.saved), ...(job.figures ?? []), ...(job.ask?.saved ?? [])]
/** Every answer the job knows. */
export const answersOf = (job: StrangerJob): KnownAnswer[] => [...recordOf(job), ...(job.questions ?? [])]

/** Everything the stranger is told. */
const told = (job: StrangerJob): string => [job.who, job.company, ...job.parts.map((part) => part.do), job.unreadable?.do, job.ask?.do, job.ask?.approve, job.ask?.person, job.ask?.answer, ...answersOf(job).map((answer) => answer.asks)].join('\n')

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

  const paths = Object.fromEntries((job.files ?? []).map((path) => [basename(path), resolve(dirname(file), path)]))
  for (const [name, path] of Object.entries(paths)) if (!existsSync(path)) wrong.push(`the file ${name} is not there`)
  for (const name of [...job.parts.flatMap((part) => part.files ?? []), job.ask?.file, job.unreadable?.file]) if (name && !paths[name]) wrong.push(`${name} is not in files`)

  // The check knows the outside person's file by its bytes, so nobody else may add the same one.
  const theirs = job.ask && paths[job.ask.file]
  if (theirs && existsSync(theirs)) for (const name of job.parts.flatMap((part) => part.files ?? [])) if (paths[name] && existsSync(paths[name]) && readFileSync(paths[name]).equals(readFileSync(theirs))) wrong.push(`the person outside sends the same file the stranger adds, ${name}, so nobody could tell whose came back`)

  const words = told(job)
  const ids = new Set<string>()
  for (const { id, asks, is } of answersOf(job)) {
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
