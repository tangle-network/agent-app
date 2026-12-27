import { sha256Hex } from '../crypto'
import { objectKey, type ObjectStore } from '../object-store'
import type { ReachStore } from './d1'
import { reachReport } from './report'
import {
  addressOf, answerTo, askFor, asksToStop, CONSENT_NEEDED, consentOf, contentHashOf, DAY, fileType, hasEnded, isSpanish, linkFits, matchReply,
  newLink, newReachId, newWords, nextReminder, openAsks, prepare, reachAddress, saysStart, saysYes, standing, takesAnswers, tokenId, type ReachConsentNeed,
} from './rules'
import type {
  InboundReach, NewReach, ReachAsk, ReachBlock, ReachChannel, ReachEvent, ReachFile, ReachNotice, ReachOutcome, ReachReceipt, ReachReceived, ReachRequest, ReachResult, ReachSender, ReachUpload,
} from './types'

export interface ReachOptions {
  store: ReachStore
  /** One per channel this app can use. Copied links need none. */
  senders?: Partial<Record<Exclude<ReachChannel, 'link'>, ReachSender>>
  /** Where files are kept, private. */
  objects: ObjectStore
  /** The private page's address, such as `https://app.example/r/${token}`. */
  linkUrl(token: string): string
  /**
   * File what came back, as `filer`, and start the next step. Called once everything required is in, and again
   * only if it threw or the process died before it returned, so use `request.id` as the key of what it starts.
   */
  onAnswer(request: ReachRequest, received: ReachReceived[], filer: string): Promise<void>
  /** Whether this member may still file on the request's record. Asked just before `onAnswer`. When not, the answer is kept, nothing is filed and `notify` is called. */
  canFile(userId: string, request: ReachRequest): Promise<boolean>
  /** Tell someone on the app's own team. */
  notify(notice: ReachNotice): Promise<void>
  /** Each event as it is saved, for the app's logs or metrics. */
  onEvent?(event: ReachEvent): void
  /** A malware check. Only `clean` files answer; the rest wait for a person. */
  scan?(file: ReachFile): Promise<'clean' | 'blocked' | 'unavailable'>
  /** In the person's own time zone. Defaults to 21:00 to 08:00; null turns it off. */
  quiet?: { start: string; end: string } | null
  /** What each channel needs first. Texts default to `confirmed`, calls to `agreed`, email and links to `none`. */
  consent?: Partial<Record<ReachChannel, ReachConsentNeed>>
  /** A Worker's `ctx.waitUntil`, so the person's page does not wait for `onAnswer`. */
  waitUntil?(work: Promise<unknown>): void
  now?(): number
}

/** Names one request, or one received item, inside one company. An id from another company finds nothing. */
export interface ReachRef { workspaceId: string; id: string }
export type ReachService = ReturnType<typeof createReach>
export type ReachDraft = ReachResult<{ request: ReachRequest; blocked?: ReachBlock }>

type Step = Pick<ReachEvent, 'type'> & Partial<ReachEvent>
type Change = { next: Partial<ReachRequest>; steps?: Step[]; received?: ReachReceived[] }
interface Arrival {
  externalId: string; workspaceId: string; channel: ReachChannel; from: string; at: number; request: ReachRequest | null
  words: { askId: string | null; text: string }[]; files: ReachUpload[]
  /** Why a person must look before any of it counts. */
  hold?: string
}

const MINUTE = 60_000
/** Longer than any provider call or `onAnswer` should take. */
const LEASE = 10 * MINUTE
/** How long after a message to ask the provider about it, again and again. */
const CHECKS = [MINUTE, 10 * MINUTE, 60 * MINUTE, 360 * MINUTE, DAY, 2 * DAY]
const MAX_LINKS = 20
const refuse = (code: 'invalid' | 'not_found' | 'changed' | 'blocked' | 'closed', error: string) => ({ succeeded: false as const, code, error })
const ok = <T>(value: T) => ({ succeeded: true as const, value })
const missing = () => refuse('not_found', 'There is no such request.')
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300)
const ended = (state: ReachRequest['state'], reason: string | null = null) => ({ state, reason, retryAt: null, remindAt: null })
const REFUSED = {
  empty: ['The file is empty.', 'El archivo está vacío.'],
  type: ['This kind of file cannot be used here.', 'Aquí no se puede usar este tipo de archivo.'],
  mismatch: ['What is inside does not match its name. Save a fresh copy.', 'El contenido no coincide con el nombre. Guarda otra copia.'],
  blocked: ['A safety check blocked it. Send another copy.', 'Una revisión de seguridad lo bloqueó. Envía otra copia.'],
}

