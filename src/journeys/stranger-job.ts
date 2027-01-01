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

/** One named question about the work, and its answer. */
export interface Fact {
  /** Names the answer in the result, so choose a word that does not give it away. */
  id: string
  /** The question, in words the stranger may read: "the new monthly rent". It is all the stranger gets, so it must say which of two like values is meant. */
  asks: string
  /** The right answer. A date is written `2027-06-30` and matches in any form that shows the year. An amount matches to the cent, and not in another currency. `yes` or `no` is the answer to a question such as "whether the owner has to be asked". A list is any of them. An answer on the record may be `{today}`, the day of the run. */
  is: string | string[]
  /** Answers that only a known mistake gives. One of them read out with the right answer still makes it wrong. */
  never?: string[]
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
  parts: { do: string; files?: string[]; saved: Fact[] }[]
  /** What the app has to work out. A figure the stranger is told, or types, proves nothing and is refused. */
  figures?: Fact[]
  /** What to ask the app's assistant, word for word in `asks`. The answer may only be in a file, so a canned reply cannot have it. */
  questions?: Fact[]
  /** A file nobody can read. The stranger is not told. */
  unreadable?: { do: string; file: string }
  /** The request to someone outside. `do` ends before anything is sent. */
  ask?: { do: string; approve: string; to: string; person: string; answer: string; file: string; saved?: Fact[] }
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
export const plain = (text: string) => straight(text.normalize('NFKC')).toLowerCase().replace(/[‐-―−]/g, '-').replace(/\s+/g, ' ').trim()
/** Words and numbers only, with one space between them: "12 Elm St., Flat 4B" and "12 elm st flat 4b" are the same. */
export const bare = (text: string) => plain(text).replace(/(\d{4}-\d\d-\d\d)t(?=\d)/g, '$1 ').replace(/\b(\d{1,2})(st|nd|rd|th)\b/g, '$1').replace(/'s\b/g, '').replace(/'/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Every way to write a day, with its year or, to say what is wrong with one, without. */
function spellings(value: string, year = true): string[] {
  const [, y, mm, dd] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value) ?? []
  const month = MONTHS[Number(mm) - 1]
  if (!y || !mm || !dd || !month) return [value]
  const [yy, m, d] = [y.slice(2), String(Number(mm)), String(Number(dd))]
  const names = [month, month.slice(0, 3), ...(m === '9' ? ['Sept'] : [])]
  const days = [...names.flatMap((name) => [d, dd].flatMap((day) => [`${day} ${name}`, `${name} ${day}`])), `${m} ${d}`, `${mm} ${dd}`, `${d} ${m}`, `${dd} ${mm}`]
  return year ? [value, ...[y, yy].flatMap((year) => days.map((day) => `${day} ${year}`)), `${y} ${m} ${d}`] : days
}
const DAY = /^\d{4}-\d\d-\d\d$/
const OTHER_DAY = new RegExp(`\\b(\\d{4}|sept|${MONTHS.map((name) => `${name}|${name.slice(0, 3)}`).join('|')})\\b`, 'i')

const MONEY = '([a-z]{0,2}\\$|usd|eur|gbp|[€£])?'
/** 1,250.00 and 1.250,00 and 1 250.00 and 1250. */
const SIZE = "(\\d{1,3}(?:[. ']\\d{3})+,\\d\\d(?!\\d)|\\d{1,3}(?:[ ']\\d{3})+\\.\\d\\d(?!\\d)|\\d+,\\d\\d(?!\\d)|\\d[\\d,]*(?:\\.\\d+)?)"
const CURRENCY: Record<string, string> = { us$: 'usd', $: 'usd', '€': 'eur', '£': 'gbp' }
/** A dash is a minus only when it touches the amount and nothing touches the dash. */
const AMOUNTS = new RegExp(`(?<!\\w)(?<!\\d[.,])(?:(-)(?=\\S))?${MONEY}\\s?${SIZE}(?:\\s?(%)|\\s?${MONEY}(?!\\w))`, 'g')
const AMOUNT = new RegExp(`^(-)?${MONEY}\\s?${SIZE}\\s?(?:(%)|${MONEY})$`)
const amount = ([, minus, before, size, percent, after]: RegExpExecArray | RegExpMatchArray) => ({
  size: Number(`${minus ?? ''}${/,\d\d$/.test(size!) ? size!.replace(/[. ']/g, '').replace(',', '.') : size!.replace(/[, ']/g, '')}`),
  money: CURRENCY[before ?? after ?? ''] ?? before ?? after, percent: Boolean(percent), exact: /[.,]\d\d$/.test(size!),
})
const amounts = (text: string) => [...plain(text).matchAll(AMOUNTS)].map(amount)
type Amount = ReturnType<typeof amount>
const equal = (one: Amount, want: Amount) => one.size === want.size && (!want.money || !one.money || one.money === want.money)

/** Whether a text holds the value as whole words or a whole number, never as part of a longer one. It keeps answers out of places. It is never proof that an app is right: see `same`. */
export function shows(text: string, value: string | string[]): boolean {
  const words = ` ${bare(text)} `
  return [value].flat().some((one) => {
    const number = AMOUNT.exec(plain(one))
    return number ? amounts(text).some((found) => equal(found, amount(number))) : spellings(one).some((spelling) => words.includes(` ${bare(spelling)} `))
  })
}

export const YES_NO = /^(yes|no)$/
/** Words that turn an answer round. "No. 4B" is a number and not one of them. */
const NOT = /\b(not|never|none|nobody|without|cannot|unknown|(is|are|was|were|do|does|did|has|have|had|wo|ca|should|need|must)nt|no(?! \d))\b/g
/** Whether an answer that was read out is this value and no other: one day, one amount, or the words without a "not". */
export function same(answer: string, value: string | string[]): boolean {
  const words = bare(answer)
  // A reader puts " / " between two different things the screens say. One side with this value and one without contradict each other.
  const sides = answer.split(' / ').map((side) => [value].flat().some((one) => spellings(one).some((spelling) => ` ${bare(side)} `.includes(` ${bare(spelling)} `))))
  const contradicts = sides.includes(true) && sides.includes(false)
  return [value].flat().some((one) => {
    // Two answers read out as "yes / no" contradict each other, whichever comes first.
    if (YES_NO.test(one)) return words.split(' ')[0] === one && !answer.split(' / ').some((side) => bare(side).split(' ')[0] === (one === 'yes' ? 'no' : 'yes'))
    const number = AMOUNT.exec(plain(one))
    if (number) {
      const want = amount(number)
      // The amount on each side has to be this one. A side without an amount, as in "$1,524.40 / month", says nothing else.
      const found = answer.split(' / ').flatMap((side) => {
        const all = amounts(side).filter(({ percent }) => percent === want.percent), sums = all.filter(({ money, exact }) => money || exact)
        return sums.length ? sums : all
      })
      return found.length > 0 && found.every((one) => equal(one, want))
    }
    const found = spellings(one).map(bare).filter((spelling) => ` ${words} `.includes(` ${spelling} `)).sort((a, b) => b.length - a.length)[0]
    if (found === undefined) return false
    const rest = ` ${words} `.replace(` ${found} `, ' ').trim()
    if (DAY.test(one)) return !OTHER_DAY.test(rest)
    return !contradicts && (words.match(NOT) ?? []).length === (found.match(NOT) ?? []).length && rest.split(' ').length <= 12
  })
}
/** Whether a day was read out as the right one, but without its year. */
export const lacksYear = (answer: string, value: string | string[]): boolean => [value].flat().some((one) => DAY.test(one) && !/\b\d{4}\b/.test(bare(answer)) && spellings(one, false).some((day) => ` ${bare(answer)} `.includes(` ${bare(day)} `)))

/** Every answer the saved record has to show. */
export const recordOf = (job: StrangerJob): Fact[] => [...job.parts.flatMap((part) => part.saved), ...(job.figures ?? []), ...(job.ask?.saved ?? [])]
/** Every answer the stranger is asked about. */
const answersOf = (job: StrangerJob): Fact[] => [...recordOf(job), ...(job.questions ?? [])]
export const TODAY = '{today}'
/** What the job's messages must say. */
const told = (job: StrangerJob): Fact[] => (job.next?.messages ?? []).flatMap(({ holds }) => holds ?? [])
/** Every value that gives the job away. */
export const valuesOf = (job: StrangerJob): string[] => [...answersOf(job), ...told(job)].flatMap(({ is, never = [] }) => [is, never].flat()).filter((value) => value !== TODAY && !YES_NO.test(value))

/** Everything the stranger is given to read. */
const given = (job: StrangerJob): string => [job.who, job.company, ...job.parts.map((part) => part.do), job.unreadable?.do, job.ask?.do, job.ask?.approve, job.ask?.person, job.ask?.answer, job.next?.do, job.next?.approve, ...[...answersOf(job), ...told(job)].map((fact) => fact.asks)].join('\n')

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

