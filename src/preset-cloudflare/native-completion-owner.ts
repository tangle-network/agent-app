import { assistantRowIdForTurn, createAssistantDraftWriter } from '../chat-routes/draft-persistence'
import {
  nativeCompletionTranscriptParts, observeNativeCompletion, USER_STOPPED_ERROR, type NativeCompletionAdmissionStore, type NativeCompletionReceipt,
  type NativeCompletionSessionSource,
} from '../chat-routes/native-completion'
import type { NativeCompletionHandoffOptions } from '../chat-routes/native-turn-timing'
import type { CompletedReply } from '../chat-routes/completed-sandbox-turn'
import type { ChatTurnMessageStore } from '../chat-routes/turn-route-contracts'
import type { ValueRedactor } from '../chat-routes/redact-values'
import { createTurnTrace, type TurnTrace, type TurnTraceSink, type TurnSpan, type TurnTraceSnapshot } from '../turn-trace/index'
import { createD1TurnEventStore, DEFAULT_RUNNING_TURN_RENEW_INTERVAL_MS } from '../stream/turn-buffer'
import { TurnCancellationRequestedError } from '../turn-stream/cancellation'
import { releaseDurableTurnLock, type TurnStreamNamespaceLike, type TurnStreamAuth } from '../turn-stream/adapters'
import { ensureCloudflareWorkflowInstance, type CloudflareWorkflowBindingLike, type CloudflareWorkflowInstanceLike } from './workflow-instance'
import {
  createD1NativeCompletionStore, NATIVE_COMPLETION_PROJECTION_LEASE_MS, type NativeCompletionPayload, type NativeCompletionCheckpoint,
} from './native-completion-store'
import type { D1Like } from './index'
import { NATIVE_COMPLETION_WAKE, type NativeCompletionWorkflowOptions } from './native-completion-workflow'
import type { CloudflareWorkflowEventLike, CloudflareWorkflowStepLike } from './detached-turn-workflow'

export const NATIVE_CHECKPOINT_MAX_BYTES = 256 * 1024
/** The fewest milliseconds between two projection lease writes: four chances within one lease. */
const PROJECTION_RENEW_EVERY_MS = NATIVE_COMPLETION_PROJECTION_LEASE_MS / 4
const encoder = new TextEncoder()

export async function nativeCompletionWorkflowId(executionId: string, prefix: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(executionId))
  return `${prefix}-${Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')}`
}

/** A handed-off projection must never export the durable owner's root early. */
export function createNativeCompletionTraceSink(attached: TurnTraceSink) {
  const owned = new Set<string>()
  return {
    own: (rootSpanId: string) => { owned.add(rootSpanId) },
    sink: ((snapshot, labels) => owned.has(snapshot.rootSpanId) ? undefined : attached(snapshot, labels)) as TurnTraceSink,
  }
}

export interface NativeCompletionTimingSource {
  readonly startedAt: number
  phases(): Record<string, number>
  concurrent(): Record<string, number>
  queries(): Record<string, number>
}

/** Build a checkpoint without ending or replacing the original request trace. */
export function nativeCompletionCheckpoint(trace: TurnTrace, timing: NativeCompletionTimingSource,
  turnStartedAt: number): NativeCompletionCheckpoint {
  const now = Date.now()
  const summary = trace.summary(now)
  const checkpoint: NativeCompletionCheckpoint = {
    requestStartedAt: trace.startedAt, phaseStartedAt: timing.startedAt, turnStartedAt,
    ...(summary.firstVisibleMs === undefined ? {} : { firstVisibleAt: trace.startedAt + summary.firstVisibleMs }),
    ...(summary.firstTextMs === undefined ? {} : { firstTextAt: trace.startedAt + summary.firstTextMs }),
    trace: { traceId: trace.traceId, executionId: trace.executionId, rootSpanId: trace.root.id,
      startedAt: trace.startedAt, spans: [], summary: { ...summary }, truncatedSpans: 0 },
    phasesMs: timing.phases(), concurrentMs: timing.concurrent(), queries: timing.queries(),
  }
  // D1 cells and Workflow results have finite byte budgets. Prefix retention
  // keeps parents ahead of their children; clocks and root identity never trim.
  const spans = trace.spans(now)
  let bytes = encoder.encode(JSON.stringify(checkpoint)).byteLength + 1024
  for (const span of spans) {
    const size = encoder.encode(JSON.stringify(span)).byteLength + 1
    if (bytes + size > NATIVE_CHECKPOINT_MAX_BYTES) break
    checkpoint.trace.spans.push(span)
    bytes += size
  }
  const truncated = spans.length - checkpoint.trace.spans.length
  checkpoint.trace.truncatedSpans = truncated
  checkpoint.trace.summary.dropped += truncated
  if (truncated) checkpoint.checkpointTruncated = true
  if (encoder.encode(JSON.stringify(checkpoint)).byteLength > NATIVE_CHECKPOINT_MAX_BYTES) {
    throw new Error('Native completion checkpoint metadata exceeds its byte budget')
  }
  return checkpoint
}

