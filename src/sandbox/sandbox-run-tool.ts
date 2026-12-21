/**
 * `createSandboxRunTool`: the `sandbox_run` tool a Router turn calls when the
 * work needs a computer — run code, read a PDF or a sheet, fill a form with a
 * Python toolkit. The conversational turn stays on the Router engine
 * (`./router-turn`); only this call enters the box, and its final answer comes
 * back to the model as the tool result.
 *
 * NEVER SILENT. A box that cannot start, a run that fails and a run that ends
 * with no answer each come back as a typed failure (`sandbox_unavailable`,
 * `sandbox_failed`, `sandbox_empty`) that the model reads and must report. A
 * run stopped at its cap is `sandbox_unconfirmed`. A run that failed or was
 * stopped carries what the box had produced by then, when the runner reports
 * it (`produced`). A
 * product that leaves this tool out when it cannot place a box drops the
 * capability without the model or the user knowing; mount the tool and let it
 * fail instead.
 *
 * WARM LEASES. When the product passes `warm`, the call counts as a turn on the
 * box's lease (`leases.turn(key)`), so an `escalation-likely` warm the product
 * signalled is recorded as used. The default name is the one the speculator
 * listens for (`DEFAULT_ESCALATION_TOOLS`). `createHybridTurnProducer` in
 * `/chat-routes` mounts this tool with the turn's single box start.
 */
import type { SandboxInstance } from '@tangle-network/sandbox'
import type { TurnSpan, TurnTrace } from '../turn-trace/recorder'
import type { SandboxRuntimeConfig } from './configuration'
import type { StreamSandboxPromptOptions } from './prompt-options'
import { createComputerStep } from './computer-step'
import { SandboxRunError, type SandboxRunFailureCode } from './sandbox-run-error'
import { serializeSandboxProvisioningError } from './diagnostics'
export { SandboxRunError, type SandboxRunFailureCode } from './sandbox-run-error'

/** The engine's per-call tool context (`RouterTurnToolContext`), kept structural so this module does not import the engine. */
export interface SandboxToolContext {
  /** The Router engine's call identity; never derived from task text. */
  callId?: string
  signal?: AbortSignal
  /** The engine-resolved member request, including checkpoint continuation. */
  userMessage?: string
  emit(kind: string, data?: unknown): void
  /** The turn's trace and this call's `tool.call` span (`runRouterTurn` supplies both). The box claim, the box run and the
   *  trace id sent to the Sandbox API follow from them; without them nothing is recorded. */
  trace?: TurnTrace
  span?: TurnSpan
}

export interface SandboxTaskOptions {
  /** Stable identity of this tool invocation, when the calling engine supplies it. */
  callId?: string
  signal: AbortSignal
  timeoutMs: number
  /** Streams a typed side event from the box run (a progress step, a file written) as the turn's `tool_event`. */
  emit(kind: string, data?: unknown): void
  /** The turn's trace and this call's span, for a runner that streams a prompt (`sandboxPromptRunner` does). */
  trace?: TurnTrace
  span?: TurnSpan
  /** Hands the tool a reader of what the box has produced so far, as text (`createComputerOutput`). A call that fails
   *  or is stopped at its cap returns that output to the model, bounded to its latest part, instead of nothing. A
   *  later call replaces the reader. */
  produced?(read: () => string): void
}

export interface SandboxRunToolOptions {
  /** The box this call runs in. The product provisions, binds and bills it; this module never
   *  creates one. A throw is reported to the model as `sandbox_unavailable`, unless it is a
   *  `SandboxRunError`, whose own code and message are kept (an unpaid account, for example). */
  box(signal: AbortSignal): Promise<SandboxInstance>
  /** Runs the task on the box and returns the box agent's final answer: {@link sandboxPromptRunner}
   *  for the shell's own prompt path, or the product's runner (skill placement, app-tool MCP, a spend tap). */
  runTask(box: SandboxInstance, task: string, options: SandboxTaskOptions): Promise<string>
  /** The member's original message, preserved verbatim before the Router task. */
  memberRequest?: string
  /** Wall-clock cap for one call, box start included. Default 5 minutes. */
  timeoutMs?: number
  /** Cancels a call in flight, for example the turn's own signal. */
  signal?: AbortSignal
  /** The box's warm lease, so the call is recorded as a turn on it. */
  warm?: { leases: { turn(key: string): Promise<unknown> }; key: string }
  /** Every failure with its cause and the tool call it belongs to. The model only reads the typed message;
   *  {@link sandboxRunFailureDetail} is the redacted cause chain to keep. `createHybridTurnProducer` already
   *  persists that chain on the turn's warning notice. */
  onFailure?(error: SandboxRunError, call: { callId?: string }): void
  name?: string
  description?: string
}

