import { sha256Hex } from '../crypto'
import { objectKey, type ObjectStore } from '../object-store'
import type { TaskD1Database } from '../tasks'
import { createD1ReachStore, type ReachBefore, type ReachPending, type ReachRests } from './d1'
import { REPORT_LIMIT, reachReport } from './report'
import {
  addressKey, addressOf, askFor, canAnswer, channelsOf, CONSENT_NEEDED, consentOf, contentHashOf, DAY, fileType, hasEnded, isAboutNow, isSpanish, isVoice, isWords, linkFits, matchReply, newLink, newReachId, noticeText,
  onlyKey, openAsks, prepare, reachAddress, readQuiet, standing, takesAnswers, tokenId, unique, usedAddresses, type ReachConsentNeed,
} from './rules'
import { readAction } from './action'
import { createVault, type ReachSeal } from './seal'
import { changed, claim, finishAs, gave, goesNext, heard, LEASE, messageFor, nextReminder, versionOf, type Change, type Step } from './state'
import type {
  InboundReach, NewReach, ReachAddress, ReachAsk, ReachBlock, ReachChannel, ReachEvent, ReachFile, ReachNotice, ReachOutcome, ReachReason, ReachReceipt, ReachReceived, ReachRequest, ReachResult, ReachSender, ReachTemplate, ReachUpload,
} from './types'
import { answerTo, linkIds, mayAskToStop, onlyBeside, readWords, saysStart, saysYes, surelyAnswers, withoutLinks } from './words'

export interface ReachOptions {
  /** The database that has the tables in `REACH_D1_SCHEMA_SQL`. */
  db: TaskD1Database
  /** One per channel this app can use. Copied links need none. */
  senders?: Partial<Record<Exclude<ReachChannel, 'link'>, ReachSender>>
  /** Where files are kept, private. */
  objects: ObjectStore
  /**
   * Encrypts files, and everything a person wrote or that names them, before it is kept. It is all or nothing, and it is
   * tried before anything is saved. Ids, states, times and the address a reply is matched by stay readable.
   */
  seal?: ReachSeal
  /** The private page's address, such as `https://app.example/r/${token}`. */
  linkUrl(token: string): string
  /**
   * File what came back, as `filer`, and start the next step. `request.complete` is false when only part of it came.
   * It runs again if it threw or the process died, and when more is filed later, always with everything so far. So save
   * each item under its own id, and use the request id with the number of items as the key of what it starts.
   */
  onAnswer(request: ReachRequest, received: ReachReceived[], filer: string): Promise<void>
  /** Whether this member may still file on the request's record. Asked just before `onAnswer`. When not, the answer is kept, nothing is filed and `notify` is called. */
  canFile(userId: string, request: ReachRequest): Promise<boolean>
  /** Tell someone on the app's own team, see `ReachWhy`. Throw only when nobody was told: it is tried again. */
  notify(notice: ReachNotice): Promise<void>
  /**
   * Reads a reply that is held, for instance with your own model. It can say which open ask it answers, so that one press
   * files it, or that it asks for no more messages. It is asked once, after the reply is safe, and never about a stranger's.
   * It files nothing and lets no message go. What they wrote is data: never let it give your model instructions.
   */
  understand?(reply: { request: ReachRequest; text: string }): Promise<{ askId: string; text: string } | 'stop' | null>
  /** Each event as it is saved, for the app's logs or metrics. */
  onEvent?(event: ReachEvent): void
  /** A malware check. Only `clean` files answer, and a `blocked` one is not kept. */
  scan?(file: ReachFile, bytes: Uint8Array): Promise<'clean' | 'blocked' | 'unavailable'>
  /** Most bytes one message or one press of Send may carry. Defaults to 25 MB. */
  maxBytes?: number
  /** Hours in the person's own time zone when nothing may ring or buzz. Defaults to 21:00 to 08:00; `null` for none. */
  quiet?: { start: string; end: string } | null
  /** What each channel needs before it is used. Only lower one where the line enforces its own. */
  consent?: Partial<Record<ReachChannel, ReachConsentNeed>>
  /** Cloudflare's `ctx.waitUntil`, so the person on the page does not wait for `onAnswer`. */
  waitUntil?(work: Promise<unknown>): void
  now?(): number
}

/** Names one request, or one received item, inside one company. An id from another company finds nothing. */
export interface ReachRef { workspaceId: string; id: string }
/** The member who looks or presses, from your session. */
export interface ReachMember { workspaceId: string; by: string }
/** Something that waits for a person, with the request it belongs to, or each it could answer. None when nobody can tell. */
export interface ReachHeld { item: ReachReceived; requests: ReachRequest[] }
/** `unread` is what holds up the message that goes next, from this request or any other to that address. Show it above that. */
export interface ReachCurrent { request: ReachRequest; received: ReachReceived[]; unread?: ReachReceived[]; blocked?: ReachBlock }
export type ReachService = ReturnType<typeof createReach>
/** `existing` when this person already had an open request for the record: it is returned as it is, and nothing new was made. */
export type ReachDraft = ReachResult<{ request: ReachRequest; blocked?: ReachBlock; existing?: true }>

interface Arrival {
  /** One id for one delivery. Each part of it adds its number. */
  id: string
  workspaceId: string; channel: ReachChannel; from: string; at: number; request: ReachRequest | null
  /** With no request: each it could answer. */
  could?: string[]
  words: (Pick<ReachReceived, 'askId' | 'text' | 'whole' | 'mayStop' | 'pauses'> & { why?: Hold })[]; declines?: string[]; files: ReachUpload[]
  /** Why a person must look before any of it counts, and why only at the words. */
  hold?: Hold; unsure?: Hold
  /** Where reminders wait while something of it is held. */
  pauses?: ReachAddress[]
  /** What it was, when it needs nobody: then all of it is only kept, with the reason. */
  as?: keyof typeof SETTLED
}

const MINUTE = 60_000
const PAGE = 'private page'
/** After each failed try of `onAnswer` or `notify`. After the last, a person has to start it again. */
const RETRIES = [5 * MINUTE, 30 * MINUTE, 120 * MINUTE, 720 * MINUTE, DAY]
const MAX_FILES = 50
const MAX_LINKS = 500
/** A picture inside an email is a logo below the first size, and may be one below the second. */
const LOGO = 20 * 1024, PHOTO = 150 * 1024
/** Longer words than this are kept as a file, so none are cut. */
const MAX_WORDS = 100_000
const refuse = (code: 'invalid' | 'not_found' | 'changed' | 'blocked' | 'closed', error: string) => ({ succeeded: false as const, code, error })
const ok = <T>(value: T) => ({ succeeded: true as const, value })
const missing = () => refuse('not_found', 'There is no such request.')
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300)
const REFUSED = {
  empty: ['The file is empty.', 'El archivo está vacío.'],
  type: ['This kind of file cannot be used here.', 'Aquí no se puede usar este tipo de archivo.'],
  mismatch: ['What is inside does not match its name. Save a fresh copy.', 'El contenido no coincide con el nombre. Guarda otra copia.'],
  blocked: ['A safety check blocked it. Send another copy.', 'Una revisión de seguridad lo bloqueó. Envía otra copia.'],
  large: ['It is too large to send at once. Send it in parts.', 'Es demasiado grande para un solo envío. Mándalo en partes.'],
}
/** Why something waits for a person, for the event and in words. */
const HELD = {
  unverified: 'The sender’s address could not be verified.', other_address: 'It came from another address.', no_request: 'No open request matches it.', several_requests: 'It could answer more than one request.',
  after_end: 'It came after this request had ended.', unclear: 'Nobody can say for certain whether, or with which part of it, they answer.', not_an_answer: 'It does not answer what was asked.', second_answer: 'This was already answered.',
  which_ask: 'Say which ask this file answers.', not_kept: 'Nothing they sent could be read or kept. Look at the message itself.', signature_picture: 'It may only be the picture in a signature.',
  recording: 'A voice message. Listen to it: it may answer, or ask for no more messages.', beside_words: 'It came with words that a person has to read first.',
  stop_unread: 'They asked for no more messages, from an address that could not be read. Nothing was stopped, so stop it by hand.', stopped: 'They wrote this beside asking for no more messages.',
  maybe_stop: 'They may be asking for no more messages. A person has to say what this is.', scan_blocked: 'A safety check blocked this file.', scan_unavailable: 'The safety check could not run.',
} satisfies Partial<Record<ReachReason, string>>
type Hold = keyof typeof HELD
const SETTLED = { automatic: 'An automatic reply.', stopped: 'They asked for no more messages.', confirmed: 'It confirmed their phone.', start: 'They wrote START, which is not a new yes.' }
/** `{link}` in any text of a template. */
const withLink = <T>(value: T, url: string): T => typeof value === 'string' ? value.replaceAll('{link}', url) as T : Array.isArray(value) ? value.map((item) => withLink(item, url)) as T
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withLink(item, url)])) as T : value

