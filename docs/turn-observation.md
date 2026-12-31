# Observe a turn without owning its execution

`parseTurnObservation`, `observeTurnEvent` and `consumeTurnStream` are exported through the existing `/stream` subpath. They implement the native chat NDJSON read contract; they do not submit messages, approve interactions, cancel jobs, retry writes, or create an execution owner.

The API's `X-Turn-Id`/`turn` marker is a replay handle, not the client-generated message ID. Persist it separately. Live frames may be unsequenced. Only the replay's positive, contiguous `seq` values advance the resume cursor. Duplicate ordinals are ignored; gaps, malformed frames, changed stream identities and invalid saved checkpoints fail rather than silently dropping output. Canonical buffer statuses `complete` and `error` are terminal; `timeout`, `running`, `unknown` and EOF are not success. A later success does not erase an observed failure.

```ts
import { consumeTurnStream } from '@tangle-network/agent-app/stream'

await consumeTurnStream(response.body, {
  checkpoint: savedCheckpoint,
  commit: async update => {
    await saveEvidenceAndCheckpoint(update.event, update.checkpoint)
  },
})
```

The callback must durably commit evidence before acknowledging its cursor. If the process dies after appending evidence but before checkpointing, a caller may see that frame again and should use its replay ordinal when materializing results. An observer timeout must be separate from a user-authorized execution cancellation. Resume through GET of the retained replay handle, never by issuing another chat POST. A lost admission response with no trustworthy replay handle stays uncertain.

The frame-size option bounds one untrusted JSON line, not transcript length, token budget or job duration. UTF-8 boundaries, CRLF and a final line without newline are supported. Callers own authentication, network timeouts, private storage, redaction and verification of the resulting workspace/provider records.

## Server ownership is a separate contract

A buffer, cursor or `waitUntil` promise is not a durable job owner. Cloudflare HTTP Workers allow `waitUntil` for up to 30 seconds after the response completes or the client disconnects. Accepted long work needs the existing durable Workflow/SDK ownership and idempotent settlement, not a larger observation timeout.

`runDetachedTurnWorkflowTick` validates the SDK result inside `step.do` before it is committed. A malformed provider response can then be retried, rather than being replayed indefinitely from a poisoned step. A copied, frozen top-level admission payload prevents drive callbacks from changing session/turn identity between passes. Settlement remains caller-owned and must be idempotent; an external write may have succeeded before its step acknowledgement was lost.

The focused tests simulate successful-step replay and independently test read-side framing.
They do not establish deployed Workflow behavior, sandbox survival, or arbitrary-duration service limits.
Each product must verify its deployed completion path by leaving a running turn and checking the retained result.

Reference: https://developers.cloudflare.com/workers/platform/limits/ and the existing `src/preset-cloudflare/detached-turn-workflow.ts`.

## Exact completed-turn recovery

Use `readCompletedSandboxTurn` for the keyed result and completed message of one
session/turn. It never reads the session's latest aggregate result: that result
can belong to a newer turn by the time the request arrives. A healthy absent
read returns `null`; unavailable or inconsistent evidence without an exact
record throws and must be retried as a read, not interpreted as permission to
start another execution. Either independently exact record can still recover
the turn when the other read is unavailable.

The returned `servedModel`, `servedProvider`, and `servedSource`, when present,
come from the same identity-checked cache record as the result content and
usage. An exact message may recover content when the cache is unavailable or
mismatched; it does not authorize borrowing attribution from that cache.
Do not perform a second cache lookup to label an already-recovered receipt.

`runDetachedTurn` preserves errors from status reads, completed-result reads,
buffer resets and terminal status writes. Re-streaming an existing running
buffer requires a successful `resetEvents` on the turn store. This is buffer integrity, not an
execution dispatcher: the supplied source must still attach to the original
execution. A completed buffer without either a retained result or its assistant
row is not reported as an empty success. Cached recovery keeps usage already
stored on that row when a newer exact receipt omits it; measured zero remains
zero and unknown usage is not synthesized.

