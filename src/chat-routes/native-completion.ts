/**
 * Exact terminal observation for a native Sandbox execution that another
 * request already admitted. This module never sends a prompt, calls
 * `driveTurn`, or cancels a run.
 */

import { asRecord } from '../records'
import { readTokenCostUsd } from '@tangle-network/agent-core/telemetry'
import type { SandboxInstance, SessionInfo, SessionMessage } from '@tangle-network/sandbox'
import type { ChatTurnUsage } from './turn-routes'
import type { SessionExecutionInfo } from '@tangle-network/sandbox'
import {
  attributionFromResult,
  type CompletedReply,
  readCompletedSandboxTurn,
  recoverSandboxAssistantMessage,
  usageFromResult,
  messageOfTurn,
} from './completed-sandbox-turn'
import { TURN_USAGE_KEYS } from './sandbox-turn-usage'
import { ANSWER_NOT_ARRIVED_TEXT, classifyFailure, FAILED_TURN_TEXT } from './failure-wording'
import { failureClassOffersTryAgain, isUserStopReason } from '../web/turn-failure-retry'

export interface NativeCompletionReceipt {
  state: 'completed' | 'failed'
  text: string
  parts: Array<Record<string, unknown>>
  /** An empty object is an unknown usage receipt, never a measured zero. */
  usage: ChatTurnUsage
  servedModel?: string
  servedProvider?: string
  servedSource?: 'request' | 'environment' | 'profile'
  error?: string
  completedTurnIds: string[]
}

/** The failure a refused dispatch settles with (`NativeCompletionAdmission.dispatchRefusal`); its notice reads it as a sentence. */
export const NATIVE_DISPATCH_REFUSED_ERROR = 'The Sandbox did not start this turn'

/** How a failed native turn reads to the person. `not_arrived`: nothing came back for a reason that is ours (the
 *  ledger lost the turn, the dispatch was never observed, no exact completion); `interrupted`: the box stopped it
 *  (a restart, an aborted tool, a full disk); `refused`: the Sandbox refused the dispatch for a reason that repeats;
 *  `stopped`: the person's own Stop. */
export interface NativeFailureView {
  text: string
  /** Whether the answer offers Try again: false for a refusal that would fail the same way again and for a Stop. */
  retryable: boolean
  kind: 'not_arrived' | 'interrupted' | 'stopped' | 'refused'
}

const NOT_ARRIVED: NativeFailureView = { kind: 'not_arrived', retryable: true, text: ANSWER_NOT_ARRIVED_TEXT }

/** A native failure's receipt `error` (or a notice stored before this view, read as its text) as the person reads it,
 *  after `partialAnswer`, the text the turn did show: a failure of ours that follows visible text reads that the answer
 *  stopped before it finished. Pure; the reason itself is never shown. */
export function nativeFailureView(error: string | undefined, partialAnswer = ''): NativeFailureView {
  const view = nativeFailureKind(error)
  return view.kind === 'not_arrived' && partialAnswer.trim() ? { kind: 'interrupted', retryable: true, text: FAILED_TURN_TEXT } : view
}

function nativeFailureKind(error: string | undefined): NativeFailureView {
  const reason = error ?? ''
  if (isUserStopReason(reason)) return { kind: 'stopped', retryable: false, text: terminalFailureMessage(reason, true) }
  if (reason.startsWith(NATIVE_DISPATCH_REFUSED_ERROR)) {
    const view = classifyFailure(reason.slice(NATIVE_DISPATCH_REFUSED_ERROR.length).replace(/^[:.]\s*/, ''))
    // Of the refusals worth sending again, only an unconfirmed renewal has words that say what happened.
    if (view.class === 'subscription_unconfirmed') return { kind: 'refused', retryable: true, text: view.shown }
    return failureClassOffersTryAgain(view.class) ? NOT_ARRIVED : { kind: 'refused', retryable: false, text: view.shown }
  }
  if (reason.startsWith(TOOL_ABORTED_ERROR)) return { kind: 'interrupted', retryable: true, text: TOOL_ABORTED_ERROR }
  const text = terminalFailureMessage(reason, false)
  return text === GENERIC_NATIVE_FAILURE ? NOT_ARRIVED : { kind: 'interrupted', retryable: true, text }
}

