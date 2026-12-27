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
/** Any sign of one, in any language we know a word of. It is wide on purpose: a person looks, and that costs little. */
const MAY_STOP = new RegExp('\\b(s+t+o+p+\\w*|\\w*su[bs]\\w?cri\\w*|unsub\\w*|opt\\w* ?(me )?out|quit\\w*|cancel\\w*|remov\\w*|revo[ck]\\w*|block\\w*|bloque\\w*|spam\\w*|scam\\w*|harass\\w*|acos\\w*|cease|desist|enough|no longer|no ?more|any ?more|(leave|let) (me|us|him|her|them)|bother\\w*|annoy\\w*|delete|erase|forget (me|us)|not interested|wrong|'
  + 'had it|sick of|tired of|off (your|the|this|that|my|of|what\\w*)|(take|get) \\w+ off|lose (my|this)|end (this|these|the|it|all)|shut up|go away|get lost|fuck\\w*|report(ing)? (you|this)|alto|basta\\w*|baja|pare[mn]?|parar|parele|cese\\w*|deten\\w*|detien\\w*|dej(a|e|en|ar|ame|enme)|no mas|ya no|ya estuvo|nunca mas|'
  + 'en paz|borr\\w*|elimin\\w*|equivocad\\w*|molest\\w*|hart[oa]s?|no me interes\\w*|abmeld\\w*|aufhor\\w*|arret\\w*|desab\\w*|desinscri\\w*|sair|descadastr\\w*|smett\\w*)\\b'
  + '|\\b(dont|do not|didnt|did not|not|never|rather|no|nunca|sin|nao|nicht|kein\\w*|pas|non)\\b.{0,60}\\b(text|messag|e?mail|contact|call|writ|send|reach|notif|ask|want|wish|receiving|agreed|signed up|escrib|llam|mand|envi|mensaj|correo|avis|recibir|quier|dese|mensag|nachricht|schreib)')
/** One short word a slip of the finger away from "stop". */
const SLIP = /^(?=.*[stp])([s5t7o0p]{3,7}|.top|s.op|st.p|sto.)$/

/** Signs that it may be something else than an answer: a question, a promise, a thank-you, a machine, a reaction or a forward. */
const NOT_SURE = new RegExp('^(who|whats?|which|when|where|why|how|can|could|should|would|does|did|is|are|quien|que|cual|cuando|donde|como|cuanto|por que|puedo|puede|debo)\\b|^(yes|yeah|yep|yup|y|si|no|nope|nah|n)$'
  + '|^(ok\\w*|k+|sure|fine|great|cool|perfect\\w*|thanks?|thank you|thx|ty|gracias|got it|will do|done|noted|understood|received|hi|hello|hey|hola|good (morning|afternoon|evening|night)|buen[oa]s( \\w+)?|de nada|np|listo|vale|bien|entendido|recibido|claro|hmm*|lol|(ha)+|attached|see attached|adjunto|here (it is|you go)|sent|enviado)( \\w+){0,2}$'
  + '|\\b(ill|i will|we will|let me|later|soon|tonight|tomorrow|busy|not now|give me|get back|call me|checking|looking for|working on|not sure|unsure|dont know|no idea|idk|dunno|maybe|perhaps|probably|i think|i guess|already (sent|gave|did|told)|manana|luego|ahora no|ocupad\\w*|reviso|revisar|busco|te (mando|envio|aviso|llamo)|lo (mando|envio|busco)|despues|al rato|voy a|no se|quizas?|tal vez|creo|ya (lo |se lo )?(mande|envie|di))\\b'
  + '|\\b(auto\\w*|out of( the)? office|ooo|fuera de (la )?oficina|away|vacation|vacaciones|on leave|driving|manejando|conduciendo|do not disturb|unavailable|no disponible|unable to|cant (talk|answer|reply|text)|in a meeting|reunion|will (respond|reply|return)|undeliver\\w*|not delivered|delivery (failed|status))\\b'
  + '|\\b((thanks|thank you|gracias) (for|por) (\\w+ )?(contact|reach|writ|call|messag|text|comunic|escrib|llam|tu |su |your )|we are (closed|currently|away)|business hours|horario|(cannot|can not|no pued\\w*|no podemos|podemos no) (respon|answer|reply|contest|atend)|en este momento|en breve|as soon as)'
  + '|^(liked|loved|disliked|laughed at|emphasi[sz]ed|questioned|removed an?|le (gusto|encanto|dio)|te gusto|se rio|enfatizo|fwd?|fw|rv|forwarded|reenviad\\w*)\\b|\\breac(ted|tion|ciono|cion)\\b')

const YES = /^(yes|yeah|yep|yup|y|si|sure|claro)$/, NO = /^(no|nope|nah|n)$/
export const saysStart = (text: string) => /^(start|unstop|resume|empezar|comenzar)$/.test(plainly(text))
export const saysYes = (text: string) => YES.test(plainly(text)) || /^(ok|okay)$/.test(plainly(text))