## Native chat completion

Use `observeNativeCompletion` with `runNativeCompletionWorkflow` when another request dispatches the native execution.
The observer reads admitted execution records and never sends a prompt or cancels work.
It preserves partial output from failed turns and aggregates receipts in admission order.
Missing usage remains unknown.

Completed and interrupted native results use the completed-turn module's one
terminal usage decoder, including reasoning tokens, cache-token aliases, and
finite numeric-string receipts. Failed results remain failed; recording their
usage does not authorize billing or a replacement execution. Interrupted
message history is read only when needed and reused across failed continuations.
Completed recovery retains its independent-cache-or-message fallback instead
of being gated by another unconditional message read.

Terminal observation costs follow the turn, not the run's history or the session.
Message reads start ten minutes before registration, so a long session cannot push the turn past the 1,000-message page.
An interrupted execution's event stream is replayed for its terminal result only when it has at most 2,000 events: the replay's CPU cost grows faster than the run and can exceed a Workflow step's 30 s CPU limit, so a longer run's receipt comes from the recorded message and the session's failure reason.
Native observation preserves the complete text, parts, usage and terminal facts. It never clips authoritative output to meet a storage limit. `boundNativeCompletionReceipt` checks the aggregate serialized UTF-8 size and rejects an oversized inline receipt without modifying it.

The Workflow adapter keeps its non-stream checkpoints and final output within 900 KiB. Small receipts keep the inline path. Larger observations checkpoint their existing native session/attempt identity, a SHA-256 of the canonical text/parts JSON, and their original metadata. The body stays in the native runtime; no app receipt table or object-store copy is introduced. A replay uses `readReceipt`, an explicit read-only adapter over the same exact native result APIs. It must not run the product's polling callback, change stream status, renew admission, dispatch, or settle. `createNativeCompletionOwner` binds this read automatically; a custom observer must supply its corresponding `readReceipt`.

Reloaded content must match the retained digest and attempt sequence before preparation runs. Missing, unreadable or changed references fail explicitly and retain the lock. Original usage and product proof metadata remain those of the checkpoint, even if a later native read omits optional fields. The mutable product transcript is never used as the authoritative native replay body.

When using timing transfer, persist `args.timingFacts()` on the existing admission before registering the Workflow, using stable session, execution, and replay identities. The snapshot carries the original request epoch and lifecycle admission offset; it never predicts later visibility. Preserve the original served revision with this admission.
Then call `await args.handoffCompletion({ persistTimingFacts })` from the assembled route's producer before native dispatch. The callback persists later first-visible/text observations on that same admission, including after it closes. Their durations remain relative to the lifecycle start. The route tracks these writes with `waitUntil` and flushes them when its live projection ends; it does not wait for a timing write before streaming each frame. A timing callback rejection after registration retains the Workflow's terminal authority and must prevent native dispatch.
If the request isolate disappears before observing later output, those facts remain unknown. A Workflow poll time, replay-read time, or `registeredAt` is never a visibility timestamp.
That handoff stops request-owned transcript writes, terminal hooks, replay status writes, and lock release.
Live events can continue while the Workflow owns completion.