/** Reuse the trace owner's reducer, retaining every original exported identity. */
export function nativeCompletionTerminalTrace(checkpoint: NativeCompletionCheckpoint,
  endedAt: number, error?: string): TurnTraceSnapshot {
  const original = checkpoint.trace
  const reducer = createTurnTrace({ startedAt: original.startedAt, executionId: original.executionId, now: () => endedAt })
  const parents = new Map<string, TurnSpan>([[original.rootSpanId, reducer.root]])
  for (const span of original.spans) {
    parents.set(span.spanId, reducer.record(span.name, span.kind, span.startMs, span.endMs,
      span.attrs, parents.get(span.parentSpanId) ?? reducer.root))
  }
  if (checkpoint.firstVisibleAt !== undefined) reducer.markFirstVisible(checkpoint.firstVisibleAt)
  if (checkpoint.firstTextAt !== undefined) reducer.markFirstText(checkpoint.firstTextAt)
  const reduced = reducer.finish({ endedAt, ...(error ? { error } : {}) })
  return { ...reduced, summary: { ...reduced.summary, dropped: original.summary.dropped,
      ...(original.summary.d1Queries === undefined ? {} : { d1Queries: original.summary.d1Queries }) },
    traceId: original.traceId, rootSpanId: original.rootSpanId,
    executionId: original.executionId, spans: original.spans }
}

/** Binding to the existing native completion owner. The product owns authorized source resolution and reconciliation. */
export interface NativeCompletionOwnerOptions<TPayload extends NativeCompletionPayload, TSource extends NativeCompletionSessionSource> {
  database: D1Like
  table: string
  messages: ChatTurnMessageStore
  /** The requested model is product data; the native receipt overrides it when available. */
  model(payload: TPayload): string
  lock: { namespace: TurnStreamNamespaceLike; auth: TurnStreamAuth }
  workflow: { binding: CloudflareWorkflowBindingLike<TPayload>; prefix: string }
  reconcile(payload: TPayload, source: TSource): Promise<boolean>
  /** The turn's registered secret values (chat-routes `redactValues`), applied to the transcript this owner stores. */
  redact?(payload: TPayload): ValueRedactor | undefined | Promise<ValueRedactor | undefined>
  /** Which text of the completed box turn this owner stores as the reply; `'all-text'` when absent. */
  completedReply?(payload: TPayload): CompletedReply | undefined
}

interface RegisterInput<TPayload, TSource> {
  payload: TPayload
  trace: TurnTrace
  timing: NativeCompletionTimingSource
  turnStartedAt: number
  source: TSource
  handoffCompletion(options?: NativeCompletionHandoffOptions): Promise<void>
}

/** The registered owner, as the request that registered it uses it. */
export interface NativeCompletionRegistration {
  /** This request still forwards the turn's events. The route calls it when `handoffCompletion` forwards its options;
   *  a product that projects the turn itself calls it on each event and at least every 5 s. */
  renew(): Promise<void>
  /** This request saw the turn end. It writes and frees an `answered` turn itself where it can. Any other end, a failed
   *  answer above all, wakes the Workflow, which settles the turn at once and not at its next poll. */
  projectionEnded(answered?: boolean): Promise<void>
  /** The dispatch created no execution: nothing reached the box, or the Sandbox refused the run with a 4xx
   *  (`isSandboxRunDispatchRefusal`). Records the refusal on the admission, so the Workflow's next observation
   *  settles it, then writes the failed turn's row and terminal buffer and releases the lock here, so the
   *  workspace's next message is admitted at once rather than after the absent-dispatch deadline. */
  refused(error: unknown): Promise<void>
  capture(eventType?: string): Promise<void>
}

