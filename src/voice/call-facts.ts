import type { EndedCall } from './call'

/** How many turns before and after the cited one may hold an item's numbers and dates. */
const NEARBY_TURNS = 3

const fold = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

// ---- numbers, so "forty-two" said and "42" written are the same fact ----

const SMALL = new Map<string, number>()
const count = (from: number, step: number, words: string) =>
  words.split(' ').forEach((word, index) => SMALL.set(word, from + index * step))
count(0, 1, 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen')
count(1, 1, 'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth')
count(20, 10, 'twenty thirty forty fifty sixty seventy eighty ninety')
count(0, 1, 'cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve veinte veintiuno veintidos veintitres veinticuatro veinticinco veintiseis veintisiete veintiocho veintinueve treinta')
count(40, 10, 'cuarenta cincuenta sesenta setenta ochenta noventa cien')
count(200, 100, 'doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos')
SMALL.set('thirtieth', 30).set('ciento', 100)
const SCALE = new Map([['hundred', 100], ['thousand', 1000], ['k', 1000], ['mil', 1000], ['million', 1e6], ['millon', 1e6], ['millones', 1e6]])
/** Number words that usually mean something else: "that one", "a second", "once it ships". */
const LOOSE = new Set(['one', 'first', 'second', 'once', 'uno'])

interface SpokenNumber {
  digits: string
  loose: boolean
  /** Number words said straight after another, as in "one fifty": 150 was said and 50 was not. */
  bound: boolean
}

/** Numbers grouped as spoken together, so "555-0142" and "three thirty" stay one run. */
function numberRuns(text: string): SpokenNumber[][] {
  const runs: SpokenNumber[][] = []
  let run: SpokenNumber[] = []
  let total = 0
  let group: number | null = null
  let literal: string | null = null
  let loose = false
  let bound = false
  const flush = () => {
    if (group !== null || total > 0) run.push({ digits: literal ?? String(total + (group ?? 0)), loose, bound })
    total = 0
    group = null
    literal = null
    loose = false
    bound = false
  }
  const endRun = () => {
    flush()
    if (run.length) runs.push(run)
    run = []
  }
  const tokens = fold(text).replace(/:00\b/g, '').match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\p{L}+|[^\s\p{L}\d]/gu) ?? []
  for (const [index, token] of tokens.entries()) {
    const small = SMALL.get(token)
    const scale = SCALE.get(token)
    if (/^\d/.test(token)) {
      if (group !== null) flush()
      const digits = token.replaceAll(',', '')
      group = Number(digits)
      // "03" is the 3rd; "0142" is part of a phone number and keeps its zero.
      if (total === 0) literal = /^0\d{2,}$/.test(digits) || digits.length > 15 ? digits : String(group)
    } else if (small !== undefined) {
      const joins: boolean = group !== null && literal === null
        && ((small < 10 && group % 10 === 0 && group % 100 >= 20) || (small < 100 && group >= 100 && group % 100 === 0))
      if (group !== null && !joins) {
        const spelled = literal === null
        flush()
        bound = spelled
      }
      loose = group === null && total === 0 && LOOSE.has(token)
      group = joins ? group! + small : small
      // "the twelfth seven thirty" is a day and then a time.
      if (/(?:st|nd|rd|th)$/.test(token)) endRun()
    } else if (scale !== undefined && (token !== 'k' || group !== null)) {
      loose = false
      literal = null
      if (scale === 100) group = (group ?? 1) * 100
      else {
        total += (group ?? 1) * scale
        group = null
      }
    } else if ((token === 'and' || token === 'y') && SMALL.has(tokens[index + 1] ?? '') && literal === null
      && (group === null ? total > 0 : group >= 20 && group % (token === 'y' ? 10 : 100) === 0)) {
      continue
    } else if (token === '-' && literal === null) {
      continue // "forty-two"
    } else if (/^[-:/().+$]$/.test(token)) {
      flush()
    } else endRun()
  }
  endRun()
  return runs
}

const digitsOf = (run: SpokenNumber[]) => run.map(({ digits }) => digits).join('')

/** Every number in the text, and every stretch of neighbours read as one. */
function spokenNumbers(text: string): Set<string> {
  const spoken = new Set<string>()
  for (const run of numberRuns(text)) {
    for (let from = 0; from < run.length; from += 1) {
      if (run[from]!.bound) continue
      for (let to = from + 1; to <= Math.min(run.length, from + 16); to += 1) {
        if (!run[to]?.bound) spoken.add(digitsOf(run.slice(from, to)))
      }
    }
  }
  return spoken
}

// ---- days and months, across the languages a call and its summary may mix ----