The admission's lease means a request is still projecting the turn. `createNativeCompletionOwner().register()` passes its lease as `projection` in the `handoffCompletion` options. Forward them with `handoffCompletion: options => args.handoffCompletion!(options)`. `begin()` is the same registration in two steps: send the prompt once `admitted` settles, and await `owned` before forwarding the first event or reporting a refused dispatch, so the prompt does not wait for the Workflow to be created. The route renews the lease on each event it forwards and every 5 s while the box is quiet, and ends it when its stream ends. The Workflow's observation never renews it.
While the lease holds, a finished turn waits for that request's early release (`projectionEnded(true)`). The early release writes the answer only if it closed the admission itself, so it never overwrites what the Workflow wrote.
Any other end, a failed answer above all, wakes the Workflow with an event (`native-completion-wake`) in place of the rest of its poll delay, so the failure is saved and the next message admitted at once. The Workflow alone settles the turn, however often it is woken. This needs `sendEvent` on the binding's instances and `waitForEvent` on the step, which Cloudflare's own have; without them the turn is settled at the next poll. A Workflow created by an older version keeps its polls until it ends.
A request that dies stops renewing, for example a closed tab or a drain that Cloudflare ends 30 s after the response. The Workflow then writes the answer within one lease (`NATIVE_COMPLETION_PROJECTION_LEASE_MS`, 20 s) plus one poll of the work ending.
A product that projects the turn outside the route calls the registration's `renew()` on each event and at least every 5 s.
Use the Workflow's optional `recordTiming(payload, finalReceipt, { settledAt })` callback for the canonical timing row. It runs in its own durable step after `settle` returns the final receipt, including any Vault reconciliation failure, and before buffer finalization and lock release. Use `createD1TurnTimingStore({ measuredFacts: false })` with explicit admission facts and `record(row, { throwOnError: true })`, so a database outage retries instead of checkpointing a missing row. Observation failures such as HTTP 403 never reach terminal recording.
Later genuine visibility may race terminal insertion. Record the terminal row, reread the latest durable admission facts, then call `recordFacts(facts)`. A live facts callback first updates its admission, then calls that same method. It only fills NULL timing values on an existing row with the same stream id and request origin; it never inserts or changes the terminal verdict, model, lane, revision, settled duration, or settled-at epoch.
For a failed late patch after admission persistence and after the Workflow timing checkpoint, supply the timing store's optional `readObservedFacts(selectedTurns)` port. The existing admission owner reads these bounded stream-id/origin pairs in indexed batches within D1's parameter limit. `measureRequestOrigin` fills NULL observations in memory only, validating the same identity and clock contract as `recordFacts`; no production read writes a database. Stored, recovered and unknown coverage remain separate, and admission-read failure is explicit.
The default route retains its existing behavior when no handoff occurs. Existing hook-free `handoffCompletion()` callers need no timing wiring.

```ts
await runNativeCompletionWorkflow({
  event,
  step,
  observe: async payload => observeNativeCompletion({
    source: await resolveSandbox(payload),
    admissionStore,
    executionId: payload.turnId,
    sessionId: payload.sessionId,
    turnId: payload.turnId,
    registeredAt: payload.registeredAt,
  }),
  // Read the same closed admission and exact native result, without any
  // stream/admission mutations performed by a product polling wrapper.
  readReceipt: readExactRetainedNativeReceipt,
  prepare: prepareProductOutput,
  persistTranscript: persistStableAssistantRow,
  settle: settleProductRecords,
  finalizeBuffer: finishReplay,
  releaseLock: releaseProductLock,
})
```

Products own their storage, authorization, continuation policy, billing ownership, and file reconciliation.
Reserve each continuation atomically before dispatch and prevent new admissions after closure.
An expired owner lease may close only under the observer's terminal or absent-dispatch checks.
A dispatch that created no execution, because it failed before its send witness or the Sandbox answered the run with a 4xx (`isSandboxRunDispatchRefusal`), sets the admission's `dispatchRefusal`; the observer then settles it as failed on its first pass instead of waiting out the absent-dispatch deadline with the workspace held. An outcome the dispatch cannot prove, such as a 5xx or a lost connection, keeps that deadline.
Use one product finalizer for live and recovered output, including successful files from failed executions.
Promote files before deciding whether an answer contains visible output.