/** What the words mean for an ask: the option itself for a choice, by name, by number, or by any word for yes and no. */
export function answerTo(ask: ReachAsk, text: string): string | undefined {
  if (ask.kind !== 'choice') return ask.kind === 'text' && text ? text : undefined
  const said = plainly(text), options = ask.options!, only = (fits: (option: string) => boolean) => { const found = options.filter((option) => fits(plainly(option))); return found.length === 1 ? found[0] : undefined }
  return only((option) => option === said) ?? (YES.test(said) ? only((option) => YES.test(option)) : NO.test(said) ? only((option) => NO.test(option)) : options.some((option) => /^\d+$/.test(option.trim())) ? undefined : options[Number(/^\d$/.test(said) ? said : 0) - 1])
}

/** The random part of a private link, also when a mail program encoded it, wrapped it over two lines or put it inside a link of its own. */
const WRAP = '(?:=?\\r?\\n[>\\t ]*|[\\u00ad\\u200b-\\u200d])?'
const LINK = new RegExp(`(?:[0-9a-f]${WRAP}){20}(?:[\\w-]${WRAP}){21}[\\w-]+`, 'gi')
const GONE = '[private link]'
/** Everything as it came, but for the private links: they open the request, so they are never kept. */
export const withoutLinks = (text: string) => text.replace(LINK, GONE).replace(/[\w+/-]{56,}/g, (run) => {
  const bytes = run.replaceAll('-', '+').replaceAll('_', '/'), open = (from: number) => atob(bytes.slice(from, (bytes.length - from) % 4 === 1 ? -1 : undefined))
  return [0, 1, 2, 3].some((from) => open(from).search(LINK) >= 0) ? GONE : run
})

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
  /** All of it, without private links. */
  whole: string
  /** What they wrote themselves, above the message they quote. */
  words: string
  /** The same without a signature: what decides whether it is a yes or one of the options. */
  said: string
  /** Their words stand apart from what they quote, and the quote is as we sent it. */
  clear: boolean
  /** It asks something back. */
  asks: boolean
  /** Nothing in the words says that they may not be an answer. */
  plain: boolean
  stop: 'certain' | 'possible' | null
  /** Beside a certain stop they wrote something a person should read. */
  more: boolean
  /** A certain stop in a word that could as well be the answer to a question. */
  double: boolean
}

/** Reads a reply. `sent` is everything this person got from us, so what they quote is told from what they typed. */
export function readWords(channel: ReachChannel, text: string, sent: string[]): ReachWords {
  const whole = withoutLinks(text.replaceAll('\r', '').trim()), lines = whole.split('\n'), ours = [...new Set(sent.flatMap((one) => withoutLinks(one).split('\n')).map(words))].filter(Boolean).sort((a, b) => b.length - a.length)
  const framed = new Set(channel === 'email' ? lines.flatMap((_, end) => { const from = headingFrom(lines, end); return from < 0 ? [] : Array.from({ length: end - from + 1 }, (_, step) => from + step) }) : [])
  const at = channel === 'email' ? lines.findIndex((line, index) => framed.has(index) || line.trimStart().startsWith('>') || DIVIDER.test(line.trim()) || line.split(' ').length > 3 && ours.includes(words(line))
    || /^\W*(from|de|von)\W*:/i.test(line) && lines.slice(index + 1, index + 3).some((next) => HEADER.test(next))) : -1
  const own = at < 0 ? whole : lines.slice(0, at).join('\n').trim(), said = unsigned(own), typed = minus(own, ours, 4)
  const left = at < 0 ? '' : minus(lines.slice(at).flatMap((line, index) => { const text = line.replace(MARK, ''); return framed.has(at + index) || DIVIDER.test(text.trim()) || index < 12 && HEADER.test(text) ? [] : [text] }).join('\n'), ours)
  const top = said.split('\n', 1)[0]!, all = asksToStop(said || left), rest = said.slice(top.length).trim().split(/\s+/).filter(Boolean).length
  // A stop on a line of its own at the top counts, because people sign what they send. One word there could begin something else.
  const certain = all || asksToStop(top) && (rest < 4 || /^(stop|unsubscribe|alto)$|\s/.test(plainly(top)))
  const compact = typed.replaceAll(' ', ''), foreign = /(?!\p{Script=Latin})\p{L}/u.test(typed + left)
  const possible = [typed, left].some((part) => MAY_STOP.test(part) || SLIP.test(part)) || SLIP.test(compact) && typed.split(' ').every((one) => one.length === 1) || foreign
  const asks = /[?¿]/.test(said), clear = own !== '' && !left && typed === words(own)
  return { whole, words: own, said, clear, asks, plain: clear && !asks && /[a-z0-9]/.test(plainly(said)) && !NOT_SURE.test(plainly(said)) && !NOT_SURE.test(bare(said)), stop: certain ? 'certain' : possible ? 'possible' : null, more: certain && !all && rest > 5, double: certain && /^(quit|cancel|end|baja|basta|parar|cancelar|revoke|stop it)$/.test(plainly(said)) }
}

/** Whether a machine wrote this email: an out-of-office reply or a bounce. Pass its headers. */
export function isAutomaticMail(headers: Record<string, string>): boolean {
  const header = (name: string) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1].trim().toLowerCase()
  const auto = header('auto-submitted')
  return auto !== undefined && auto !== 'no' || header('x-autoreply') !== undefined || header('x-autorespond') !== undefined || header('precedence') === 'auto_reply' || header('return-path') === '<>'
}
