/**
 * Recover a detached Sandbox turn from its durable completed records.
 *
 * A fast detached run can finish before the live event subscriber receives
 * every message-part event. The Sandbox still retains two exact records: a
 * turn-id keyed result cache and the completed assistant message on the
 * session. This adapter joins them without guessing across turns, then returns
 * the same `DetachedTurnFinal` shape `runDetachedTurn` already consumes.
 */

import { readTokenCostUsd } from '@tangle-network/agent-core/telemetry'
import type { SandboxInstance, SessionMessage } from '@tangle-network/sandbox'
import {
  asRecord,
  asString,
  collapseRedundantTextParts,
  finalizeAssistantParts,
  getPartKey,
  mergePersistedPart,
  normalizePersistedPart,
  type JsonRecord,
} from '../stream/index'
import { withoutToolList } from './failure-wording'
import { addStepFinishUsage } from './sandbox-turn-usage'
import type { DetachedTurnFinal } from './detached-turn'
import type { ChatTurnModelAttribution, ChatTurnUsage } from './turn-routes'

/** The official Sandbox methods needed for completed-turn recovery. */
export type CompletedSandboxTurnSource = Pick<
  SandboxInstance,
  'findCompletedTurn' | 'session'
>

/** Options for resolving one exact detached turn. */
export interface ReadCompletedSandboxTurnOptions {
  turnId: string
  sessionId: string
  /** Read only session messages newer than this Unix-ms time. A long session
   *  holds more than one page of messages, oldest first, so an unbounded read
   *  both grows with the session and can miss the newest turn. */
  since?: number
  log?: (message: string, meta?: Record<string, unknown>) => void
  /** Which text is the reply; see {@link CompletedReply}. Default `'all-text'`. */
  reply?: CompletedReply
}

/**
 * Which text of a completed box turn is its reply.
 * - `'all-text'` (the default): every text part, as before.
 * - `'answer-after-last-tool'`: the text after the turn's last tool call, when that text is longer than every earlier
 *   text segment; earlier text stays in the message as reasoning parts. For turns told to keep notes between steps
 *   short and to end with their reply. The length condition leaves two shapes as they were: an answer followed by one
 *   more tool call and a short closing line, and an unfinished run whose last text is a cut-off note.
 */
export type CompletedReply = 'all-text' | 'answer-after-last-tool'

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || !value.trim()) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function firstNumber(record: JsonRecord | undefined, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = finiteNumber(record?.[key])
    if (value !== undefined) return value
  }
  return undefined
}

