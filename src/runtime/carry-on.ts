import type { LoopEvent, LoopMessage } from './loop'
import type { TurnTrace } from '../turn-trace/recorder'

type StreamTurn = (messages: LoopMessage[]) => AsyncIterable<LoopEvent>

/** How a call says it ran out of length: chat completions, then the Responses API. */
const CUT = new Set(['length', 'max_output_tokens'])
/** How many times one reply is carried on, so a model that never finishes is not paid for without end. */
const MOST = 2
/** The words a cut reply stopped at. The model starts by copying them, and only that copy shows where its next words go. */
const lastWords = (before: string) => before.trimEnd().slice(-60).replace(/^\S*\s+(?=\S)/, '')
const ask = (before: string) =>
  `Your reply was cut off there. Its last characters are:\n${lastWords(before)}\nStart your reply with exactly those characters, then carry on from there. Do not mention this.`

/**
 * `call`, and when its reply ends at the length limit partway through its words, `more` in turn, joined to it as one
 * reply. `more` is the same call with thinking off, since hidden thinking counts against the same limit. A reply that
 * reached a tool call is left alone, and so is one with no words, which the turn's own repeat handles. The added calls
 * end at the hop's budget (`endsAt`). One that fails, or that does not copy the words it was shown, adds nothing:
 * joined by guesswork, "$228.62" became "$22862". `ended` hears whether the reply is still cut.
 */
export function carryOnWhenCut(
  call: StreamTurn,
  more: ((stop: AbortSignal) => StreamTurn) | undefined,
  hop: { endsAt: number; signal: AbortSignal | undefined; trace: TurnTrace | undefined; ended?: (cut: boolean) => void },
): StreamTurn {
  return async function* (messages) {
    const reply = { text: '', cut: false, tool: false }
    try {
      yield* noted(call(messages), reply)
      for (let left = more ? MOST : 0; left > 0 && reply.cut && !reply.tool && reply.text.trim(); left--) {
        const now = Date.now()
        if (hop.signal?.aborted || now >= hop.endsAt) return
        const before = reply.text
        reply.cut = false
        hop.trace?.record('turn.carry_on', 'other', now, now)
        try {
          yield* noted(joined(before, more!(AbortSignal.timeout(Math.min(hop.endsAt - now, 2 ** 31 - 1)))(
            [...messages, { role: 'assistant', content: before }, { role: 'user', content: ask(before) }]), reply), reply)
        } catch (error) {
          reply.cut = true
          if (hop.signal?.aborted) throw error
          return
        }
        if (reply.text === before) return
      }
    } finally { hop.ended?.(reply.cut && !reply.tool && reply.text.trim() !== '') }
  }
}

/** `events`, with what they wrote, whether they reached a tool call and whether they ended cut noted on `reply`. */
async function* noted(events: AsyncIterable<LoopEvent>, reply: { text: string; cut: boolean; tool: boolean }): AsyncIterable<LoopEvent> {
  for await (const event of events) {
    if (event.type === 'text') reply.text += event.text
    else if (event.type === 'usage') reply.cut = CUT.has(event.finishReason ?? '')
    else if (event.type === 'tool_call_start' || event.type === 'tool_call') reply.tool = true
    yield event
  }
}

/**
 * What `events` add after `before`, once they have copied its last words. Their words are held back until then. When
 * they start any other way, none of them are shown and `reply` stays cut.
 */
async function* joined(before: string, events: AsyncIterable<LoopEvent>, reply: { cut: boolean }): AsyncIterable<LoopEvent> {
  let held = ''
  let sure: boolean | undefined
  for await (const event of events) {
    if (event.type !== 'text') {
      yield event
      continue
    }
    if (sure) yield event
    if (sure !== undefined) continue
    held += event.text
    if (before.includes(held)) continue
    const text = rest(before, held)
    sure = text !== undefined
    if (text) yield { type: 'text', text }
  }
  // It may copy the words and end there: the first reply was whole after all.
  if (!(sure ?? rest(before, held) !== undefined)) reply.cut = true
}

/** What `next` writes after its copy of the last words of `before`. Undefined when it does not start with that copy. */
function rest(before: string, next: string): string | undefined {
  const written = before.trimEnd()
  const least = lastWords(before).length
  for (let length = Math.min(written.length, next.length); length >= least; length--) {
    // The space after the copied words may differ from the one already shown.
    if (written.endsWith(next.slice(0, length))) return written === before ? next.slice(length) : next.slice(length).trimStart()
  }
  return undefined
}