/** Parts recorded on this turn's stable assistant row, including the terminal notice for a failed execution. */
export function nativeCompletionTranscriptParts(receipt: NativeCompletionReceipt, executionId: string): Array<Record<string, unknown>> {
  if (receipt.state !== 'failed' || receipt.parts.some(part => part.type === 'notice' && part.noticeKind === 'error')) return receipt.parts
  const view = nativeFailureView(receipt.error, receipt.text)
  return [...receipt.parts, { type: 'notice', noticeKind: 'error', id: `native-failure-${executionId}`, code: 'native_completion_failed',
    text: view.text, retryable: view.retryable }]
}

export interface NativeCompletionAdmission {
  executionId: string
  state: 'open' | 'closed'
  admittedTurnIds: readonly string[]
  ownerLeaseUntil: Date | number
  updatedAt?: Date | number
  closedAt?: Date | number | null
  /** Why the dispatch created no execution: nothing reached the box, or the Sandbox refused the run (a 4xx). The
   *  observer then settles the admission at once as failed, rather than waiting out its absent-dispatch deadline. */
  dispatchRefusal?: string
}

/** Product persistence for the one admission that authorizes this observer. */
export interface NativeCompletionAdmissionStore {
  read(executionId: string): Promise<NativeCompletionAdmission | null>
  renew(executionId: string, now: Date): Promise<NativeCompletionAdmission | null>
  closeExpired(executionId: string, now: Date): Promise<NativeCompletionAdmission | null>
}

/** The official Sandbox reads needed for exact native completion observation. */
export type NativeCompletionSessionSource = Pick<SandboxInstance, 'findCompletedTurn' | 'session'>

export interface NativeCompletionObservationOptions {
  /** Null when the product cannot currently resolve the admitted Sandbox. */
  source: NativeCompletionSessionSource | null
  admissionStore: NativeCompletionAdmissionStore
  executionId: string
  sessionId: string
  turnId: string
  registeredAt: number
  absentDispatchDeadlineMs?: number
  receiptDeadlineMs?: number
  now?: number
  /** Which text of a completed box turn is its reply (`readCompletedSandboxTurn`). */
  completedReply?: CompletedReply
}

export type NativeCompletionObservation =
  | { state: 'running' }
  | { state: 'completed'; receipt: NativeCompletionReceipt }
  | { state: 'failed'; receipt: NativeCompletionReceipt }

/** One exact turn receipt before an admission's ordered aggregate. */
export interface NativeCompletionTurnReceipt {
  turnId: string
  state: 'completed' | 'failed'
  text: string
  parts: Array<Record<string, unknown>>
  usage: ChatTurnUsage
  servedModel?: string
  servedProvider?: string
  servedSource?: 'request' | 'environment' | 'profile'
  error?: string
}

const DEFAULT_ABSENT_DISPATCH_DEADLINE_MS = 10 * 60_000
const DEFAULT_RECEIPT_DEADLINE_MS = 10 * 60_000
/** Session messages are read from this long before registration, so clock
 *  skew between the product Worker and the Sandbox cannot hide the turn. */
const MESSAGE_READ_SKEW_MS = 10 * 60_000

/**
 * Largest interrupted execution whose event stream is replayed for its
 * terminal result. The replay parses every event and re-compares the growing
 * response text on each token, so its CPU grows faster than the run; a longer
 * run takes its receipt from the recorded message and failure reason alone.
 */