/** @internal Decode a raw runtime result, whose cost is the harness's own report; callers must establish exact turn identity. */
export function usageFromResult(result: JsonRecord | undefined): ChatTurnUsage {
  const raw = asRecord(result?.usage) ?? asRecord(result?.tokenUsage)
  const inputTokens = firstNumber(raw, ['inputTokens', 'promptTokens', 'input'])
  const outputTokens = firstNumber(raw, ['outputTokens', 'completionTokens', 'output'])
  const reasoningTokens = firstNumber(raw, ['reasoningTokens', 'reasoning'])
  const cacheReadTokens = firstNumber(raw, [
    'cacheReadTokens',
    'cacheReadInputTokens',
    'cacheRead',
  ])
  const cacheWriteTokens = firstNumber(raw, [
    'cacheWriteTokens',
    'cacheCreationInputTokens',
    'cacheWrite',
  ])
  const harnessCostUsd = result ? readTokenCostUsd(result) : undefined

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(harnessCostUsd !== undefined ? { harnessCostUsd } : {}),
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** @internal Attribution travels with the same validated result as content and usage. */
export function attributionFromResult(result: Record<string, unknown> | undefined): Pick<
  ChatTurnModelAttribution,
  'servedModel' | 'servedProvider' | 'servedSource'
> {
  const metadata = asRecord(result?.metadata)
  const modelAttribution = asRecord(result?.modelAttribution) ?? asRecord(metadata?.modelAttribution)
  const backend = asRecord(result?.effectiveBackend) ?? asRecord(metadata?.effectiveBackend)
  const source = nonEmptyString(result?.servedSource)
    ?? nonEmptyString(modelAttribution?.servedSource)
    ?? nonEmptyString(backend?.source)
  const servedSource = source === 'request' || source === 'environment' || source === 'profile'
    ? source
    : undefined
  const servedModel = nonEmptyString(result?.servedModel)
    ?? nonEmptyString(modelAttribution?.servedModel)
    ?? nonEmptyString(backend?.model)
  const servedProvider = nonEmptyString(result?.servedProvider)
    ?? nonEmptyString(modelAttribution?.servedProvider)
    ?? nonEmptyString(backend?.provider)
  return {
    ...(servedModel ? { servedModel } : {}),
    ...(servedProvider ? { servedProvider } : {}),
    ...(servedSource ? { servedSource } : {}),
  }
}

function textFromResult(result: JsonRecord | undefined): string | undefined {
  return asString(result?.response)
    ?? asString(result?.finalText)
    ?? asString(result?.text)
    ?? asString(result?.output)
}

/**
 * Whether a session message belongs to a turn. A message that carries a turn id
 * belongs to that turn only. The Sandbox sidecar's run history never stamps one:
 * it names each attempt's message after the execution id (this turn id) and a
 * visible-output continuation `${turnId}-visible-output-continuation`
 * (agent-container apps/sidecar/src/events/execution-messages.ts). Matching the
 * stamp alone found no message for a settled turn, so its reasoning and tool
 * parts were dropped for the result text (disco-agent#623).
 */
export function messageOfTurn(message: SessionMessage, turnId: string): boolean {
  const stamped = message.metadata?.turnId
  if (typeof stamped === 'string') return stamped === turnId
  return message.id === turnId || message.id === `${turnId}-visible-output-continuation`
}

function completedMessagesForTurn(
  messages: SessionMessage[],
  turnId: string,
): SessionMessage[] {
  return messages.filter((message) =>
    message.role === 'assistant'
    && messageOfTurn(message, turnId)
    && message.metadata?.interrupted !== true
    && (
      message.metadata?.completed === true
      || message.metadata?.status === 'completed'
    ),
  )
}

/**
 * A box turn's message records every step: what the model wrote before each
 * tool call, then its answer after the last one. Under
 * `'answer-after-last-tool'` the answer is the reply and the earlier text stays
 * in the message as step notes (reasoning parts), instead of the notes running
 * ahead of the answer in the stored reply.
 */
function separateStepNotes(parts: JsonRecord[]): { parts: JsonRecord[]; separated: boolean } {
  let lastTool = -1
  for (const [index, part] of parts.entries()) {
    if (part.type === 'tool') lastTool = index
  }
  if (lastTool < 0) return { parts, separated: false }
  const textLength = (part: JsonRecord) => part.type === 'text' ? String(part.text ?? '').trim().length : 0
  const answer = parts.slice(lastTool + 1).reduce((total, part) => total + textLength(part), 0)
  const longestNote = parts.slice(0, lastTool).reduce((longest, part) => Math.max(longest, textLength(part)), 0)
  // Only an answer longer than every earlier text segment is the reply; a short closing line after a tool call, or a
  // cut-off note at the end of an unfinished run, is not.
  if (!answer || answer <= longestNote) return { parts, separated: false }
  let separated = false
  const out: JsonRecord[] = []
  for (const [index, part] of parts.entries()) {
    if (index > lastTool || part.type !== 'text') {
      out.push(part)
      continue
    }
    const text = String(part.text ?? '')
    if (!text.trim()) continue
    separated = true
    out.push({ type: 'reasoning', text, ...(asString(part.id) ? { id: asString(part.id) } : {}) })
  }
  return { parts: out, separated }
}

function normalizedMessageParts(
  message: SessionMessage,
  reply: CompletedReply = 'all-text',
): { parts: JsonRecord[]; usage: ChatTurnUsage; derivedText: string; separated: boolean } {
  const normalized: JsonRecord[] = []
  const usage: ChatTurnUsage = {}
  for (const raw of message.parts) {
    const record = asRecord(raw)
    if (!record) continue
    const part = normalizePersistedPart(record)
    if (!part) continue
    normalized.push(part)
    if (part.type === 'step-finish') addStepFinishUsage(part, usage)
  }

  const { parts, separated } = reply === 'answer-after-last-tool'
    ? separateStepNotes(normalized)
    : { parts: normalized, separated: false }
  const collapsed = collapseRedundantTextParts(parts)
  const derivedText = collapsed
    .filter((part) => part.type === 'text')
    .map((part) => String(part.text ?? ''))
    .join('')
  return { parts, usage, derivedText, separated }
}

function projectMessageParts(parts: JsonRecord[], finalText: string): JsonRecord[] {
  const order: string[] = []
  const map = new Map<string, JsonRecord>()
  for (let index = 0; index < parts.length; index += 1) {
    const type = String(parts[index]!.type ?? '')
    // A recovered tool part reads as a live one: never with the harness's list of every tool.
    const part = type === 'tool' ? withoutToolList(parts[index]!) : parts[index]!
    // A session's aggregate message contains every step receipt. Preserve each
    // occurrence just as the live producer does; other kinds merge by their
    // canonical identity.
    const key = type === 'step-start' || type === 'step-finish'
      ? `${type}:#${index}`
      : getPartKey(part)
    if (!map.has(key)) order.push(key)
    map.set(key, mergePersistedPart(map.get(key), part))
  }
  return finalizeAssistantParts(order, map, finalText)
}

/**
 * Recover the durable content a Sandbox recorder attached to one assistant
 * message. The caller is responsible for proving that the message belongs to
 * the exact terminal turn; this projection deliberately makes no conclusion
 * about whether that terminal state was completed or interrupted.
 */
export function recoverSandboxAssistantMessage(message: SessionMessage, reply: CompletedReply = 'all-text'): DetachedTurnFinal {
  const recovered = normalizedMessageParts(message, reply)
  return {
    ...(recovered.derivedText ? { text: recovered.derivedText } : {}),
    ...(hasUsage(recovered.usage) ? { usage: recovered.usage } : {}),
    parts: projectMessageParts(recovered.parts, recovered.derivedText),
  }
}

function hasUsage(usage: ChatTurnUsage): boolean {
  return Object.values(usage).some((value) =>
    typeof value === 'number' && Number.isFinite(value),
  )
}

/**
 * Read the exact completed turn from its keyed cache and completed message.
 * Never borrow a session-wide aggregate from a concurrently advancing session.
 * Observation failure is retryable and distinct from successful absent reads.
 * Model attribution comes from that same identity-checked cache record, never
 * from a second unchecked lookup that could belong to a different turn.
 */
export async function readCompletedSandboxTurn(
  box: CompletedSandboxTurnSource,
  options: ReadCompletedSandboxTurnOptions,
): Promise<(DetachedTurnFinal & Pick<ChatTurnModelAttribution, 'servedModel' | 'servedProvider' | 'servedSource'>) | null> {
  const { turnId, sessionId, log } = options
  const session = box.session(sessionId)
  const [cacheOutcome, messagesOutcome] = await Promise.allSettled([
    box.findCompletedTurn(turnId, { sessionId }),
    session.messages({ limit: 1_000, ...(options.since !== undefined ? { since: options.since } : {}) }),
  ])

  if (cacheOutcome.status === 'rejected') {
    log?.('[chat-routes] completed Sandbox turn cache lookup failed', {
      turnId,
      sessionId,
      error: String(cacheOutcome.reason),
    })
  }
  if (messagesOutcome.status === 'rejected') {
    log?.('[chat-routes] completed Sandbox session message lookup failed', {
      turnId,
      sessionId,
      error: String(messagesOutcome.reason),
    })
  }

  const rawCached = cacheOutcome.status === 'fulfilled' ? cacheOutcome.value : null
  const cached = rawCached
    && rawCached.turnId === turnId
    && rawCached.sessionId === sessionId
      ? rawCached
      : null
  if (rawCached && !cached) {
    log?.('[chat-routes] ignored mismatched completed Sandbox turn cache record', {
      turnId,
      sessionId,
    })
  }

  const messages = messagesOutcome.status === 'fulfilled'
    ? messagesOutcome.value
    : []
  const matchingMessages = completedMessagesForTurn(messages, turnId)
  const matchingCount = matchingMessages.length
  const message = matchingCount === 1 ? matchingMessages[0]! : null
  if (matchingCount > 1) {
    log?.('[chat-routes] ignored ambiguous completed Sandbox session messages', {
      turnId,
      sessionId,
      matchingCount,
    })
  }

  if (!cached && !message) {
    // A failed read is unknown, not proof that the turn is absent. The durable
    // owner must retry observation rather than admit another execution.
    if (cacheOutcome.status === 'rejected' || messagesOutcome.status === 'rejected') {
      throw new Error('Completed Sandbox turn could not be verified; retry the exact read')
    }
    if (rawCached || matchingCount > 1) {
      throw new Error('Completed Sandbox turn identity is inconsistent; reconciliation is required')
    }
    return null
  }

  // Only turn-addressed evidence is safe. A newer turn can complete between
  // reading the message list and reading a session-wide aggregate result.
  const result = cached ? asRecord(cached.result) : undefined

  const recovered = message ? normalizedMessageParts(message, options.reply) : null
  // The runtime's result text holds every step's text; once the message shows
  // which of it is the answer, the reply is that answer.
  const text = recovered?.separated ? recovered.derivedText : textFromResult(result) ?? recovered?.derivedText
  const resultUsage = usageFromResult(result)
  const usage = { ...(recovered?.usage ?? {}), ...resultUsage }
  const resultParts = Array.isArray(result?.parts)
    ? result.parts
        .map((part) => asRecord(part))
        .filter((part): part is JsonRecord => Boolean(part))
        .map((part) => normalizePersistedPart(part))
        .filter((part): part is JsonRecord => Boolean(part))
    : null
  const sourceParts = recovered?.parts ?? resultParts
  const parts = sourceParts
    ? projectMessageParts(sourceParts, text ?? recovered?.derivedText ?? '')
    : undefined

  return {
    ...(text !== undefined ? { text } : {}),
    ...(hasUsage(usage) ? { usage } : {}),
    ...(parts ? { parts } : {}),
    ...attributionFromResult(result),
  }
}