let calendar: Map<string, string> | undefined
function calendarWords(): Map<string, string> {
  if (calendar) return calendar
  calendar = new Map([['today', 'today'], ['hoy', 'today'], ['tomorrow', 'tomorrow'], ['manana', 'tomorrow'],
    ['yesterday', 'yesterday'], ['ayer', 'yesterday'], ['tonight', 'tonight']])
  for (const locale of ['en', 'es', 'fr', 'de', 'it']) {
    const add = (part: 'weekday' | 'month', key: string, date: Date) =>
      calendar!.set(fold(new Intl.DateTimeFormat(locale, { [part]: 'long', timeZone: 'UTC' }).format(date)), key)
    for (let day = 1; day <= 7; day += 1) add('weekday', `day-${day}`, new Date(Date.UTC(2024, 0, day)))
    for (let month = 0; month < 12; month += 1) add('month', `month-${month}`, new Date(Date.UTC(2024, month, 1)))
  }
  for (const short of ['mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']) {
    // English was added first, so its word is the one found.
    calendar.set(short, calendar.get([...calendar.keys()].find((word) => word.startsWith(short))!)!)
  }
  return calendar
}
/** Everyday words unless capitalized: "they may", "the sun". */
const NEEDS_CAPITAL = /^(?:may|march|mar|sun|sat|wed)$/

// ---- names ----

const wordsOf = (text: string) => [...text.matchAll(/\p{L}[\p{L}\p{M}]*(?:['’]\p{L}+)*/gu)]
const nameKey = (word: string) => fold(word).replace(/['’]s$/, '').replace(/['’]/g, '')
const dayOf = (word: string) => NEEDS_CAPITAL.test(fold(word)) && !/^\p{Lu}/u.test(word) ? undefined : calendarWords().get(nameKey(word))
const NOT_A_NAME = new Set(['i', 'im', 'ill', 'ive', 'id', 'ok', 'okay', 'mr', 'mrs', 'ms', 'dr'])

function spokenWords(text: string): string[] {
  // "R-U-I-Z" spells a name the transcript may otherwise have wrong.
  const spelled = [...text.matchAll(/(?<!\p{L})\p{L}([-., ]{1,2})\p{L}(?:\1\p{L})+(?!\p{L})/gu)]
    .map(([letters]) => fold(letters).replace(/[^\p{L}]/gu, ''))
  return [...wordsOf(text).map(([word]) => nameKey(word)), ...spelled]
}

/** Names a text states: capitalized words inside a sentence, and the parts of any web or email address. */
function writtenNames(text: string, capitalsMeanNames: boolean): string[] {
  const names = [...text.matchAll(/https?:\/\/\S+|\S+@\S+|\b[\w-]+(?:\.[a-z]{2,})+\b/g)]
    .flatMap(([address]) => address.match(/\p{L}+/gu) ?? []).filter((part) => !/^(?:https?|www)$/i.test(part))
  if (!capitalsMeanNames) return names
  for (const match of wordsOf(text)) {
    const word = match[0]
    const startsSentence = /(?:^|[.!?:;]\s*["'“(]*|\n)\s*["'“(]*$/u.test(text.slice(0, match.index))
    if (startsSentence || !/^\p{Lu}/u.test(word) || /^\p{Lu}{1,3}$/u.test(word) || calendarWords().has(fold(word))) continue
    names.push(word)
  }
  return names
}

/**
 * Checks a written line against what was said. Numbers, days and months must be
 * in the turns around `turn` (the whole call without one). Names must be somewhere
 * in the call, its purpose or the person's name, because people say a name once and
 * then "she". This proves the facts were spoken, not that the sentence is right.
 */
export function callFactCheck(call: EndedCall, language?: string): (text: string, names: readonly string[], turn?: number) => boolean {
  const known = new Set(spokenWords([call.personName ?? '', call.purpose ?? '', ...call.turns.map((turn) => turn.text)].join('\n')))
  // German capitalizes every noun, so there only the names the model lists are checked.
  const capitalsMeanNames = !/^de\b/i.test(language ?? '')
  return (text, names, turn) => {
    const named = [...names, ...writtenNames(text, capitalsMeanNames)].flatMap((name) => wordsOf(name).map(([word]) => nameKey(word)))
    if (named.some((name) => !known.has(name) && !NOT_A_NAME.has(name) && !calendarWords().has(name))) return false

    const nearby = turn === undefined ? call.turns : call.turns.slice(Math.max(0, turn - NEARBY_TURNS), turn + NEARBY_TURNS + 1)
    const spoken = nearby.map((entry) => spokenNumbers(entry.text))
    const said = (number: string) => spoken.some((numbers) => numbers.has(number))
    if (!numberRuns(text).every((run) => said(digitsOf(run)) || run.every(({ digits, loose }) => loose || said(digits)))) return false

    const days = new Set(nearby.flatMap((entry) => wordsOf(entry.text).map(([word]) => dayOf(word))))
    return wordsOf(text).every(([word]) => {
      const day = dayOf(word)
      // "mañana" is also "morning".
      return !day || days.has(day) || fold(word) === 'manana'
    })
  }
}