`prepare` and `settle` run outside enclosing Workflow steps so products can compose named steps without nesting `step.do`.
Their effects must be idempotent.
For an inline receipt, the step that observes a terminal state also writes it with `persistTranscript`, so a preparation failure retains the answer in chat history. For an oversized receipt, the native reference is checkpointed first and the complete body reaches `prepare` outside the step. This lets the existing artifact owner promote inline files before the transcript write. A promotion failure retains the complete native output and records no successful settlement or lock release.
`persistTranscript` without a message id must upsert the turn's one row. Product storage still owns its transcript row limit and artifact delivery; the Workflow byte budget is not permission to silently truncate that view. A view that cannot be stored must fail explicitly. Draft-only tool preview clipping remains a separate display/write-amplification policy and never applies to native terminal receipts.
Preparation and settlement receive the full receipt. If the final receipt exceeds 900 KiB, the returned `NativeCompletionWorkflowResult` contains its metadata plus `transcriptReference: { messageId, omitted: ['text', 'parts'] }`, pointing at the row that was already persisted. Small return values remain full receipts. Consumers that need the final body read their existing authorized transcript API; they do not treat an omitted body as an empty answer.
Unless it is woken, observation waits 5 s between passes for two minutes, 15 s until thirty minutes, then 30 s, so a turn can run for more than forty hours inside Cloudflare's 10,000-step instance limit.
The helper checkpoints transcript persistence, replay completion, and lock release.
Settlement may return a revised receipt when reconciliation discovers a terminal failure.
That receipt updates the assistant row before replay completion.
A rejected settlement leaves the lock held for recovery.

### Migrating to App 4 native completion

App 4 removes terminal receipt truncation and makes large Workflow output explicit. A direct completion adapter binds `readReceipt` to its existing exact observer using a closed admission and read-only admission methods. Do not call a polling wrapper that marks the replay buffer running or performs other product effects.

```ts
readReceipt: async payload => {
  const admission = await admissionStore.read(payload.executionId)
  if (!admission || admission.state !== 'closed') return null
  const observed = await observeNativeCompletion({
    source: await resolveSandbox(payload),
    executionId: payload.executionId,
    sessionId: payload.sessionId,
    turnId: payload.turnId,
    registeredAt: payload.registeredAt,
    admissionStore: {
      read: async () => admission,
      renew: async () => { throw new Error('Receipt replay cannot renew admission') },
      closeExpired: async () => { throw new Error('Receipt replay cannot close admission') },
    },
  })
  return observed.state === 'running' ? null : observed.receipt
},
```

Products that already wrap the native observer to remap native identities or add execution proof reuse that exact adapter with the read-only admission store. The shared `createNativeCompletionOwner` binds the native reader for ordinary consumers; a consumer supplying `workflow({ observe })` also supplies `workflow({ readReceipt })` for its custom projection.

An explicitly annotated Workflow return changes from `Promise<NativeCompletionReceipt>` to `Promise<NativeCompletionWorkflowResult<MessageId>>`. Narrow on the reference before reading the body:

```ts
const result = await runNativeCompletionWorkflow(options)
if ('transcriptReference' in result) {
  // Use the product's existing authorization and message lookup.
  const message = await readAuthorizedMessage(result.transcriptReference.messageId)
  if (!message) throw new Error('Completed transcript is unavailable')
  return message
}
return { content: result.text, parts: result.parts }
```

Preparation and settlement callbacks still receive `NativeCompletionReceipt` with its complete body. A direct caller of `boundNativeCompletionReceipt` must handle an oversized inline value as a reference/storage requirement; it must not assume the function can make arbitrary authoritative content smaller. It returns an in-budget receipt unchanged and throws above the aggregate serialized UTF-8 budget.

Reference recovery still needs the native body after transcript persistence, including a replay caused by a post-release trace/export failure. The native completed-turn owner stores identity-checked filesystem records, but this adapter promises no retention beyond the native sandbox/session lifecycle. A missing or modified body is an explicit recovery failure; it never authorizes another model run or substitutes the mutable transcript for native evidence.
