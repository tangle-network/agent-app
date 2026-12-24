/**
 * What no check can measure, asked as yes or no about the saved pictures. An agent answers it away from CI.
 *
 *   agent-app-journeys questions <walks> --planted <folder> --out <packet>   pictures under blind names, and packet.json
 *   agent-app-journeys verdict <packet> <answers.json> --reader <name>       what the answers say, and whether to believe them
 *
 * The packet mixes in planted screens, good and bad, without saying which. A question counts only when the reader failed
 * every bad one and passed every good one. The key is written beside the packet, never in it.
 */
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { MeasurementRow } from '@tangle-network/agent-eval/stages'
import { startJourney, type Journey } from './journey.js'
import type { JourneysConfig } from './config.js'
import type { Page } from 'playwright'
import type { WalkKind, WalkRecord } from './walk.js'

/** Yes is the good answer to each. */
export const QUESTIONS = {
  'says-what': 'A stranger lands here from a link. From this picture alone, can they say what this place is and what they could do here?',
  'first-press': 'Does one thing stand out as the first to press, and does its name say what it does?',
  'button-guess': 'Before you open the second picture, write what you think the named button does. Then open it. Were you right?',
  'labels-earn': 'Does every label earn its place? Say no when one tells you that a normal thing is normal, repeats what stands beside it, or counts something nobody asked about.',
  'marks-read': 'Can a stranger tell what every mark, badge and number means without pressing it?',
} as const
export type QuestionId = keyof typeof QUESTIONS

export interface Ask {
  id: string
  question: QuestionId
  picture: string
  /** The button to guess, and the picture that shows what it did. */
  press?: string
  then?: string
}
export interface Answer { id: string; answer: 'yes' | 'no'; why: string; guess?: string }
interface KeyEntry { id: string; question: QuestionId; item: string; candidate: string; expected?: 'yes' | 'no'; says?: string }

/** A screen made to be answered one way: `good` must get a yes, and any other a no. */
export interface PlantedScreen {
  id: string
  question: QuestionId
  good: boolean
  /** What is right or wrong with it. Only the key holds this. */
  says: string
  on?: WalkKind
  open(page: Page, journey: Journey): Promise<unknown>
  change?(page: Page, journey: Journey): Promise<unknown>
  /** The button to guess. */
  press?: string
  then?(page: Page, journey: Journey): Promise<unknown>
}
export interface PlantedPicture { id: string; question: QuestionId; good: boolean; says: string; picture: string; press?: string; then?: string }

/** Takes the picture of each planted screen and leaves `questions.json` in `out`. */
export async function takePlanted(screens: readonly PlantedScreen[], o: { config: JourneysConfig; out: string }): Promise<PlantedPicture[]> {
  const taken: PlantedPicture[] = []
  for (const { id, question, good, says, on = '1440-light', open, change, press, then } of screens) {
    const journey = await startJourney(`ask-${id}`, { config: { ...o.config, outDir: o.out }, walk: { kind: on, path: 'questions', title: says } })
    try {
      const page = await journey.open('person', 'anon')
      await journey.step('Screen', async () => { await open(page, journey); await change?.(page, journey) }, page)
      if (then) await journey.step('Then', () => then(page, journey), page)
    } finally {
      await journey.finish({ film: false })
    }
    const [screen, next] = journey.steps.map((step) => join(basename(journey.outDir), step.screen!.picture))
    taken.push({ id, question, good, says, picture: screen!, ...(press && next ? { press, then: next } : {}) })
  }
  writeFileSync(join(o.out, 'questions.json'), JSON.stringify(taken, null, 2))
  return taken
}

/** Writes the packet a reader gets, and the key beside it. */
export function writePacket(walks: readonly WalkRecord[], plantedDir: string, out: string): { asks: number; key: string } {
  const planted = JSON.parse(readFileSync(join(plantedDir, 'questions.json'), 'utf8')) as PlantedPicture[]
  mkdirSync(out, { recursive: true })
  const names = new Map<string, string>()
  const blind = (file: string) => {
    const name = names.get(file) ?? `${randomBytes(4).toString('hex')}.png`
    if (!names.has(file)) copyFileSync(file, join(out, name))
    names.set(file, name)
    return name
  }
  const asks: Ask[] = []
  const key: KeyEntry[] = []
  const add = (ask: Omit<Ask, 'id'>, entry: Omit<KeyEntry, 'id' | 'question'>) => {
    const id = randomBytes(3).toString('hex')
    asks.push({ id, ...ask })
    key.push({ id, question: ask.question, ...entry })
  }
  for (const walk of walks) walk.steps.forEach(({ caption, screen }, i) => {
    // A screen that was not read is not the app's own.
    if (!screen.facts) return
    const picture = blind(join(walk.dir, screen.picture))
    const about = { item: `${walk.path}, ${walk.kind}, ${i + 1}. ${caption}`, candidate: walk.candidate }
    for (const question of i ? ['labels-earn', 'marks-read'] as const : ['says-what', 'first-press', 'labels-earn', 'marks-read'] as const) add({ question, picture }, about)
    const next = walk.steps[i + 1]?.screen
    if (next?.pressed) add({ question: 'button-guess', picture, press: next.pressed, then: blind(join(walk.dir, next.picture)) }, about)
  })
  for (const { id, question, good, says, picture, press, then } of planted) {
    const file = blind(join(plantedDir, picture))
    add({ question, picture: file, ...(press && then ? { press, then: blind(join(plantedDir, then)) } : {}) }, { item: id, candidate: 'planted', expected: good ? 'yes' : 'no', says })
    // Asked as much as any other screen, or the number of questions would give it away. These answers are not counted.
    for (const other of ['labels-earn', 'marks-read'] as const) if (other !== question) add({ question: other, picture: file }, { item: id, candidate: 'planted' })
  }
  asks.sort((a, b) => a.id.localeCompare(b.id))
  writeFileSync(join(out, 'packet.json'), JSON.stringify({
    how: 'Look at each picture before you answer. Answer every ask with { id, answer: "yes" or "no", why }, and write guess first where there is a second picture. Some screens were made to fail.',
    questions: QUESTIONS, asks,
  }, null, 2))
  const keyFile = `${resolve(out)}-key.json`
  writeFileSync(keyFile, JSON.stringify(key, null, 2))
  return { asks: asks.length, key: keyFile }
}