export function createNativeCompletionOwner<TPayload extends NativeCompletionPayload, TSource extends NativeCompletionSessionSource>(
  options: NativeCompletionOwnerOptions<TPayload, TSource>,
) {
  const store = createD1NativeCompletionStore<TPayload>(options.database, options.table)
  const persistTranscript = async (payload: TPayload, receipt: NativeCompletionReceipt): Promise<string> => {
    if (receipt.completedTurnIds.length && !receipt.completedTurnIds.includes(payload.nativeExecutionId)) {
      throw new Error('Native completion changed attempts before terminal persistence')
    }
    const messageId = assistantRowIdForTurn(payload.executionId)
    const redact = await options.redact?.(payload)
    const row = { content: receipt.text, parts: nativeCompletionTranscriptParts(receipt, payload.executionId) }
    const stored = redact ? redact(row) : row
    await createAssistantDraftWriter({ store: options.messages, threadId: payload.threadId,
      messageId, snapshot: () => null }).finalize({ content: stored.content, parts: stored.parts as never,
      model: receipt.servedModel ?? options.model(payload), ...receipt.usage })
    return messageId
  }
  const finalizeBuffer = async (payload: TPayload, receipt: NativeCompletionReceipt) => {
    await createD1TurnEventStore(options.database).setStatus(payload.turnStreamId,
      receipt.state === 'completed' ? 'complete' : 'error', payload.threadId)
  }
  // The owner holds the turn's running row from registration to its terminal status: a turn handed off before its
  // first event never has one from its tap (which detaches first), and without it a reloaded or second tab finds no
  // running turn to replay (`listRunning`) and shows nothing until the stored answer. Renewal writes only a row
  // that is still running, so it never revives a turn that has ended.
  const holdRunning = async (payload: TPayload, renew = false) => {
    await createD1TurnEventStore(options.database).setStatus(payload.turnStreamId, 'running', payload.threadId,
      renew ? { onlyIfRunningBefore: Date.now() - DEFAULT_RUNNING_TURN_RENEW_INTERVAL_MS } : undefined)
  }
  const releaseLock = async (payload: TPayload) => { await releaseDurableTurnLock(options.lock.namespace, payload.lock, options.lock.auth) }
  const observeWith = (admissionStore: NativeCompletionAdmissionStore, payload: TPayload, source: TSource | null) => observeNativeCompletion({
    source, admissionStore,
    executionId: payload.executionId, sessionId: payload.sessionId, turnId: payload.nativeExecutionId,
    registeredAt: payload.registeredAt,
    ...(options.completedReply?.(payload) ? { completedReply: options.completedReply(payload) } : {}),
  })
  const readonlyAdmission: NativeCompletionAdmissionStore = { ...store.admissionStore, renew: id => store.admissionStore.read(id) }
  const observe = (payload: TPayload, source: TSource | null, readonly = false) =>
    observeWith(readonly ? readonlyAdmission : store.admissionStore, payload, source)
  async function own(input: RegisterInput<TPayload, TSource>, retained: NativeCompletionCheckpoint,
    step: <T>(name: string, work: () => Promise<T>) => Promise<T>, instance: CloudflareWorkflowInstanceLike): Promise<NativeCompletionRegistration> {
    const { executionId } = input.payload
    const snapshot = () => nativeCompletionCheckpoint(input.trace, input.timing, input.turnStartedAt)
    // The projection lease (`NATIVE_COMPLETION_PROJECTION_LEASE_MS`), held while this request forwards the turn. While
    // it holds, the Workflow leaves a finished turn to this request's early release (`projectionEnded(true)`). At most
    // one write per `PROJECTION_RENEW_EVERY_MS`, none after the request lets it go, and none landing after that.
    let projecting = true, renewing: Promise<void> | undefined, renewedAt = Date.now()
    const renew = (): Promise<void> => {
      if (!projecting || renewing || Date.now() - renewedAt < PROJECTION_RENEW_EVERY_MS) return renewing ?? Promise.resolve()
      renewedAt = Date.now()
      renewing = store.renewProjection(executionId).finally(() => { renewing = undefined })
      return renewing
    }
    const stopProjecting = async () => {
      projecting = false
      await renewing?.catch(() => {})
    }
    /** Have the Workflow look now. It alone settles a turn, so a second wake, or one beside its own poll, settles nothing twice. */
    const wake = async () => {
      try {
        await instance.sendEvent?.({ type: NATIVE_COMPLETION_WAKE, payload: {} })
      } catch (error) {
        // A finished instance takes no event. A running one looks again at its next poll.
        console.warn('native completion wake skipped', error instanceof Error ? error.message : String(error))
      }
    }
    /**
     * Write a completed answer and free the lock here. False when the Workflow still has to, which it then does once woken.
     * A read-only exact ledger observation cannot reclaim the request's relinquished lease. The request writes the answer
     * only when it closed the admission itself: once the Workflow closed it, the Workflow writes it, and a late request
     * write could replace the transcript the Workflow prepared or settled.
     */
    const releaseEarly = async (): Promise<boolean> => {
      try {
        const row = await store.read(executionId)
        if (!row) return false
        let claimed = false
        const observation = await observeWith({ ...readonlyAdmission, async closeExpired(id, now) {
          claimed = await store.closeExpired(id, now)
          return store.admissionStore.read(id)
        } }, row.payload, input.source)
        if (observation.state === 'completed' && !claimed) return true
        if (observation.state !== 'completed' || !await options.reconcile(row.payload, input.source)) return false
        await store.vaultReconciled(executionId)
        await persistTranscript(row.payload, observation.receipt)
        await finalizeBuffer(row.payload, observation.receipt)
        await releaseLock(row.payload)
        return true
      } catch (error) {
        // The durable owner still writes the row and releases the lock.
        console.warn('native completion early release skipped', error instanceof Error ? error.message : String(error))
        return false
      }
    }
    await step('handoff', () => input.handoffCompletion({ projection: { renew,
      async end() {
        const first = projecting
        await stopProjecting()
        await store.projectionEnded(executionId)
        if (first) await wake()
      } } }))
    return {
      renew,
      async projectionEnded(answered?: boolean) {
        await stopProjecting()
        await store.checkpoint(executionId, snapshot())
        await store.projectionEnded(executionId)
        if (!answered || !await releaseEarly()) await wake()
      },
      async refused(error: unknown) {
        await stopProjecting()
        const { nativeExecutionId } = input.payload
        const reason = error instanceof TurnCancellationRequestedError ? USER_STOPPED_ERROR
          : (error instanceof Error ? error.message : String(error)).slice(0, 2_000)
        if (!await store.refuse(executionId, nativeExecutionId, reason)) return
        try {
          const row = await store.read(executionId)
          if (!row) return
          const observation = await observe(row.payload, input.source, true)
          if (observation.state !== 'failed') return
          await persistTranscript(row.payload, observation.receipt)
          await finalizeBuffer(row.payload, observation.receipt)
          await releaseLock(row.payload)
        } catch (failure) {
          // The durable owner still settles the recorded refusal.
          console.warn('native completion refusal release skipped', failure instanceof Error ? failure.message : String(failure))
        }
      },
      async capture(eventType?: string) {
        if (retained.firstVisibleAt !== undefined && retained.firstTextAt !== undefined) return
        if (retained.firstVisibleAt !== undefined && eventType && eventType !== 'text' && eventType !== 'message.part.updated') return
        const summary = input.trace.summary()
        const visibleAt = summary.firstVisibleMs === undefined ? undefined : input.trace.startedAt + summary.firstVisibleMs
        const textAt = summary.firstTextMs === undefined ? undefined : input.trace.startedAt + summary.firstTextMs
        if (visibleAt === retained.firstVisibleAt && textAt === retained.firstTextAt) return
        const next = snapshot()
        await store.checkpoint(input.payload.executionId, next)
        retained = next
      },
    }
  }

  const begin = (input: RegisterInput<TPayload, TSource>): { admitted: Promise<void>; owned: Promise<NativeCompletionRegistration> } => {
    let retained: NativeCompletionCheckpoint
    const step = <T>(name: string, work: () => Promise<T>) => input.trace.measure(`completion.${name}`, 'admission', work)
    const admitted = step('admit', async () => {
      retained = nativeCompletionCheckpoint(input.trace, input.timing, input.turnStartedAt)
      // The running row precedes the workflow, so no terminal status can precede it.
      await Promise.all([store.register(input.payload, retained), holdRunning(input.payload)])
    })
    const owned = admitted.then(async () => {
      const { instance } = await step('workflow', async () => ensureCloudflareWorkflowInstance(options.workflow.binding, {
        id: await nativeCompletionWorkflowId(input.payload.executionId, options.workflow.prefix), params: { ...input.payload, wakes: true },
      }))
      return own(input, retained, step, instance)
    })
    // A product that awaits only one of the two still sees its rejection there.
    admitted.catch(() => {})
    owned.catch(() => {})
    return { admitted, owned }
  }

  return {
    store, persistTranscript, finalizeBuffer, releaseLock, observe, reconcile: options.reconcile,
    /** Bind the maintained workflow algorithm; domain effects remain product callbacks. */
    workflow(input: {
      event: CloudflareWorkflowEventLike<TPayload>; step: CloudflareWorkflowStepLike
      initialize(): void
      source(payload: TPayload): Promise<TSource | null>
      observe?(payload: TPayload): ReturnType<typeof observe>
      /** A custom observer's exact, side-effect-free receipt read for replay. */
      readReceipt?(payload: TPayload): Promise<NativeCompletionReceipt | null>
      settle(payload: TPayload, receipt: NativeCompletionReceipt, messageId: string): Promise<void>
      timing(payload: TPayload, checkpoint: NativeCompletionCheckpoint, trace: TurnTraceSnapshot, receipt: NativeCompletionReceipt): Promise<void>
      exportTrace(payload: TPayload, trace: TurnTraceSnapshot): Promise<void>
    }): NativeCompletionWorkflowOptions<TPayload, string> {
      const { event, step } = input, name = options.workflow.prefix
      const required = async () => {
        input.initialize()
        const row = await store.read(event.payload.executionId)
        if (!row) throw new Error('Native completion admission is missing')
        return row
      }
      let terminalAt: number
      return {
        event, step,
        observe: async () => {
          const { payload } = await required()
          const observation = await (input.observe ? input.observe(payload) : observe(payload, await input.source(payload)))
          if (observation.state === 'running') {
            await holdRunning(payload, true).catch((error: unknown) =>
              console.warn('native completion running row renewal failed', error instanceof Error ? error.message : String(error)))
          }
          return observation
        },
        readReceipt: async () => {
          const row = await required()
          if (input.readReceipt) return input.readReceipt(row.payload)
          // A completed observation closed this admission. Never renew or close
          // it during replay, and never replay an override with product effects.
          if (input.observe) throw new Error('Custom native completion observation requires its read-only receipt reader')
          if (row.state !== 'closed') return null
          const observation = await observe(row.payload, await input.source(row.payload), true)
          return observation.state === 'running' ? null : observation.receipt
        },
        prepare: async (_initial, receipt) => {
          // A refused dispatch ran nothing on the box, so it has no files to reconcile.
          const admitted = await required()
          if (admitted.vaultReconciledAt || admitted.checkpoint.dispatchRefusal) return receipt
          for (let pass = 0; ; pass++) {
            const complete = await step.do(`${name}:vault-reconciliation:${pass}`, async () => {
              const { payload } = await required(), source = await input.source(payload)
              if (!source) throw new Error('Native completion sandbox is unavailable for reconciliation')
              return options.reconcile(payload, source)
            })
            if (complete) break
          }
          return receipt
        },
        persistTranscript: async (_initial, receipt) => persistTranscript((await required()).payload, receipt),
        settle: async (_initial, receipt, messageId) => {
          terminalAt = await step.do(`${name}:terminal-clock`, async () => Date.now())
          await input.settle((await required()).payload, receipt, messageId)
          await step.do(`${name}:timing`, async () => {
            const { payload, checkpoint } = await required()
            await input.timing(payload, checkpoint, nativeCompletionTerminalTrace(checkpoint, terminalAt, receipt.error), receipt)
          })
        },
        finalizeBuffer: async (_initial, receipt) => finalizeBuffer((await required()).payload, receipt),
        releaseLock: async () => releaseLock((await required()).payload),
        afterRelease: async (_initial, receipt) => {
          // Export retries must never hold a finished customer's lock.
          await step.do(`${name}:root-export`, async () => {
            const { payload, checkpoint } = await required()
            await input.exportTrace(payload, nativeCompletionTerminalTrace(checkpoint, terminalAt, receipt.error))
          })
          await step.do(`${name}:finalized`, () => store.finalized(event.payload.executionId))
        },
      }
    },
    /** `handoffCompletion` receives the projection lease (`NativeCompletionHandoffOptions.projection`): forward it to
     *  the route's `args.handoffCompletion(options)`, which renews it while it forwards the turn's events. */
    register: (input: RegisterInput<TPayload, TSource>): Promise<NativeCompletionRegistration> => begin(input).owned,
    /**
     * `register` in its two steps, for a product that sends its prompt between them. `admitted` settles once the
     * admission row is durable: from then the prompt may be sent. `owned` settles once the Workflow exists and the route
     * has handed its terminal authority over; creating the Workflow is most of a registration's time, and the Workflow
     * only watches for a dispatch, so neither needs the other first. Await `owned` before the first event is forwarded,
     * and before a failed dispatch is reported to `refused`. Both reject when the registration did.
     */
    begin,
  }
}
