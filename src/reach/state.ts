// How a request moves. Every change of state is worked out here, from the saved request alone; the service saves it.
import { DAY, hasEnded } from './rules'
import type { ReachEvent, ReachOutcome, ReachReason, ReachReceived, ReachRequest, ReachSent, ReachVersion, ReachWhy } from './types'

const MINUTE = 60_000
/** Longer than any provider call or `onAnswer` should take. */
export const LEASE = 10 * MINUTE
/** How long after a message to ask the provider about it, again and again. */
const CHECKS = [MINUTE, 10 * MINUTE, 60 * MINUTE, 360 * MINUTE, DAY, 2 * DAY]

export type Step = Pick<ReachEvent, 'type'> & Partial<ReachEvent>
export interface Change { next: Partial<ReachRequest>; steps?: Step[]; received?: ReachReceived[]; tell?: ReachWhy[]; /** Run `onAnswer` once this is saved. */ start?: boolean }

const VERSION = ['from', 'title', 'person', 'channel', 'asks', 'taskId', 'words', 'template', 'remind', 'notBefore', 'expiresAt', 'contentHash', 'approval', 'filer', 'state', 'reason', 'retryAt', 'declined', 'complete'] as const satisfies (keyof ReachVersion)[]
export const versionOf = (from: ReachVersion) => Object.fromEntries(VERSION.map((key) => [key, from[key]])) as unknown as ReachVersion
/** The request as its change would have it: what a person reads, approves and sends. The request itself when there is no change. */
export const changed = (request: ReachRequest): ReachRequest => request.change ? { ...request, ...versionOf(request.change) } : request
/** What goes out next: an approved change, or the request. */
export const goesNext = (request: ReachRequest) => request.change?.state === 'approved' ? changed(request) : request
/** The change becomes what the request says. */
const forward = (request: ReachRequest): ReachRequest => ({ ...changed(request), change: null, earlier: [...request.earlier, versionOf(request)], attempts: 0 })
/** The newest message is lost, so what was out before counts again. */
const back = (request: ReachRequest, reason: string | null): ReachRequest => ({
  ...request, ...versionOf(request.earlier.at(-1)!), earlier: request.earlier.slice(0, -1), change: request.change ?? { ...versionOf(request), state: 'failed', reason, retryAt: null } })

/** The messages that said what the request says now. */
const current = ({ messages, contentHash }: ReachRequest) => messages.filter((message) => message.contentHash === contentHash)
/** The next reminder day still ahead, from the newest message. Days that passed while something waited are skipped, never sent in a row. */
export function nextReminder(request: ReachRequest, now: number): number | null {
  const from = current(request).find((message) => message.state !== 'failed')?.at ?? request.sentAt
  return from === null || !['sent', 'delivered', 'opened'].includes(request.state) ? null : request.remind?.days.map((day) => from + day * DAY).find((at) => at > now) ?? null
}

/** The earliest thing `tick` has to do for it. Nothing of what is out goes on its own while a change to it is about to go. */
export function dueAt(request: ReachRequest): number | null {
  const next = goesNext(request), waits = next === request ? [request.retryAt, request.remindAt] : [next.retryAt]
  const times = request.state === 'answered' ? [request.retryAt] : hasEnded(request) ? waits : [...waits, request.expiresAt, ...request.messages.map((message) => message.checkAt)]
  const due = times.filter((time) => time !== null)
  return due.length ? Math.min(...due) : null
}

/** Hand it to `onAnswer`, all of it or what there is. */
const handOver = (request: Pick<ReachRequest, 'asks' | 'answered'>, now: number, lease: number | null = null) => {
  const complete = request.asks.every((ask) => ask.required === false || request.answered.includes(ask.id))
  return { state: 'answered' as const, complete, reason: null, attempts: 0, retryAt: Math.max(now + LEASE, (lease ?? 0) + 1), remindAt: null }
}
/** What came in. The last required ask ends the request and closes its link. More on an ended request is handed over again. */
export function gave(request: ReachRequest, answers: string[], declines: string[], now: number): Change {
  const answered = [...new Set([...request.answered, ...answers])], declined = [...new Set([...request.declined, ...declines])].filter((id) => !answered.includes(id))
  const settles = (asks: ReachRequest['asks']) => asks.every((ask) => ask.required === false || answered.includes(ask.id) || declined.includes(ask.id))
  if (!hasEnded(request) && (!answered.length && !declined.length || !settles(request.asks))) return { next: { answered, declined } }
  // Later than the lease of a hand-over still running, so that one cannot call this one done.
  const next = handOver({ ...request, answered }, now, request.retryAt)
  // A change that asks for nothing more has no reason left to go.
  return { next: { answered, declined, ...next, change: request.change && settles(request.change.asks) ? null : request.change }, steps: [{ type: 'answered' }], tell: next.complete || hasEnded(request) ? [] : ['incomplete'], start: true }
}
/** The one way a request ends without its last answer. What came in before is handed over, marked incomplete. */
export function finishAs(request: ReachRequest, state: 'cancelled' | 'expired' | 'answered', gaveSome: boolean, now: number, step: Partial<ReachEvent> = {}, reason: string | null = null): Change {
  const steps = state === 'answered' ? [] : [{ type: state, ...step }], change = state === 'expired' ? request.change : null
  if (state === 'answered' || gaveSome) return { next: { ...handOver(request, now), reason, change }, steps: [...steps, { type: 'answered', ...step }], tell: ['incomplete'], start: true }
  return { next: { state, reason, change, retryAt: null, remindAt: null }, steps, tell: state === 'expired' && request.approval ? ['expired'] : [] }
}

