import type { LoopEvent, LoopMessage } from './loop'
import type { TurnTrace } from '../turn-trace/recorder'

type StreamTurn = (messages: LoopMessage[]) => AsyncIterable<LoopEvent>

/** How a call says it ran out of length: chat completions, then the Responses API. */
const CUT = new Set(['length', 'max_output_tokens'])
/** How many times one reply is carried on, so a model that never finishes is not paid for without end. */
const MOST = 2
/** The model starts by copying the words it stopped at, so the join can be found. Told only to carry on, DeepSeek V4.1
 *  Flash left out what came between: "$480" and the next line's "24." were joined as "$48024.". */
const ask = (before: string) =>
  `Your reply was cut off there. Its last characters are:\n${before.trimEnd().slice(-60).replace(/^\S*\s+(?=\S)/, '')}\nStart your reply with exactly those characters, then carry on from there. Do not mention this.`

/**
 * `call`, and when its reply ends at the length limit partway through its words, `more` in turn, joined to it as one
 * reply. `more` is the same call with thinking off, since hidden thinking counts against the same limit. A reply that
 * reached a tool call is left alone, and so is one with no words, which the turn's own repeat handles. The added calls
 * end at the hop's budget (`endsAt`). One that fails leaves what was written, which is what the person had without it.
 */
export function carryOnWhenCut(
  call: StreamTurn,
  more: (stop: AbortSignal) => StreamTurn,
  hop: { endsAt: number; signal: AbortSignal | undefined; trace: TurnTrace | undefined },
): StreamTurn {
  return async function* (messages) {
    const reply = { text: '', cut: false, tool: false }
    yield* noted(call(messages), reply)
    let before = ''
    for (let left = MOST; left > 0 && reply.cut && !reply.tool && reply.text.trim() && reply.text !== before; left--) {
      const now = Date.now()
      if (hop.signal?.aborted || now >= hop.endsAt) return
      before = reply.text
      reply.cut = false
      hop.trace?.record('turn.carry_on', 'other', now, now)
      try {
        yield* noted(withoutRepeat(before, more(AbortSignal.timeout(Math.min(hop.endsAt - now, 2 ** 31 - 1)))(
          [...messages, { role: 'assistant', content: before }, { role: 'user', content: ask(before) }])), reply)
      } catch (error) {
        if (hop.signal?.aborted) throw error
        return
      }
    }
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
 * `events` without the words they repeat from the end of `before`. A model told to carry on often writes its last few
 * characters again first, which turns "$415." into "$415.415.00". Its first words are held only while they could still
 * be such a repeat.
 */
async function* withoutRepeat(before: string, events: AsyncIterable<LoopEvent>): AsyncIterable<LoopEvent> {
  let held = ''
  let joined = false
  for await (const event of events) {
    if (joined || event.type === 'reasoning') { yield event; continue }
    if (event.type === 'text') {
      held += event.text
      if (before.includes(held)) continue
    }
    joined = true
    const text = joinedTo(before, held)
    if (text) yield { type: 'text', text }
    if (event.type !== 'text') yield event
  }
  const rest = joined ? '' : joinedTo(before, held)
  if (rest) yield { type: 'text', text: rest }
}

/** What `next` adds after `before`. Words or numbers that nothing shows to be one are kept apart. */
function joinedTo(before: string, next: string): string {
  // The model may copy the words it stopped at and leave a different gap after them.
  const loose = repeated(before, next) ? 0 : repeated(before.trimEnd(), next)
  if (loose && before !== before.trimEnd()) return next.slice(loose).trimStart()
  const text = next.slice(repeated(before, next))
  return text === next && /[\p{L}\p{N}]$/u.test(before) && /^[\p{L}\p{N}]/u.test(next) ? ` ${text}` : text
}

/**
 * How many characters `next` repeats from the end of `before`. Fewer than three, or punctuation alone (a table's
 * "| --- |"), is more likely new text. So is ",000" after "$1,000": dropping it would turn a million into a thousand.
 */
function repeated(before: string, next: string): number {
  if (/^[.,]\d/.test(next)) return 0
  for (let length = Math.min(before.length, next.length); length > 2; length--) {
    const start = next.slice(0, length)
    if (before.endsWith(start) && /[\p{L}\p{N}]/u.test(start)) return length
  }
  return 0
}