/** The tool shape `runRouterTurn` takes (`RouterTurnTool`), kept structural so this module does not import the engine. */
export interface SandboxRunTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run(args: Record<string, unknown>, context?: SandboxToolContext): Promise<{ answer: string; ms: number }>
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000
/** The runner is handed the call's remaining time, so its own stream timer and the cap share one deadline and either
 *  may notice it first; a run that ends this close to the cap was stopped by it. */
const CAP_SKEW_MS = 50
const TASK_LIMIT = 20_000
/** What a failed or capped call returns of the box's output: its latest part, inside the Router engine's 12,000-character view. */
const PRODUCED_OUTPUT_LIMIT = 8_000

/** The runner's output so far, latest part kept; a reader that throws yields nothing. */
function producedOutput(read: (() => string) | undefined): string {
  let text = ''
  try { text = read?.().trim() ?? '' } catch { return '' }
  return text.length > PRODUCED_OUTPUT_LIMIT ? `…${text.slice(-PRODUCED_OUTPUT_LIMIT)}` : text
}

export const SANDBOX_RUN_DESCRIPTION =
  'Run work that needs a computer in this workspace\'s sandbox: executing code or scripts, reading or converting ' +
  'PDFs, spreadsheets and archives, filling forms with the installed toolkits, or editing many files. Describe the ' +
  "member's requirements, file paths and exact field names, not model-written code; the sandbox agent writes and " +
  'runs the code and returns its answer. Takes seconds to minutes, ' +
  'so use it only when the answer needs the computer.'

/** The redacted cause chain of a computer-step failure, one line, for a durable record: each cause's name, code,
 *  status and message, outermost first, credentials and signed URLs removed. */
export function sandboxRunFailureDetail(error: unknown): string {
  return serializeSandboxProvisioningError(error).causes
    .map(cause => [cause.name, cause.code !== undefined ? `code=${cause.code}` : '',
      cause.status !== undefined ? `status=${cause.status}` : '', cause.message].filter(Boolean).join(' '))
    .join(' <- ')
    .slice(0, 2_000)
}

/** The shell's unattended runner: {@link createComputerStep} over the shell, with the session and isolation the
 *  prompt names. A supplied execution/turn id seeds the step id with the actual tool callId: different calls stay
 *  separate and a retry of that exact call stays idempotent. Without callId, each call sends fresh.
 *
 * Its failure follows the send witness, in a shared and an isolated session alike: a failure before the prompt
 * was handed to the SDK is `sandbox_unavailable` (nothing runs on the box, so the turn may use it again); after
 * it, the step stays unconfirmed. */
export function sandboxPromptRunner(shell: SandboxRuntimeConfig, prompt: Omit<StreamSandboxPromptOptions, 'signal' | 'history'> = {}): SandboxRunToolOptions['runTask'] {
  const { executionId, turnId, sessionId, secretProfileIsolation, ...rest } = prompt
  const parent = executionId?.trim() || turnId?.trim()
  return createComputerStep({ shell, prompt: rest, ...(parent ? { parentExecutionId: parent } : {}),
    ...(sessionId ? { session: { id: sessionId, ...(secretProfileIsolation ? { isolated: true } : {}) } } : {}),
  }).runTask
}