/** Save a message before it is sent. What it says is what the request says from here on. */
export function claim(request: ReachRequest, message: Pick<ReachSent, 'key' | 'at' | 'reminder' | 'link' | 'address'>): ReachRequest {
  const base = message.reminder ? request : request.change?.state === 'approved' ? forward(request) : request, { channel, contentHash } = base, state = channel === 'link' ? 'sent' as const : 'sending' as const
  const next = { ...base, links: [...base.links, message.link], sentAt: base.sentAt ?? message.at, messages: [...base.messages, { ...message, channel, contentHash, state, checks: 0, checkAt: channel === 'link' ? null : message.at + LEASE }],
    ...!message.reminder && { state, reason: null, retryAt: null } }
  return { ...next, remindAt: nextReminder(next, message.at) }
}

/** The message a report is about: by its key, by its id, or the only one that has no id or no answer yet. Undefined when that is a guess. */
export function messageFor({ messages }: ReachRequest, { key, providerId }: { key?: string; providerId?: string }): ReachSent | undefined {
  const named = messages.find((message) => key ? message.key === key : providerId !== undefined && message.providerId === providerId)
  if (named || key) return named
  const open = providerId ? messages.filter((message) => !message.providerId) : messages.length === 1 ? messages : messages.filter((message) => message.state === 'uncertain' || message.state === 'sending')
  return open.length === 1 ? open[0] : undefined
}

/** Whether news changes what is known of one message. A bounce can follow a delivery, and an arrival settles any doubt. */
const isNews = (before: ReachSent['state'], after: ReachOutcome['state']) =>
  before === 'sending' || before !== after && (before === 'uncertain' || after === 'delivered' || after === 'failed' && before !== 'failed')

/**
 * Save what became of one message. A version whose every message is lost gives its place back to the one before, and
 * takes it again when one of them turns out to have arrived.
 */
export function heard(request: ReachRequest, message: ReachSent, { state, providerId, reason, code, costMicros, text }: ReachOutcome, now: number, canCheck: boolean, by?: string): Change {
  const news = isNews(message.state, state), told = news ? state : message.state as ReachOutcome['state'], id = providerId ?? message.providerId
  const wait = canCheck && id && (told === 'sent' || told === 'uncertain') ? CHECKS[message.checks] : undefined
  const messages = request.messages.map((other) => other !== message ? other : { ...message, state: told, ...id && { providerId: id }, ...text && { text }, checks: message.checks + 1, checkAt: wait ? now + wait : null })
  const lost = news && (state === 'failed' || state === 'uncertain'), next: ReachRequest = { ...request, messages }
  if (request.openedAt === null) next.sentAt = messages.find((other) => other.state !== 'failed')?.at ?? null
  const type = news || by ? state : undefined, fixed: ReachReason | undefined = lost ? code && /^[a-z_]{1,40}$/.test(code) ? code : state === 'uncertain' ? 'no_reply' : 'other' : undefined
  const steps: Step[] = type || costMicros !== undefined ? [{ type: type ?? told, by, reason: fixed, costMicros, ...message.reminder && { reminder: true } }] : [], tell: ReachWhy[] = lost ? [state] : []
  if (hasEnded(request) || request.state === 'stopped') return { next, steps }
  const mine = message.contentHash === request.contentHash, gone = news && mine && next.earlier.length > 0 && current(next).every((other) => other.state === 'failed')
  if (gone || news && state === 'delivered' && next.change?.state === 'failed' && next.change.contentHash === message.contentHash) {
    const after = gone ? back(next, reason ?? null) : forward(next)
    if (hasEnded(after)) return { next: after, steps, tell }
    after.state = standsAs(after)
    after.remindAt = nextReminder(after, now)
    // What they gave meanwhile may be all that is asked for now.
    const more = gave(after, [], [], now)
    return { ...more, next: { ...after, ...more.next }, steps: [...steps, ...more.steps ?? []], tell: [...tell, ...more.tell ?? []] }
  }
  // An older message changes nothing now.
  if (!mine) return { next, steps }
  const after = { ...next, state: standsAs(next), ...news && { reason: lost ? reason ?? (state === 'uncertain' ? 'Nobody knows whether it arrived.' : null) : null } }
  // A lost message is a question for a person, so no reminder follows by itself. An answer to that question starts them again.
  return { next: { ...after, remindAt: lost ? null : news && (message.state === 'sending' || message.state === 'uncertain') ? request.remindAt ?? nextReminder(after, now) : request.remindAt }, steps, tell }
}
/** What is true of all its messages, so one never undoes another. */
const standsAs = (request: ReachRequest): ReachRequest['state'] => ['opened', 'approved', 'stopped'].includes(request.state) ? request.state
  : (['delivered', 'sent', 'sending', 'uncertain', 'failed'] as const).find((one) => current(request).some((message) => message.state === one)) ?? request.state
