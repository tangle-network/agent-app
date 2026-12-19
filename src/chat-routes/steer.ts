/**
 * Mid-turn messages: a person writes to the agent while its turn runs, and the agent reads the message at its next
 * model step without the turn stopping, the way a coding agent takes a message typed while it works.
 *
 * The route authorizes the caller as for any thread operation, asks the product for the exact running execution
 * (`ChatTurnSteerOptions.target`), hands the message to that execution and records it in the thread. Delivery is the
 * Sandbox runtime's exact-run steering (`session.steerRun`): the runtime admits the message to the native session that
 * owns the execution, and the harness reads it at its next model request. `interrupt` first cuts the current step,
 * which is "stop and send": the turn continues on the new message instead of ending.
 *
 * Statuses are the runtime's. `queued` (or `replayed` for a retried send) means the native session holds the message;
 * the next `session.run.step` event on the turn stream is the step that reads it, and a turn that then completes has
 * read it. `not_live` means the execution already ended, and `unsupported` that its harness takes no mid-turn input:
 * neither records anything, so the client sends the message as the next turn instead.
 */
import { parseJsonObjectBody } from '../web/index'
import { redactErrorMessage } from '../redact/index'
import type { CreateChatTurnRoutesOptions } from './turn-route-contracts'

/** The words a steered message may carry: the runtime's bounded event content, with room for the frame. */
export const CHAT_STEER_MAX_CHARS = 8_000

/** POST body of the steer route. */
export interface ChatTurnSteerRequest extends Record<string, unknown> {
  threadId: string
  /** The running turn's id (the `x-turn-id` of its response), which the product checks against its own record. */
  turnId: string
  content: string
  /** Client-chosen id for this message: a retried POST with the same id and words is delivered and recorded once. */
  steerId: string
  /** Cut the current step first ("stop and send"). */
  interrupt?: boolean
}

/** The runtime's acknowledgement status (agent-interface `AgentRunSteerAcknowledgement`). */
export type ChatTurnSteerStatus = 'queued' | 'replayed' | 'not_live' | 'unsupported' | 'conflict' | 'unknown'

/** What the shell keeps on the recorded message's text part, so a transcript can say where the message stands. */
export interface ChatSteerMarker {
  turnId: string
  steerId: string
  status: ChatTurnSteerStatus
  interrupt: boolean
  /** ISO time the runtime acknowledged it. */
  at: string
}

/** Identity and access have been checked before `target` is called. */
export interface ChatTurnSteerArgs<TContext> {
  request: Request
  body: ChatTurnSteerRequest
  tenantId: string
  userId: string
  context?: TContext
}

/** The exact running execution, as the product's own turn record names it. */
export interface ChatTurnSteerTarget {
  deliver(input: { message: string; interrupt: boolean; operationId: string }): Promise<{ status: ChatTurnSteerStatus }>
}

/** The message row the route records for a delivered message. */
export interface ChatSteerRow {
  /** Deterministic per steerId, so a retry finds the row it already wrote. */
  id: string
  threadId: string
  role: 'user'
  content: string
  parts: Array<{ type: 'text'; text: string; steer: ChatSteerMarker }>
}

export interface ChatTurnSteerOptions<TContext> {
  /** The running execution the body's turnId names in this thread, or a Response (a 409 when it is not running). */
  target(args: ChatTurnSteerArgs<TContext>): Promise<ChatTurnSteerTarget | Response>
  /** The text the agent reads: by default the person's words after one line saying they arrived mid-turn. */
  frame?(content: string): string
  /** Record the delivered message in the thread. Omit → `store.appendMessage(row)`. A product that marks its rows
   *  (a source column) writes the row itself. A failed write is logged; the message was still delivered. */
  record?(row: ChatSteerRow, args: ChatTurnSteerArgs<TContext>): Promise<unknown>
}

/** The default frame: the agent reads the person's words as theirs, written while it worked. */
export function defaultSteerFrame(content: string): string {
  return `The person sent this message while you were working. Read it now and adjust what you are doing:\n\n${content}`
}

const STEER_ID = /^[A-Za-z0-9_-]{8,128}$/
const DELIVERED: ReadonlySet<ChatTurnSteerStatus> = new Set(['queued', 'replayed', 'unknown'])

