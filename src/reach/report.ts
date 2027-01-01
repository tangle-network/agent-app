import type { ReachChannel, ReachEvent } from './types'

/** Most steps one report reads. */
export const REPORT_LIMIT = 50_000

export interface ReachReport {
  /** There were more steps than one report reads, so this covers the newest of them. Ask for a shorter time. */
  partial: boolean
  drafted: number
  /** Requests a sender took, or delivered at once. */
  sent: number
  answered: number
  done: number
  /** From the first message leaving, over the requests that got that far. Reminders do not count. */
  times: Record<'deliver' | 'open' | 'answer' | 'finish', { count: number; medianMs: number; p90Ms: number } | null>
  failures: { channel: ReachChannel; reason: string; count: number }[]
  /** `unknown` counts messages whose sender reported no cost. Never read them as free. */
  cost: { micros: number; messages: number; unknown: number }
  /** Reminders the person got, and times one of the team was told to send a copied link again. */
  reminders: { toPerson: number; toTeam: number }
}

/** Every number comes from the saved events, newest first, so a figure can always be traced to its steps. */
export function reachReport(newest: ReachEvent[], limit = REPORT_LIMIT): ReachReport {
  const events = newest.slice(0, limit).reverse()
  const requests = new Map<string, ReachEvent[]>()
  for (const event of events) requests.set(event.requestId, requests.get(event.requestId) ?? []).get(event.requestId)!.push(event)
  const all = [...requests.values()], has = (steps: ReachEvent[], type: ReachEvent['type']) => steps.some((step) => step.type === type), reached = (type: ReachEvent['type']) => all.filter((steps) => has(steps, type))
  /** The message a delivery is of, leaving. Empty when it left before this report begins. */
  const leaving = (steps: ReachEvent[], { at, message }: ReachEvent) => steps.filter((step) => (step.type === 'sending' || step.type === 'sent') && step.message === message && step.at <= at)
  // A sender that delivers at once never says `sent`.
  const sent = all.filter((steps) => has(steps, 'sent') || steps.some((step) => step.type === 'delivered' && leaving(steps, step).length > 0))
  const time = (type: ReachEvent['type']) => {
    const took = all.flatMap((every) => {
      const steps = every.filter((step) => !step.reminder), delivery = type === 'delivered', to = steps.find((step) => step.type === type && (!delivery || leaving(steps, step).length > 0))
      // A delivery is timed from its own message. Everything else is counted from the first.
      const from = to && (delivery ? leaving(steps, to).at(-1) : steps.find((step) => (step.type === 'sending' || step.type === 'sent') && step.at <= to.at))
      return from && to ? [to.at - from.at] : []
    }).sort((a, b) => a - b)
    const at = (share: number) => took[Math.ceil(took.length * share) - 1]!
    return took.length ? { count: took.length, medianMs: at(0.5), p90Ms: at(0.9) } : null
  }
  const failures = new Map<string, ReachReport['failures'][number]>()
  for (const { type, channel, reason = 'other' } of events) {
    if (type !== 'failed') continue
    const row = failures.get(`${channel} ${reason}`) ?? { channel, reason, count: 0 }
    failures.set(`${channel} ${reason}`, { ...row, count: row.count + 1 })
  }
  const count = (type: ReachEvent['type']) => events.filter((event) => event.type === type).length, messages = count('sending') + count('reminded')
  const priced = events.filter((event) => event.costMicros !== undefined)
  return {
    partial: newest.length > limit,
    drafted: reached('drafted').length, sent: sent.length, answered: reached('answered').length, done: reached('done').length,
    times: { deliver: time('delivered'), open: time('opened'), answer: time('answered'), finish: time('done') },
    failures: [...failures.values()].sort((a, b) => b.count - a.count),
    cost: { micros: priced.reduce((sum, event) => sum + event.costMicros!, 0), messages, unknown: Math.max(0, messages - priced.length) },
    reminders: { toPerson: count('reminded'), toTeam: count('nudged') },
  }
}
