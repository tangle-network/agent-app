import { sha256Hex } from '../crypto'
import { objectKey, type ObjectStore } from '../object-store'
import type { TaskD1Database } from '../tasks'
import { createD1ReachStore, type ReachBefore, type ReachPending, type ReachWrite } from './d1'
import { REPORT_LIMIT, reachReport } from './report'
import {
  addressKey, addressOf, askFor, CONSENT_NEEDED, consentOf, contentHashOf, DAY, fileType, hasEnded, isSpanish, linkFits, matchReply, newLink, newReachId, noticeText,
  onlyKey, openAsks, prepare, reachAddress, readQuiet, standing, takesAnswers, tokenId, type ReachConsentNeed,
} from './rules'
import { readAction } from './action'
import { createVault, type ReachSeal } from './seal'
import { claimMessage, dueAt, ended, finishAs, gave, heard, LEASE, messageFor, nextReminder, resumed, type Change, type Step } from './state'
import type {
  InboundReach, NewReach, ReachAsk, ReachBlock, ReachChannel, ReachEvent, ReachFile, ReachNotice, ReachOutcome, ReachReason, ReachReceipt, ReachReceived, ReachRequest, ReachResult, ReachSender, ReachTemplate, ReachUpload,
} from './types'
import { answerTo, readWords, saysStart, saysYes } from './words'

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
export interface ReachCurrent { request: ReachRequest; change: ReachRequest | null; received: ReachReceived[]; blocked?: ReachBlock }
export type ReachService = ReturnType<typeof createReach>
/** `existing` when this person already had an open request for the record: it is returned as it is, and nothing new was made. */
export type ReachDraft = ReachResult<{ request: ReachRequest; blocked?: ReachBlock; existing?: true }>

interface Arrival {
  externalId: string; workspaceId: string; channel: ReachChannel; from: string; at: number; request: ReachRequest | null
  words: { askId: string | null; text: string; hold?: Hold }[]; declines?: string[]; files: ReachUpload[]
  /** Why a person must look before any of it counts. */
  hold?: Hold
  automatic?: boolean
}

const MINUTE = 60_000
const PAGE = 'private page'
/** After each failed try of `onAnswer` or `notify`. After the last, a person has to start it again. */
const RETRIES = [5 * MINUTE, 30 * MINUTE, 120 * MINUTE, 720 * MINUTE, DAY]
const MAX_FILES = 50
const MAX_LINKS = 500
/** A quoted message carries the private link. It opens the request, so it is not saved with the words. */
const LINKS = /\b[0-9a-f]{20}[\w-]{22}(?![\w-])/g
/** A signature's logo is smaller than this. A photo is not. */
const SMALL_PICTURE = 20 * 1024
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
  after_end: 'It came after this request had ended.', unclear: 'Nobody can say for certain which part of this email is the answer.', not_an_answer: 'It does not answer what was asked.', second_answer: 'This was already answered.',
  which_ask: 'Say which ask this file answers.', not_kept: 'Nothing they sent could be read or kept. Look at the message itself.', signature_picture: 'It may only be the picture in a signature.',
  stop_unread: 'They asked for no more messages, from an address that could not be read. Nothing was stopped, so stop it by hand.', stopped: 'They wrote this beside asking for no more messages.',
  scan_blocked: 'A safety check blocked this file.', scan_unavailable: 'The safety check could not run.',
} satisfies Partial<Record<ReachReason, string>>
type Hold = keyof typeof HELD
const NOW_GONE = new Set(['sent', 'delivered', 'opened', 'answered', 'done'])
/** `{link}` in any text of a template. */
const withLink = <T>(value: T, url: string): T => typeof value === 'string' ? value.replaceAll('{link}', url) as T : Array.isArray(value) ? value.map((item) => withLink(item, url)) as T
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withLink(item, url)])) as T : value