export interface Verdict {
  question: QuestionId
  /** Every bad planted screen got a no, and every good one a yes. */
  counts: boolean
  /** The planted screens the reader got wrong. */
  wrong: string[]
  planted: { bad: number; good: number }
  asked: number
  no: { item: string; why: string }[]
}

export function readVerdict(key: readonly KeyEntry[], answers: readonly Answer[]): Verdict[] {
  const given = new Map(answers.map((answer) => [answer.id, answer]))
  const missing = key.filter(({ id }) => !['yes', 'no'].includes(given.get(id)?.answer ?? ''))
  if (missing.length) throw new Error(`${missing.length} of ${key.length} asks have no yes or no: ${missing.slice(0, 5).map(({ id }) => id).join(', ')}`)
  return (Object.keys(QUESTIONS) as QuestionId[]).flatMap((question) => {
    const own = key.filter((entry) => entry.question === question && (entry.expected || entry.candidate !== 'planted'))
    if (!own.length) return []
    const planted = own.filter((entry) => entry.expected)
    const wrong = planted.filter((entry) => given.get(entry.id)!.answer !== entry.expected)
    const bad = planted.filter((entry) => entry.expected === 'no').length
    const real = own.filter((entry) => !entry.expected)
    return [{
      question, counts: !wrong.length && bad > 0 && planted.length > bad, wrong: wrong.map((entry) => entry.says ?? entry.item), planted: { bad, good: planted.length - bad }, asked: real.length,
      no: real.filter(({ id }) => given.get(id)!.answer === 'no').map(({ id, item }) => ({ item, why: given.get(id)!.why })),
    }]
  })
}

/** Reads a packet's key and a reader's answers, and writes the verdict and its ledger rows beside the packet. */
export async function writeVerdict(packet: string, answersFile: string, reader: string): Promise<{ verdicts: Verdict[]; rows: MeasurementRow[] }> {
  const base = resolve(packet)
  if (!existsSync(`${base}-key.json`)) throw new Error(`${base}-key.json is missing; it was written with the packet`)
  const key = JSON.parse(readFileSync(`${base}-key.json`, 'utf8')) as KeyEntry[]
  const answers = JSON.parse(readFileSync(answersFile, 'utf8')) as Answer[]
  const verdicts = readVerdict(key, answers)
  const { defineStageRegistry, MEASUREMENT_ROW_SCHEMA, openMeasurementLedger } = await import('@tangle-network/agent-eval/stages')
  const ids = Object.keys(QUESTIONS) as QuestionId[]
  const registry = defineStageRegistry({
    stages: ids.map((id) => ({ id, measures: [{ metric: 'yes', unit: 'answer', direction: 'higher', grader: 'judge', criteria: [QUESTIONS[id]], needsReference: false, binary: true, pass: 1 }] })),
    paths: [{ id: 'screen-questions', description: 'Yes or no about a saved picture', stages: ids }],
  })
  const at = new Date().toISOString()
  const rows = key.filter((entry) => entry.expected || entry.candidate !== 'planted').map(({ id, question, item, candidate, expected }): MeasurementRow => ({
    schema: MEASUREMENT_ROW_SCHEMA, run: basename(base), path: 'screen-questions', candidate, item, trial: 0, split: expected ? 'planted' : 'walk', stage: question, metric: 'yes',
    value: answers.find((answer) => answer.id === id)!.answer === 'yes' ? 1 : 0, unit: 'answer', judge: reader, ruler: 'screen-questions-1', harness: 'saved-pictures', timeMs: null, costUsd: null, at,
  }))
  await openMeasurementLedger(`${base}-ledger.jsonl`, registry).append(rows)
  writeFileSync(`${base}-verdict.json`, JSON.stringify(verdicts, null, 2))
  return { verdicts, rows }
}