  const words = given(job)
  const ids = new Set<string>()
  const facts = [...answersOf(job), ...told(job)]
  for (const { id, asks, is } of facts) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id ?? '') || ids.has(id)) wrong.push(`the answer "${id}" needs its own lower-case id`)
    ids.add(id)
    need(asks, `${id}.asks`)
    if (typeof is === 'string' && YES_NO.test(is)) continue
    if (![is].flat().length || [is].flat().some((value) => typeof value !== 'string' || value.replace(/[^\p{L}\p{N}]/gu, '').length < 3)) wrong.push(`${id} is too short to tell from other words`)
    else if ([is].flat().some((value) => shows(String(job.company), value))) wrong.push(`${id} is the company's name, which stands on every page`)
    else if (typeof asks === 'string' && shows(asks, is)) wrong.push(`the question of ${id} gives its answer away`)
  }
  if (!wrong.length) for (const { id, is } of [...(job.figures ?? []), ...(job.questions ?? [])]) if (!YES_NO.test(String(is)) && shows(words, is)) wrong.push(`the answer ${id} is in the words the stranger reads`)
  if (!job.practice && insideCheckout(file)) wrong.push('a hidden job must not lie in a git checkout. Move it, or set practice: true if anyone may read it')
  if (wrong.length) throw new Error(`job: ${wrong.join('; ')}`)

  const digest = createHash('sha256').update(readFileSync(file))
  for (const name of Object.keys(paths).sort()) digest.update(name).update(readFileSync(paths[name]!))
  return { ...job, files: Object.keys(paths), paths, digest: digest.digest('hex') }
}