export function createReach(options: ReachOptions) {
  const { store, senders = {}, objects } = options
  const clock = options.now ?? Date.now
  const rules = { quiet: options.quiet === undefined ? { start: '21:00', end: '08:00' } : options.quiet, needed: { ...CONSENT_NEEDED, ...options.consent } }

  async function save(before: ReachRequest | null, next: ReachRequest, steps: Step[], received?: ReachReceived[]) {
    const at = clock()
    const due = (next.state === 'answered' ? [next.retryAt] : hasEnded(next) ? [] : [next.retryAt, next.remindAt, next.expiresAt]).filter((time) => time !== null)
    const request = { ...next, revision: (before?.revision ?? 0) + 1, updatedAt: at, nextAt: due.length ? Math.min(...due) : null }
    const events = steps.map((step) => ({ requestId: request.id, workspaceId: request.workspaceId, channel: request.channel, at, ...step }))
    if (!await store.commit(request, before?.revision ?? null, events, received)) return null
    // A broken log must not undo a saved step.
    for (const event of events) try { options.onEvent?.(event) } catch (error) { console.error('reach: onEvent threw', reasonOf(error)) }
    return request
  }
  /** One write wins per revision; a lost race reads again. Null when `step` declines. */
  async function change(id: string, step: (request: ReachRequest) => Change | null | Promise<Change | null>): Promise<ReachRequest | null> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const request = await store.load(id), wanted = request && await step(request)
      if (!wanted) return null
      const saved = await save(request, { ...request, ...wanted.next }, wanted.steps ?? [], wanted.received)
      if (saved) return saved
    }
    throw new Error('This request is changing too quickly. Try again.')
  }
  const find = async ({ workspaceId, id }: ReachRef) => { const request = await store.load(id); return request?.workspaceId === workspaceId ? request : null }
  const byToken = async (token: string) => { const id = tokenId(token), request = id ? await store.load(id) : null; return request && await linkFits(request, token) ? request : null }
  const isSaved = async (workspaceId: string, id: string) => (await store.received({ workspaceId, id })).length > 0

  const stands = async (request: ReachRequest, channel = request.channel) =>
    standing(request, channel, channel === 'link' ? [] : await store.consent(request.workspaceId, channel, addressOf(request, channel)), clock(), rules)
  async function blockOf(request: ReachRequest): Promise<ReachBlock | undefined> {
    const now = await stands(request)
    if (now.ok !== false) return undefined
    const instead: ReachChannel[] = []
    for (const channel of Object.keys(senders) as ReachChannel[]) if (channel !== request.channel && addressOf(request, channel) && (await stands(request, channel)).ok !== false) instead.push(channel)
    return { reason: now.reason, instead: [...instead, 'link'] }
  }
  async function write(input: NewReach, by: string, before: ReachRequest | null, replacesId: string | null = null): Promise<ReachDraft> {
    const ready = prepare(input, clock())
    if (typeof ready === 'string') return refuse('invalid', ready)
    if (ready.channel !== 'link' && !senders[ready.channel]) return refuse('invalid', `This app cannot reach people by ${ready.channel}.`)
    const saved = await save(before, {
      ...ready, id: before?.id ?? newReachId(), revision: 0, state: 'draft', contentHash: await contentHashOf(ready), approval: null, filer: null, reason: null, links: [], providerIds: [],
      sentAt: null, answered: [], replacesId, attempts: 0, retryAt: null, remindAt: null, nextAt: null, createdAt: before?.createdAt ?? clock(), updatedAt: 0,
    }, [{ type: before ? 'edited' : 'drafted', by }])
    if (!saved) return refuse('changed', 'This request changed while you were working. Open it again.')
    const blocked = await blockOf(saved)
    return ok({ request: saved, ...blocked && { blocked } })
  }

  /** What an outcome does to the request. News of one message never undoes what another proved. */
  function outcomeChange(request: ReachRequest, outcome: ReachOutcome, reminder: boolean, by?: string): Change {
    const { state, reason, providerId, costMicros } = outcome, lost = state === 'failed' || state === 'uncertain'
    const isNew = Boolean(providerId) && !request.providerIds.includes(providerId!), next: Partial<ReachRequest> = isNew ? { providerIds: [...request.providerIds, providerId!] } : {}
    const steps = state === request.state && !isNew && !by ? [] : [{ type: state, by, reason, costMicros }]
    if (hasEnded(request) || request.state === 'stopped') return { next, steps }
    const moves = ['sending', 'sent', 'uncertain'].includes(request.state) || request.state === 'delivered' && state === 'failed'
    if (moves && (!reminder || state === 'delivered')) Object.assign(next, { state, reason: reason ?? null, ...state === 'failed' && { sentAt: null }, remindAt: lost ? null : request.remindAt ?? nextReminder(request, clock()) })
    // A reminder that may be lost is a question for a person, so no other follows by itself.
    else if (lost) Object.assign(next, { reason: reason ?? 'A reminder may not have arrived.', remindAt: null })
    const checks = request.state === 'sending' ? 0 : request.attempts, known = providerId ?? request.providerIds.length > 0
    const again = request.channel !== 'link' && senders[request.channel]?.check && known && (state === 'sent' || state === 'uncertain') ? CHECKS[checks] : undefined
    return { next: { ...next, attempts: checks + 1, retryAt: again ? clock() + again : null }, steps }
  }

  /** Send the first message or a reminder. The claim is saved first, so nothing is ever sent twice. */
  async function deliver(id: string, reminder: boolean): Promise<void> {
    const link = await newLink(id)
    let key = `${id}:first`
    const claimed = await change(id, async (request) => {
      const at = clock(), wanted = reminder ? request.remindAt : request.state === 'approved' ? request.retryAt : null
      if (wanted === null || wanted > at || !takesAnswers(request, at)) return null
      if (request.approval?.contentHash !== await contentHashOf(request)) return { next: { ...ended('draft', 'It changed after it was approved.'), approval: null }, steps: [{ type: 'edited', reason: 'approval void' }] }
      const now = await stands(request)
      if (now.ok === false) return { next: { reason: now.reason, retryAt: null, remindAt: null, ...!reminder && { state: 'failed' } }, steps: [{ type: 'failed', reason: now.reason }] }
      if (now.ok === 'later') return { next: { reason: now.reason, ...reminder ? { remindAt: now.at } : { retryAt: now.at } }, steps: [{ type: 'waiting', reason: now.reason }] }
      const links = [...request.links, link.hash].slice(-MAX_LINKS)
      if (!reminder) return { next: { links, state: 'sending', sentAt: at, reason: null, retryAt: at + LEASE }, steps: [{ type: 'sending' }] }
      key = `${id}:${wanted}`
      return { next: { links, remindAt: nextReminder(request, at) }, steps: [{ type: 'reminded' }] }
    })
    // A refusal or a wait is saved without this link.
    if (!claimed?.links.includes(link.hash) || claimed.channel === 'link') return
    const url = options.linkUrl(link.token), text = (reminder ? claimed.remind!.words : claimed.words).replaceAll('{link}', url)
    const outcome = await senders[claimed.channel]!.send({ key, request: claimed, text, url, stopUrl: `${url}${url.includes('?') ? '&' : '?'}stop=1`, reminder })
      .catch((error): ReachOutcome => ({ state: 'uncertain', reason: reasonOf(error) }))
    await change(id, (request) => outcomeChange(request, outcome, reminder))
  }

  /** A copied link has no address. The one who approved it is told, with a fresh link to send. */
  async function nudge(id: string): Promise<void> {
    const link = await newLink(id), at = clock()
    const claimed = await change(id, (now) => now.remindAt === null || now.remindAt > at ? null : { next: { links: [...now.links, link.hash].slice(-MAX_LINKS), remindAt: at + LEASE } })
    if (!claimed) return
    const url = options.linkUrl(link.token)
    await options.notify({ request: claimed, why: 'send_again', text: claimed.remind!.words.replaceAll('{link}', url), url })
    await change(id, (now) => ({ next: hasEnded(now) ? {} : { remindAt: nextReminder(now, at) }, steps: [{ type: 'nudged', by: claimed.filer ?? undefined }] }))
  }

  /** The caller holds the lease, so one runs at a time. */
  async function finish(request: ReachRequest): Promise<void> {
    const settle = (next: Partial<ReachRequest>, step: Step) => change(request.id, (now) => now.state === 'answered' ? { next, steps: [step] } : null)
    try {
      if (await options.canFile(request.filer!, request)) {
        await options.onAnswer(request, await store.received({ workspaceId: request.workspaceId, requestId: request.id, state: 'filed' }), request.filer!)
        await settle({ state: 'done', retryAt: null, reason: null }, { type: 'done', by: request.filer! })
        return
      }
      const reason = 'The person who approved this can no longer file it.'
      await options.notify({ request, why: 'no_access', text: `${request.person.name} answered “${request.title}”. ${reason} Someone else has to take it over.` })
      await settle({ retryAt: null, reason }, { type: 'waiting', reason })
    } catch (error) {
      const reason = reasonOf(error)
      await settle({ attempts: request.attempts + 1, retryAt: clock() + Math.min(5 * MINUTE * 2 ** request.attempts, DAY), reason }, { type: 'retry', reason })
    }
  }
  async function finishIfAnswered(request: ReachRequest) {
    if (request.state !== 'answered') return
    if (options.waitUntil) options.waitUntil(finish(request))
    else await finish(request)
  }
  /** The last required ask ends the request and closes its link. */
  function answered(request: ReachRequest, askIds: (string | null)[]): Partial<ReachRequest> {
    const all = [...new Set([...request.answered, ...askIds.filter((id) => id !== null)])]
    const complete = all.length > 0 && request.asks.every((ask) => ask.required === false || all.includes(ask.id))
    return { answered: all, ...complete && { ...ended('answered'), attempts: 0, retryAt: clock() + LEASE } }
  }

  /** Every arrival ends here: check, store, save once, then start the next step. Null when the request ended first. */
  async function take({ request, workspaceId, channel, from, at, hold, ...arrival }: Arrival): Promise<ReachReceipt | null> {
    const es = Number(isSpanish(request?.person.language)), refused: ReachReceipt['refused'] = [], rows: ReachReceived[] = [], stored: string[] = []
    const idOf = async (part: number) => (await sha256Hex(JSON.stringify([workspaceId, channel, arrival.externalId, part]))).slice(0, 40)
    const first = await idOf(0), asks = (request ? openAsks(request) : []).filter((ask) => ask.kind === 'file')
    if (await isSaved(workspaceId, first)) return { outcome: 'duplicate', received: [], refused }
    let pause = false
    // A page that was refused leaves its ask open, so the person can send that one again.
    const lacking = new Set<string>()
    const add = (item: Pick<ReachReceived, 'askId' | 'text' | 'file'>, reason: string | undefined, id: string) => {
      rows.push({ id, requestId: request?.id ?? null, workspaceId, channel, from, at, ...item, state: reason ? 'held' : 'filed', ...reason && { reason } })
    }
    const discard = () => Promise.all(stored.map((key) => objects.delete(key)))
    try {
      for (const { name, bytes, askId } of arrival.files) {
        const ask = askFor(asks, (item: ReachAsk) => 'type' in fileType(name, bytes, item.accept), askId), wanted = asks.filter((item) => !askId || item.id === askId)
        const checked = fileType(name, bytes, ask?.accept ?? (wanted.length === 1 ? wanted[0]!.accept : undefined))
        if ('refused' in checked) { refused.push({ name, reason: REFUSED[checked.refused][es]! }); if (askId) lacking.add(askId); continue }
        const id = await idOf(rows.length), key = objectKey({ operatorId: workspaceId, customerId: request?.id, uploadId: id, filename: name })
        const file: ReachFile = { key, name: name.slice(0, 255), type: checked.type, size: bytes.length, sha256: await sha256Hex(bytes), scan: 'none' }
        stored.push(key)
        await objects.put(key, bytes, { contentType: file.type, contentLength: file.size })
        if (options.scan) file.scan = await options.scan(file).catch(() => 'unavailable' as const)
        if (file.scan === 'blocked') { refused.push({ name, reason: REFUSED.blocked[es]! }); if (askId) lacking.add(askId) }
        const unsure = file.scan === 'unavailable' ? 'The safety check could not run.' : ask ? undefined : 'Say which ask this file answers.'
        pause ||= Boolean(unsure) && file.scan !== 'blocked'
        add({ askId: ask?.id ?? null, file }, file.scan === 'blocked' ? 'A safety check blocked this file.' : hold ?? unsure, id)
      }
      for (const { askId, text } of arrival.words) {
        // Words beside an answer go with it. Alone, they are a question or a "no" that someone must read.
        const unsure = askId || rows.some((row) => row.state === 'filed') ? undefined : 'It does not answer what was asked.'
        pause ||= Boolean(unsure)
        add({ askId, text: text.slice(0, 10_000) }, hold ?? unsure, await idOf(rows.length))
      }
      // The page tells its visitor. Nobody would tell someone who wrote from their own mail app, so a person must.
      if (!rows.length && refused.length && !lacking.size) {
        pause = true
        add({ askId: null, text: refused.map((file) => `${file.name}: ${file.reason}`).join('\n') }, 'The files they sent could not be kept.', first)
      }
      const filed = rows.filter((row) => row.state === 'filed'), held = rows.find((row) => row.state === 'held')
      if (!rows.length) return { outcome: 'held', ...request && { request }, received: [], refused }
      if (!request) return { outcome: await store.keep(rows) ? 'held' : 'duplicate', received: rows, refused }
      const saved = await change(request.id, async (now) => {
        if (await isSaved(workspaceId, first) || !takesAnswers(now, clock())) return null
        const next = filed.length ? answered(now, filed.map((row) => row.askId).filter((askId) => !askId || !lacking.has(askId))) : {}
        // Do not remind someone who already wrote back. A stranger's message must not silence the reminder.
        return { next: { ...next, ...pause && !hold && { remindAt: null } }, received: rows, steps: [
          ...filed.length ? [{ type: 'received' as const }] : [], ...held ? [{ type: 'held' as const, reason: held.reason }] : [], ...next.state ? [{ type: 'answered' as const }] : []] }
      })
      if (saved) await finishIfAnswered(saved)
      else if (await isSaved(workspaceId, first)) return { outcome: 'duplicate', received: [], refused }
      else await discard()
      return saved && { outcome: filed.length ? 'filed' : 'held', request: saved, received: rows, refused }
    } catch (error) {
      // The sender will try again. Nothing half-saved stays behind, unless a twin of this delivery saved it.
      if (!await isSaved(workspaceId, first)) await discard()
      throw error
    }
  }

  /** End messages to an address on a channel for one company. Private links keep taking answers. */
  async function stop({ workspaceId, channel, source, ...input }: { workspaceId: string; channel: ReachChannel; address: string; source: string }): Promise<void> {
    const address = reachAddress(channel, input.address)
    if (!address) return
    const open = (await store.open(workspaceId, channel, address)).filter((request) => takesAnswers(request, clock()))
    if (!consentOf(await store.consent(workspaceId, channel, address)).stopped) await store.addConsent({ workspaceId, channel, address, personId: open[0]?.person.id ?? '', kind: 'stopped', source, at: clock() })
    for (const { id } of open) await change(id, (now) => hasEnded(now) || now.state === 'stopped' ? null : { next: ended('stopped', 'They asked for no more messages.'), steps: [{ type: 'stopped', reason: source }] })
  }

  return {
    /** Save a request nobody has sent. `blocked` says why it cannot go and what would work. */
    draft: (input: NewReach, by: string): Promise<ReachDraft> => write(input, by, null),

    /**
     * Change it, move it to another channel or ask someone else. Before it goes out it changes in place and loses its
     * approval. Afterwards this is a new draft, and approving that closes the old request and its links.
     */
    async revise(ref: ReachRef, changes: Partial<NewReach>, by: string): Promise<ReachDraft> {
      const request = await find(ref)
      if (!request) return missing()
      if (request.state === 'answered' || request.state === 'done') return refuse('closed', 'They have already answered.')
      const unsent = request.state === 'draft' || request.state === 'approved'
      // The old words greet the old person about the old thing, so they go when any of those change.
      const keep = !changes.person && !changes.title && !changes.from && !changes.channel, { words, remind, expiresAt, notBefore, ...old } = request
      return write({ ...old, ...unsent && { expiresAt, notBefore }, words: keep ? words : undefined, remind: remind && { days: remind.days, words: keep ? remind.words : undefined }, ...changes, workspaceId: old.workspaceId },
        by, unsent ? request : null, unsent ? request.replacesId : request.id)
    },

    /**
     * `contentHash` is the one shown to the person who approves, and `by` is the member whose authority files the
     * answer. Sends now, or when quiet hours end. A `link` request returns the `url` to copy.
     */
    async approve(ref: ReachRef, { contentHash, by, policy }: { contentHash: string; by: string; policy?: string }): Promise<ReachResult<{ request: ReachRequest; url?: string }>> {
      const request = await find(ref), at = clock()
      if (!request) return missing()
      if (contentHash !== await contentHashOf(request)) return refuse('changed', 'This request changed after you opened it. Read it again before approving.')
      // A second press of the same button.
      if (request.approval) return ok({ request })
      if (request.state !== 'draft' || request.expiresAt <= at) return refuse('closed', 'This request has ended.')
      const blocked = await blockOf(request)
      if (blocked) return { ...refuse('blocked', blocked.reason), instead: blocked.instead }
      if (request.replacesId) {
        await change(request.replacesId, (old) => hasEnded(old) ? null : { next: ended('replaced'), steps: [{ type: 'replaced', by }] })
        const old = await store.load(request.replacesId)
        if (old?.state === 'answered' || old?.state === 'done') return refuse('closed', 'They answered the earlier request. Nothing was sent.')
      }
      const link = request.channel === 'link' ? await newLink(request.id) : null, sent = { ...request, sentAt: at }
      const approved = await save(request, { ...request, approval: { contentHash, by, ...policy && { policy }, at }, filer: by, reason: null,
        ...link ? { state: 'sent', sentAt: at, links: [link.hash], remindAt: nextReminder(sent, at) } : { state: 'approved', retryAt: at } }, [{ type: 'approved', by, ...policy && { reason: `policy: ${policy}` } }, ...link ? [{ type: 'sent' as const, by }] : []])
      if (!approved) return refuse('changed', 'This request changed while you were approving it. Open it again.')
      if (link) return ok({ request: approved, url: options.linkUrl(link.token) })
      await deliver(request.id, false)
      return ok({ request: (await store.load(request.id))! })
    },

    /** Another private link to an approved request, to copy by hand. Earlier ones keep working. */
    async link(ref: ReachRef): Promise<ReachResult<string>> {
      const link = await newLink(ref.id)
      const saved = await find(ref) && await change(ref.id, (request) => takesAnswers(request, clock()) ? { next: { links: [...request.links, link.hash].slice(-MAX_LINKS) } } : null)
      return saved ? ok(options.linkUrl(link.token)) : refuse('closed', 'Only an approved, open request has a private link.')
    },

    async close(ref: ReachRef, by: string, reason?: string): Promise<ReachResult<ReachRequest>> {
      const closed = await find(ref) && await change(ref.id, (now) => hasEnded(now) ? null : { next: ended('cancelled', reason), steps: [{ type: 'cancelled', by, reason }] })
      return closed ? ok(closed) : refuse('closed', 'There is no open request to close.')
    },

    /** A provider's delivery report, or a person settling an `uncertain` send. */
    async settle(ref: ReachRef, outcome: ReachOutcome, by?: string): Promise<ReachResult<ReachRequest>> {
      const saved = await find(ref) && await change(ref.id, (now) => now.sentAt === null ? null : outcomeChange(now, outcome, now.providerIds.indexOf(outcome.providerId ?? '') > 0, by))
      return saved ? ok(saved) : refuse('closed', 'Nothing has been sent for this request.')
    },

    /** Someone with access takes over an answer whose approver lost theirs. It is filed as them, now. */
    async takeOver(ref: ReachRef, by: string): Promise<ReachResult<ReachRequest>> {
      const request = await find(ref)
      if (!request) return missing()
      if (!await options.canFile(by, request)) return refuse('blocked', 'You cannot file on this record.')
      const saved = await change(ref.id, (now) => now.approval && now.state !== 'done' && !(now.state === 'answered' && now.retryAt) ? { next: { filer: by, ...now.state === 'answered' && { retryAt: clock() + LEASE, reason: null } }, steps: [{ type: 'edited', by, reason: 'took over filing' }] } : null)
      if (!saved) return refuse('closed', 'There is nothing to take over.')
      await finishIfAnswered(saved)
      return ok((await store.load(ref.id))!)
    },

    /** Record the person's yes, with the words they agreed to. `confirmed` when the phone itself already answered. */
    async allow({ confirmed, ...consent }: { workspaceId: string; personId: string; channel: ReachChannel; address: string; wording: string; source: string; confirmed?: boolean }): Promise<ReachResult<null>> {
      const address = reachAddress(consent.channel, consent.address)
      if (!address || !consent.wording.trim()) return refuse('invalid', address ? 'Keep the words the person agreed to.' : `“${consent.address}” is not a full ${consent.channel} address.`)
      for (const kind of confirmed ? ['agreed', 'confirmed'] as const : ['agreed'] as const) await store.addConsent({ ...consent, address, kind, at: clock() })
      return ok(null)
    },
    stop,

    /** A message from a mailbox or phone line. It is filed only when it is certain what it answers and who sent it. */
    async receive(message: InboundReach): Promise<ReachReceipt> {
      const { workspaceId, channel, requestId, files = [], externalId, at } = message
      const from = reachAddress(channel, message.from) ?? message.from.trim().toLowerCase().slice(0, 320), source = `${channel} ${externalId}`
      const text = channel === 'email' ? newWords(message.text ?? '') : (message.text ?? '').trim(), stops = asksToStop(text), nothing = { received: [], refused: [] }
      if (stops) await stop({ workspaceId, channel, address: from, source })
      if (!files.length) {
        if (stops) return { outcome: 'stopped', ...nothing }
        if (saysStart(text)) return { outcome: 'start', ...nothing }
        const { agreedBy, confirmed } = consentOf(channel !== 'email' && saysYes(text) ? await store.consent(workspaceId, channel, from) : [])
        if (agreedBy !== null && !confirmed) {
          await store.addConsent({ workspaceId, channel, address: from, personId: agreedBy, kind: 'confirmed', source, at: clock() })
          return { outcome: 'confirmed', ...nothing }
        }
      }
      const named = requestId ? await find({ workspaceId, id: requestId }) : null
      const open = requestId ? named ? [named] : [] : await store.open(workspaceId, channel, from)
      const matched = matchReply(open.filter((request) => takesAnswers(request, clock())), message), request = matched.length === 1 ? matched[0]! : null
      const hold = !request ? matched.length ? 'It could answer more than one request.' : 'No open request matches it.'
        : channel === 'email' && message.verified !== true ? 'The sender’s address could not be verified.' : addressOf(request, channel) !== from ? 'It came from another address.' : undefined
      const ask = request ? askFor(openAsks(request), (item) => item.kind !== 'file') : undefined, answer = ask && text ? answerTo(ask, text) : undefined
      const arrival = { externalId, workspaceId, channel, from, at, files, words: text && !stops ? [{ askId: answer === undefined ? null : ask!.id, text: answer ?? text }] : [] }
      // When it ended while this was being saved, a person decides.
      const receipt = await take({ ...arrival, request, hold }) ?? (await take({ ...arrival, request: null, hold: 'The request had already ended.' }))!
      return receipt.outcome === 'held' && matched.length > 1 ? { ...receipt, choices: matched.map((item) => ({ requestId: item.id, title: item.title })) } : receipt
    },

    /** A person files something that was held. `ref.id` is the received item's. */
    async file({ workspaceId, id }: ReachRef, by: string, choice: { requestId?: string; askId?: string } = {}): Promise<ReachResult<ReachRequest>> {
      const item = (await store.received({ workspaceId, id }))[0], request = item && await find({ workspaceId, id: choice.requestId ?? item.requestId ?? '' })
      if (!item || !request) return missing()
      if (item.state === 'filed' || !takesAnswers(request, clock())) return refuse('closed', item.state === 'filed' ? 'This is already filed.' : 'That request has ended.')
      const ask = askFor(openAsks(request), (candidate) => item.file ? candidate.kind === 'file' : answerTo(candidate, item.text!) !== undefined, choice.askId ?? item.askId ?? undefined)
      if (!ask) return refuse('invalid', 'Say which open ask this answers.')
      const file = item.file && { ...item.file }
      if (file && options.scan && file.scan !== 'clean') file.scan = await options.scan(file).catch(() => 'unavailable' as const)
      if (file?.scan === 'blocked' || file?.scan === 'unavailable') return refuse('blocked', file.scan === 'blocked' ? 'A safety check blocked this file. Ask for another copy.' : 'The safety check could not run. Try again later.')
      const { reason: _, ...rest } = item, row: ReachReceived = { ...rest, requestId: request.id, askId: ask.id, state: 'filed', ...file ? { file } : { text: answerTo(ask, item.text!) } }
      const saved = await change(request.id, async (now) => {
        if (!takesAnswers(now, clock()) || (await store.received({ workspaceId, id, state: 'filed' })).length) return null
        const next = answered(now, [ask.id])
        return { next, received: [row], steps: [{ type: 'filed', by }, ...next.state ? [{ type: 'answered' as const }] : []] }
      })
      if (!saved) return refuse('closed', 'This was filed, or the request ended, a moment ago.')
      await finishIfAnswered(saved)
      return ok(saved)
    },

    /** One request with its whole trace and everything that came back. */
    async get(ref: ReachRef): Promise<{ request: ReachRequest; events: ReachEvent[]; received: ReachReceived[] } | null> {
      const request = await find(ref), own = { workspaceId: ref.workspaceId, requestId: ref.id }
      return request && { request, events: await store.events(own), received: await store.received(own) }
    },
    list: store.list,
    /** What waits for a person, from any request or none. */
    held: (workspaceId: string) => store.received({ workspaceId, state: 'held' }),
    report: async (filter: { workspaceId: string; since?: number }) => reachReport(await store.events(filter)),

    /** Call every minute from the app's scheduled handler. It sends, reminds, checks, retries and ends what is due. */
    async tick(limit = 50): Promise<{ handled: number; errors: string[] }> {
      const errors: string[] = [], due = await store.due(clock(), limit)
      for (const request of due) {
        const { id, state, channel, providerIds, remindAt } = request, at = clock()
        try {
          if (state === 'answered') {
            const claimed = await change(id, (now) => now.state === 'answered' && now.retryAt !== null && now.retryAt <= at ? { next: { retryAt: at + LEASE } } : null)
            if (claimed) await finish(claimed)
          } else if (request.expiresAt <= at) await change(id, (now) => hasEnded(now) ? null : { next: ended('expired'), steps: [{ type: 'expired' }] })
          else if (state === 'approved') await deliver(id, false)
          else if (state === 'sending') await change(id, (now) => now.state === 'sending' ? outcomeChange(now, { state: 'uncertain', reason: 'The app stopped before it heard back.' }, false) : null)
          else if (remindAt !== null && remindAt <= at) await (channel === 'link' ? nudge(id) : deliver(id, true))
          else if (channel !== 'link') {
            const outcome = await senders[channel]?.check?.(request, providerIds.at(-1)!).catch((error): ReachOutcome => { errors.push(`${id}: ${reasonOf(error)}`); return { state: state === 'uncertain' ? state : 'sent' } })
            await change(id, (now) => now.revision !== request.revision ? null : outcome ? outcomeChange(now, outcome, providerIds.length > 1) : { next: { retryAt: null } })
          }
        } catch (error) { errors.push(`${id}: ${reasonOf(error)}`) }
      }
      return { handled: due.length, errors }
    },

    /** The private page's three doors. Null when the link was never real; `answer` also when it has closed. */
    page: {
      async open(token: string, seen = false): Promise<ReachRequest | null> {
        const request = await byToken(token)
        if (!request || !seen) return request
        return await change(request.id, async (now) => {
          if (!takesAnswers(now, clock()) || now.state === 'opened' || (await store.events({ workspaceId: now.workspaceId, requestId: now.id })).some((event) => event.type === 'opened')) return null
          // It reached someone, whatever the provider said. Messages they stopped stay stopped.
          return { next: now.state === 'stopped' || now.state === 'approved' || now.state === 'sending' ? {} : { state: 'opened', reason: null, retryAt: null, sentAt: now.sentAt ?? clock() }, steps: [{ type: 'opened' }] }
        }) ?? request
      },
      /** `submissionId` comes with the form, so pressing Send twice saves once. */
      async answer(token: string, { submissionId, answers, files, note }: { submissionId: string; answers: Record<string, string>; files: ReachUpload[]; note?: string }): Promise<ReachReceipt | null> {
        const request = await byToken(token)
        if (!request) return null
        const words: Arrival['words'] = openAsks(request).flatMap((ask) => { const text = answers[ask.id]?.trim(), answer = text && answerTo(ask, text); return answer ? [{ askId: ask.id, text: answer }] : [] })
        if (note?.trim()) words.push({ askId: null, text: note.trim() })
        return take({ externalId: `page:${request.id}:${submissionId}`, workspaceId: request.workspaceId, channel: request.channel, from: 'private page', at: clock(), request, files, words })
      },
      async stop(token: string): Promise<ReachRequest | null> {
        const request = await byToken(token)
        if (request && request.channel !== 'link') await stop({ workspaceId: request.workspaceId, channel: request.channel, address: addressOf(request), source: 'private page' })
        return request
      },
    },
  }
}