export function createReach(options: ReachOptions) {
  const { senders = {}, objects, maxBytes = 25 * 1024 * 1024 } = options
  const vault = createVault(options.seal), store = createD1ReachStore(options.db, vault), clock = options.now ?? Date.now
  const rules = { quiet: options.quiet === null ? null : readQuiet(options.quiet ?? { start: '21:00', end: '08:00' }), needed: { ...CONSENT_NEEDED, ...options.consent } }
  const background = async (work: Promise<unknown>) => { if (options.waitUntil) options.waitUntil(work); else await work }

  /** One write, with the change to a second request that belongs to it. `heard` is the last word from the address that a send rests on. */
  type Wanted = Change & { also?: { before: ReachRequest } & Change; heard?: number; fresh?: string[]; only?: boolean }
  async function save(before: ReachRequest | null, start: ReachRequest, { also, heard: last, fresh, only, ...change }: Wanted): Promise<ReachRequest | null> {
    const at = clock(), notices: ReachPending[] = []
    const write = (request: ReachRequest | null, base: ReachRequest, { next, steps = [], received, tell = [] }: Change): ReachWrite => {
      const saved = { ...base, ...next, revision: (request?.revision ?? 0) + 1, updatedAt: at }
      for (const why of tell) notices.push({ id: crypto.randomUUID(), workspaceId: saved.workspaceId, requestId: saved.id, why, tries: 0, ...why === 'held' && { received: received!.filter((row) => row.state === 'held').map((row) => row.id) } })
      return { next: { ...saved, nextAt: dueAt(saved) }, expected: request?.revision ?? null, received, events: steps.map((step) => ({ requestId: saved.id, workspaceId: saved.workspaceId, channel: saved.channel, at, ...step })) }
    }
    // The other request goes first, so the place it gives up is free for this one.
    const mine = write(before, start, change), other = also && write(also.before, also.before, also), writes = other ? [other, mine] : [mine]
    if (!await store.commit(writes, { ...fresh && { fresh }, only, notices, ...last !== undefined && { heard: last } })) return null
    // A broken log must not undo a saved step.
    for (const event of writes.flatMap((one) => one.events)) try { options.onEvent?.(event) } catch (error) { console.error('reach: onEvent threw', reasonOf(error)) }
    const ready = [...change.start ? [mine.next] : [], ...also?.start ? [other!.next] : []]
    if (notices.length || ready.length) await background(Promise.all([...ready.map(finish), ...notices.map((notice) => tell(notice.id))]))
    return mine.next
  }
  /** One write wins per revision; a lost race reads again. Null when `step` declines. */
  async function change(id: string, step: (request: ReachRequest) => Wanted | null | Promise<Wanted | null>): Promise<ReachRequest | null> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const request = await store.load(id), wanted = request && await step(request)
      if (!wanted) return null
      const fresh = wanted.received?.filter((row) => row.state === 'filed').map((row) => row.id)
      const saved = await save(request, request, { ...wanted, fresh, ...!wanted.also && await takePlace(request, wanted) })
      if (saved) return saved
    }
    throw new Error('This request is changing too quickly. Try again.')
  }
  /**
   * A request that replaces another takes its place in the same write that says its own message has gone: the old one
   * closes and what it was given moves over. When the new one ends without going, the old one is free again.
   */
  async function takePlace(request: ReachRequest, wanted: Change): Promise<Partial<Wanted>> {
    const after = { ...request, ...wanted.next }, gone = NOW_GONE.has(after.state)
    if (!request.replacesId || after.state === request.state || NOW_GONE.has(request.state) || !gone && !['draft', 'failed', 'stopped'].includes(after.state) && !hasEnded(after)) return {}
    const old = await store.load(request.replacesId)
    if (!old || old.replacedBy !== null && old.replacedBy !== request.id) return {}
    if (!gone) return old.replacedBy ? { also: { before: old, next: { replacedBy: null, ...!hasEnded(old) && { remindAt: nextReminder(old, clock()), ...old.state === 'approved' && { retryAt: clock() } } } } } : {}
    const close: Partial<ReachRequest> = hasEnded(old) ? { replacedBy: request.id } : { ...ended('replaced'), replacedBy: request.id }, steps: Step[] = hasEnded(old) ? [] : [{ type: 'replaced', by: request.approval?.by }]
    const rows = await store.receivedFor(old)
    // Someone else was asked. What the first person gave is theirs, and is handed over on its own.
    if (old.person.id !== request.person.id) {
      const own = !hasEnded(old) && rows.some((row) => row.state === 'filed') ? finishAs(old, 'answered', true, clock()) : null
      return { also: { before: old, next: { ...close, ...own?.next }, steps: [...steps, ...own?.steps ?? []], tell: own?.tell, start: own?.start } }
    }
    const kept = carried(old, request), moved = rows.map((row): ReachReceived => ({ ...row, requestId: request.id,
      // The question changed, so what they said to the old one is for a person to place.
      ...row.state === 'filed' && row.askId && !kept.answered.includes(row.askId) && !kept.declined.includes(row.askId) && { state: 'held' as const, reason: 'It answered this before the question was changed.' } }))
    const over = hasEnded(after), more = gave(over ? { ...after, state: 'sent' } : after, kept.answered, kept.declined, clock())
    return {
      next: { ...wanted.next, ...more.next, ...over && { state: after.state, retryAt: after.retryAt } }, received: [...wanted.received ?? [], ...moved], start: wanted.start ?? more.start, also: { before: old, next: close, steps },
      steps: [...wanted.steps ?? [], ...over ? [] : more.steps ?? []], tell: [...wanted.tell ?? [], ...over ? [] : more.tell ?? [], ...moved.some((row, index) => row.state === 'held' && rows[index]!.state === 'filed') && !wanted.tell?.includes('held') ? ['held' as const] : []],
    }
  }
  /** What was given to one request that also answers another: the same ask, word for word, from the same person. */
  function carried(old: ReachRequest, next: Pick<ReachRequest, 'asks' | 'person'>) {
    const same = (id: string) => { const [a, b] = [old, next].map(({ asks }) => { const ask = asks.find((item) => item.id === id); return ask && JSON.stringify([ask.kind, ask.label, ask.options]) }); return a !== undefined && a === b }
    return old.person.id === next.person.id ? { answered: old.answered.filter(same), declined: old.declined.filter(same) } : { answered: [], declined: [] }
  }

  const find = async ({ workspaceId, id }: ReachRef) => { const request = await store.load(id); return request?.workspaceId === workspaceId ? request : null }
  const byToken = async (token: string) => { const id = tokenId(token), request = id ? await store.load(id) : null; return request && await linkFits(request, token) ? request : null }
  const gaveSome = async (request: ReachRequest) => (await store.receivedFor(request, 'filed')).length > 0

  const said = async (request: ReachRequest, channel = request.channel) => channel === 'link' ? { rows: [], heard: 0 } : store.consent(request.workspaceId, channel, addressKey(channel, addressOf(request, channel)) ?? '')
  const stands = async (request: ReachRequest, channel = request.channel) => { const { rows, heard: last } = await said(request, channel); return { ...standing(request, channel, rows, clock(), rules), heard: last } }
  async function blockOf(request: ReachRequest): Promise<ReachBlock | undefined> {
    const now = await stands(request)
    if (now.ok !== false) return undefined
    const instead: ReachChannel[] = []
    for (const channel of Object.keys(senders) as ReachChannel[]) if (channel !== request.channel && addressOf(request, channel) && (await stands(request, channel)).ok !== false) instead.push(channel)
    return { reason: now.reason, instead: [...instead, 'link'] }
  }
  async function write(input: NewReach, by: string, { before = null, replaces = null }: { before?: ReachRequest | null; replaces?: ReachRequest | null } = {}): Promise<ReachDraft> {
    const ready = prepare(input, clock())
    if (typeof ready === 'string') return refuse('invalid', ready)
    if (ready.channel !== 'link' && !senders[ready.channel]) return refuse('invalid', `This app cannot reach people by ${ready.channel}.`)
    const given = replaces ? carried(replaces, ready) : { answered: [], declined: [] }
    if (given.answered.length && ready.asks.every((ask) => ask.required === false || given.answered.includes(ask.id))) return refuse('closed', 'They already gave everything this asks for.')
    const start: ReachRequest = {
      ...ready, id: before?.id ?? newReachId(), revision: 0, state: 'draft', contentHash: await contentHashOf(ready), approval: null, filer: null, reason: null, links: [], messages: [],
      sentAt: null, openedAt: null, ...given, complete: false, paused: false, replacesId: before ? before.replacesId : replaces?.id ?? null, replacedBy: null, only: onlyKey(ready), attempts: 0, retryAt: null, remindAt: null, nextAt: null, createdAt: before?.createdAt ?? clock(), updatedAt: 0,
    }
    const step: Change = { next: {}, steps: [{ type: before ? 'edited' : 'drafted', by }] }
    const saved = await save(before, start, { ...step, only: !start.replacesId, ...before && await takePlace(before, { next: start, steps: step.steps }) })
    const holder = saved || start.replacesId || !start.only ? null : await store.holder(start.only)
    if (holder && holder.id !== start.id) {
      // One that has run out only waits for `tick` to say so.
      if (holder.expiresAt <= clock()) { await expire(holder.id); return write(input, by, { before }) }
      if (before) return refuse('changed', 'This person already has an open request for this record.')
      const blocked = holder.state === 'draft' ? await blockOf(holder) : undefined
      return ok({ request: holder, existing: true, ...blocked && { blocked } })
    }
    if (!saved) return refuse('changed', 'This request changed while you were working. Open it again.')
    const blocked = await blockOf(saved)
    return ok({ request: saved, ...blocked && { blocked } })
  }

  const expire = (id: string) => change(id, async (now) => hasEnded(now) || now.expiresAt > clock() ? null : finishAs(now, 'expired', await gaveSome(now), clock()))

  /** What became of one message, from its sender, a report or a person. */
  const hear = (request: ReachRequest, key: string, outcome: ReachOutcome, by?: string): Change | null => {
    const message = messageFor(request, { key })
    return message ? heard(request, message, outcome, clock(), request.channel !== 'link' && Boolean(senders[request.channel]?.check), by) : null
  }

  /** Send the first message or a reminder. The claim is saved first, so nothing is ever sent twice, and it stands only on the address's last word. */
  async function deliver(id: string, reminder: boolean): Promise<void> {
    const link = await newLink(id)
    let key = ''
    const claimed = await change(id, async (request): Promise<Wanted | null> => {
      const at = clock(), wanted = reminder ? request.remindAt : request.state === 'approved' ? request.retryAt : null
      key = ''
      if (wanted === null || wanted > at || !takesAnswers(request, at)) return null
      if (request.approval?.contentHash !== await contentHashOf(request)) return { next: { state: 'draft', reason: 'It changed after it was approved.', retryAt: null, remindAt: null, approval: null }, steps: [{ type: 'edited', reason: 'approval_void' }] }
      const old = !reminder && request.replacesId ? await store.load(request.replacesId) : null
      if (old?.complete) return { next: ended('cancelled', 'They answered the earlier request. Nothing was sent.'), steps: [{ type: 'cancelled', reason: 'already_answered' }] }
      const now = await stands(request), about = reminder && { reminder: true as const }
      if (now.ok === false) return { next: { reason: now.reason, retryAt: null, remindAt: null, ...!reminder && { state: 'failed' } }, steps: [{ type: 'failed', reason: now.code, ...about }], tell: ['failed'] }
      if (now.ok === 'later') return { next: { reason: now.reason, ...reminder ? { remindAt: now.at } : { retryAt: now.at } }, steps: [{ type: 'waiting', reason: now.code, ...about }] }
      key = reminder ? `${id}:${wanted}` : `${id}:first`
      const next = { links: [...request.links, link.hash], ...claimMessage(request, key, reminder, at) }
      return { heard: now.heard, next: { ...next, ...reminder ? { remindAt: nextReminder(request, at) } : { state: 'sending', reason: null, retryAt: null } }, steps: [{ type: reminder ? 'reminded' : 'sending' }] }
    })
    // A refusal or a wait is saved without a message.
    if (!claimed || !key || claimed.channel === 'link') return
    const url = options.linkUrl(link.token), { words, template } = reminder ? claimed.remind! : claimed
    const outcome = await senders[claimed.channel]!.send({ key, request: claimed, text: withLink(words, url), ...template && { template: withLink<ReachTemplate>(template, url) }, url, stopUrl: `${url}${url.includes('?') ? '&' : '?'}stop=1`, reminder })
      .catch((error): ReachOutcome => ({ state: 'uncertain', reason: reasonOf(error) }))
    await change(id, (request) => hear(request, key, outcome))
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
    const { why, workspaceId, stop, tries } = pending
    try {
      const items = await Promise.all((pending.received ?? []).map((item) => store.item(workspaceId, item))), received = items.filter((item) => item?.state === 'held') as ReachReceived[]
      const about = why === 'held' ? received[0]?.requestId : pending.requestId
      let request = about ? await store.load(about) : null, url: string | undefined
      // Someone already looked, or it was erased, or they answered.
      if (why === 'held' && !received.length || pending.requestId && !request || why === 'send_again' && !takesAnswers(request!, at)) { await store.dropNotice(id); return null }
      if (why === 'send_again') {
        // A try that failed told nobody, so its link makes way for this one.
        const link = await newLink(request!.id)
        request = await change(request!.id, (now) => ({ next: { links: [...now.links.filter((hash) => hash !== pending.link), link.hash] } }))
        pending.link = link.hash
        url = options.linkUrl(link.token)
      }
      if (stop && stop.channel !== 'link') await senders[stop.channel]?.stop?.(stop.address)
      const text = noticeText(why, request, { received, stop })
      await options.notify({ id, workspaceId, why, request, text: url ? withLink(text, url) : text, ...why === 'held' && { received }, ...stop && { stop }, ...url && { url } })
      await store.dropNotice(id)
      return null
    } catch (error) {
      const wait = RETRIES[tries]
      await store.putNotice({ ...pending, tries: tries + 1 }, wait ? clock() + wait : null)
      return `notice ${why} ${wait ? 'failed' : 'given up'}: ${reasonOf(error)}`
    }
  }

  /** Every arrival ends here: check, store, save once, then start the next step. Null when the page's request has closed. */
  async function take({ request, workspaceId, channel, from, at, hold, automatic, ...arrival }: Arrival): Promise<ReachReceipt | null> {
    const es = Number(isSpanish(request?.person.language)), refused: ReachReceipt['refused'] = [], rows: ReachReceived[] = [], stored: string[] = [], codes = new Map<string, Hold>()
    const idOf = async (part: number) => (await sha256Hex(JSON.stringify([workspaceId, channel, arrival.externalId, part]))).slice(0, 40)
    const first = await idOf(0), all = request?.asks.filter((ask) => ask.kind === 'file') ?? [], open = request ? openAsks(request).filter((ask) => ask.kind === 'file') : []
    if (await store.item(workspaceId, first)) return { outcome: 'duplicate', received: [], refused }
    // A page that was refused leaves its ask open, so the person can send that one again.
    const lacking = new Set<string>()
    const add = (item: Pick<ReachReceived, 'askId' | 'text' | 'file' | 'declined'>, why: Hold | undefined, id: string) => {
      rows.push({ id, requestId: request?.id ?? null, workspaceId, channel, from, at, ...item, state: automatic ? 'dismissed' : why ? 'held' : 'filed', ...automatic ? { reason: 'An automatic reply.' } : why && { reason: HELD[why] } })
      if (why) codes.set(id, why)
    }
    const discard = () => Promise.all(stored.map((key) => objects.delete(key)))
    try {
      let size = 0
      for (const [index, { name, bytes, askId, inline }] of arrival.files.entries()) {
        const fits = (ask: ReachAsk) => 'type' in fileType(name, bytes, ask.accept)
        // More pages for something they already sent are welcome.
        const ask = askFor(open, fits, askId) ?? askFor(all, fits, askId), wanted = open.filter((item) => !askId || item.id === askId)
        const checked = (size += bytes.length) > maxBytes || index >= MAX_FILES ? { refused: 'large' as const } : fileType(name, bytes, ask?.accept ?? (wanted.length === 1 ? wanted[0]!.accept : undefined))
        const small = inline && bytes.length < SMALL_PICTURE && 'type' in checked && checked.type.startsWith('image/')
        if (small && (arrival.words.length || arrival.files.length > 1)) continue
        const no = (reason: keyof typeof REFUSED) => { refused.push({ name, reason: REFUSED[reason][es]! }); if (askId) lacking.add(askId) }
        if ('refused' in checked) { no(checked.refused); continue }
        const id = await idOf(rows.length), file: ReachFile = { key: '', name: name.slice(0, 255), type: checked.type, size: bytes.length, sha256: await sha256Hex(bytes), scan: 'none', ...vault.sealed && { sealed: true } }
        if (options.scan) file.scan = await options.scan(file, bytes).catch(() => 'unavailable' as const)
        if (file.scan === 'blocked') no('blocked')
        else {
          // The name is the sender's, so it is kept beside the file and never in its key.
          file.key = objectKey({ operatorId: workspaceId, customerId: request?.id, uploadId: id, filename: 'file' })
          stored.push(file.key)
          const body = await vault.close(bytes)
          await objects.put(file.key, body, { contentType: vault.sealed ? 'application/octet-stream' : file.type, contentLength: body.length })
        }
        add({ askId: ask?.id ?? null, file }, file.scan === 'blocked' ? 'scan_blocked' : hold ?? (file.scan === 'unavailable' ? 'scan_unavailable' : small ? 'signature_picture' : ask ? undefined : 'which_ask'), id)
      }
      const files = rows.filter((row) => row.state === 'filed' && !lacking.has(row.askId!)).map((row) => row.askId!)
      const declines = (arrival.declines ?? []).filter((id) => !rows.some((row) => row.askId === id) && !arrival.words.some((word) => word.askId === id))
      const answers = [...files, ...arrival.words.flatMap((word) => word.askId && !word.hold ? [word.askId] : [])]
      // Words beside the last answer go with it. Before that they may be a question, or a "no" about what is still missing.
      const settles = request && !hold && answers.length + declines.length > 0 && gave(request, answers, declines, at).next.state === 'answered'
      for (const askId of declines) add({ askId, declined: true }, hold, await idOf(rows.length))
      for (const { askId, text, hold: unsure } of arrival.words) add({ askId, text: text.replace(LINKS, '[private link]').slice(0, 10_000) }, hold ?? unsure ?? (askId || settles ? undefined : 'not_an_answer'), await idOf(rows.length))
      // The page tells its visitor. Nobody would tell someone who wrote from their own mail app, so a person must.
      if (!rows.length && !lacking.size) add({ askId: null, text: refused.map((file) => `${file.name}: ${file.reason}`).join('\n') }, 'not_kept', first)
      if (!rows.length) return { outcome: 'held', ...request && { request }, received: [], refused }
      const outcome = () => automatic ? 'automatic' as const : rows.some((row) => row.state === 'filed') ? 'filed' as const : 'held' as const
      if (!request) {
        const notices = automatic ? [] : [{ id: crypto.randomUUID(), workspaceId, requestId: null, why: 'held' as const, tries: 0, received: rows.map((row) => row.id) }], kept = await store.keep(rows, notices, clock())
        if (kept) await background(Promise.all(notices.map((notice) => tell(notice.id))))
        return kept ? { outcome: outcome() as 'held', received: rows, refused } : { outcome: 'duplicate', received: [], refused }
      }
      const saved = await change(request.id, async (now) => {
        if (await store.item(workspaceId, first)) return null
        const taking = takesAnswers(now, clock()), late = !taking && !automatic
        // From the page, only a request that was answered can take more; any other tells its visitor nothing arrived.
        if (late && from === PAGE && !(['answered', 'done'].includes(now.state) && !now.replacedBy && clock() < now.expiresAt)) return null
        const back = late ? rows.map((row): ReachReceived => row.state === 'filed' ? { ...row, state: 'held', reason: HELD.after_end } : row) : rows
        const filed = back.filter((row) => row.state === 'filed'), held = back.find((row) => row.state === 'held')
        const given = filed.length ? gave(now, filed.flatMap((row) => row.askId && !row.declined && !lacking.has(row.askId) ? [row.askId] : []), declines, clock()) : { next: {} } as Change
        rows.splice(0, rows.length, ...back)
        // Do not remind someone who already wrote back. A stranger's message must not silence the reminder.
        const pause = held && taking && !hold && back.some((row) => row.state === 'held' && row.file?.scan !== 'blocked') && !given.next.state
        return { start: given.start, next: { ...given.next, ...pause && { paused: true, remindAt: null } }, received: back, tell: [...held ? ['held' as const] : [], ...given.tell ?? []], steps: [
          ...filed.length ? [{ type: 'received' as const }] : [], ...held ? [{ type: 'held' as const, reason: late ? 'after_end' : codes.get(held.id) }] : [], ...automatic ? [{ type: 'dismissed' as const, reason: 'automatic' }] : [], ...given.steps ?? []] }
      })
      if (saved) return { outcome: outcome(), request: saved, received: rows, refused } as ReachReceipt
      if (await store.item(workspaceId, first)) return { outcome: 'duplicate', received: [], refused }
      await discard()
      return null
    } catch (error) {
      // The sender will try again. Nothing half-saved stays behind, unless a twin of this delivery saved it.
      if (!await store.item(workspaceId, first)) await discard()
      throw error
    }
  }

  /**
   * The one place that ends messages to an address, on a channel, for one company. The stop is saved with the notice that
   * tells the app and the line. Returns false, and stops nothing, when the address cannot be read.
   */
  async function stop({ workspaceId, channel, source, ...input }: { workspaceId: string; channel: ReachChannel; address: string; source: string }): Promise<boolean> {
    const address = addressKey(channel, input.address), at = clock()
    if (!address) return false
    const open = (await store.at(workspaceId, channel, address, true)).filter((request) => takesAnswers(request, at)), known = open[0] ?? (await store.at(workspaceId, channel, address, false))[0]
    if (!consentOf((await store.consent(workspaceId, channel, address)).rows).stopped) {
      const given = known ? addressOf(known) : reachAddress(channel, input.address)!, id = crypto.randomUUID()
      await store.addConsent({ workspaceId, channel, address: given, personId: known?.person.id ?? '', kind: 'stopped', source, at }, address, { id, workspaceId, requestId: known?.id ?? null, why: 'stopped', stop: { channel, address: given }, tries: 0 })
      await background(tell(id))
    }
    for (const { id } of open) await change(id, (now) => hasEnded(now) || now.state === 'stopped' ? null : { next: ended('stopped', 'They asked for no more messages.'), steps: [{ type: 'stopped' }] })
    return true
  }

  const reach = {
    /** Save a request nobody has sent, or return the open one this person already has for the record. `blocked` says why it cannot go and what would work. */
    draft: (input: NewReach, by: string): Promise<ReachDraft> => write(input, by),

    /**
     * Change it, move it to another channel or ask someone else. While nobody can have seen it, it changes in place and loses
     * its approval. Afterwards this is a new draft that asks only for what is still missing, and the old request and its
     * links stay open until the new message has gone.
     */
    async revise(ref: ReachRef, changes: Partial<NewReach>, by: string): Promise<ReachDraft> {
      const request = await find(ref)
      if (!request) return missing()
      if (request.state === 'answered' || request.complete) return refuse('closed', 'They have already answered.')
      if (request.state === 'replaced') return refuse('closed', 'Another request took its place. Change that one.')
      const unseen = (request.state === 'draft' || request.state === 'approved') && !request.links.length
      // The old words greet the old person about the old thing, so they go when any of those change.
      const keep = !changes.person && !changes.title && !changes.from && !changes.channel, { words, template, remind, expiresAt, notBefore, ...old } = request
      const strays = (from: Pick<NewReach, 'words' | 'template'> | null, to?: Pick<NewReach, 'words' | 'template'> | null) => keep && from?.template && !to?.template && to?.words !== undefined && to.words !== from.words
      if (strays(request, changes) || strays(remind, changes.remind)) return refuse('invalid', 'These words belong to a template the phone company approved. Choose another template to change them.')
      return write({ ...old, ...unseen && { expiresAt, notBefore }, ...keep && { words, template }, remind: remind && { days: remind.days, ...keep && { words: remind.words, template: remind.template } }, ...changes, workspaceId: old.workspaceId },
        by, unseen ? { before: request } : { replaces: request })
    },

    /**
     * `contentHash` is the one shown to the person who approves, and `by` is the member whose authority files the
     * answer. Sends now, or when quiet hours end. A `link` request returns the `url` to copy.
     */
    async approve(ref: ReachRef, { contentHash, by, policy }: { contentHash: string; by: string; policy?: string }): Promise<ReachResult<{ request: ReachRequest; url?: string }>> {
      const link = await newLink(ref.id), isLink = (request: ReachRequest) => request.channel === 'link'
      let no: ReturnType<typeof refuse> & { instead?: ReachChannel[] } | undefined, again: ReachRequest | undefined
      const approved = await find(ref) && await change(ref.id, async (request): Promise<Wanted | null> => {
        const at = clock(), decline = (...why: Parameters<typeof refuse>) => { no = refuse(...why); return null }
        no = again = undefined
        if (contentHash !== await contentHashOf(request)) return decline('changed', 'This request changed after you opened it. Read it again before approving.')
        // A second press of the same button.
        if (request.approval) { again = request; return null }
        if (request.state !== 'draft' || request.expiresAt <= at) return decline('closed', 'This request has ended.')
        const blocked = await blockOf(request), old = request.replacesId ? await store.load(request.replacesId) : null
        if (blocked) { decline('blocked', blocked.reason); no = { ...no!, instead: blocked.instead }; return null }
        if (old?.complete) return decline('closed', 'They answered the earlier request. Nothing was sent.')
        if (old?.replacedBy && old.replacedBy !== request.id) return decline('changed', 'Another change to this request was approved first.')
        const steps: Step[] = [{ type: 'approved', by, ...policy && { reason: 'policy' } }], next = { approval: { contentHash, by, ...policy && { policy }, at }, filer: by, reason: null }
        if (isLink(request)) return { next: { ...next, state: 'sent', sentAt: at, links: [link.hash], remindAt: nextReminder({ ...request, state: 'sent', sentAt: at }, at) }, steps: [...steps, { type: 'sent', by }] }
        // The old request is taken in the same write, so of two changes to it only one can be approved. It sends nothing meanwhile.
        return { next: { ...next, state: 'approved', retryAt: at }, steps, ...old && { also: { before: old, next: { replacedBy: request.id, ...!hasEnded(old) && { remindAt: null, retryAt: null } } } } }
      })
      if (!approved) return no ?? (again ? ok({ request: again }) : missing())
      if (isLink(approved)) return ok({ request: approved, url: options.linkUrl(link.token) })
      await deliver(approved.id, false)
      return ok({ request: (await store.load(approved.id))! })
    },

    /** Another private link to an approved request, to copy by hand. Earlier ones keep working. */
    async link(ref: ReachRef): Promise<ReachResult<string>> {
      const link = await newLink(ref.id)
      const saved = await find(ref) && await change(ref.id, (request) => takesAnswers(request, clock()) && request.links.length < MAX_LINKS ? { next: { links: [...request.links, link.hash] } } : null)
      return saved ? ok(options.linkUrl(link.token)) : refuse('closed', 'Only an approved, open request has a private link.')
    },

    /** The team no longer needs it. Anything that already came back is handed over. */
    async close(ref: ReachRef, by: string, reason?: string): Promise<ReachResult<ReachRequest>> {
      const closed = await find(ref) && await change(ref.id, async (now) => hasEnded(now) ? null : finishAs(now, 'cancelled', await gaveSome(now), clock(), { by }, reason ?? null))
      return closed ? ok(closed) : refuse('closed', 'There is no open request to close.')
    },

    /** Take what came back as all there will be, for someone who does not have the rest. */
    async accept(ref: ReachRef, by: string): Promise<ReachResult<ReachRequest>> {
      const request = await find(ref)
      if (!request) return missing()
      if (!await gaveSome(request)) return refuse('invalid', 'Nothing has come back yet. File what they sent, or close the request.')
      const saved = await change(ref.id, (now) => hasEnded(now) ? null : finishAs(now, 'answered', true, clock(), { by }))
      return saved ? ok(saved) : refuse('closed', 'This request has ended.')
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

    /** Record the person's yes, with the words they agreed to. `confirmed` when the phone itself already answered. */
    async allow({ confirmed = false, ...consent }: { workspaceId: string; personId: string; channel: ReachChannel; address: string; wording: string; source: string; confirmed?: boolean }): Promise<ReachResult<null>> {
      const { workspaceId, channel, personId, wording } = consent, address = addressKey(channel, consent.address), given = reachAddress(channel, consent.address)
      if (!address || !given || !wording.trim()) return refuse('invalid', address ? 'Keep the words the person agreed to.' : `“${consent.address}” is not a full ${channel} address.`)
      const now = consentOf((await store.consent(workspaceId, channel, address)).rows), same = now.agreedBy === personId && now.wording === wording
      // The same yes again changes nothing, so it cannot push an older stop out of sight or ask the phone twice.
      if (!same) await store.addConsent({ ...consent, address: given, kind: 'agreed', at: clock() }, address)
      if (confirmed && !(same && now.confirmed)) await store.addConsent({ ...consent, address: given, kind: 'confirmed', at: clock() }, address)
      return ok(null)
    },
    /** End messages to an address, for a stop that came in some other way. False when the address cannot be read. */
    stop,

    /** A message from a mailbox or phone line. It is filed only when it is certain what it answers and who sent it. */
    async receive(message: InboundReach): Promise<ReachReceipt> {
      const { channel, requestId, files = [], externalId, at, automatic } = message, nothing = { received: [], refused: [] }
      const named = requestId ? await store.load(requestId) : null, workspaceId = message.workspaceId ?? named?.workspaceId
      if (!workspaceId) return { outcome: 'unknown', ...nothing }
      // An answer to the message of a replaced request belongs to the one that took its place.
      let own = named?.workspaceId === workspaceId ? named : null
      for (let next = own; next?.state === 'replaced' && next.replacedBy;) own = next = await store.load(next.replacedBy)
      const address = addressKey(channel, message.from), from = address ?? message.from.trim().toLowerCase().slice(0, 320), source = `${channel} ${externalId}`
      const { words, said: plain, clear, stops, more } = readWords(channel, message.text ?? '')
      let hold: Hold | undefined
      if (stops) {
        const stopped = [await stop({ workspaceId, channel, address: message.from, source }), own && own.channel !== 'link' && await stop({ workspaceId, channel: own.channel, address: addressOf(own), source })]
        if (!stopped.some(Boolean)) hold = 'stop_unread'
        else if (!files.length && !more) return { outcome: 'stopped', ...nothing }
      }
      const open = requestId ? own ? [own] : [] : address ? await store.at(workspaceId, channel, address, true) : []
      const matched = matchReply(open.filter((request) => takesAnswers(request, clock())), { ...message, requestId: own?.id ?? requestId }).reverse(), match = matched.length === 1 ? matched[0]! : null
      // What comes after the end belongs to the request that ended.
      const last = match || matched.length ? null : own ?? (address && !requestId ? (await store.at(workspaceId, channel, address, false))[0] : null), request = match ?? (last && hasEnded(last) && last.sentAt !== null && last.sentAt <= at + 999 ? last : null)
      const theirs = request && address !== null && addressKey(channel, addressOf(request, channel)) === address
      hold ??= channel === 'email' && message.verified !== true && request ? 'unverified' : request && !theirs ? 'other_address' : match ? undefined : request ? 'after_end' : matched.length ? 'several_requests' : 'no_request'
      const ask = match && !hold && clear ? askFor(openAsks(match), (item) => item.kind !== 'file') : undefined, answer = ask && answerTo(ask, ask.kind === 'choice' ? plain : words)
      if (!files.length && !automatic && !stops && channel !== 'email') {
        const { agreedBy, confirmed } = consentOf(saysYes(plain) && rules.needed[channel] === 'confirmed' && address ? (await store.consent(workspaceId, channel, address)).rows : [])
        const confirms = agreedBy !== null && !confirmed
        if (confirms) await store.addConsent({ workspaceId, channel, address: reachAddress(channel, message.from)!, personId: agreedBy, kind: 'confirmed', source, at: clock() }, address!)
        if (confirms && answer === undefined) return { outcome: 'confirmed', ...nothing }
        if (saysStart(plain) && (answer === undefined || ask!.kind === 'text')) return { outcome: 'start', ...nothing }
      }
      const receipt = (await take({ externalId, workspaceId, channel, from, at, files, automatic, request, hold,
        words: words && !(stops && !more && hold !== 'stop_unread') ? [{ askId: answer === undefined || automatic ? null : ask!.id, text: answer ?? words, ...!clear ? { hold: 'unclear' as const } : stops ? { hold: 'stopped' as const } : {} }] : [] }))!
      return receipt.outcome === 'held' && matched.length > 1 ? { ...receipt, choices: matched.map((item) => ({ requestId: item.id, title: item.title })) } : receipt
    },

    /**
     * A person files something that was held, onto any ask of the request, even one that has ended: then what is filed is
     * handed over again. `text` is what their words mean, for a choice they did not answer by name. `ref.id` is the item's.
     */
    async file({ workspaceId, id }: ReachRef, by: string, choice: { requestId?: string; askId?: string; text?: string } = {}): Promise<ReachResult<ReachRequest>> {
      const item = await store.item(workspaceId, id), request = item && await find({ workspaceId, id: choice.requestId ?? item.requestId ?? '' })
      if (!item || !request) return missing()
      if (item.state !== 'held') return refuse('closed', item.state === 'filed' ? 'This is already filed.' : 'This was dismissed.')
      if (!request.approval || request.state === 'replaced' || request.state === 'draft') return refuse('closed', request.state === 'replaced' ? 'Another request took its place. File it there.' : 'Nobody was asked for this yet.')
      const text = choice.text ?? item.text, fits = (ask: ReachAsk) => item.file ? ask.kind === 'file' : answerTo(ask, text ?? '') !== undefined
      const ask = choice.askId ? request.asks.find((one) => one.id === choice.askId && (item.file || one.kind !== 'choice' || fits(one))) : askFor(request.asks, fits, item.askId ?? undefined) ?? askFor(openAsks(request), fits)
      if (!ask) return refuse('invalid', 'Say which ask this answers, and for a choice which option.')
      const file = item.file && { ...item.file }
      if (file && options.scan && file.scan !== 'clean' && file.scan !== 'blocked') { const bytes = await read(file); file.scan = bytes ? await options.scan(file, bytes).catch(() => 'unavailable' as const) : 'unavailable' }
      if (file?.scan === 'blocked' || file?.scan === 'unavailable') return refuse('blocked', file.scan === 'blocked' ? 'A safety check blocked this file. Ask for another copy.' : 'The safety check could not run. Try again later.')
      const { reason: _, ...rest } = item, row: ReachReceived = { ...rest, requestId: request.id, askId: ask.id, state: 'filed', by, ...file ? { file } : { text: ask.kind === 'choice' ? answerTo(ask, text!) : text } }
      const saved = await change(request.id, async (now) => {
        if ((await store.item(workspaceId, id))?.state !== 'held' || now.state === 'replaced') return null
        const given = gave(now, [ask.id], [], clock())
        return { ...given, next: { ...given.next, ...!given.next.state && await unpaused(now, id) }, received: [row], steps: [{ type: 'filed', by }, ...given.steps ?? []] }
      })
      return saved ? ok(saved) : refuse('closed', 'This was settled, or the request was replaced, a moment ago.')
    },

    /** A person has looked at something that was held, and it needs nothing more. Reminders go on. */
    async dismiss({ workspaceId, id }: ReachRef, by: string): Promise<ReachResult<null>> {
      const item = await store.item(workspaceId, id)
      if (!item) return refuse('not_found', 'There is no such item.')
      const row: ReachReceived = { ...item, state: 'dismissed', by }
      const saved = item.requestId ? await change(item.requestId, async (now) => (await store.item(workspaceId, id))?.state === 'held' ? { next: await unpaused(now, id), received: [row], steps: [{ type: 'dismissed', by }] } : null) : await store.settle(row)
      return saved ? ok(null) : refuse('closed', 'Someone already settled this.')
    },

    /** Removes a request with its files, words and steps, or one received item. A stop stays, so it still counts. */
    async erase({ workspaceId, id }: ReachRef): Promise<ReachResult<null>> {
      const request = await find({ workspaceId, id }), item = request ? null : await store.item(workspaceId, id)
      if (!request && !item) return missing()
      for (const { file } of request ? await store.receivedFor(request) : [item!]) if (file?.key) await objects.delete(file.key)
      await store.erase(id)
      return ok(null)
    },

    /**
     * One address for every button of the card. `action` is what the browser sent, so it is checked here, and so is that
     * this member may file on the record. The company and the member come from your session.
     */
    async act({ workspaceId, by }: { workspaceId: string; by: string }, action: unknown): Promise<ReachResult<{ url?: string }>> {
      const sent = readAction(action), request = sent && await find({ workspaceId, id: sent.id })
      if (!sent) return refuse('invalid', 'This button is not known here.')
      if (!request) return missing()
      if (!await options.canFile(by, request)) return refuse('blocked', 'You cannot file on this record.')
      const item = 'item' in sent ? await store.item(workspaceId, sent.item) : null, ref = { workspaceId, id: item?.id ?? sent.id }
      if ('item' in sent && item?.requestId !== request.id) return refuse('not_found', 'There is no such item.')
      const done = await (async () => {
        switch (sent.do) {
          case 'approve': return reach.approve(ref, { contentHash: sent.contentHash, by })
          case 'change': return reach.revise(ref, { ...sent.words !== undefined && { words: sent.words }, ...sent.channel && { channel: sent.channel }, ...sent.remind !== undefined && request.remind && { remind: { ...request.remind, words: sent.remind } } }, by)
          case 'link': { const url = await reach.link(ref); return url.succeeded ? ok({ url: url.value }) : url }
          case 'close': return reach.close(ref, by)
          case 'accept': return reach.accept(ref, by)
          case 'take_over': return reach.takeOver(ref, by)
          case 'settle': return reach.settle(ref, { key: sent.key, state: sent.arrived ? 'delivered' : 'failed' }, by)
          case 'file': return reach.file(ref, by, { askId: sent.askId, text: sent.text })
          case 'dismiss': return reach.dismiss(ref, by)
        }
      })()
      return done.succeeded ? ok(done.value && 'url' in done.value && done.value.url ? { url: done.value.url } : {}) : done
    },

    /** The bytes of a file that came back, opened when it was sealed. Null when it is no longer kept. */
    read,
    /** One request with its whole trace and everything that came back. */
    async get(ref: ReachRef): Promise<{ request: ReachRequest; events: ReachEvent[]; received: ReachReceived[] } | null> {
      const request = await find(ref)
      return request && { request, events: await store.trace(request), received: await store.receivedFor(request) }
    },
    /**
     * Where things stand for one record: the newest request that was not cancelled or replaced, and what came back.
     * `change` is a new version of it that has not gone out yet, and `blocked` says why the draft cannot go.
     */
    async current({ workspaceId, record, personId }: { workspaceId: string; record: Record<string, string>; personId?: string }): Promise<ReachCurrent | null> {
      const all = (await store.list({ workspaceId, record })).filter((request) => (!personId || request.person.id === personId) && request.state !== 'cancelled' && request.state !== 'replaced'), newest = all[0]
      if (!newest) return null
      const next = all.find((one) => one.replacesId !== null && !hasEnded(one) && [one.id, one.replacesId].includes(newest.id)), old = all.find((one) => one.id === next?.replacesId && !hasEnded(one))
      const request = old ?? next ?? newest, change = old ? next! : null, draft = change ?? request
      const blocked = draft.state === 'draft' ? await blockOf(draft) : undefined
      return { request, change, received: await store.receivedFor(request), ...blocked && { blocked } }
    },
    list: store.list,
    /** What waits for a person, from any request or none, newest first. Pass the last item as `before` for the next page. */
    held: (workspaceId: string, page?: { limit?: number; before?: ReachBefore }) => store.held(workspaceId, page),
    /** `partial` when there was more to count than one report reads: then it covers the newest steps only. */
    report: async (filter: { workspaceId: string; since?: number }) => reachReport(await store.events(filter, REPORT_LIMIT + 1)),

    /** Call every minute from the app's scheduled handler. It sends, reminds, checks, tells, retries and ends what is due. */
    async tick(limit = 50): Promise<{ handled: number; errors: string[] }> {
      const errors: string[] = [], due = await store.due(clock(), limit), notices = await store.dueNotices(clock(), limit)
      for (const request of due) {
        const { id, state, channel, remindAt, retryAt } = request, at = clock(), message = request.messages.find((one) => one.checkAt !== null && one.checkAt <= at)
        try {
          if (state === 'answered') {
            await change(id, (now) => now.state === 'answered' && now.retryAt !== null && now.retryAt <= at ? { next: { retryAt: at + LEASE }, start: true } : null)
          } else if (request.expiresAt <= at) await expire(id)
          else if (state === 'approved' && retryAt !== null && retryAt <= at) await deliver(id, false)
          else if (message?.state === 'sending') await change(id, (now) => messageFor(now, message)?.state === 'sending' ? hear(now, message.key, { state: 'uncertain', reason: 'The app stopped before it heard back.' }) : null)
          else if (remindAt !== null && remindAt <= at) await (channel === 'link' ? change(id, (now) => now.remindAt !== remindAt ? null : { next: { remindAt: nextReminder(now, at) }, steps: [{ type: 'nudged', by: now.filer ?? undefined }], tell: ['send_again'] }) : deliver(id, true))
          else if (message && channel !== 'link') {
            const outcome = await senders[channel]?.check?.(request, message.providerId!).catch((error): ReachOutcome => { errors.push(`${id}: ${reasonOf(error)}`); return { state: message.state as ReachOutcome['state'] } })
            await change(id, (now) => messageFor(now, message)?.checkAt !== message.checkAt ? null : outcome ? hear(now, message.key, outcome) : { next: { messages: now.messages.map((one) => ({ ...one, checkAt: null })) } })
          }
        } catch (error) { errors.push(`${id}: ${reasonOf(error)}`) }
      }
      for (const { id } of notices) { const wrong = await tell(id); if (wrong) errors.push(wrong) }
      return { handled: due.length + notices.length, errors }
    },

    /** The private page's three doors. Null when the link was never real; `answer` also when it has closed. */
    page: {
      maxBytes,
      isOpen: (request: ReachRequest) => takesAnswers(request, clock()),
      async open(token: string, seen = false): Promise<ReachRequest | null> {
        const request = await byToken(token)
        if (!request || !seen) return request
        return await change(request.id, (now) => {
          if (!takesAnswers(now, clock()) || now.openedAt !== null) return null
          // It reached someone, whatever the provider said. Messages they stopped stay stopped.
          const at = clock(), quiet = ['stopped', 'approved', 'sending'].includes(now.state), after = { ...now, state: 'opened' as const, sentAt: now.sentAt ?? at }
          return { next: { openedAt: at, ...!quiet && { state: after.state, sentAt: after.sentAt, reason: null, remindAt: now.remindAt ?? nextReminder(after, at) } }, steps: [{ type: 'opened' }] }
        }) ?? request
      },
      /** `submissionId` comes with the form, so pressing Send twice saves once. */
      async answer(token: string, { submissionId, answers, declines = [], files, note = '' }: { submissionId: string; answers: Record<string, string>; declines?: string[]; files: ReachUpload[]; note?: string }): Promise<ReachReceipt | null> {
        const request = await byToken(token)
        if (!request) return null
        const open = new Set(openAsks(request).map((ask) => ask.id))
        const words: Arrival['words'] = request.asks.flatMap((ask) => {
          const text = answers[ask.id]?.trim(), answer = text && answerTo(ask, text)
          return !text ? [] : [{ askId: ask.id, text: answer || text, ...!open.has(ask.id) ? { hold: 'second_answer' as const } : answer ? {} : { hold: 'not_an_answer' as const } }]
        })
        if (note.trim()) words.push({ askId: null, text: note.trim() })
        // The same form sent again with other words is another answer, not a repeat.
        const same = await sha256Hex(JSON.stringify([answers, declines, note, await Promise.all(files.map((file) => sha256Hex(file.bytes)))]))
        return take({ externalId: `page:${request.id}:${submissionId}:${same}`, workspaceId: request.workspaceId, channel: request.channel, from: PAGE, at: clock(), request, files, words, declines: declines.filter((id) => open.has(id)) })
      },
      async stop(token: string): Promise<ReachRequest | null> {
        const request = await byToken(token)
        if (request && request.channel !== 'link') await stop({ workspaceId: request.workspaceId, channel: request.channel, address: addressOf(request), source: PAGE })
        return request
      },
    },
  }
  return reach

  async function read(file: ReachFile): Promise<Uint8Array<ArrayBuffer> | null> {
    const body = file.key ? await objects.get(file.key) : null, bytes = body && new Uint8Array(await new Response(body.stream()).arrayBuffer())
    return bytes && file.sealed ? vault.open(bytes) : bytes
  }
  /** Reminders go on once nothing else of this request waits for a person. */
  async function unpaused(request: ReachRequest, settled: string): Promise<Partial<ReachRequest>> {
    return (await store.receivedFor(request, 'held')).some((row) => row.id !== settled) ? {} : resumed(request, clock())
  }
}
