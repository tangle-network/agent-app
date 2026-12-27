/**
 * The stranger: someone who has never seen the app and has only a goal, the screen and a few files. Something outside
 * chooses each move (a model, a person or a command) and this drives it through the recorder. What the stranger says
 * about the work is never evidence. `stranger-check.ts` reads the app for that.
 */
import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'
import type { BrowserContext, Locator, Page } from 'playwright'
import { oneLine, type Journey } from './journey.js'

export interface StrangerSees {
  you: string
  goal: string
  /** The screen as a screen reader gives it. `[ref=e12]` names a thing to press or fill in. */
  screen: string
  address: string
  /** Moves already made for this goal, and what went wrong with one. */
  did: string[]
  /** Names of the files the person has. */
  files: string[]
  /** What has reached this person's own address. */
  mail: string[]
  movesLeft: number
}

export type StrangerMove =
  | { press: string }
  | { type: string; into: string }
  | { choose: string; from: string }
  | { attach: string; to: string }
  /** Writes to the app's assistant and presses `press` to send it. */
  | { say: string; into: string; press: string }
  /** Opens a link from `mail`. */
  | { open: string }
  | { wait: number }
  | { back: true }
  | { done: string }
  | { stuck: string }

export type Stranger = (sees: StrangerSees) => Promise<StrangerMove>

export interface Screen { text: string; address: string; picture: string | null }

/** One person in one browser session. */
export interface Visit {
  journey: Journey
  /** The recorded page, and the tab the person looks at now. */
  page: Page
  view: Page
  context: BrowserContext
  you: string
  /** Typed for the person where they write `{password}`, so whoever chooses the moves never reads it. */
  password?: string
  typed: string[]
  screens: Screen[]
  mail: () => Promise<string[]>
}

const RULES = `You use a web app on a phone. You have never seen it and nobody can help you. You get your goal and the screen.
Answer with one JSON object and nothing else, one of:
{"press":"e12"}  {"type":"words","into":"e12"}  {"choose":"option","from":"e12"}  {"attach":"file name","to":"e12"}
{"say":"words to the app's assistant","into":"e12","press":"e13"}  {"open":"a link from mail"}  {"wait":seconds}  {"back":true}
{"done":"what you see that shows it"}  {"stuck":"what you looked for and did not find"}
Names such as e12 are in [ref=...] on the screen. Where a password is asked for, type {password}.
Do only what the goal says. Use its words and names exactly. Reading a file can take 3 minutes: wait as long as the screen says that the app is working. Say done only when the screen shows it, and stuck when you see no way on.`

const KINDS = ['press', 'type', 'choose', 'attach', 'say', 'open', 'wait', 'back', 'done', 'stuck'] as const

/** One move from an answer, or an error that says what was wrong with it. */
function readMove(answer: string): StrangerMove {
  const move = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as Record<string, unknown>
  const kind = move.say ? 'say' : KINDS.find((name) => name in move)
  const second = ({ type: ['into'], choose: ['from'], attach: ['to'], say: ['into', 'press'] } as Record<string, string[]>)[kind ?? ''] ?? []
  const right = kind === 'wait' ? Number.isFinite(move.wait) : kind === 'back' ? move.back === true : typeof move[kind ?? ''] === 'string'
  if (!kind || !right || second.some((name) => typeof move[name] !== 'string')) throw new Error('that is not one of the moves')
  return move as StrangerMove
}

/** A command that reads one `StrangerSees` a line and answers each with one move on a line. */
export function commandStranger(command: string): Stranger & { close(): void } {
  const child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async (sees: StrangerSees) => {
    child.stdin.write(JSON.stringify(sees) + '\n')
    const { value, done } = await lines.next()
    if (done) throw new Error('the stranger ended before the work did')
    return readMove(String(value))
  }
  return Object.assign(next, { close: () => { child.kill() } })
}

