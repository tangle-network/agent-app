import type { StatusTone } from '@tangle-network/ui/primitives'

import type { ReachCurrent } from '../reach/service'
import { hasEnded, openAsks } from '../reach/rules'
import type { ReachReceived, ReachRequest, ReachState } from '../reach/types'
import { answerTo } from '../reach/words'

const STATUS: Record<ReachState, [label: string, tone: StatusTone]> = {
  draft: ['Waiting for your approval', 'neutral'], approved: ['Approved', 'running'], sending: ['Sending', 'running'], sent: ['Sent', 'running'], delivered: ['Delivered', 'running'], opened: ['Opened', 'running'],
  failed: ['Did not arrive', 'danger'], uncertain: ['May not have arrived', 'warning'], stopped: ['No more messages', 'warning'],
  answered: ['Filing the answer', 'running'], done: ['Answered', 'success'], expired: ['No answer', 'warning'], cancelled: ['Stopped', 'neutral'],
}

/** Where a request stands, in a few words. `waits` when nothing more happens until a person acts. */
export function reachStatus({ request, received, unread, blocked }: ReachCurrent): { label: string; tone: StatusTone; waits: boolean } {
  const [label, tone] = STATUS[request.state], waits = (text = label, color = tone) => ({ label: text, tone: color, waits: true })
  if (request.state === 'draft') return blocked ? waits('Cannot go yet') : unread?.length ? waits('Read what they wrote') : waits()
  if (request.state === 'answered' && request.retryAt === null) return waits('Answer not filed yet')
  if (received.some((item) => item.state === 'held')) return waits('Look at what came back')
  if (request.change && request.change.state !== 'approved') return request.change.state === 'failed' ? waits('The change did not go', 'danger') : waits(blocked ? 'The change cannot go yet' : 'Change to approve')
  if (request.state === 'failed' || request.state === 'uncertain') return waits()
  if (request.state === 'sent' && request.channel === 'link') return { label: 'Link ready to send', tone, waits: false }
  if (request.state === 'done' && !request.complete) return { label: 'Partly answered', tone: 'warning', waits: false }
  return { label, tone, waits: false }
}

/** What a member can do with a request that is not a draft. */
export const isOpen = ({ request }: ReachCurrent) => request.state !== 'draft' && !hasEnded(request)

export interface ReachTarget { askId: string; text?: string; label: string }
/**
 * What something held could answer, the likeliest first: what the app's reader said, what a second answer was about, then
 * every open ask it fits. With one ask, filing it is one press, and so is each option of a choice the words do not name.
 */
export function answersFor(request: ReachRequest, item: ReachReceived): ReachTarget[] {
  const about = item.suggests?.askId ?? item.askId, open = openAsks(request), all = request.asks.filter((ask) => (ask.kind === 'file') === Boolean(item.file)), likely = all.filter((ask) => ask.id === about || open.includes(ask))
  const asks = (likely.length ? likely : all).sort((a, b) => Number(b.id === about) - Number(a.id === about))
  return asks.flatMap((ask): ReachTarget[] => {
    const text = item.suggests?.askId === ask.id ? item.suggests.text : undefined, named = ask.kind === 'choice' ? answerTo(ask, text ?? item.text ?? '') : text
    return (ask.kind === 'choice' ? named ? [named] : ask.options! : [named]).map((option) => ({ askId: ask.id, ...option && { text: option }, label: ask.kind !== 'choice' ? ask.label : asks.length > 1 ? `${ask.label} ${option}` : option! }))
  })
}
/** Few enough to press: the one thing it can be, or the options of one choice. Otherwise they go in a menu. */
export const asButtons = (targets: ReachTarget[]) => targets.length <= 4 && targets.every((one) => one.askId === targets[0]!.askId)