/** Deliver a message to the exact running turn and record it. Unavailable (405) unless the product supplies `steer`. */
export async function steerChatTurn<TContext>(request: Request, options: {
  authorize: CreateChatTurnRoutesOptions<TContext>['authorize']
  store: CreateChatTurnRoutesOptions<TContext>['store']
  steer?: ChatTurnSteerOptions<TContext>
  log?: (message: string, meta?: Record<string, unknown>) => void
}): Promise<Response> {
  if (!options.steer || request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 })
  const [raw, invalid] = await parseJsonObjectBody(request, { maxBytes: 64 * 1024 })
  if (invalid) return invalid
  const threadId = typeof raw.threadId === 'string' ? raw.threadId.trim() : ''
  const turnId = typeof raw.turnId === 'string' ? raw.turnId.trim() : ''
  const steerId = typeof raw.steerId === 'string' ? raw.steerId.trim() : ''
  const content = typeof raw.content === 'string' ? raw.content.trim() : ''
  if (!threadId || !turnId || !STEER_ID.test(steerId)) {
    return Response.json({ error: 'Missing threadId, turnId or steerId.', code: 'steer_invalid' }, { status: 400 })
  }
  if (!content || content.length > CHAT_STEER_MAX_CHARS) {
    return Response.json({ error: `Write a message of up to ${CHAT_STEER_MAX_CHARS.toLocaleString('en-US')} characters.`, code: 'steer_invalid' }, { status: 400 })
  }
  if (raw.interrupt !== undefined && typeof raw.interrupt !== 'boolean') {
    return Response.json({ error: 'interrupt must be true or false.', code: 'steer_invalid' }, { status: 400 })
  }
  const body: ChatTurnSteerRequest = { threadId, turnId, steerId, content, interrupt: raw.interrupt === true }
  const log = options.log ?? ((message, meta) => console.error(message, meta ?? {}))
  try {
    const auth = await options.authorize({ request, intent: 'steer', body, threadId })
    if (!auth.ok) return auth.response
    if (auth.intent !== undefined && auth.intent !== 'steer') {
      return Response.json({ error: 'Authorization did not allow this message.', code: 'chat_authorization_intent_mismatch' }, { status: 403 })
    }
    const args: ChatTurnSteerArgs<TContext> = { request, body, tenantId: auth.tenantId, userId: auth.userId,
      ...('context' in auth ? { context: auth.context } : {}) }
    const target = await options.steer.target(args)
    if (target instanceof Response) return target
    const message = (options.steer.frame ?? defaultSteerFrame)(content)
    const { status } = await target.deliver({ message, interrupt: body.interrupt === true, operationId: `steer-${steerId}` })
    if (!DELIVERED.has(status)) return Response.json({ status, delivered: false })
    const steer: ChatSteerMarker = { turnId, steerId, status, interrupt: body.interrupt === true, at: new Date().toISOString() }
    const row: ChatSteerRow = { id: `steer:${steerId}`, threadId, role: 'user', content, parts: [{ type: 'text', text: content, steer }] }
    // A retried send already wrote its row; the runtime said `replayed`, so the row is not written twice.
    if (status !== 'replayed') {
      await (options.steer.record ? options.steer.record(row, args) : options.store.appendMessage(row))
        .catch((error: unknown) => log('[chat-routes] steered message was delivered but not recorded', { error: redactErrorMessage(error) }))
    }
    return Response.json({ status, delivered: true, messageId: row.id, steer })
  } catch (error) {
    if (error instanceof Response) return error
    log('[chat-routes] steer failed', { error: redactErrorMessage(error) })
    return Response.json({ error: 'Your message could not reach the running turn. Send it again.', code: 'steer_unavailable' }, { status: 503 })
  }
}

/** The public Sandbox session surface the delivery needs (SDK `SandboxSession`), structurally. The run reference is
 *  passed back exactly as the session reported it. */
export interface ChatSteerSandboxSession {
  status(): Promise<{ id: string; status?: string; activeExecutionId?: string | null; runControlRef?: { executionId: string } } | null>
  steerRun?(request: { operationId: string; run: { executionId: string }; message: string; interrupt: boolean }): Promise<{ status: string }>
}

const STATUSES: ReadonlySet<string> = new Set(['queued', 'replayed', 'not_live', 'unsupported', 'conflict', 'unknown'])

/**
 * Deliver to one exact Sandbox execution: the session's own run reference for that execution, never another run's.
 * A session running a different execution, or none, is `not_live`; an SDK or runtime without steering is `unsupported`.
 */
export async function steerSandboxExecution(session: ChatSteerSandboxSession, input: {
  executionId: string
  message: string
  interrupt: boolean
  operationId: string
}): Promise<{ status: ChatTurnSteerStatus }> {
  if (typeof session.steerRun !== 'function') return { status: 'unsupported' }
  const current = await session.status()
  const run = current?.runControlRef
  if (!current || current.status !== 'running' || current.activeExecutionId !== input.executionId || run?.executionId !== input.executionId) {
    return { status: 'not_live' }
  }
  const ack = await session.steerRun({ operationId: input.operationId, run, message: input.message, interrupt: input.interrupt })
  return { status: STATUSES.has(ack.status) ? ack.status as ChatTurnSteerStatus : 'unknown' }
}