/** A model behind any address that speaks chat completions. */
export function modelStranger(o: { url: string; key?: string; model: string }): Stranger {
  return async (sees) => {
    const messages = [{ role: 'system', content: RULES }, { role: 'user', content: JSON.stringify({ ...sees, screen: undefined }) + `\n\nThe screen:\n${sees.screen}` }]
    for (let tries = 1; ; tries += 1) {
      const response = await fetch(`${o.url.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(180_000),
        headers: { 'content-type': 'application/json', ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) },
        body: JSON.stringify({ model: o.model, messages, stream: false }),
      })
      if (!response.ok) throw new Error(`the stranger's model answered ${response.status}`)
      const { choices, error } = (await response.json()) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } }
      if (error) throw new Error(`the stranger's model failed: ${error.message}`)
      const answer = choices?.[0]?.message?.content ?? ''
      try {
        return readMove(answer)
      } catch (error) {
        if (tries === 3) throw new Error('the stranger\'s model gave no usable move three times')
        messages.push({ role: 'assistant', content: answer || '(nothing)' }, { role: 'user', content: `${(error as Error).message}. Answer with one JSON object from the list.` })
      }
    }
  }
}

/** All the words on a page, in fields and frames too, wherever it is scrolled to. What the stranger typed while only looking is left out. */
export async function pageText(page: Page): Promise<string> {
  const read = () => [document.body?.innerText ?? '', ...[...document.querySelectorAll<HTMLInputElement>('input:not([type=password]), textarea, select')].filter((el) => !el.hasAttribute('data-stranger')).map((el) =>
    el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent ?? '' : el.value)].join('\n')
  return (await Promise.all(page.frames().map((frame) => frame.evaluate(read).catch(() => '')))).join('\n')
}

const nameOf = (target: Locator) => target.evaluate((el) => {
  const field = el as HTMLInputElement
  return (el.getAttribute('aria-label') || field.labels?.[0]?.textContent || el.textContent || field.placeholder || el.tagName).trim()
}).then((name) => oneLine(name, 60))

async function attach(visit: Visit, target: Locator, path: string): Promise<void> {
  if (await target.evaluate((el) => el instanceof HTMLInputElement && el.type === 'file')) return target.setInputFiles(path)
  const picker = visit.view.waitForEvent('filechooser', { timeout: 8_000 }).catch(() => null)
  await visit.journey.click(target)
  const chooser = await picker
  if (!chooser) throw new Error('pressing it did not ask for a file')
  await chooser.setFiles(path)
}

export interface Goal {
  goal: string
  /** Where each file is, by name. */
  files?: Record<string, string>
  /** Only looks: nothing may be attached or said. */
  looking?: boolean
  /** Presses every button twice at once. */
  twice?: boolean
  moves?: number
}

/** A page can be on its way to the next one when it is read. */
const read = <T>(work: () => Promise<T>): Promise<T> => work().catch(async () => { await new Promise((next) => setTimeout(next, 1_500)); return work() })

/** How long a person waits for a file to be read, as long as the screen says that the app is working on it. */
export const READING_MS = 180_000

/** The screen as the stranger gets it. The browser's own account of one spells out a password field. */
async function sees(visit: Visit, goal: string, movesLeft: number, did: string[] = [], files: string[] = []): Promise<StrangerSees> {
  const blank = (text: string) => visit.password ? text.replaceAll(visit.password, '{password}') : text
  if (visit.view.isClosed()) visit.view = visit.page
  visit.screens.push({ text: await pageText(visit.view), address: visit.view.url(), picture: visit.journey.steps.at(-1)?.screen?.picture ?? null })
  return {
    you: visit.you, goal, address: new URL(visit.view.url()).pathname, did: did.map(blank), files, mail: (await visit.mail()).map(blank), movesLeft,
    screen: blank(await read(() => visit.view.locator('body').ariaSnapshot({ mode: 'ai' }))).slice(0, 40_000),
  }
}

/** One question about what is on the screen, for the few things no word list can settle. Null when the answer is neither. */
export async function yesOrNo(visit: Visit, stranger: Stranger, question: string): Promise<{ yes: boolean | null; words: string }> {
  const move = await stranger(await sees(visit, `Answer one question about this screen, and touch nothing. ${question} For yes, give {"done":"the words that say it"}. For no, give {"stuck":"no"}.`, 1))
  return 'done' in move ? { yes: true, words: move.done } : { yes: 'stuck' in move ? false : null, words: '' }
}
export const stillReading = async (visit: Visit, stranger: Stranger): Promise<boolean> => (await yesOrNo(visit, stranger, 'Does it say that the app is still working on a file?')).yes === true