export function createSandboxRunTool(options: SandboxRunToolOptions): SandboxRunTool {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const runTask = options.runTask
  return {
    name: options.name ?? 'sandbox_run',
    description: options.description ?? SANDBOX_RUN_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: { task: { type: 'string', description: 'The member requirements, file paths and exact output field names. The sandbox agent writes and runs the code.' } },
      required: ['task'],
      additionalProperties: false,
    },
    async run(args, context) {
      // `output` reaches the model with the failure; the failure record keeps only the cause.
      const fail = (code: SandboxRunFailureCode, message: string, cause?: unknown, output?: string): never => {
        const error = new SandboxRunError(code, message, cause === undefined ? undefined : { cause })
        options.onFailure?.(error, { ...(context?.callId ? { callId: context.callId } : {}) })
        if (output) throw new SandboxRunError(code, `${message} What it had produced by then, which may be incomplete:\n${output}`, { cause: error })
        throw error
      }
      const emit = (kind: string, data?: unknown) => { try { context?.emit(kind, data) } catch { /* a view never fails the call */ } }
      const task = typeof args.task === 'string' ? args.task.trim() : ''
      if (!task || task.length > TASK_LIMIT) {
        return fail('invalid_arguments', `task must be 1 to ${TASK_LIMIT} characters`)
      }
      const started = Date.now()
      const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs),
        ...(options.signal ? [options.signal] : []), ...(context?.signal ? [context.signal] : [])])
      if (options.warm) await options.warm.leases.turn(options.warm.key).catch(() => {})
      // A product's box() may not honour the signal either (a hung provision); the cap still holds.
      const capped = <T,>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason)
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })])
      let box: SandboxInstance
      const claim = context?.span?.child('sandbox.claim', 'sandbox')
      try {
        box = await capped(options.box(signal))
        claim?.end()
      } catch (error) {
        claim?.end(undefined, error instanceof SandboxRunError ? error.code : 'sandbox_unavailable')
        if (error instanceof SandboxRunError) return fail(error.code, error.message, error.cause)
        return fail('sandbox_unavailable', 'The workspace computer could not be acquired. Its availability could not be confirmed.', error)
      }
      emit('box_ready', { ms: Date.now() - started })
      let answer: string
      let produced: (() => string) | undefined
      try {
        // A product runner may not honour the signal; the call still ends at the cap.
        const memberRequest = context?.userMessage ?? options.memberRequest
        const prefix = memberRequest === undefined ? ''
          : `The member's request (verbatim):\n${memberRequest}\n\nYour part of it:\n`
        // The member contract is never truncated, even when it alone exceeds the task budget.
        const boxTask = prefix + task.slice(0, Math.max(0, TASK_LIMIT - prefix.length))
        answer = await capped(runTask(box, boxTask, {
          signal, timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)), emit, produced: read => { produced = read },
          ...(context?.callId ? { callId: context.callId } : {}),
          ...(context?.trace ? { trace: context.trace } : {}), ...(context?.span ? { span: context.span } : {}),
        }))
      } catch (error) {
        // However the run ended, what the box produced reaches the model: a run that fails after fetching and
        // extracting pages hands over what it extracted, so the model does not report that nothing was read.
        const output = producedOutput(produced)
        const timedOut = !options.signal?.aborted && !context?.signal?.aborted
          && (signal.aborted || Date.now() - started >= timeoutMs - CAP_SKEW_MS)
        // A stream the runner lost at the deadline is the cap stop; any other account the runner gives is kept.
        if (error instanceof SandboxRunError && !(timedOut && error.code === 'sandbox_unconfirmed')) {
          return fail(error.code, error.message, error.cause, output)
        }
        if (!timedOut) return fail('sandbox_unconfirmed', 'The computer step failed to return an answer. Its completion could not be confirmed.', error, output)
        return fail('sandbox_unconfirmed', output
          ? `The computer step stopped at its ${Math.round(timeoutMs / 1000)} s cap before it finished. Its completion could not be confirmed.`
          : `The computer step did not return an answer within ${Math.round(timeoutMs / 1000)} s. Its completion could not be confirmed.`, error, output)
      }
      if (!answer.trim()) return fail('sandbox_empty', 'The sandbox finished without an answer.')
      return { answer, ms: Date.now() - started }
    },
  }
}
