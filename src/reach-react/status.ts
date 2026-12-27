import type { StatusTone } from '@tangle-network/ui/primitives'

import type { ReachCurrent } from '../reach/service'
import { hasEnded } from '../reach/rules'
import type { ReachAsk, ReachReceived, ReachState } from '../reach/types'
import { answerTo } from '../reach/words'

const STATUS: Record<ReachState, [label: string, tone: StatusTone]> = {
  draft: ['Waiting for your approval', 'neutral'], approved: ['Approved', 'running'], sending: ['Sending', 'running'], sent: ['Sent', 'running'], delivered: ['Delivered', 'running'], opened: ['Opened', 'running'],
  failed: ['Did not arrive', 'danger'], uncertain: ['May not have arrived', 'warning'], stopped: ['No more messages', 'warning'],
  answered: ['Filing the answer', 'running'], done: ['Answered', 'success'], expired: ['No answer', 'warning'], cancelled: ['Stopped', 'neutral'],
}

/** Where a request stands, in a few words. `waits` when nothing more happens until a person acts. */
export function reachStatus({ request, received, blocked }: ReachCurrent): { label: string; tone: StatusTone; waits: boolean } {
  const [label, tone] = STATUS[request.state], waits = (text = label, color = tone) => ({ label: text, tone: color, waits: true })
  if (request.state === 'draft') return blocked ? waits('Cannot go yet') : waits()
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
/** Every ask, and every option of a choice, that something held could answer, the likeliest first. */
export function targetsFor(asks: ReachAsk[], item: ReachReceived): ReachTarget[] {
  const all = asks.flatMap((ask): ReachTarget[] => item.file ? ask.kind === 'file' ? [{ askId: ask.id, label: ask.label }] : []
    : ask.kind === 'text' ? [{ askId: ask.id, label: ask.label }] : ask.kind === 'choice' ? ask.options!.map((option) => ({ askId: ask.id, text: option, label: `${ask.label} ${option}` })) : [])
  const likely = ({ askId, text }: ReachTarget) => Number(askId === item.askId) * 2 + Number(text !== undefined && answerTo(asks.find((ask) => ask.id === askId)!, item.text ?? '') === text)
  return all.sort((a, b) => likely(b) - likely(a))
}
