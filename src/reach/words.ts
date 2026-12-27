// What a person's own words mean: a stop, a yes, or an answer. The only place that reads them.
import type { ReachAsk, ReachChannel } from './types'

const plainly = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/^((hi|hello|hola|please|por favor|i (want|would like) to|can you|could you) )+|( (please|por favor|thanks|thank you|gracias))+$/g, '')
const ME = '(me|us|(this|my) (number|phone|email|address))'
const MENSAJES = '((mas|sus|tus|estos|los) )*(mensajes|textos|correos)'
const LIST = '( (from|off)( (this|your|the|these|those|all|any|mailing|email|text))*( (list|lists|emails|texts|messages))?)?'
const STOP = new RegExp(`^((stop( (all|it|now|please))*)( stop)*|stopall|cancel( all)?|end|quit|opt ?(me )?out|unsubscribe( ${ME})?${LIST}|revoke|alto|parar|cancelar|baja|basta( ya)?|(quiero )?(darme|dame|denme) de baja|`
  + `(stop|quit) (text|message|email|contact|call|writ)(ing)?( to)?( ${ME})?|(stop|quit) sending( ${ME})?( (any|more|the|these|your))*( (texts|messages|emails))?|(do not|dont|never) (text|message|email|contact|call|write)( to)? ${ME}|no more (texts|messages|emails)|`
  + `(remove|delete|take) ${ME}${LIST}|leave (me|us) alone|no mas ${MENSAJES}|no (quiero|queremos)( recibir)? ${MENSAJES}|no (me|nos) (escrib(a|an|as)|llam(e|en|es)|contact(e|en|es)|envi(e|en|es) ${MENSAJES}|mand(e|en|es) ${MENSAJES})|dej(a|e|en) de (escribir|llamar|contactar|molestar)(me|nos)?)`
  + '( (again|any ?more|at all|mas|nunca mas))?$')
/** A clear request for no more messages, in English or Spanish. "Stop by Friday" is not one. */
export const asksToStop = (text: string) => STOP.test(plainly(text))
export const saysStart = (text: string) => /^(start|unstop|resume|empezar|comenzar)$/.test(plainly(text))
export const saysYes = (text: string) => /^(yes|yeah|yep|y|si|sure|ok|okay|claro)$/.test(plainly(text))

/** What the words mean for an ask: the option itself for a choice, by name or number. */
export function answerTo(ask: ReachAsk, text: string): string | undefined {
  if (ask.kind !== 'choice') return ask.kind === 'text' && text ? text : undefined
  const said = plainly(text)
  return ask.options!.find((option, index) => plainly(option) === said || String(index + 1) === said)
}

const SIGNATURE = /^(--|—|–|(sent from|get outlook for|enviado desde|obtener outlook)\b.*)$/i
/** The words without a signature, to see what a reply means. What is saved keeps it. */
const unsigned = (lines: string[]) => { const end = lines.findIndex((line) => SIGNATURE.test(line.trim())); return (end < 0 ? lines : lines.slice(0, end)).join('\n').trim() }
const QUOTED = /^\s*>/
/** The message being answered: the line it starts on, the line after its heading, and whether its lines are marked with `>`. */
function quoteIn(lines: string[]): { at: number; from: number; marked: boolean; sure: boolean } | null {
  const marked = lines.some((line) => QUOTED.test(line))
  for (const [at, line] of lines.entries()) {
    // The heading can wrap over three lines.
    const ends = /^(On|El)\s.{4,}/.test(line) ? lines.slice(at, at + 3).findIndex((next) => /(wrote|escribió):\s*$/.test(next)) : -1
    if (ends >= 0) return { at, from: at + ends + 1, marked, sure: true }
    if (/^-{2,}\s*(Original|Forwarded|Mensaje)\b/i.test(line) || /^\*?(From|De):/.test(line) && lines.slice(at, at + 7).some((next) => /^\*?(Subject|Asunto):/.test(next))) return { at, from: at + 1, marked: false, sure: true }
    if (QUOTED.test(line)) return { at, from: at, marked, sure: false }
  }
  return null
}

export interface ReachWords {
  /** What they wrote, without the message it quotes. All of it when it is not `clear`. */
  words: string
  /** The same without a signature: what decides whether it is a yes or one of the options. */
  said: string
  /** False when an email mixes their words with quoted ones, so nobody can say for certain which are the answer. */
  clear: boolean
  stops: boolean
  /** Beside the stop they wrote something a person should read. */
  more: boolean
}

/** Reads a reply. A stop counts on a line of its own at the top, because people sign what they send. */
export function readWords(channel: ReachChannel, text: string): ReachWords {
  const whole = text.replaceAll('\r', '').trim(), lines = whole.split('\n'), quote = channel === 'email' ? quoteIn(lines) : null
  const above = quote ? lines.slice(0, quote.at).join('\n').replace(/[\s_]+$/, '') : whole, own = unsigned(above.split('\n'))
  const below = quote?.marked ? unsigned(lines.slice(quote.from).filter((line) => !QUOTED.test(line))) : ''
  const clear = !quote || quote.sure && own !== '' && !below
  const said = own || below || (quote ? '' : whole), first = said.split('\n', 1)[0]!, all = asksToStop(said), stops = all || asksToStop(first)
  return { words: clear ? above : whole, said, clear, stops, more: stops && !all && said.slice(first.length).trim().split(/\s+/).length > 5 }
}

/** Whether a machine wrote this email: an out-of-office reply or a bounce. Pass its headers. */
export function isAutomaticMail(headers: Record<string, string>): boolean {
  const header = (name: string) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1].trim().toLowerCase()
  const auto = header('auto-submitted')
  return auto !== undefined && auto !== 'no' || header('x-autoreply') !== undefined || header('x-autorespond') !== undefined || header('precedence') === 'auto_reply' || header('return-path') === '<>'
}