const INTERRUPTED_RESULT_REPLAY_MAX_EVENTS = 2_000
/** Bound on the second replay that reads a failed execution's harness cost. */
const HARNESS_COST_REPLAY_MS = 10_000
/**
 * The fixed id of the terminal the sidecar appends when it fails an execution
 * whose runtime restarted before the run ended.
 */
const RUNTIME_RESTART_TERMINAL_EVENT_ID = 'interrupted-done'
/** The sidecar's reason for that terminal, used when the replay is not read. */
export const RUNTIME_RESTARTED_ERROR = 'Execution interrupted: the agent runtime restarted before the run produced a terminal event. The run cannot be resumed; retry it.'

function replayableExecution(run: Pick<SessionExecutionInfo, 'eventCount'>): boolean {
  return typeof run.eventCount === 'number' && run.eventCount <= INTERRUPTED_RESULT_REPLAY_MAX_EVENTS
}

/**
 * Serialized UTF-8 budget for inline native completion checkpoints and final
 * Workflow output. Product transcript storage retains its own separate limit.
 */
export const NATIVE_COMPLETION_RECEIPT_MAX_BYTES = 900 * 1024

const encoder = new TextEncoder()

/**
 * Assert the aggregate serialized UTF-8 bound without changing native facts.
 * Large receipts must travel by reference; clipping text, file data or tool
 * output here would also change what product preparation and settlement see.
 * The native Workflow adapter uses its exact-result reader for that case.
 */
export function boundNativeCompletionReceipt(
  receipt: NativeCompletionReceipt,
  maxBytes: number = NATIVE_COMPLETION_RECEIPT_MAX_BYTES,
): NativeCompletionReceipt {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Native completion byte budget must be a positive safe integer')
  const bytes = encoder.encode(JSON.stringify(receipt)).byteLength
  if (bytes > maxBytes) throw new Error(`Native completion receipt is ${bytes} bytes; use an exact native result reference above ${maxBytes} bytes`)
  return receipt
}

function terminal(receipt: NativeCompletionReceipt): NativeCompletionObservation {
  return receipt.state === 'completed'
    ? { state: 'completed', receipt }
    : { state: 'failed', receipt }
}

