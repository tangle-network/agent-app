// What a person's own words mean. The only place that reads them. It says what is certain; everything else is for a person.
import type { ReachAsk, ReachChannel } from './types'

/** Small letters and digits alone, without accents, marks or styled letters. */
const bare = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’`´]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const plainly = (text: string) => bare(text).replace(/^((hi|hello|hola|please|por favor|i (want|would like) to|can you|could you) )+|( (please|por favor|thanks|thank you|gracias))+$/g, '')

const WRITE = '(text|messag|messagi|email|mail|contact|call|writ)(e|ing)?', ME = '(me|us|this (number|phone|email|address))'
const STOP = new RegExp(`^(s ?t ?o ?p( (it|now|all|this|these|please))*|end|quit|cancel( all)?|revoke|opt ?(me )?out|unsubscribe( ${ME})?( from .*)?|(stop|quit) (${WRITE}|sending)( to)?( ${ME})?( (any|more|the|these|your))*( (texts|messages|emails))?|(do not|dont|never) ${WRITE}( to)? ${ME}|`
  + `(take|remove|delete) ${ME}( (off|from)( \\w+){1,4})?|leave (me|us) alone|no more (texts|messages|emails)|alto|baja|basta( ya)?|parar|cancelar|(quiero )?(darme|dame|denme) de baja|no (me|nos) (escrib|llam|contact|envi|mand)\\w+( mas)?( (mensajes|textos|correos))?|`
  + `(ya )?no (mas|quiero( recibir)?( mas)?) (mensajes|textos|correos)|dej(a|e|en) de (escribir|llamar|mandar|contactar|molestar)(me|nos)?( (mensajes|textos|correos))?)( (again|any ?more|at all|mas|nunca mas))?$`)
/** A certain request for no more messages, in English or Spanish. "Stop by Friday" is not one. */
export const asksToStop = (text: string) => STOP.test(plainly(text))
/**
 * A sign of one, in the languages we know a word of. No list finds them all, and nothing rests on this one: whatever is not
 * certain is held, and nothing goes to an address while something it wrote is unread.
 */
const MAY_STOP = new RegExp('\\b(s+t+o+p+\\w*|\\w*su[bs]\\w?cri\\w*|unsub\\w*|opt\\w* ?(me )?out|quit\\w*|cancel\\w*|remov\\w*|revo[ck]\\w*|block\\w*|spam\\w*|scam\\w*|harass\\w*|refrain|cease|desist|enough|no ?(longer|more)|any ?more|leave (me|us)|let (me|us) (be|alone|go|out)|delete|not interested|wrong (number|person|phone|e?mail|address|one|guy|man|woman|lady)|off (your|the|this|that|my|of|what\\w*)|end (this|these|the|it|all)|to end|go away|get lost|lose my|fuck\\w*|'
  + 'alto|basta\\w*|baja|pare[mn]?|parar|suspend\\w*|ces[ea]\\w*|dej(a|e|en|ar|ame|enme)|ya (no|estuvo)|(no|nunca) mas|en paz|borr\\w*|elimin\\w*|equivocad\\w*|molest\\w*|abmeld\\w*|arret\\w*|desab\\w*|sair)\\b'
  + '|\\b(dont|do not|did not|not|never|no|nunca|sin|nao|nicht|kein\\w*|pas|non)\\b.{0,60}\\b(text|messag|e?mail|contact|call|writ|send|want|wish|escrib|llam|mand|envi|mensaj|correo|quier|dese|nachricht|schreib)')
/** All that may stand beside a date, a number or the thing named without changing what it says. One word more, and a person looks. */
const HARMLESS = new RegExp('^(\\d+(st|nd|rd|th|k|am|pm)?|(i|im|we|are|am|is|its|it|the|a|an|in|on|of|since|from|to|and|about|around|approx|approximately|exactly|usd|dollars?|bucks'
  + '|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|(mon|tues|wednes|thurs|fri|satur|sun)day'
  + '|soy|estoy|somos|es|son|el|la|en|de|del|desde|al|y|unos|como|dolares|pesos|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre))$')
const STREET = /^\d+\w?( \S+){1,3} (st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|dr|drive|ct|court|pl|place|way|hwy|highway)( (apt|unit|suite|ste|no) \w{1,4})?$/
/** All it says is that something is here, or thanks. */
const BESIDE = /^((ok|okay|thanks|thank you|gracias|hi|hello|hola|here|attached|see|is|are|it|they|this|you go|the|my|a|for|file|files|photo|photos|picture|copy|document|aqui|esta|estan|va|van|adjunto|el|la|los|las|mi|foto|fotos|archivo|documento)( |$))+$/

const YES = /^(yes|yeah|yep|yup|y|si|sure|claro)$/, NO = /^(no|nope|nah|n)$/
export const saysStart = (text: string) => /^(start|unstop|resume|empezar|comenzar)$/.test(plainly(text))
export const saysYes = (text: string) => YES.test(plainly(text)) || /^(ok|okay)$/.test(plainly(text))

/** What the words mean for an ask: the option itself for a choice, by name, by number, or by any word for yes and no. */
export function answerTo(ask: ReachAsk, text: string): string | undefined {
  if (ask.kind !== 'choice') return ask.kind === 'text' && text ? text : undefined
  const said = plainly(text), options = ask.options!, only = (fits: (option: string) => boolean) => { const found = options.filter((option) => fits(plainly(option))); return found.length === 1 ? found[0] : undefined }
  return only((option) => option === said) ?? (YES.test(said) ? only((option) => YES.test(option)) : NO.test(said) ? only((option) => NO.test(option)) : options.some((option) => /^\d+$/.test(option.trim())) ? undefined : options[Number(/^\d$/.test(said) ? said : 0) - 1])
}

/** Where a mail program can break a private link over two lines. */
const WRAP = '(?:=?\\r?\\n[>\\t ]*|[\\u00ad\\u200b-\\u200d])?'
/** At every place in a text, because a list of numbers right before a link looks like the start of one. */
const MAYBE_ID = new RegExp(`(?=((?:[0-9a-f]${WRAP}){20})[\\w-])`, 'gi')
/** A mail program can put a link, encoded, inside a link of its own. */
const RUN = /[\w+/-]{56,}/g
const opened = (run: string) => { const bytes = run.replaceAll('-', '+').replaceAll('_', '/'); return [0, 1, 2, 3].map((from) => atob(bytes.slice(from, (bytes.length - from) % 4 === 1 ? -1 : undefined))) }
/** What could be the request in a private link. Only those that exist are one: phone numbers and invoices look the same. */
export const linkIds = (text: string) => [...new Set([text, ...(text.match(RUN) ?? []).flatMap(opened)].flatMap((one) => [...one.matchAll(MAYBE_ID)].map((found) => found[1]!.replace(/[^\da-f]/gi, '').toLowerCase())))]
/** Everything as it came, but for the private links to these requests: they open them, so they are never kept. */
export function withoutLinks(text: string, ids: string[]): string {
  if (!ids.length) return text
  const link = new RegExp(`(?:${ids.map((id) => [...id].join(WRAP)).join('|')})${WRAP}(?:[\\w-]${WRAP}){21}[\\w-]+`, 'gi')
  return text.replace(link, '[private link]').replace(RUN, (run) => opened(run).some((one) => one.search(link) >= 0) ? '[private link]' : run)
}

const MARK = /^[\s>]*/, SIGNATURE = /^(--|—|–|((sent|get) (from|outlook)|enviado desde|obtener outlook)\b.*)$/i
/** The words without a signature, to see what a reply means. What is saved keeps it. */
const unsigned = (text: string) => { const lines = text.split('\n'), end = lines.findIndex((line) => SIGNATURE.test(line.trim())); return (end < 0 ? lines : lines.slice(0, end)).join('\n').trim() }
const DIVIDER = /^(_{5,}|-{2,}\s*\p{L}.*-{2,}|begin forwarded message:?)$/iu, HEADER = /^\W*(from|sent|to|cc|date|subject|reply-to|de|enviado( el)?|para|fecha|asunto|von|gesendet|an|betreff)\W*:/i
const DATED = /\b\d{1,2}[:.h]\d\d\b|\b(19|20)\d\d\b/
/** The last line of "On Tuesday, January 12, somebody wrote:", which can wrap over three. */
const headingFrom = (lines: string[], end: number) => {
  if (!/:\s*$/.test(lines[end]!)) return -1
  for (let from = end; from >= Math.max(0, end - 2) && lines[from]!.replace(MARK, ''); from--) {
    const said = lines.slice(from, end + 1).join(' ')
    if (DATED.test(said) && said.includes('@') || /(wrote|escribi[oó])\s*:\s*$/.test(said) && /^[\s>]*(On|El)\b/.test(lines[from]!)) return from
  }
  return -1
}
const words = (text: string) => bare(text.replace(/\S*\[private link\](\S|\[private link\])*/g, ' '))
/** Takes each line we sent out of a text, once, longest first. What is left was not ours. */
const minus = (text: string, ours: string[], atLeast = 1) => ours.reduce((left, line) => line.split(' ').length < atLeast ? left : ` ${left} `.replace(` ${line} `, ' ').trim(), words(text))

export interface ReachWords {
  /** All of it, with a subject of their own on top. */
  whole: string
  /** What they wrote themselves, above the message they quote. */
  words: string
  /** The same without a signature: what decides whether it is a yes or one of the options. */
  said: string
  /** Their words stand apart from what they quote, and the quote is as we sent it. */
  clear: boolean
  /** It asks something back. */
  asks: boolean
  stop: 'certain' | 'possible' | null
  /** Beside a certain stop they wrote something a person should read. */
  more: boolean
  /** A certain stop in words that could as well be the answer to a question. */
  double: boolean
}

/** Reads a reply. `sent` is everything this person got from us, so what they quote is told from what they typed. A `subject` of their own is their first line. */
export function readWords(channel: ReachChannel, text: string, sent: string[], subject = ''): ReachWords {
  const ours = [...new Set(sent.flatMap((one) => one.split('\n')).map(words))].filter(Boolean).sort((a, b) => b.length - a.length)
  const theirs = subject.replace(/^(\s*(re|fwd?|rv|aw|wg|enc)\s*:)+/i, '').trim(), whole = [...minus(theirs, ours) ? [theirs] : [], text.replaceAll('\r', '').trim()].join('\n').trim(), lines = whole.split('\n')
  const framed = new Set(channel === 'email' ? lines.flatMap((_, end) => { const from = headingFrom(lines, end); return from < 0 ? [] : Array.from({ length: end - from + 1 }, (_, step) => from + step) }) : [])
  const at = channel === 'email' ? lines.findIndex((line, index) => framed.has(index) || line.trimStart().startsWith('>') || DIVIDER.test(line.trim()) || line.split(' ').length > 3 && ours.includes(words(line))
    || /^\W*(from|de|von)\W*:/i.test(line) && lines.slice(index + 1, index + 3).some((next) => HEADER.test(next))) : -1
  const own = at < 0 ? whole : lines.slice(0, at).join('\n').trim(), said = unsigned(own), typed = minus(own, ours, 4)
  const left = at < 0 ? '' : minus(lines.slice(at).flatMap((line, index) => { const text = line.replace(MARK, ''); return framed.has(at + index) || DIVIDER.test(text.trim()) || index < 12 && HEADER.test(text) ? [] : [text] }).join('\n'), ours)
  const top = said.split('\n', 1)[0]!, all = asksToStop(said || left), rest = said.slice(top.length).trim().split(/\s+/).filter(Boolean).length
  // A stop on a line of its own at the top counts, because people sign what they send. One word there could begin something else.
  const certain = all || asksToStop(top) && (rest < 4 || /^(stop|unsubscribe|alto)$|\s/.test(plainly(top)))
  return {
    whole, words: own, said, clear: own !== '' && !left && typed === words(own), asks: /[?¿？؟]/.test(said), stop: certain ? 'certain' : MAY_STOP.test(typed) || MAY_STOP.test(left) ? 'possible' : null,
    more: certain && !all && rest > 5, double: certain && !/^s t o p|\b(stop|unsub\w*|alto|text\w*|e?mail\w*|contact\w*|call\w*|writ\w*)\b(?! it$)|( \S+){3}/.test(plainly(said)),
  }
}

/** The one check, for every way words arrive, of what is not surely an answer. */
export const mayAskToStop = (text: string) => readWords('sms', text, []).stop !== null

/**
 * Whether `said` surely answers a question. When it offers two things ("single or married") they name one of them.
 * Otherwise they carry a number or a date, or a street when it asks where. Their own `name` may stand under it. Everything else is for a person, however likely it looks.
 */
export function surelyAnswers(said: string, question: string, name: string): boolean {
  if (/\p{Extended_Pictographic}/u.test(said)) return false
  const text = plainly(said), asked = bare(question), offered = [...asked.matchAll(/(?<=(\S+) (?:or|o) )\S+/g)].flatMap((two) => [two[1]!, two[0]]), all = text.split(' '), named = all.filter((word) => offered.includes(word))
  if (/\b(where|address|street)\b/.test(asked)) return STREET.test(text)
  const known = [...named, ...bare(name).split(' '), /\b(?:how many|cuant[oa]s) (\S+)/.exec(asked)?.[1]]
  return (offered.length ? named.length === 1 : /\d/.test(text)) && all.every((word) => known.includes(word) || HARMLESS.test(word))
}
/** Whether words beside a file only say that it is there, or who sent it. */
export function onlyBeside({ said, clear, asks }: ReachWords, name: string): boolean {
  const theirs = bare(name).split(' '), left = bare(said).split(' ').filter((word) => !theirs.includes(word)).join(' ')
  return clear && !asks && (!left || BESIDE.test(left))
}

/** Whether a machine wrote this email: an out-of-office reply or a bounce. Pass its headers. */
export function isAutomaticMail(headers: Record<string, string>): boolean {
  const header = (name: string) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1].trim().toLowerCase()
  const auto = header('auto-submitted')
  return auto !== undefined && auto !== 'no' || header('x-autoreply') !== undefined || header('x-autorespond') !== undefined || header('precedence') === 'auto_reply' || header('return-path') === '<>'
}