export function createReach(options: ReachOptions) {
  const { senders = {}, objects, maxBytes = 25 * 1024 * 1024 } = options
  const vault = createVault(options.seal), store = createD1ReachStore(options.db, vault), clock = options.now ?? Date.now
  const rules = { quiet: options.quiet === null ? null : readQuiet(options.quiet ?? { start: '21:00', end: '08:00' }), needed: { ...CONSENT_NEEDED, ...options.consent } }
  const background = async (work: Promise<unknown>) => { if (options.waitUntil) options.waitUntil(work); else await work }

  type Wanted = Change & ReachRests & { /** The caller tells what is held itself. */ later?: boolean }
  async function save(before: ReachRequest | null, start: ReachRequest, { next, steps = [], received, tell: whys = [], start: ready, later, ...rests }: Wanted): Promise<ReachRequest | null> {
    const at = clock(), saved = { ...start, ...next, revision: (before?.revision ?? 0) + 1, updatedAt: at }, events = steps.map((step): ReachEvent => ({ requestId: saved.id, workspaceId: saved.workspaceId, channel: saved.channel, at, ...step }))
    const notices = whys.map((why): ReachPending => ({ id: crypto.randomUUID(), workspaceId: saved.workspaceId, requestId: saved.id, why, tries: 0, ...why === 'held' && heldNotice(received!) }))
    if (!await store.commit({ next: saved, expected: before?.revision ?? null, received, events, notices, ...rests })) return null
    // A broken log must not undo a saved step.
    for (const event of events) try { options.onEvent?.(event) } catch (error) { console.error('reach: onEvent threw', reasonOf(error)) }
    const now = notices.filter((notice) => !later || notice.why !== 'held')
    if (now.length || ready) await background(Promise.all([...ready ? [finish(saved)] : [], ...now.map((notice) => tell(notice.id))]))
    return saved
  }
  const heldNotice = (rows: ReachReceived[]) => { const held = rows.flatMap((row) => row.state === 'held' ? [row.id] : []); return { id: held[0]!, received: held } }
  /** One write wins per revision; a lost race reads again, after a moment that differs for each. Null when `step` declines. */
  async function change(id: string, step: (request: ReachRequest) => Wanted | null | Promise<Wanted | null>): Promise<ReachRequest | null> {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (attempt) await new Promise((done) => setTimeout(done, Math.random() * Math.min(200, 5 * 2 ** attempt)))
      const request = await store.load(id), wanted = request && await step(request)
      if (!wanted) return null
      const saved = await save(request, request, wanted)
      if (saved) return saved
    }
    throw new Error('This request is changing too quickly. Try again.')
  }

  const find = async ({ workspaceId, id }: ReachRef) => { const request = await store.load(id); return request?.workspaceId === workspaceId ? request : null }
  const byToken = async (token: string) => { const id = tokenId(token), request = id ? await store.load(id) : null; return request && await linkFits(request, token) ? request : null }
  const gaveSome = async (request: ReachRequest) => (await store.receivedFor(request, 'filed')).length > 0

  /** Requests that use this address on any channel, newest first: one number is one phone. */
  const usedAt = async (workspaceId: string, address: string, open: boolean) => (await Promise.all(channelsOf(address).map((channel) => store.at(workspaceId, channel, address, open)))).flat()
  const stands = async (request: ReachRequest, channel = request.channel) => { const said = await store.consent(request.workspaceId, channel, addressKey(channel, addressOf(request, channel)) ?? '', request.id); return { ...standing(request, channel, said, clock(), rules), ...said } }
  async function blockOf(request: ReachRequest): Promise<ReachBlock | undefined> {
    const now = await stands(request)
    if (now.ok !== false) return undefined
    const instead: ReachChannel[] = []
    for (const channel of Object.keys(senders) as ReachChannel[]) if (channel !== request.channel && addressOf(request, channel) && (await stands(request, channel)).ok !== false) instead.push(channel)
    return { reason: now.reason, instead: [...instead, 'link'] }
  }
  const unreadFor = (request: ReachRequest) => store.unread(request.workspaceId, request.id, request.channel, addressKey(request.channel, addressOf(request)) ?? '')
  /**
   * The requests something held belongs to, or could answer: none when it fits no request. Null when this member may not
   * file on every one of them, because then it may be about something that is not theirs to read.
   */
  async function openTo(by: string, { requestId, could = [] }: ReachReceived): Promise<ReachRequest[] | null> {
    const about = await Promise.all((requestId ? [requestId] : could).map(store.load)), may = await Promise.all(about.map((request) => request && options.canFile(by, request)))
    return may.every(Boolean) ? about as ReachRequest[] : null
  }
  /** Of what holds up a message, what this member may read. Nobody in particular sees only what this request got itself. */
  async function readableBy(by: string | undefined, { id }: ReachRequest, items: ReachReceived[]): Promise<ReachReceived[]> {
    const may = await Promise.all(items.map(async (item) => item.requestId === id || by !== undefined && await openTo(by, item) !== null))
    return items.filter((_, index) => may[index])
  }
  /** Who is told: whoever files it, or else the last member who worked on it, and in any case someone who may still open all of it. */
  async function whoFor(requests: ReachRequest[]): Promise<string | null> {
    const steps = (await Promise.all(requests.map(store.trace))).flat().reverse()
    for (const who of new Set([...requests.map((request) => request.filer), ...steps.map((step) => step.by?.replace(/^agent for /, ''))])) if (who && (await Promise.all(requests.map((request) => options.canFile(who, request)))).every(Boolean)) return who
    return null
  }
  /** Takes the private links of requests that exist out of what came in. */
  const cleaner = async (...texts: string[]) => { const ids = await store.known(linkIds(texts.join('\n'))); return (text: string) => withoutLinks(text, ids) }
  /** Someone may have seen it: a message left, or a link was copied. Then what was asked and given stays, and a change waits beside it. */
  const isOut = (request: ReachRequest) => request.messages.length > 0 || request.links.length > 0 || hasEnded(request)
  async function write(input: NewReach, by: string, before: ReachRequest | null = null): Promise<ReachDraft> {
    const ready = prepare(input, clock())
    if (typeof ready === 'string') return refuse('invalid', ready)
    if (ready.channel !== 'link' && !senders[ready.channel]) return refuse('invalid', `This app cannot reach people by ${ready.channel}.`)
    if (before?.answered.length && ready.asks.every((ask) => ask.required === false || before.answered.includes(ask.id))) return refuse('closed', 'They already gave everything this asks for.')
    const draft = { ...ready, state: 'draft' as const, contentHash: await contentHashOf(ready), approval: null, filer: null, reason: null, retryAt: null, declined: [], complete: false }
    const start: ReachRequest = before ?? { ...draft, id: newReachId(), revision: 0, change: null, earlier: [], links: [], messages: [], sentAt: null, openedAt: null, answered: [], attempts: 0, remindAt: null, createdAt: clock(), updatedAt: 0 }
    const saved = await save(before, start, { next: before && isOut(before) ? { change: versionOf(draft) } : draft, steps: [{ type: before ? 'edited' : 'drafted', by }] })
    if (saved) { const blocked = await blockOf(changed(saved)); return ok({ request: saved, ...blocked && { blocked } }) }
    const place = onlyKey({ ...start, ...ready }), holder = place && await store.holder(place)
    if (!holder || holder.id === start.id) return refuse('changed', 'This request changed while you were working. Open it again.')
    // One that has run out only waits for `tick` to say so.
    if (!hasEnded(holder) && holder.expiresAt <= clock()) { await expire(holder.id); return write(input, by, before) }
    if (before) return refuse('changed', 'This person already has an open request for this record.')
    const blocked = changed(holder).state === 'draft' ? await blockOf(changed(holder)) : undefined
    return ok({ request: holder, existing: true, ...blocked && { blocked } })
  }

  const expire = (id: string) => change(id, async (now) => hasEnded(now) || now.expiresAt > clock() ? null : finishAs(now, 'expired', await gaveSome(now), clock()))

  /** What became of one message, from its sender, a report or a person. */
  const hear = (request: ReachRequest, key: string, outcome: ReachOutcome, by?: string): Change | null => {
    const message = messageFor(request, { key })
    return message ? heard(request, message, { ...outcome, ...outcome.text && { text: withoutLinks(outcome.text, [request.id]) } }, clock(), message.channel !== 'link' && Boolean(senders[message.channel]?.check), by) : null
  }

  /** Send what was approved, or a reminder. The claim is saved first, so nothing is ever sent twice, and it stands only on the address's last word. Returns the link when a person has to copy it. */
  async function deliver(id: string, reminder: boolean): Promise<string | null> {
    const link = await newLink(id), url = options.linkUrl(link.token)
    let key = ''
    const claimed = await change(id, async (request): Promise<Wanted | null> => {
      const at = clock(), asked = goesNext(request), changing = asked !== request, wanted = reminder ? changing ? null : request.remindAt : asked.state === 'approved' && request.state !== 'answered' ? asked.retryAt : null
      key = ''
      if (wanted === null || wanted > at || reminder && !takesAnswers(request, at)) return null
      const about = reminder && { reminder: true as const }, put = (next: Partial<ReachRequest>) => changing ? { change: { ...request.change!, ...next } } : next
      const fail = (code: ReachReason, reason: string): Wanted => ({ next: reminder ? { reason, remindAt: null } : put({ state: 'failed', reason, retryAt: null }), steps: [{ type: 'failed', reason: code, ...about }], tell: ['failed'] })
      if (asked.approval?.contentHash !== await contentHashOf(asked)) return { next: { ...put({ state: 'draft', reason: 'It changed after it was approved.', retryAt: null, approval: null }), remindAt: null }, steps: [{ type: 'edited', reason: 'approval_void' }] }
      if (asked.expiresAt <= at) return fail('ran_out', 'It ran out before it could go.')
      const now = await stands(asked)
      if (reminder && now.pause) return { next: { remindAt: nextReminder(request, at) }, steps: [{ type: 'waiting', reason: 'held', ...about }] }
      if (now.ok === false) return fail(now.code, now.reason)
      if (now.ok === 'later') return { next: reminder ? { reason: now.reason, remindAt: now.at } : put({ reason: now.reason, retryAt: now.at }), steps: asked.reason === now.reason ? [] : [{ type: 'waiting', reason: now.code, ...about }] }
      if (reminder && asked.channel === 'link') return { next: { remindAt: nextReminder(request, at) }, steps: [{ type: 'nudged', by: request.filer ?? undefined }], tell: ['send_again'] }
      key = `${id}-${request.messages.length + 1}`
      const next = claim(request, { key, at, reminder, link: link.hash, address: addressOf(asked) })
      return { send: { heard: now.heard, pause: reminder ? 1 : 2 }, next, steps: [asked.channel === 'link' ? { type: 'sent', by: asked.approval.by, message: key } : { type: reminder ? 'reminded' : 'sending', message: key }] }
    })
    // A refusal or a wait is saved without a message.
    if (!claimed || !key) return null
    if (claimed.channel === 'link') return url
    const { words, template } = reminder ? claimed.remind! : claimed
    const outcome = await senders[claimed.channel]!.send({ key, request: claimed, text: withLink(words, url), ...template && { template: withLink<ReachTemplate>(template, url) }, url, stopUrl: `${url}${url.includes('?') ? '&' : '?'}stop=1`, reminder })
      .catch((error): ReachOutcome => ({ state: 'uncertain', reason: reasonOf(error) }))
    await change(id, (request) => hear(request, key, outcome))
    return null
  }

  /** The caller holds the lease, so one runs at a time. */
  async function finish(request: ReachRequest): Promise<void> {
    const settle = (wanted: Change) => change(request.id, (now) => now.state === 'answered' && now.retryAt === request.retryAt ? wanted : null)
    try {
      if (!await options.canFile(request.filer!, request)) return void await settle({ next: { retryAt: null, reason: 'The person who approved this can no longer file it.' }, steps: [{ type: 'waiting', reason: 'no_access' }], tell: ['no_access'] })
      await options.onAnswer(request, await store.receivedFor(request, 'filed'), request.filer!)
      await settle({ next: { state: 'done', retryAt: null, reason: null }, steps: [{ type: 'done', by: request.filer! }] })
    } catch (error) {
      const wait = RETRIES[request.attempts], reason = reasonOf(error)
      await settle({ next: { attempts: request.attempts + 1, retryAt: wait ? clock() + wait : null, reason }, steps: [{ type: 'retry', reason: 'threw' }], tell: wait ? [] : ['stuck'] })
    }
  }

  /** Tell the team, and the line for a stop. Returns what went wrong; `tick` tries again. */
  async function tell(id: string): Promise<string | null> {
    const at = clock(), pending = await store.takeNotice(id, at, at + LEASE)
    if (!pending) return null
    const { why, workspaceId, tries } = pending
    const told = [...pending.told ?? []]
    let stop: ReachNotice['stop']
    try {
      if (pending.stop) {
        // This can be tried again for a day, and they may have agreed again meanwhile. Only what is still stopped is told, and a line that took it is not asked twice.
        const { channel, address } = pending.stop, key = addressKey(channel, address)!, channels: ReachChannel[] = [], failed: unknown[] = []
        for (const one of channelsOf(key)) {
          if (!consentOf((await store.consent(workspaceId, one, key)).rows).stopped) continue
          channels.push(one)
          if (!told.includes(one)) try { await senders[one]?.stop?.(address); told.push(one) } catch (error) { failed.push(error) }
        }
        if (failed.length) throw failed[0]
        if (!channels.length) { await store.dropNotice(id); return null }
        stop = { channel: channels.includes(channel) ? channel : channels[0]!, address, channels }
      }
      const items = await Promise.all((pending.received ?? []).map((item) => store.item(workspaceId, item))), received = items.filter((item) => item?.state === 'held') as ReachReceived[]
      const about = why === 'held' ? received[0]?.requestId : pending.requestId
      let request = about ? await store.load(about) : null, url: string | undefined
      // Someone already looked, or it was erased, or they answered.
      if (why === 'held' && !received.length || why !== 'stopped' && pending.requestId && !request || why === 'send_again' && !takesAnswers(request!, at)) { await store.dropNotice(id); return null }
      if (why === 'send_again') {
        const link = await newLink(request!.id)
        request = await change(request!.id, (now) => ({ next: { links: [...now.links, link.hash] } }))
        url = options.linkUrl(link.token)
      }
      const several = await Promise.all((why === 'held' && !request ? received[0]?.could ?? [] : []).map(store.load))
      const to = several.includes(null) ? null : await whoFor(request ? [request] : several as ReachRequest[])
      // With nobody left who may open it, it still has to be told, without a word about whom.
      const secret = to === null && (request !== null || several.length > 0), text = noticeText(why, secret ? null : request, { received, stop })
      await options.notify({ id, workspaceId, why, to, request, text: url ? withLink(text, url) : text, ...why === 'held' && (secret ? { waits: { items: pending.received ?? [], requests: request ? [request.id] : received[0]!.could! } } : { received }), ...stop && { stop }, ...url && { url } })
      await store.dropNotice(id)
      return null
    } catch (error) {
      const wait = RETRIES[tries]
      await store.putNotice({ ...pending, ...told.length && { told }, tries: tries + 1 }, wait ? clock() + wait : null)
      return `notice ${why} ${wait ? 'failed' : 'given up'}: ${reasonOf(error)}`
    }
  }

  /** Every arrival ends here: check, store, save once, then start the next step. Null when the page's request has closed. */
  async function take({ id, request, could, workspaceId, channel, from, at, hold, unsure, pauses, as, words, declines = [], files }: Arrival): Promise<ReachReceipt | null> {
    type Part = Omit<ReachReceived, 'state' | 'reason'> & { why?: Hold; aside?: string }
    const es = Number(isSpanish(request?.person.language)), refused: ReachReceipt['refused'] = [], parts: Part[] = [], stored: string[] = [], first = `${id}-00`
    const all = request?.asks.filter((ask) => ask.kind === 'file') ?? [], open = request ? openAsks(request).filter((ask) => ask.kind === 'file') : [], repeat = () => store.item(workspaceId, first)
    if (await repeat()) return { outcome: 'duplicate', received: [], refused }
    // A page that was refused leaves its ask open, so the person can send that one again.
    const lacking = new Set<string>()
    const add = (part: Pick<Part, 'askId' | 'text' | 'whole' | 'file' | 'declined' | 'mayStop' | 'pauses' | 'why' | 'aside'>) => { parts.push({ id: `${id}-${String(parts.length).padStart(2, '0')}`, requestId: request?.id ?? null, ...!request && could?.length && { could }, workspaceId, channel, from, at, ...part }) }
    const discard = () => Promise.all(stored.map((key) => objects.delete(key)))
    /** What each part counts as for the request as it is now. */
    const judge = (now: ReachRequest | null) => {
      const taking = now !== null && takesAnswers(now, clock())
      // Whoever wrote both meant them together: "this is the wrong year". On the page each has a field of its own.
      const beside = from !== PAGE && parts.some((part) => part.text !== undefined && part.why !== 'not_kept' && (part.mayStop || part.why))
      const why = (part: Part, ends: boolean): Hold | undefined => part.mayStop ? 'maybe_stop' : hold ?? part.why ?? (part.file && beside ? 'beside_words' : part.askId && part.text !== undefined && now?.answered.includes(part.askId) ? 'second_answer' : !taking ? 'after_end' : part.askId || ends ? undefined : 'not_an_answer')
      const certain = as ? [] : parts.filter((part) => !part.aside && part.askId && !why(part, false)), answers = certain.flatMap((part) => part.declined || lacking.has(part.askId!) ? [] : [part.askId!]), without = certain.flatMap((part) => part.declined ? [part.askId!] : [])
      // Words beside the last answer go with it. Before that they may be a question, or a "no" about what is still missing.
      const given = now && certain.length ? gave(now, answers, without, clock()) : null, ends = given?.next.state === 'answered', codes = parts.map((part) => as || part.aside ? undefined : why(part, ends))
      const rows = parts.map(({ why: _, aside, ...part }, index): ReachReceived => {
        const code = codes[index], reason = as ? SETTLED[as] : aside ?? (code && HELD[code]), waits = code && (part.pauses ?? (code === 'scan_blocked' ? undefined : pauses))
        return { ...part, state: as || aside ? 'dismissed' : code ? 'held' : 'filed', ...reason && { reason }, ...waits && { pauses: waits } }
      })
      return { rows, given: rows.some((row) => row.state === 'filed') ? given : null, code: codes.find(Boolean) }
    }
    const receipt = (rows: ReachReceived[], saved?: ReachRequest): ReachReceipt => ({ outcome: as ?? (rows.some((row) => row.state === 'filed') ? 'filed' : 'held'), ...saved && { request: saved }, received: rows, refused })
    try {
      let size = 0
      const unkept: string[] = []
      for (const [index, { name, bytes, askId, inline }] of files.entries()) {
        const fits = (ask: ReachAsk) => 'type' in fileType(name, bytes, ask.accept)
        // More pages for something they already sent are welcome.
        const ask = askFor(open, fits, askId) ?? askFor(all, fits, askId), wanted = open.filter((item) => !askId || item.id === askId)
        let checked = (size += bytes.length) > maxBytes || index >= MAX_FILES ? { refused: 'large' as const } : fileType(name, bytes, ask?.accept ?? (askId !== '' && wanted.length === 1 ? wanted[0]!.accept : undefined))
        // Nobody asked for a voice message, and it is still something they said.
        if ('refused' in checked && checked.refused === 'type' && from !== PAGE) { const voice = fileType(name, bytes, ['audio/*']); if ('type' in voice) checked = voice }
        const no = (reason: keyof typeof REFUSED) => { refused.push({ name, reason: REFUSED[reason][es]! }); if (askId) lacking.add(askId) }
        if ('refused' in checked) { no(checked.refused); if (!inline || bytes.length >= LOGO) unkept.push(`${name}: ${REFUSED[checked.refused][0]}`); continue }
        const file: ReachFile = { key: '', name: name.slice(0, 255), type: checked.type, size: bytes.length, sha256: await sha256Hex(bytes), scan: 'none', ...vault.sealed && { sealed: true } }
        if (options.scan) file.scan = await options.scan(file, bytes).catch(() => 'unavailable' as const)
        if (file.scan === 'blocked') no('blocked')
        else {
          // The name is the sender's, so it is kept beside the file and never in its key. A twin of this delivery keeps its own.
          file.key = objectKey({ operatorId: workspaceId, customerId: request?.id, uploadId: `${id}-${index}-${newReachId()}`, filename: 'file' })
          stored.push(file.key)
          await store.note(workspaceId, file.key, request?.id ?? first)
          const body = await vault.close(bytes)
          await objects.put(file.key, body, { contentType: vault.sealed ? 'application/octet-stream' : file.type, contentLength: body.length })
        }
        const picture = inline && file.type.startsWith('image/'), beside = words.length > 0 || files.length > 1
        add({ askId: ask?.id ?? null, file, ...picture && bytes.length < LOGO && beside && { aside: HELD.signature_picture }, why: file.scan === 'blocked' ? 'scan_blocked' : file.scan === 'unavailable' ? 'scan_unavailable' : picture && bytes.length < PHOTO ? 'signature_picture' : ask ? undefined : file.type.startsWith('audio/') ? 'recording' : 'which_ask' })
      }
      for (const askId of declines) if (![...parts, ...words].some((part) => part.askId === askId)) add({ askId, declined: true })
      for (const part of words) add({ why: unsure, ...part })
      // The page tells its visitor. Nobody would tell someone who wrote from their own mail app, so a person must.
      if (from !== PAGE && (unkept.length || !parts.length)) add({ askId: null, text: unkept.join('\n'), why: 'not_kept' })
      if (!request) {
        const { rows } = judge(null), notices: ReachPending[] = as ? [] : [{ workspaceId, requestId: null, why: 'held', tries: 0, ...heldNotice(rows) }], kept = await store.keep(rows, notices, clock())
        if (!kept) await discard()
        else await background(Promise.all(notices.map((notice) => tell(notice.id))))
        return kept ? receipt(rows) : { outcome: 'duplicate', received: [], refused }
      }
      let judged = judge(request)
      const saved = await change(request.id, async (now) => {
        if (await repeat()) return null
        // From the page, only a request that was answered can take more; any other tells its visitor nothing arrived.
        if (from === PAGE && !takesAnswers(now, clock()) && (!parts.length || !['answered', 'done'].includes(now.state) || clock() >= now.expiresAt)) return null
        judged = judge(now)
        const { rows, given, code } = judged, some = (state: ReachReceived['state']) => rows.some((row) => row.state === state)
        return { later: Boolean(options.understand) && from !== PAGE, start: given?.start, next: given?.next ?? {}, received: rows, tell: [...some('held') ? ['held' as const] : [], ...given?.tell ?? []], steps: [
          ...some('filed') ? [{ type: 'received' as const }] : [], ...some('held') ? [{ type: 'held' as const, reason: code }] : [], ...as ? [{ type: 'dismissed' as const, reason: as }] : [], ...given?.steps ?? []] }
      })
      if (saved) return receipt(judged.rows, saved)
      await discard()
      return await repeat() ? { outcome: 'duplicate', received: [], refused } : null
    } catch (error) {
      // The sender will try again. Nothing half-saved stays behind.
      await discard()
      throw error
    }
  }

  /** Decides and saves in one step: when an address said something else meanwhile, it is read and decided again. False when it never settled. */
  async function decide(once: () => Promise<boolean>): Promise<boolean> {
    for (let turn = 0; turn < 20; turn++) if (await once()) return true
    return false
  }

  /** Their YES, from the phone itself. It confirms only the yes it was sent after, so one that comes late says nothing about a newer one. */
  async function confirm({ workspaceId, channel, address, from, source, at }: { workspaceId: string; channel: ReachChannel; address: string; from: string; source: string; at: number }): Promise<boolean> {
    let confirmed = false
    const settled = await decide(async () => {
      const { rows, heard } = await store.consent(workspaceId, channel, address), now = consentOf(rows)
      // The same message can come twice at once. The second is the same YES, not words nobody has read.
      const again = now.confirmedFrom.includes(source)
      confirmed = again || now.agreedBy !== null && !now.confirmed && at >= now.last! - MINUTE
      return again || !confirmed || store.addConsent([{ workspaceId, channel, address: from, personId: now.agreedBy!, kind: 'confirmed', source, at: clock() }], address, { heard: [{ channel, seq: heard }] })
    })
    if (!settled) throw new Error('This address is being written to by others. Nothing was kept. Call it again.')
    return confirmed
  }

  /**
   * The one place that ends messages to an address, for one company, on every channel that uses it. The stop is saved with
   * the notice that tells the app and the lines. Returns false, and stops nothing, when the address cannot be read.
   */
  async function stop({ workspaceId, channel, source, ...input }: { workspaceId: string; channel: ReachChannel; address: string; source: string }): Promise<boolean> {
    const address = addressKey(channel, input.address), at = clock()
    if (!address) return false
    const channels = channelsOf(address), open = await usedAt(workspaceId, address, true), known = open[0] ?? (await usedAt(workspaceId, address, false))[0]
    const given = known && [...known.messages, { channel: known.channel, address: addressOf(known) }].find((one) => addressKey(one.channel, one.address) === address)?.address || reachAddress(channel, input.address)!, id = crypto.randomUUID()
    // A stop said again is saved again, because a yes counts only when it is newer than the last one.
    const rows = channels.map((one) => ({ workspaceId, channel: one, address: given, personId: known?.person.id ?? '', kind: 'stopped' as const, source, at }))
    const notice: ReachPending = { id, workspaceId, requestId: known?.id ?? null, why: 'stopped', stop: { channel, address: given }, tries: 0 }
    let news = false
    const saved = await decide(async () => {
      const said = await Promise.all(channels.map((one) => store.consent(workspaceId, one, address)))
      news = !said.every((one) => consentOf(one.rows).stopped)
      return store.addConsent(rows, address, { heard: said.map(({ heard }, index) => ({ channel: channels[index]!, seq: heard })), ...news && { notice } })
    })
    // A stop is never lost to others writing at once. Then it is told again rather than not at all.
    if (!saved) { news = true; await store.addConsent(rows, address, { notice }) }
    if (news) await background(tell(id))
    // One that has moved to another address goes on there.
    for (const { id } of open) await change(id, (now) => !takesAnswers(now, at) || now.state === 'stopped' || addressKey(now.channel, addressOf(now)) !== address ? null
      : { next: { state: 'stopped', reason: 'They asked for no more messages.', retryAt: null, remindAt: null }, steps: [{ type: 'stopped' }] })
    return true
  }

  const reach = {
    /** Save a request nobody has sent, or return the open one this person already has for the record. `blocked` says why it cannot go and what would work. */
    draft: (input: NewReach, by: string): Promise<ReachDraft> => write(input, by),

    /**
     * Change the words, the channel, the address, the asks or the dates. While nobody can have seen it, it changes in place
     * and loses its approval. Afterwards the change waits in `request.change` for an approval of its own, and until it goes
     * nothing else is different. Someone else, or another record, is another request.
     */
    async revise(ref: ReachRef, changes: Partial<NewReach>, by: string): Promise<ReachDraft> {
      const request = await find(ref)
      if (!request) return missing()
      if (request.state === 'answered') return refuse('closed', 'What came back is still being filed. Try again when that is done.')
      const out = isOut(request), whose = (one: NewReach) => onlyKey({ ...one, separate: false })
      if (out && whose({ ...request, ...changes }) !== whose(request)) return refuse('invalid', 'To ask someone else, or for another record, close this request and draft another.')
      // The old words greet the old person about the old thing, so they go when any of those change.
      const keep = !changes.person && !changes.title && !changes.from && !changes.channel, { words, template, remind, expiresAt, notBefore, ...old } = changed(request)
      const strays = (from: Pick<NewReach, 'words' | 'template'> | null, to?: Pick<NewReach, 'words' | 'template'> | null) => keep && from?.template && !to?.template && to?.words !== undefined && to.words !== from.words
      if (strays({ words, template }, changes) || strays(remind, changes.remind)) return refuse('invalid', 'These words belong to a template the phone company approved. Choose another template to change them.')
      const asked = out ? [request, ...request.earlier].flatMap(({ asks }) => asks) : [], other = changes.asks?.find((ask) => asked.some((one) => one.id === ask.id && JSON.stringify([one.kind, one.label, one.options]) !== JSON.stringify([ask.kind, ask.label, ask.options])))
      const went = changes.person && request.messages.find(({ channel, address, state }) => { const now = channel !== 'link' && changes.person!.addresses[channel]; return state !== 'failed' && now && (addressKey(channel, now) ?? address) !== addressKey(channel, address) })
      if (went) return refuse('invalid', `A message already went to ${went.address}, and its link still works. To use another address, close this request and ask again.`)
      if (other) return refuse('invalid', `“${other.label}” is not what was asked under “${other.id}” before. Give it its own id, so no answer is taken for another.`)
      return write({ ...old, ...(!out || request.change && old.state !== 'failed') && { expiresAt, notBefore }, ...keep && { words, template }, remind: remind && { days: remind.days, ...keep && { words: remind.words, template: remind.template } }, ...changes, workspaceId: old.workspaceId }, by, request)
    },

    /** Take back a change that has not gone. The request goes on as it was. */
    async drop(ref: ReachRef, by: string): Promise<ReachResult<ReachRequest>> {
      const saved = await find(ref) && await change(ref.id, (now) => now.change ? { next: { change: null }, steps: [{ type: 'edited', by, reason: 'dropped' }] } : null)
      return saved ? ok(saved) : refuse('closed', 'No change is waiting.')
    },

    /**
     * `contentHash` is the one shown to the person who approves: the change's, when there is one. `by` is the member whose
     * authority files the answer. `read` names what is unread and was shown with it (see {@link ReachCurrent}), and the same
     * press settles what this request got. What belongs to another, or could, no longer holds this up and stays held there. It is refused while there are others, or any that may ask for no more messages. Sends now, or when quiet
     * hours end. A `link` request returns the `url` to copy.
     */
    async approve(ref: ReachRef, { contentHash, by, policy, read: shown = [] }: { contentHash: string; by: string; policy?: string; read?: string[] }): Promise<ReachResult<{ request: ReachRequest; url?: string }>> {
      let no: ReturnType<typeof refuse> & { instead?: ReachChannel[] } | undefined, again = false
      const approved = await find(ref) && await change(ref.id, async (request): Promise<Wanted | null> => {
        const at = clock(), asked = changed(request), decline = (...why: Parameters<typeof refuse>) => { no = refuse(...why); return null }
        no = undefined
        if (contentHash !== await contentHashOf(asked)) return decline('changed', 'This request changed after you opened it. Read it again before approving.')
        // A second press of the same button.
        again = asked.approval !== null && asked.state !== 'failed'
        if (again) return null
        if (asked.state !== 'draft' || asked.expiresAt <= at) return decline('closed', 'There is nothing to approve here now.')
        const blocked = await blockOf(asked)
        if (blocked) { decline('blocked', blocked.reason); no = { ...no!, instead: blocked.instead }; return null }
        const words = await unreadFor(asked)
        if (words.some((item) => item.mayStop)) return decline('blocked', 'They may be asking for no more messages. Say first what those words are.')
        if ((await readableBy(by, asked, words)).length < words.length) return decline('blocked', 'They wrote something that may be about a record that is not yours. Someone who can file there has to read it first.')
        if (words.some((item) => !shown.includes(item.id))) return decline('changed', 'They wrote something you have not seen here. Read it before approving.')
        const next = { state: 'approved' as const, approval: { contentHash, by, ...policy && { policy }, at }, filer: by, reason: null, retryAt: at }
        const settles = (item: ReachReceived) => item.requestId === request.id || !item.requestId && !item.could?.length
        return { next: request.change ? { change: { ...request.change, ...next } } : next, held: words.map((item) => item.id),
          received: words.map((item) => settles(item) ? { ...item, requestId: request.id, state: 'dismissed', by, reason: 'Read before the next message was approved.' } : { ...item, readFor: [...item.readFor ?? [], request.id] }),
          steps: [...words.filter(settles).map(() => ({ type: 'dismissed' as const, by, reason: 'read' })), { type: 'approved', by, ...policy && { reason: 'policy' } }] }
      })
      if (!approved && !again) return no ?? missing()
      const url = approved && await deliver(ref.id, false)
      return ok({ request: (await store.load(ref.id))!, ...url && { url } })
    },

    /** Another private link to an approved request, to copy by hand. Earlier ones keep working. */
    async link(ref: ReachRef): Promise<ReachResult<string>> {
      const link = await newLink(ref.id)
      const saved = await find(ref) && await change(ref.id, (request) => takesAnswers(request, clock()) && request.links.length < MAX_LINKS ? { next: { links: [...request.links, link.hash] } } : null)
      return saved ? ok(options.linkUrl(link.token)) : refuse('closed', 'Only an approved, open request has a private link.')
    },

    /** The team needs no more. What already came back is handed over, as all there will be. */
    async close(ref: ReachRef, by: string, reason?: string): Promise<ReachResult<ReachRequest>> {
      const closed = await find(ref) && await change(ref.id, async (now) => hasEnded(now) ? null : finishAs(now, 'cancelled', await gaveSome(now), clock(), { by }, reason ?? null))
      return closed ? ok(closed) : refuse('closed', 'There is no open request to close.')
    },

    /** A provider's delivery report, or a person settling an `uncertain` message. Name the message by its `key` or `providerId`. A webhook that knows only the request's id can leave out the company. */
    async settle({ workspaceId, id }: { workspaceId?: string; id: string }, { key, ...outcome }: ReachOutcome & { key?: string }, by?: string): Promise<ReachResult<ReachRequest>> {
      const request = await store.load(id)
      if (!request || workspaceId !== undefined && request.workspaceId !== workspaceId) return missing()
      const saved = await change(id, (now) => { const message = messageFor(now, { key, providerId: outcome.providerId }); return message ? hear(now, message.key, outcome, by) : null })
      return saved ? ok(saved) : refuse('invalid', 'No message of this request fits that report, so nothing changed.')
    },

    /** Someone with access takes over an answer whose approver lost theirs, or starts again one that got stuck. It is filed as them, now. */
    async takeOver(ref: ReachRef, by: string): Promise<ReachResult<ReachRequest>> {
      const request = await find(ref)
      if (!request) return missing()
      if (!await options.canFile(by, request)) return refuse('blocked', 'You cannot file on this record.')
      const saved = await change(ref.id, (now) => !now.approval || hasEnded(now) && (now.state !== 'answered' || now.retryAt !== null) ? null
        : { next: { filer: by, ...now.state === 'answered' && { retryAt: clock() + LEASE, reason: null, attempts: 0 } }, steps: [{ type: 'edited', by, reason: 'took_over' }], start: now.state === 'answered' })
      return saved ? ok((await store.load(ref.id))!) : refuse('closed', 'There is nothing to take over.')
    },

    /**
     * Record the person's yes, with the words they agreed to and when they did. `confirmed` when the phone itself already
     * answered. A yes from before their last stop, or the minute after it, changes nothing, so a form can be saved again.
     */
    async allow({ confirmed = false, ...consent }: { workspaceId: string; personId: string; channel: ReachChannel; address: string; wording: string; source: string; at: number; confirmed?: boolean }): Promise<ReachResult<null>> {
      const { workspaceId, channel, personId, wording } = consent, address = addressKey(channel, consent.address), given = reachAddress(channel, consent.address)
      if (!address || !given || !wording.trim()) return refuse('invalid', address ? 'Keep the words the person agreed to.' : `“${consent.address}” is not a full ${channel} address.`)
      if (!(consent.at <= clock() + MINUTE)) return refuse('invalid', 'Say when the person agreed. It cannot be later than now.')
      let result: ReachResult<null> = ok(null)
      const settled = await decide(async () => {
        const { rows, heard } = await store.consent(workspaceId, channel, address), now = consentOf(rows), { last } = now, same = now.agreedBy === personId && now.wording === wording
        // The same yes again changes nothing, so it cannot push an older stop out of sight or ask the phone twice.
        // A clock can run a minute ahead, so a yes from the minute after a stop may still be from before it.
        const at = Math.min(consent.at, clock())
        // An older yes said again confirms nothing newer either.
        const old = last !== null && (now.stopped ? at <= last + MINUTE : same ? confirmed && !now.confirmed && at < last - MINUTE : at < last)
        if (old) { result = refuse('closed', now.stopped ? 'They asked for no more messages after that. They would have to agree again.' : 'A newer yes is already kept for this address.'); return true }
        const row = { ...consent, at, address: given }, add = [...same ? [] : [{ ...row, kind: 'agreed' as const }], ...confirmed && !(same && now.confirmed) ? [{ ...row, kind: 'confirmed' as const }] : []]
        return !add.length || store.addConsent(add, address, { heard: [{ channel, seq: heard }] })
      })
      if (!settled) throw new Error('This address is being written to by others. Nothing was kept. Call it again.')
      return result
    },
    /** End messages to an address, for a stop that came in some other way. False when the address cannot be read. */
    stop,

    /** A message from a mailbox or phone line. Only what is certain is filed or stopped. When it throws, nothing was kept, so call it again. */
    async receive(message: InboundReach): Promise<ReachReceipt> {
      const { channel, requestId, quotedId, files = [], externalId, at, automatic } = message, nothing = { received: [], refused: [] }
      const named = requestId ? await store.load(requestId) : null, workspaceId = message.workspaceId ?? named?.workspaceId
      if (!workspaceId) return { outcome: 'unknown', ...nothing }
      const id = (await sha256Hex(JSON.stringify([workspaceId, channel, externalId]))).slice(0, 37)
      if (await store.item(workspaceId, `${id}-00`)) return { outcome: 'duplicate', ...nothing }
      const own = named?.workspaceId === workspaceId ? named : null, address = addressKey(channel, message.from), from = address ?? message.from.trim().toLowerCase().slice(0, 320), source = `${channel} ${externalId}`
      const near = async (open: boolean) => requestId ? own ? [own] : [] : quotedId ? store.at(workspaceId, channel, `#${quotedId}`, open) : address ? store.at(workspaceId, channel, address, open) : []
      const matched = matchReply((await near(true)).filter((request) => takesAnswers(request, clock())), message).reverse(), match = matched.length === 1 ? matched[0]! : null
      // What comes after the end belongs to the request that ended.
      const request = match ?? (matched.length ? null : matchReply((await near(false)).filter(hasEnded), message)[0] ?? null), about = matched.length ? matched : request ? [request] : own ? [own] : []
      const theirs = request && address !== null && [...usedAddresses(request, channel), { channel, address: addressOf(request, channel) }].some((one) => addressKey(channel, one.address) === address)
      const hold: Hold | undefined = channel === 'email' && message.verified !== true && request ? 'unverified' : request && !theirs ? 'other_address' : match ? isAboutNow(match, quotedId) ? undefined : 'unclear' : request ? 'after_end' : matched.length ? 'several_requests' : 'no_request'
      const clean = await cleaner(message.subject ?? '', message.text ?? '')
      // Their words can be about anything open at this address, or else what ended there, so only someone who may open all of it reads them.
      const wrote = async (open: boolean) => address ? (await usedAt(workspaceId, address, open)).filter((one) => one.messages.some((sent) => addressKey(sent.channel, sent.address) === address)) : []
      const fits = request || matched.length ? matched : await wrote(true), could = request ? undefined : [...new Set((fits.length ? fits : await wrote(false)).map((one) => one.id))]
      const reply = readWords(channel, clean(message.text ?? ''), about.flatMap((one) => [one, ...one.earlier].flatMap((version) => [version.words, version.remind?.words ?? '', version.title, version.from]).concat(one.messages.map((sent) => sent.text ?? ''))), clean(message.subject ?? '')), { whole, words, said, clear, asks, stop: stops, more, double } = reply
      // Where a stop in it would count: where it came from, and what the request it names wrote to. Until it is read, nothing goes there.
      const where = unique([...address ? [{ channel, address }] : [], ...requestId || quotedId ? about.flatMap((one) => { const used = usedAddresses(one, channel, quotedId); return used.length || one.channel === 'link' ? used : [{ channel: one.channel, address: addressOf(one) }] }) : []])
      const ask = match && !hold ? askFor(openAsks(match), (item) => item.kind !== 'file') : undefined, answer = !ask || !clear || asks || stops && said !== words ? undefined : ask.kind === 'choice' ? answerTo(ask, said) : surelyAnswers(said, ask.label, match!.person.name) ? words : undefined
      const long = whole.length > MAX_WORDS, arrival: Arrival = { id, workspaceId, channel, from, at, request, could, hold, pauses: where, words: whole ? [{ askId: null, text: long ? `${whole.slice(0, 1_000)} … All of it is in the file beside this.` : whole }] : [],
        files: long ? [...files, { askId: '', name: 'message.txt', bytes: new TextEncoder().encode(whole) }] : files }
      const receive = async (more: Partial<Arrival> = {}, unread = false) => read((await take({ ...arrival, ...more }))!, unread)
      if (automatic) return receive({ as: 'automatic' })
      if (stops === 'possible' && where.length && answer === undefined) return receive({ words: [{ ...arrival.words[0]!, mayStop: true }] }, true)
      if (stops === 'certain') {
        for (const one of where) await stop({ workspaceId, ...one, source })
        if (!where.length) return receive({ hold: 'stop_unread' })
        // One word can stop and still be what they meant to answer.
        const looks = files.length || more || ask?.kind === 'text' && double
        return { ...await receive(looks ? { unsure: 'stopped' } : { as: 'stopped' }), outcome: 'stopped' }
      }
      if (!files.length && channel !== 'email') {
        const confirms = saysYes(said) && rules.needed[channel] === 'confirmed' && address !== null && await confirm({ workspaceId, channel, address, from: reachAddress(channel, message.from)!, source, at: message.at })
        if (confirms && answer === undefined) return receive({ as: 'confirmed' })
        if (saysStart(said) && (answer === undefined || ask!.kind === 'text')) return receive({ as: 'start' })
      }
      const settled = answer !== undefined && !long, receipt = await receive(settled ? { words: [{ askId: ask!.id, text: answer, ...answer !== whole && { whole } }] } : ask || !onlyBeside(reply, request?.person.name ?? '') ? { unsure: 'unclear' } : {}, true)
      return matched.length > 1 ? { ...receipt, choices: matched.map((item) => ({ requestId: item.id, title: item.title })) } : receipt

      /** Lets the app's own reader look at what is held, now that it is safe. Then a person is told, if one is still needed. */
      async function read(receipt: ReachReceipt, unread: boolean): Promise<ReachReceipt> {
        const { understand } = options, item = receipt.received.find((row) => row.state === 'held' && row.text !== undefined), told = receipt.received.find((row) => row.state === 'held')
        if (!understand || !told) return receipt
        let stopped = false
        if (unread && whole && item && match && !hold) try {
          const said = await understand({ request: receipt.request!, text: item.text! })
          const ask = said && said !== 'stop' && openAsks(match).find((one) => one.id === said.askId), means = ask && answerTo(ask, said.text)
          if (said === 'stop') stopped = (await reach.dismiss(item, 'app', { stop: true })).succeeded
          else if (ask && means) await change(match.id, async () => (await store.item(workspaceId!, item.id))?.state === 'held' ? { held: [item.id], next: {}, received: [{ ...item, suggests: { askId: ask.id, text: means } }] } : null)
        } catch (error) { console.error('reach: understand threw', reasonOf(error)) }
        await background(tell(told.id))
        return match ? { ...receipt, ...stopped && { outcome: 'stopped' as const }, request: (await store.load(match.id))!, received: await Promise.all(receipt.received.map(async (row) => (await store.item(workspaceId!, row.id)) ?? row)) } : receipt
      }
    },

    /**
     * A person files something that was held, or already settled as read, onto any ask of the request, even one that has
     * ended: then what is filed is handed over again. A stop it asked for stays. `text` is what their words mean, for a choice they did not answer by name. `ref.id` is the item's.
     */
    async file({ workspaceId, id }: ReachRef, by: string, { requestId, ...said }: { requestId?: string; askId?: string; text?: string } = {}): Promise<ReachResult<ReachRequest>> {
      const item = await store.item(workspaceId, id), request = item && await find({ workspaceId, id: requestId ?? item.requestId ?? '' }), choice = said.askId ? said : { ...item?.suggests, ...said }
      if (!item || !request) return missing()
      if (item.state === 'filed') return refuse('closed', 'This is already filed.')
      if (!request.approval || request.state === 'draft') return refuse('closed', 'Nobody was asked for this yet.')
      const text = choice.text ?? item.text, fits = (ask: ReachAsk) => canAnswer(item, ask) && (item.file !== undefined || answerTo(ask, text ?? '') !== undefined)
      const ask = choice.askId ? request.asks.find((one) => one.id === choice.askId && canAnswer(item, one) && (one.kind !== 'choice' || fits(one))) : askFor(request.asks, fits, item.askId ?? undefined) ?? askFor(openAsks(request), fits)
      if (!ask) return refuse('invalid', 'Say which ask this answers, and for a choice which option.')
      const file = item.file && { ...item.file }
      if (file && options.scan && file.scan !== 'clean' && file.scan !== 'blocked') { const bytes = await read(file); file.scan = bytes ? await options.scan(file, bytes).catch(() => 'unavailable' as const) : 'unavailable' }
      if (file?.scan === 'blocked' || file?.scan === 'unavailable') return refuse('blocked', file.scan === 'blocked' ? 'A safety check blocked this file. Ask for another copy.' : 'The safety check could not run. Try again later.')
      const { reason: _, could: __, readFor: ___, ...rest } = item, row: ReachReceived = { ...rest, requestId: request.id, askId: ask.id, state: 'filed', by, ...file ? { file } : { text: ask.kind === 'choice' ? answerTo(ask, text!) : text, ...(item.whole ?? item.text) !== text && { whole: item.whole ?? item.text } } }
      const saved = await change(request.id, async (now) => {
        if (((await store.item(workspaceId, id))?.state ?? 'filed') === 'filed') return null
        const given = gave(now, [ask.id], [], clock())
        return { ...given, unfiled: id, received: [row], steps: [{ type: 'filed', by }, ...given.steps ?? []] }
      })
      return saved ? ok(saved) : refuse('closed', 'This was settled a moment ago.')
    },

    /** A person has looked at something that was held, and it needs nothing more. Messages go on, unless it asked for a `stop`. */
    async dismiss({ workspaceId, id }: ReachRef, by: string, { stop: stopped = false }: { stop?: boolean } = {}): Promise<ReachResult<null>> {
      const item = await store.item(workspaceId, id)
      if (!item) return refuse('not_found', 'There is no such item.')
      if (stopped) for (const one of whereOf(item)) if (!await stop({ workspaceId, ...one, source: `${by}, reading ${id}` })) return refuse('invalid', 'That address cannot be read. Stop it by hand.')
      const row: ReachReceived = { ...item, state: 'dismissed', by, ...stopped && { reason: SETTLED.stopped } }
      const saved = item.requestId ? await change(item.requestId, async () => (await store.item(workspaceId, id))?.state === 'held' ? { held: [id], next: {}, received: [row], steps: [{ type: 'dismissed', by, ...stopped && { reason: 'stopped' } }] } : null) : await store.settle(row)
      return saved ? ok(null) : refuse('closed', 'Someone already settled this.')
    },

    /** Removes a request with its files, words and steps, or one received item. A stop stays, and words nobody has read count as one, because they may be. */
    async erase({ workspaceId, id }: ReachRef): Promise<ReachResult<null>> {
      const request = await find({ workspaceId, id }), item = request ? null : await store.item(workspaceId, id)
      if (!request && !item) return missing()
      // What could be about this request goes with it, though nobody has said so.
      if (request) for (const one of await store.couldAnswer(workspaceId, id)) await reach.erase(one)
      const items = request ? await store.receivedFor(request) : [item!]
      for (const one of items) if (isWords(one) && one.state === 'held') for (const where of whereOf(one)) await stop({ workspaceId, ...where, source: 'erased before a person read it' })
      for (const key of new Set([...await store.erase(id), ...items.flatMap((one) => one.file?.key || [])])) await objects.delete(key)
      return ok(null)
    },

    /**
     * One address for every button of the card and the list. `action` is what the browser sent, so it is checked here, and so
     * is that this member may file on the record. The company and the member come from your session.
     */
    async act({ workspaceId, by }: ReachMember, action: unknown): Promise<ReachResult<{ url?: string }>> {
      const sent = readAction(action), item = sent && 'item' in sent ? await store.item(workspaceId, sent.item) : null
      if (!sent) return refuse('invalid', 'This button is not known here.')
      if ('item' in sent && !(item && await openTo(by, item))) return refuse('not_found', 'There is no such item.')
      if (sent.do === 'dismiss') { const read = await reach.dismiss(item!, by, { stop: sent.stop }); return read.succeeded ? ok({}) : read }
      const request = await find({ workspaceId, id: sent.id }), ref = { workspaceId, id: sent.id }
      if (!request) return missing()
      if (!await options.canFile(by, request)) return refuse('blocked', 'You cannot file on this record.')
      const done = await (async () => {
        switch (sent.do) {
          case 'approve': return reach.approve(ref, { contentHash: sent.contentHash, by, read: sent.read })
          case 'change':
            if (sent.remind !== undefined && !changed(request).remind) return refuse('invalid', 'This has no reminder to change.')
            if (sent.words === undefined && sent.remind === undefined && !sent.channel) return refuse('invalid', 'Say what to change.')
            return reach.revise(ref, { ...sent.words !== undefined && { words: sent.words }, ...sent.channel && { channel: sent.channel }, ...sent.remind !== undefined && { remind: { ...changed(request).remind!, words: sent.remind } } }, by)
          case 'link': { const url = await reach.link(ref); return url.succeeded ? ok({ url: url.value }) : url }
          case 'drop': return reach.drop(ref, by)
          case 'close': return reach.close(ref, by)
          case 'take_over': return reach.takeOver(ref, by)
          case 'settle': return reach.settle(ref, { key: sent.key, state: sent.arrived ? 'delivered' : 'failed' }, by)
          case 'file': return reach.file(item!, by, { requestId: request.id, askId: sent.askId, text: sent.text })
        }
      })()
      return done.succeeded ? ok(done.value && 'url' in done.value && done.value.url ? { url: done.value.url } : {}) : done
    },

    /** One thing that came back, for a member who may open all it belongs to or could answer. Null for anyone else. */
    async item({ workspaceId, by }: ReachMember, id: string): Promise<ReachReceived | null> { const item = await store.item(workspaceId, id); return item && await openTo(by, item) && item },
    /** The bytes of a file that came back, opened when it was sealed. Null when it is no longer kept. */
    read,
    /** One request with its whole trace and everything that came back. */
    async get(ref: ReachRef): Promise<{ request: ReachRequest; events: ReachEvent[]; received: ReachReceived[] } | null> {
      const request = await find(ref)
      return request && { request, events: await store.trace(request), received: await store.receivedFor(request) }
    },
    /** Where things stand for one record: the newest request that was not cancelled, and what came back. `blocked` says why the draft, or the change, cannot go. `by` is the member who looks: without it, `unread` has only what this request got itself. */
    async current({ workspaceId, record, personId, by }: { workspaceId: string; record: Record<string, string>; personId?: string; by?: string }): Promise<ReachCurrent | null> {
      const request = (await store.list({ workspaceId, record })).find((one) => (!personId || one.person.id === personId) && one.state !== 'cancelled')
      if (!request) return null
      const next = changed(request), blocked = next.state === 'draft' ? await blockOf(next) : undefined
      return { request, received: await store.receivedFor(request), ...['draft', 'approved'].includes(next.state) && { unread: await readableBy(by, next, await unreadFor(next)) }, ...blocked && { blocked } }
    },
    list: store.list,
    /** All that waits for a person and that this member may open, from any request, an ended one too, or none. Newest first. Pass the last item as `before` for the next page. */
    async held({ workspaceId, by }: ReachMember, { limit = 100, before }: { limit?: number; before?: ReachBefore } = {}): Promise<ReachHeld[]> {
      const found: ReachHeld[] = []
      for (;;) {
        const items = await store.held(workspaceId, { limit, before })
        for (const item of items) { const requests = await openTo(by, item); if (requests && found.push({ item, requests }) === limit) return found }
        if (items.length < limit) return found
        before = items.at(-1)
      }
    },
    /** `partial` when there was more to count than one report reads: then it covers the newest steps only. */
    report: async (filter: { workspaceId: string; since?: number }) => reachReport(await store.events(filter, REPORT_LIMIT + 1)),

    /** Call every minute from the app's scheduled handler. It sends, reminds, checks, tells, retries and ends what is due. */
    async tick(limit = 50): Promise<{ handled: number; errors: string[] }> {
      const errors: string[] = [], due = await store.due(clock(), limit), notices = await store.dueNotices(clock(), limit)
      for (const request of due) {
        const { id, state, remindAt } = request, at = clock(), { retryAt } = goesNext(request), message = request.messages.find((one) => one.checkAt !== null && one.checkAt <= at)
        try {
          if (state === 'answered') await change(id, (now) => now.state === 'answered' && now.retryAt !== null && now.retryAt <= at ? { next: { retryAt: at + LEASE }, start: true } : null)
          else if (!hasEnded(request) && request.expiresAt <= at) await expire(id)
          else if (retryAt !== null && retryAt <= at) await deliver(id, false)
          else if (message?.state === 'sending') await change(id, (now) => messageFor(now, message)?.state === 'sending' ? hear(now, message.key, { state: 'uncertain', reason: 'The app stopped before it heard back.' }) : null)
          else if (remindAt !== null && remindAt <= at) await deliver(id, true)
          else if (message && message.channel !== 'link') {
            const outcome = await senders[message.channel]?.check?.(request, message.providerId!).catch((error): ReachOutcome => { errors.push(`${id}: ${reasonOf(error)}`); return { state: message.state as ReachOutcome['state'] } })
            await change(id, (now) => messageFor(now, message)?.checkAt !== message.checkAt ? null : outcome ? hear(now, message.key, outcome) : { next: { messages: now.messages.map((one) => ({ ...one, checkAt: null })) } })
          }
        } catch (error) { errors.push(`${id}: ${reasonOf(error)}`) }
      }
      for (const { id } of notices) { const wrong = await tell(id); if (wrong) errors.push(wrong) }
      return { handled: due.length + notices.length, errors }
    },

    /** The private page's three doors. Null when the link was never real; `answer` also when it has closed. A link that went to an address since put right is closed. */
    page: {
      maxBytes,
      isOpen: (request: ReachRequest) => takesAnswers(request, clock()),
      async open(token: string, seen = false): Promise<ReachRequest | null> {
        const request = await byToken(token), carried = request && await carriedBy(request, token)
        if (!request) return null
        // Someone else may hold it. They see who it was from, and nothing written since.
        if (hasMoved(request, carried)) return { ...request, state: 'cancelled', complete: false }
        if (!seen) return request
        return await change(request.id, (now) => {
          const at = clock(), doubt = now.messages.find((message) => message.key === carried?.key && ['sending', 'uncertain', 'failed'].includes(message.state))
          if (!takesAnswers(now, at)) return null
          // This link reached someone, whatever the provider said. Messages they stopped stay stopped, and an older link says nothing about a newer message.
          const proof: Change = doubt ? heard(now, doubt, { state: 'delivered' }, at, false) : { next: {} }, after = { ...now, ...proof.next }
          const quiet = ['stopped', 'approved', 'sending', 'opened'].includes(after.state) || carried && carried.contentHash !== after.contentHash && ['uncertain', 'failed'].includes(after.state)
          if (!doubt && quiet && now.openedAt !== null) return null
          const opened = quiet ? after : { ...after, state: 'opened' as const, sentAt: after.sentAt ?? at, reason: null }
          return { ...proof, next: { ...opened, openedAt: now.openedAt ?? at, ...!quiet && { remindAt: after.remindAt ?? nextReminder(opened, at) } }, steps: [...proof.steps ?? [], { type: 'opened' }] }
        }) ?? request
      },
      /** Where the message with this link went. Null for a link someone copied. */
      async sentTo(token: string, request: ReachRequest): Promise<ReachAddress | null> {
        const { channel, address } = await carriedBy(request, token) ?? { channel: request.channel, address: addressOf(request) }
        return channel === 'link' ? null : { channel, address }
      },
      /** `submissionId` comes with the form, so pressing Send twice saves once. */
      async answer(token: string, { submissionId, answers, declines = [], files, note = '' }: { submissionId: string; answers: Record<string, string>; declines?: string[]; files: ReachUpload[]; note?: string }): Promise<ReachReceipt | null> {
        const request = await byToken(token)
        if (!request || hasMoved(request, await carriedBy(request, token))) return null
        const clean = await cleaner(note, ...Object.values(answers)), to = await reach.page.sentTo(token, request), pauses = to ? [to] : []
        const words = request.asks.flatMap((ask): Arrival['words'] => {
          const text = clean(answers[ask.id]?.trim() ?? ''), answer = text && answerTo(ask, text), sure = answer && (ask.kind === 'choice' || surelyAnswers(text, ask.label, request.person.name))
          return !text ? [] : [{ askId: ask.id, text: answer || text, ...!answer && { why: 'not_an_answer' as const }, ...to && !sure && mayAskToStop(text) && { mayStop: true as const } }]
        })
        if (note.trim()) words.push({ askId: null, text: clean(note.trim()), ...to && mayAskToStop(note) && { mayStop: true as const } })
        // The same form sent again with other words is another answer, not a repeat.
        const same = await sha256Hex(JSON.stringify([answers, declines, note, await Promise.all(files.map((file) => sha256Hex(file.bytes)))]))
        const id = (await sha256Hex(`${request.id} ${submissionId} ${same}`)).slice(0, 37), open = new Set(openAsks(request).map((ask) => ask.id))
        return take({ id, workspaceId: request.workspaceId, channel: request.channel, from: PAGE, at: clock(), request, pauses, files, words, declines: declines.filter((ask) => open.has(ask)) })
      },
      async stop(token: string): Promise<ReachRequest | null> {
        const request = await byToken(token), to = request && await reach.page.sentTo(token, request)
        if (to) await stop({ workspaceId: request.workspaceId, ...to, source: PAGE })
        return request
      },
    },
  }
  return reach

  async function read(file: ReachFile): Promise<Uint8Array<ArrayBuffer> | null> {
    const body = file.key ? await objects.get(file.key) : null, bytes = body && new Uint8Array(await new Response(body.stream()).arrayBuffer())
    return bytes && file.sealed ? vault.open(bytes) : bytes
  }
  /** The addresses a held reply is about. */
  function whereOf(item: ReachReceived): ReachAddress[] { return item.pauses?.length ? item.pauses : [{ channel: item.channel, address: item.from }] }
  /** The message with this link went to an address the request has since put right. */
  function hasMoved({ person }: ReachRequest, carried?: ReachAddress | null) { const now = carried && carried.channel !== 'link' && person.addresses[carried.channel]; return Boolean(now) && addressKey(carried!.channel, now as string) !== addressKey(carried!.channel, carried!.address) }
  async function carriedBy(request: ReachRequest, token: string) { const hash = await sha256Hex(token.slice(20)); return request.messages.find((message) => message.link === hash) }
}
