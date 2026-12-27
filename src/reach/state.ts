// How a request moves. Every change of state is worked out here, from the saved request alone; the service saves it.
import { DAY, hasEnded } from './rules'
import type { ReachEvent, ReachOutcome, ReachReason, ReachReceived, ReachRequest, ReachSent, ReachWhy } from './types'

const MINUTE = 60_000
/** Longer than any provider call or `onAnswer` should take. */
export const LEASE = 10 * MINUTE
/** How long after a message to ask the provider about it, again and again. */
const CHECKS = [MINUTE, 10 * MINUTE, 60 * MINUTE, 360 * MINUTE, DAY, 2 * DAY]

export type Step = Pick<ReachEvent, 'type'> & Partial<ReachEvent>
export interface Change { next: Partial<ReachRequest>; steps?: Step[]; received?: ReachReceived[]; tell?: ReachWhy[]; /** Run `onAnswer` once this is saved. */ start?: boolean }

const reached = (request: ReachRequest) => ['sent', 'delivered', 'opened'].includes(request.state)
/** The next reminder day still ahead. Days that passed while messages were held are skipped, never sent in a row. */
export const nextReminder = (request: ReachRequest, now: number) => request.sentAt === null || request.paused || !reached(request) ? null
  : request.remind?.days.map((day) => request.sentAt! + day * DAY).find((at) => at > now) ?? null

export const ended = (state: 'cancelled' | 'expired' | 'replaced' | 'stopped', reason: string | null = null) => ({ state, reason, retryAt: null, remindAt: null })

/** The earliest thing `tick` has to do for it. */
export function dueAt(request: ReachRequest): number | null {
  const times = request.state === 'answered' ? [request.retryAt] : hasEnded(request) ? [] : [request.retryAt, request.remindAt, request.expiresAt, ...request.messages.map((message) => message.checkAt)]
  const due = times.filter((time) => time !== null)
  return due.length ? Math.min(...due) : null
}

/** Hand it to `onAnswer`, all of it or what there is. */
const handOver = (request: Pick<ReachRequest, 'asks' | 'answered'>, now: number, lease: number | null = null) => {
  const complete = request.asks.every((ask) => ask.required === false || request.answered.includes(ask.id))
  return { state: 'answered' as const, complete, reason: null, attempts: 0, paused: false, retryAt: Math.max(now + LEASE, (lease ?? 0) + 1), remindAt: null }
}
/** What came in. The last required ask ends the request and closes its link. More on an ended request is handed over again. */
export function gave(request: ReachRequest, answers: string[], declines: string[], now: number): Change {
  const answered = [...new Set([...request.answered, ...answers])], declined = [...new Set([...request.declined, ...declines])].filter((id) => !answered.includes(id))
  const all = { ...request, answered, declined }, settled = answered.length + declined.length > 0 && request.asks.every((ask) => ask.required === false || answered.includes(ask.id) || declined.includes(ask.id))
  if (!settled && !hasEnded(request)) return { next: { answered, declined } }
  // Later than the lease of a hand-over still running, so that one cannot call this one done.
  const next = handOver(all, now, request.retryAt)
  return { next: { answered, declined, ...next }, steps: [{ type: 'answered' }], tell: next.complete || hasEnded(request) ? [] : ['incomplete'], start: true }
}
/** The one way a request ends without its last answer. What came in before is handed over, marked incomplete. */
export function finishAs(request: ReachRequest, state: 'cancelled' | 'expired' | 'answered', gaveSome: boolean, now: number, step: Partial<ReachEvent> = {}, reason: string | null = null): Change {
  const steps = state === 'answered' ? [] : [{ type: state, ...step }]
  if (state === 'answered' || gaveSome) return { next: { ...handOver(request, now), reason }, steps: [...steps, { type: 'answered', ...step }], tell: ['incomplete'], start: true }
  return { next: ended(state, reason), steps, tell: state === 'expired' && request.approval ? ['expired'] : [] }
}

export const claimMessage = (request: ReachRequest, key: string, reminder: boolean, at: number): Pick<ReachRequest, 'messages' | 'sentAt'> =>
  ({ messages: [...request.messages, { key, at, reminder, state: 'sending', checks: 0, checkAt: at + LEASE }], sentAt: request.sentAt ?? at })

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

/** Save what became of one message. The request then says what is true of all of them, so one never undoes another. */
export function heard(request: ReachRequest, message: ReachSent, { state, providerId, reason, code, costMicros }: ReachOutcome, now: number, canCheck: boolean, by?: string): Change {
  const news = isNews(message.state, state), told = news ? state : message.state as ReachOutcome['state'], id = providerId ?? message.providerId
  const wait = canCheck && id && (told === 'sent' || told === 'uncertain') ? CHECKS[message.checks] : undefined
  const messages = request.messages.map((other) => other !== message ? other : { ...message, state: told, ...id && { providerId: id }, checks: message.checks + 1, checkAt: wait ? now + wait : null })
  const lost = news && (state === 'failed' || state === 'uncertain'), next: Partial<ReachRequest> = { messages }
  if (request.openedAt === null) next.sentAt = messages.find((other) => other.state !== 'failed')?.at ?? null
  const type = news || by ? state : undefined, fixed: ReachReason | undefined = lost ? code && /^[a-z_]{1,40}$/.test(code) ? code : state === 'uncertain' ? 'no_reply' : 'other' : undefined
  const steps: Step[] = type || costMicros !== undefined ? [{ type: type ?? told, by, reason: fixed, costMicros, ...message.reminder && { reminder: true } }] : []
  if (hasEnded(request) || request.state === 'stopped') return { next, steps }
  const best = (['delivered', 'sent', 'sending', 'uncertain', 'failed'] as const).find((one) => messages.some((other) => other.state === one))!
  const after = { ...request, ...next, state: request.state === 'opened' ? 'opened' as const : best }
  return {
    next: { ...next, state: after.state, ...news && { reason: lost ? reason ?? (state === 'uncertain' ? 'Nobody knows whether it arrived.' : null) : null },
      // A lost message is a question for a person, so no reminder follows by itself. An answer to that question starts them again.
      remindAt: lost ? null : news && (message.state === 'sending' || message.state === 'uncertain') ? request.remindAt ?? nextReminder(after, now) : request.remindAt },
    steps, tell: lost ? [state] : [],
  }
}

/** Something that waited for a person is settled, so reminders may go on. */
export const resumed = (request: ReachRequest, now: number): Partial<ReachRequest> => request.paused && !hasEnded(request) ? { paused: false, remindAt: nextReminder({ ...request, paused: false }, now) } : {}
