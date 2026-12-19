/**
 * One projection from a message's stored parts to what the transcript draws:
 * the ordered text and tool segments, the tool calls, and the reasoning. A
 * product's history loader and one responder's share of a row answered by
 * several agents read the same parts the same way, so an agent's tool timeline renders
 * under that agent whether the row was written by one responder or several.
 * Pure: no React, no DOM.
 */
import type { ChatMessageSegment, ChatToolCallInfo } from './chat-message-types'
import { noticeOffersTryAgain } from '../web/turn-failure-retry'

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null

/** A stored `tool` part as the card the transcript draws. */
export function toolCallFromPart(part: unknown): ChatToolCallInfo | null {
  const p = record(part)
  if (!p || p.type !== 'tool' || typeof p.id !== 'string' || typeof p.tool !== 'string') return null
  const state = record(p.state) ?? {}
  const status = state.status
  const time = record(state.time) ?? {}
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  return {
    id: typeof p.callID === 'string' ? p.callID : p.id,
    name: p.tool,
    status: status === 'completed' ? 'done' : status === 'error' || status === 'failed' ? 'error' : 'running',
    ...(record(state.input) ? { args: record(state.input)! } : {}),
    ...(state.output !== undefined ? { result: state.output } : state.error !== undefined ? { result: { ok: false, message: String(state.error) } } : {}),
    ...(finite(time.start) ? { startedAt: time.start } : {}),
    ...(finite(time.end) ? { endedAt: time.end } : {}),
  }
}

/** Every tool call on a message, in stored order. */
export function toolCallsFromParts(parts: ReadonlyArray<unknown> | null | undefined): ChatToolCallInfo[] {
  return (parts ?? []).map(toolCallFromPart).filter((call): call is ChatToolCallInfo => call !== null)
}

/** Options for {@link segmentsFromParts}. */
export interface SegmentsFromPartsOptions {
  /** Project reasoning parts as `reasoning` segments in stored order, so the thinking before each tool call and
   *  before the answer reads where it happened. Off by default: reasoning then has its own row above the body. */
  reasoning?: boolean
}

/** The ordered text, tool and notice runs of a message, as the transcript
 *  interleaves them. An error notice says whether its failed answer offers Try again (`noticeOffersTryAgain`). Adjacent text parts fold into one run; speaker, mention
 *  and file parts are not segments (they have their own rows), and reasoning is
 *  one only with `{ reasoning: true }`. Returns an empty list for a message with
 *  no tool or notice, so a caller can keep the plain body for the common case. */
export function segmentsFromParts(parts: ReadonlyArray<unknown> | null | undefined, options: SegmentsFromPartsOptions = {}): ChatMessageSegment[] {
  const segments: ChatMessageSegment[] = []
  let interleaved = false
  for (const raw of parts ?? []) {
    const part = record(raw)
    if (!part) continue
    if (options.reasoning && part.type === 'reasoning' && typeof part.text === 'string') {
      if (!part.text.trim()) continue
      const time = record(part.time) ?? {}
      const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
      const last = segments[segments.length - 1]
      if (last && last.kind === 'reasoning') {
        segments[segments.length - 1] = { ...last, content: `${last.content.trimEnd()}\n\n${part.text.trim()}`,
          ...(finite(time.end) ? { endedAt: time.end } : {}) }
      } else {
        segments.push({ kind: 'reasoning', content: part.text.trim(),
          ...(finite(time.start) ? { startedAt: time.start } : {}), ...(finite(time.end) ? { endedAt: time.end } : {}) })
      }
      continue
    }
    if (part.type === 'text' && typeof part.text === 'string') {
      const last = segments[segments.length - 1]
      if (last && last.kind === 'text') segments[segments.length - 1] = { kind: 'text', content: last.content + part.text }
      else segments.push({ kind: 'text', content: part.text })
      continue
    }
    const call = toolCallFromPart(part)
    if (call) { segments.push({ kind: 'tool', call }); interleaved = true; continue }
    if (part.type === 'notice' && typeof part.text === 'string' && (part.noticeKind === 'error' || part.noticeKind === 'warning')) {
      segments.push(part.noticeKind === 'error'
        ? { kind: 'notice', tone: 'error', content: part.text, retryable: noticeOffersTryAgain(part) }
        : { kind: 'notice', tone: 'warning', content: part.text })
      interleaved = true
    }
  }
  return interleaved ? segments : []
}

/** A live reasoning delta on a turn's ordered segments: it extends a trailing reasoning run, or opens a new run, timed
 *  from `at` (epoch ms), after a tool call, text or notice. Pure: returns a new list. */
export function appendReasoningSegment(segments: readonly ChatMessageSegment[], delta: string, at: number = Date.now()): ChatMessageSegment[] {
  if (!delta) return [...segments]
  const last = segments[segments.length - 1]
  if (last && last.kind === 'reasoning' && last.endedAt === undefined) {
    return [...segments.slice(0, -1), { ...last, content: last.content + delta }]
  }
  if (!delta.trim()) return [...segments]
  return [...segments, { kind: 'reasoning', content: delta.trimStart(), startedAt: at }]
}

/** End a trailing live reasoning run at `at` (epoch ms): the model called a tool, began its answer, or the turn
 *  ended. A list without an open run is returned as it was. */
export function settleReasoningSegment(segments: readonly ChatMessageSegment[], at: number = Date.now()): ChatMessageSegment[] {
  const last = segments[segments.length - 1]
  if (!last || last.kind !== 'reasoning' || last.endedAt !== undefined) return segments as ChatMessageSegment[]
  return [...segments.slice(0, -1), { ...last, endedAt: at }]
}