function timestamp(value: Date | number | null | undefined): number | undefined {
  if (value instanceof Date) return value.getTime()
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isSandboxNotFoundError(value: unknown): boolean {
  const error = asRecord(value)
  return error?.name === 'NotFoundError' || error?.code === 'NOT_FOUND' || error?.status === 404
}

const DISK_FULL = 'The Sandbox ran out of disk space before the execution finished.'
/** The receipt error of a failure no other sentence names. */
const GENERIC_NATIVE_FAILURE = 'Native Sandbox execution failed before producing an answer.'
const BOOT_FAILED = 'The Sandbox could not start the agent runtime.'

/** A terminal receipt is public; runtime stderr stays in the native record. */
/** What a turn the person stopped is stored as. `isUserStopReason` reads it back. */
export const USER_STOPPED_ERROR = 'Execution cancelled by the user'

function terminalFailureMessage(error: string, provenUserStop: boolean): string {
  if (provenUserStop) return USER_STOPPED_ERROR
  if (error === DISK_FULL || /\bENOSPC\b|no space left on device/i.test(error)) {
    return DISK_FULL
  }
  if (error === RUNTIME_RESTARTED_ERROR) return RUNTIME_RESTARTED_ERROR
  if (/\bcancelled\b|\bcanceled\b/i.test(error)) return 'Native Sandbox execution was cancelled.'
  if (error === BOOT_FAILED || /MCP.*(?:did not become ready|bootstrap)|(?:MCP|runtime) bootstrap failed/i.test(error)) {
    return BOOT_FAILED
  }
  return GENERIC_NATIVE_FAILURE
}

/** The SDK reads this execution's replay; reject contradictory terminal identity. */
function exactFailedResult(value: unknown, turnId: string, sessionId: string): Record<string, unknown> | undefined {
  const result = asRecord(value)
  if (result?.executionId !== turnId || (result.sessionId !== undefined && result.sessionId !== sessionId)) return undefined
  if (result.success !== false || !['error', 'failed', 'cancelled'].includes(String(result.status))) return undefined
  return typeof result.error === 'string' && result.error.trim() ? result : undefined
}

/**
 * Usage of a failed execution's SDK result. Its `costUsd` is the Platform
 * ledger charge alone (Sandbox 1.0.264), so the harness's own token cost is
 * read from the replayed terminal frames, where the sidecar puts a failure's
 * `totalCostUsd` on `error` and `done`; an unread replay leaves it unknown.
 */
async function failedResultUsage(
  session: ReturnType<NativeCompletionSessionSource['session']>, executionId: string, result: Record<string, unknown> | undefined,
): Promise<ChatTurnUsage> {
  if (!result) return {}
  let harnessCostUsd: number | undefined
  try {
    for await (const event of session.events({ since: '0', executionId, signal: AbortSignal.timeout(HARNESS_COST_REPLAY_MS) })) {
      if (['result', 'error', 'done'].includes(event.type)) harnessCostUsd = readTokenCostUsd(asRecord(event.data) ?? {}) ?? harnessCostUsd
    }
  } catch { /* unknown, never zero */ }
  const ledger = typeof result.costUsd === 'number' && Number.isFinite(result.costUsd) && result.costUsd >= 0 ? result.costUsd : undefined
  return {
    ...usageFromResult({ usage: result.usage }),
    ...(ledger !== undefined ? { costUsd: ledger } : {}),
    ...(harnessCostUsd !== undefined ? { harnessCostUsd } : {}),
  }
}

function interruptedMessages(messages: SessionMessage[], turnId: string): SessionMessage[] {
  return messages.filter((message) =>
    message.role === 'assistant'
    && messageOfTurn(message, turnId)
    && (message.metadata?.interrupted === true || message.metadata?.status === 'interrupted'),
  )
}

function turnAssistantMessages(messages: SessionMessage[], turnId: string): SessionMessage[] {
  return messages.filter((message) => message.role === 'assistant' && messageOfTurn(message, turnId))
}

function consistent<T>(values: Array<T | undefined>): T | undefined {
  if (values.length === 0 || values.some((value) => value === undefined)) return undefined
  const first = values[0] as T
  return values.every((value) => value === first) ? first : undefined
}

function sum(values: Array<number | undefined>): number | undefined {
  if (values.some((value) => value === undefined)) return undefined
  return (values as number[]).reduce((total, value) => total + value, 0)
}

/** Assemble admitted exact receipts in dispatch order. Missing usage stays unknown. */
export function aggregateNativeCompletionReceipts(turns: readonly NativeCompletionTurnReceipt[]): NativeCompletionReceipt {
  const failed = turns.some((turn) => turn.state === 'failed')
  const usage: ChatTurnUsage = {}
  for (const key of TURN_USAGE_KEYS) {
    const total = sum(turns.map((turn) => turn.usage[key]))
    if (total !== undefined) usage[key] = total
  }
  // A missing exact receipt is the terminal observer failure even when an
  // earlier execution also failed. Preserve that earlier partial transcript,
  // but surface why this aggregate could not be fully reconciled.
  const error = turns.find((turn) =>
    turn.error?.startsWith('Admitted native execution did not produce')
    || turn.error?.startsWith('Native Sandbox execution ledger is missing'),
  )?.error ?? turns.find((turn) => turn.error)?.error
  return {
    state: failed ? 'failed' : 'completed',
    text: turns.map((turn) => turn.text).join(''),
    parts: turns.flatMap((turn) => turn.parts),
    usage,
    ...(consistent(turns.map((turn) => turn.servedModel)) ? { servedModel: consistent(turns.map((turn) => turn.servedModel)) } : {}),
    ...(consistent(turns.map((turn) => turn.servedProvider)) ? { servedProvider: consistent(turns.map((turn) => turn.servedProvider)) } : {}),
    ...(consistent(turns.map((turn) => turn.servedSource)) ? { servedSource: consistent(turns.map((turn) => turn.servedSource)) } : {}),
    ...(error ? { error } : {}),
    completedTurnIds: turns.map((turn) => turn.turnId),
  }
}

/** The failure a completed run with an aborted tool call settles with. */
export const TOOL_ABORTED_ERROR = 'The Sandbox aborted a tool call before the turn finished, as when its runtime restarts mid-turn'

/**
 * The name of a tool whose call the Sandbox aborted, or undefined. OpenCode
 * marks a tool interrupted by a runtime restart with "Tool execution aborted";
 * an ordinary tool error (a missing file, an HTTP 403) does not end the turn.
 */
function abortedToolCall(parts: ReadonlyArray<Record<string, unknown>>): string | undefined {
  for (const part of parts) {
    if (part.type !== 'tool') continue
    const state = part.state as { status?: unknown; error?: unknown } | undefined
    if (state?.status === 'error' && /tool execution aborted/i.test(String(state.error ?? ''))) {
      return typeof part.tool === 'string' ? part.tool : 'tool'
    }
  }
  return undefined
}

/**
 * Whether the session still runs this admission's work, so its lease should be
 * renewed. The session's own status is not enough: it keeps a persisted
 * `running` status when the runtime restarts under it (the sidecar may report
 * that as recovery state `stale`, or not at all), while its execution ledger
 * has already failed the interrupted run. Renewing on status alone observed
 * GTM b81b's restarted completions forever. Live means an
 * admitted turn's execution is active, or not yet recorded while its dispatch
 * can still be on the way.
 */
function admittedWorkIsLive(
  status: SessionInfo,
  runsByTurnId: ReadonlyMap<string, SessionExecutionInfo>,
  admittedTurnIds: readonly string[],
  dispatchMayBePending: boolean,
): boolean {
  if (status.status !== 'queued' && status.status !== 'running') return false
  if (status.raw?.state === 'stale') return false
  return admittedTurnIds.some((turnId) => {
    const run = runsByTurnId.get(turnId)
    return run ? run.status === 'active' : dispatchMayBePending
  })
}

function missingTurnReceipt(turnId: string, error: string): NativeCompletionTurnReceipt {
  // An execution ledger entry proves this turn reached a terminal state, but
  // not that its terminal transcript was retained. Keep any earlier exact
  // evidence when the bounded wait expires; `{}` means aggregate usage is
  // unknown because this turn has no usage receipt.
  return { turnId, state: 'failed', text: '', parts: [], usage: {}, error }
}

/**
 * Observe only the turns admitted under `executionId`. Transport failures throw
 * so the durable owner retries. A missing or partial terminal record remains
 * `running` until the configured deadline; it never starts another run.
 */
export async function observeNativeCompletion(
  options: NativeCompletionObservationOptions,
): Promise<NativeCompletionObservation> {
  const now = options.now ?? Date.now()
  let admission = await options.admissionStore.read(options.executionId)
  if (!admission) throw new Error('Native completion admission is missing')
  if (admission.executionId !== options.executionId) throw new Error('Native completion admission identity conflict')
  // A refused dispatch created no execution, so nothing can still be running: its refusal is the receipt. The
  // person reads a fixed sentence; the refusal's own reason stays in `error`.
  if (admission.dispatchRefusal !== undefined) {
    // The person stopped the turn before its prompt left. It reads as any other stopped turn, never as a fault to try again.
    if (isUserStopReason(admission.dispatchRefusal)) return terminal(aggregateNativeCompletionReceipts([
      { turnId: options.turnId, state: 'failed', text: '', usage: {}, parts: [], error: USER_STOPPED_ERROR }]))
    const error = `${NATIVE_DISPATCH_REFUSED_ERROR}: ${admission.dispatchRefusal}`
    const view = nativeFailureView(error)
    return terminal(aggregateNativeCompletionReceipts([{ turnId: options.turnId, state: 'failed', text: '', usage: {},
      parts: [{ type: 'notice', noticeKind: 'error', id: `native-refusal-${options.executionId}`, code: 'native_dispatch_refused',
        text: view.text, retryable: view.retryable }],
      error }]))
  }
  const leaseUntil = timestamp(admission.ownerLeaseUntil) ?? 0
  const source = options.source
  const session = source?.session(options.sessionId)
  let status: SessionInfo | null
  if (!session) {
    status = null
  } else {
    try {
      status = await session.status()
    } catch (error) {
      if (!isSandboxNotFoundError(error)) throw error
      status = null
    }
  }

  if (!status || !session || !source) {
    if (admission.state === 'open' && leaseUntil <= now) {
      admission = await options.admissionStore.closeExpired(options.executionId, new Date(now)) ?? admission
    }
    if (admission.state === 'open' || now - options.registeredAt < (options.absentDispatchDeadlineMs ?? DEFAULT_ABSENT_DISPATCH_DEADLINE_MS)) {
      return { state: 'running' }
    }
    return terminal(aggregateNativeCompletionReceipts([
      missingTurnReceipt(options.turnId, 'Native Sandbox dispatch was not observed before the admission deadline'),
    ]))
  }
  const exactSession = session
  const dispatchMayBePending = now - options.registeredAt < (options.absentDispatchDeadlineMs ?? DEFAULT_ABSENT_DISPATCH_DEADLINE_MS)
  let runsByTurnId: Map<string, SessionExecutionInfo> | undefined
  const readRuns = async () => runsByTurnId ??= new Map((await exactSession.runs()).map((run) => [run.executionId, run]))

  if (admission.state === 'open') {
    if (admittedWorkIsLive(status, await readRuns(), admission.admittedTurnIds, dispatchMayBePending)) {
      admission = await options.admissionStore.renew(options.executionId, new Date(now)) ?? admission
    } else if (leaseUntil <= now) {
      admission = await options.admissionStore.closeExpired(options.executionId, new Date(now)) ?? admission
    }
    if (admission.state === 'open') return { state: 'running' }
  }
  // `closeExpired` may return the current row after another owner appended a
  // continuation. Read its full ordered ledger rather than observing the
  // earlier snapshot from before the close attempt.
  const admittedTurnIds = [...admission.admittedTurnIds]
  if (admittedTurnIds.length === 0 || admittedTurnIds[0] !== options.turnId) {
    throw new Error('Native completion admission has an invalid turn sequence')
  }

  const ledger = await readRuns()
  const missingExecution = admittedTurnIds.find((turnId) => !ledger.has(turnId))
  if (missingExecution && dispatchMayBePending) return { state: 'running' }
  if (admittedTurnIds.some((turnId) => ledger.get(turnId)?.status === 'active')) return { state: 'running' }

  // Completed recovery owns its message read. Load interrupted history only
  // when it is needed, and share that one read across failed continuations.
  // Both reads start shortly before registration, so their size follows this
  // turn rather than the whole session.
  const since = Math.max(0, options.registeredAt - MESSAGE_READ_SKEW_MS)
  let messages: SessionMessage[] | undefined
  const recovered: NativeCompletionTurnReceipt[] = []
  for (const turnId of admittedTurnIds) {
    const run = ledger.get(turnId)
    if (!run) {
      recovered.push(missingTurnReceipt(turnId, 'Native Sandbox execution ledger is missing the admitted turn'))
      continue
    }
    const completed = run.status === 'completed'
      ? await readCompletedSandboxTurn(source, { turnId, sessionId: options.sessionId, since,
        ...(options.completedReply ? { reply: options.completedReply } : {}) })
      : null
    if (run.status === 'completed' && completed) {
      const aborted = abortedToolCall(completed.parts ?? [])
      recovered.push({
        ...completed,
        turnId,
        // A run the runtime ended while a tool was still running reports
        // completed, but its reply stops mid-work. It is a failed turn.
        state: aborted ? 'failed' : 'completed',
        text: completed.text ?? '',
        parts: completed.parts ?? [],
        usage: completed.usage ?? {},
        ...(aborted ? { error: `${TOOL_ABORTED_ERROR} (${aborted})` } : {}),
      })
      continue
    }
    // The process that would stamp a turn interrupted is gone when its runtime
    // restarts; the sidecar fails the execution on restart, and the turn's own
    // assistant message holds whatever reply it had streamed.
    const restarted = run.status === 'failed' && run.lastEventId === RUNTIME_RESTART_TERMINAL_EVENT_ID
    let interrupted = run.status === 'failed' || run.status === 'cancelled'
      ? interruptedMessages(messages ??= await exactSession.messages({ limit: 1_000, since }), turnId)
      : []
    if (restarted && interrupted.length === 0) interrupted = turnAssistantMessages(messages ?? [], turnId)
    if (restarted && interrupted.length !== 1) {
      recovered.push({ turnId, state: 'failed', text: '', parts: [], usage: {}, error: RUNTIME_RESTARTED_ERROR })
      continue
    }
    // Bootstrap can fail before the runtime creates an assistant message. The
    // terminal execution replay is independent of that transcript projection.
    if ((run.status === 'failed' || run.status === 'cancelled') && interrupted.length === 0
      && turnAssistantMessages(messages ?? [], turnId).length === 0
      && run.sessionId === options.sessionId && replayableExecution(run)) {
      const result = exactFailedResult(await exactSession.result({ executionId: turnId }), turnId, options.sessionId)
      if (result) {
        recovered.push({
          turnId, state: 'failed', text: '', parts: [], usage: await failedResultUsage(exactSession, turnId, result),
          ...attributionFromResult(result), error: terminalFailureMessage(result.error as string, run.status === 'cancelled' && isUserStopReason(result.error)),
        })
        continue
      }
    }
    if ((run.status === 'failed' || run.status === 'cancelled') && interrupted.length === 1) {
      const message = recoverSandboxAssistantMessage(interrupted[0]!)
      const result = replayableExecution(run)
        ? await exactSession.result({ executionId: turnId }) as unknown as Record<string, unknown>
        : undefined
      const provenUserStop = run.status === 'cancelled'
        && (isUserStopReason(interrupted[0]!.metadata?.interruptReason)
          || isUserStopReason(exactFailedResult(result, turnId, options.sessionId)?.error))
      recovered.push({
        turnId,
        state: 'failed',
        text: message.text ?? (typeof result?.response === 'string' ? result.response : undefined) ?? '',
        parts: message.parts ?? [],
        usage: { ...message.usage, ...await failedResultUsage(exactSession, turnId, result) },
        ...attributionFromResult(result),
        error: terminalFailureMessage((typeof result?.error === 'string' ? result.error : undefined)
          ?? interrupted[0]!.metadata?.interruptReason
          ?? (restarted ? RUNTIME_RESTARTED_ERROR : undefined)
          ?? status.failureReason?.message
          ?? 'Native Sandbox execution failed.', provenUserStop),
      })
      continue
    }
    const closedAt = timestamp(admission.closedAt)
      ?? timestamp(admission.updatedAt)
      ?? options.registeredAt
    if (now - closedAt < (options.receiptDeadlineMs ?? DEFAULT_RECEIPT_DEADLINE_MS)) return { state: 'running' }
    recovered.push(missingTurnReceipt(
      turnId,
      `Admitted native execution did not produce an exact completion: ${turnId}`,
    ))
  }
  return terminal(aggregateNativeCompletionReceipts(recovered))
}