/** Lets the stranger work until they say it is done or that they are stuck. */
export async function pursue(visit: Visit, stranger: Stranger, o: Goal): Promise<{ done: boolean; words: string }> {
  const { journey, page } = visit
  const did: string[] = []
  /** When the stranger last did something, and whether a file was part of it. Waiting for one costs no move. */
  let [acted, added] = [Date.now(), false]
  const tab = () => visit.view === page ? undefined : visit.view
  for (let left = o.moves ?? 30; left > 0;) {
    const move = await stranger(await sees(visit, o.goal, left, did, Object.keys(o.files ?? {})))
    const waits = Date.now() - acted < READING_MS
    if ('done' in move) return { done: true, words: move.done }
    if ('stuck' in move) {
      if (!added || !waits || !await stillReading(visit, stranger)) return { done: false, words: move.stuck }
      await journey.step('Waits', () => journey.pause(10_000), page, { tab })
      continue
    }
    if (!('wait' in move)) acted = Date.now()
    if (!('wait' in move) || !waits) left -= 1
    const at = (ref: string) => visit.view.locator(`aria-ref=${ref.replace(/[^\w]/g, '')}`)
    const ref = 'into' in move ? move.into : 'press' in move ? move.press : 'from' in move ? move.from : 'to' in move ? move.to : null
    const name = ref === null ? '' : await nameOf(at(ref)).catch(() => ref)
    const [caption, work] = act()
    await journey.step(caption, work, page, { detour: 'The stranger looks for another way', tab })
    const { ok, error } = journey.steps.at(-1)!
    if (ok && 'attach' in move) added = true
    did.push(ok ? caption : `${caption}: that did not work. ${oneLine(error ?? '', 160)}`)

    function act(): [string, () => Promise<unknown>] {
      if ('say' in move) return [`Asks in “${name}”`, async () => {
        if (o.looking) throw new Error('Only look now. Do not ask for anything')
        visit.typed.push(move.say)
        await journey.sendInThread(page, move.say, { input: at(move.into), send: at(move.press), caption: 'Sends it', timeoutMs: 5 * 60_000 })
      }]
      if ('press' in move) return [`Presses “${name}”`, () => journey.click(at(move.press), { twice: o.twice })]
      if ('type' in move) return [`Fills in “${name}”`, async () => {
        const target = at(move.into)
        if (!move.type.includes('{password}')) visit.typed.push(move.type)
        const text = move.type.replaceAll('{password}', visit.password ?? '')
        // The browser draws its own picker for these, and typing into one means something else in each country.
        if (await target.evaluate((el) => el instanceof HTMLInputElement && ['date', 'time', 'month', 'week', 'datetime-local', 'range', 'color'].includes(el.type))) return target.fill(text)
        await target.fill('')
        if (o.looking) await target.evaluate((el) => el.setAttribute('data-stranger', ''))
        await journey.type(target, text, { delay: text.length > 200 ? 2 : 12 })
      }]
      if ('choose' in move) return [`Chooses in “${name}”`, () => at(move.from).selectOption({ label: move.choose })]
      if ('attach' in move) return [`Adds a file at “${name}”`, async () => {
        const path = o.files?.[basename(move.attach)]
        if (o.looking || !path) throw new Error(o.looking ? 'Only look now. Do not add anything' : 'You have no file with that name')
        await attach(visit, at(move.to), path)
      }]
      if ('open' in move) return ['Opens a link from a message', async () => {
        if (!(await visit.mail()).some((text) => text.includes(move.open))) throw new Error('That link is in no message to you')
        await visit.view.goto(move.open)
      }]
      if ('wait' in move) return ['Waits', () => journey.pause(Math.min(60, Math.max(1, move.wait)) * 1_000)]
      return ['Goes back', async () => { if (visit.view === page) await page.goBack(); else await visit.view.close() }]
    }
  }
  return { done: false, words: `Not finished after ${o.moves ?? 30} moves` }
}
