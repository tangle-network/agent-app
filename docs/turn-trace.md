# One trace per turn

Where a customer's wait goes: every turn records one trace whose child spans cover its wall time, on the Router lane and the sandbox lane.
`@tangle-network/agent-app/turn-trace` owns the recorder, the Router `Server-Timing` reader and the Intelligence sink (one OTLP POST per turn, in agent-runtime's attribute vocabulary; it imports no other package, because the agent-runtime root pulls the sandbox SDK's `viem` import into a Worker bundle).
`createChatTurnRoutes` owns the turn, so it creates the trace and records admission and persistence itself.

## The trace

The trace id is the turn's execution id with each character outside `[A-Za-z0-9_-]` replaced by `_` (`turnTraceId`), because the Router drops any other `x-tangle-trace-id`.
Every Router request and every Sandbox call of the turn sends that id, so a Router dispatch row, a Sandbox API record and the turn's spans join on one value.
For Router model requests, `tracedModelFetch` also sends W3C `traceparent` with the same `otlpTraceId(trace.traceId)` the turn exporter uses and the current `model.call` span ID as parent. Each HTTP retry gets its own parent span. Existing request headers, including `tracestate`, retain fetch's Request-versus-init precedence. Router spans can therefore join the app's actual span tree; the logical correlation header remains available for dispatch lookup.

```text
agent_app.turn                       wall time of the turn; coverage and time per kind as attributes
├─ admission.*                       parse, authorize, model_policy, prepare, lock_warm, history, lock, history_recheck, persist_user, gate, before_turn, stream_setup, produce
│  └─ admission.running_probe        under history: the turn buffer's running index, read only when it decides a retry
├─ model.call                        one per Router request
│  ├─ network                        wait for headers, less the Router's server time
│  ├─ router.pre_upstream            Server-Timing upstream_start
│  ├─ router.upstream_wait           Server-Timing upstream_headers
│  └─ model.stream                   headers to the end of the body
├─ tool.call                         an app tool, sandbox_exec or sandbox_run
│  ├─ sandbox.claim                  the box a tool call waited for
│  └─ sandbox.exec                   the command, sent with the turn's trace id
├─ produce.setup                     the product producer's own time before its first event: its keys, reads, prompt, a box it resolves itself
├─ produce.settle                    after its last event until its stream ends: the cleanup it runs before returning (revocations, a charge)
├─ sandbox.preview                   previewWorkspaceSandbox: the box and its egress policy read beside authorize, before anything may be woken
├─ sandbox.claim                     ensureWorkspaceSandbox: its steps are children (credentials, preview, get_running or list_running, egress, liveness, finalize, resume, create, wait_running)
├─ completion.admit | .workflow | .handoff   createNativeCompletionOwner: the durable admission row, the Workflow's creation, the route's hand-over
├─ sandbox.lease.*                   the foreground provisioning lease a product's single-flight takes: inspect, acquire, release
├─ sandbox.spend.*                   the spend seam around the claim: before_provision, observe
├─ sandbox.prompt                    the in-box lane
│  ├─ sandbox.transit                SDK, API, orchestrator and host hops that no sidecar phase holds
│  ├─ sidecar.<phase>                agent_run_start, harness_spawn, harness_ready, first_model_request, first_upstream_byte, first_text
│  └─ sandbox.generation             first visible text to the end; the box agent's tool.call spans are inside it
└─ persist.*                         the assistant row and the turn buffer
```

`summary.firstVisibleMs` (root attribute `tangle.turn.first_visible_ms`) is the latency headline: from the request to the first reasoning, tool activity or answer output the member can see, including admission and the box or Router.
`createChatTurnRoutes` marks it on either lane; a product that owns its turn calls `trace.markFirstVisible()` on its first visible output.
`summary.firstTextMs` (`tangle.turn.first_text_ms`) is the second line: request to first answer text. Its meaning is unchanged; reasoning and tools never mark first text.
The lifecycle's `firstVisibleMs` and `firstTextMs` start later, at `onTurnStart` after admission. `admissionMs` records request receipt to that start on completion/error and start receipts; start receipts also expose `requestReceivedAt`. Add `admissionMs + firstVisibleMs` for request-origin visibility. Record these in `rollout_turn_timing` (the cohort a guard filters on goes in `arm`; an experiment's assignment goes in `variant`, never in `arm`); the rollout store reports `first_visible_p50_ms` / `first_visible_p90_ms` alongside answer-only `first_words_p50_ms` / `first_words_p90_ms`.
For an existing timing table, apply `ROLLOUT_TURN_TIMING_FIRST_VISIBLE_MIGRATION_SQL` from `/rollout/d1` once through the product's migration runner before using the new writer. Existing rows stay NULL; a new table uses `ROLLOUT_TURN_TIMING_SCHEMA_SQL`. Before adopting the ruler writer on an existing table, apply `ROLLOUT_TURN_TIMING_RULER_MIGRATION_SQL` once through that same runner for nullable `admission_ms`, `model`, `revision` and `arm`. Products derive model/revision/arm from authenticated server context and pass them to `TurnTimingRow`; the shared route does not trust a browser arm. `assignRolloutArm(turnId, treatmentPct)` supplies a stable control/treatment assignment when the product needs a percentage experiment, and the product records it on the row and trace root (`tangle.rollout.arm`).
The store fills what the product's row omits from what `createChatTurnRoutes` measured for the same `turnId` (the lifecycle's `turnStreamId`) in this isolate: `admissionMs`, `firstVisibleMs`, `firstTextMs` and the served `model`, on every lane, so a writer that records only lane and first words still gets first visible after a version bump. It writes only the columns the table has (read once per isolate with `PRAGMA table_info`), so a table missing a migration keeps recording instead of losing every row (Tax's 0022 table had no ruler columns). `revision`, `arm` and `variant` stay the product's. `createD1TurnTimingStore({ db, measuredFacts: false })` writes only the row's own values.
For native timing transfer, the canonical schema also stores nullable `request_received_at`; existing tables apply `ROLLOUT_TURN_TIMING_REQUEST_ORIGIN_MIGRATION_SQL` once through their product migration runner. Historical origins stay NULL. `recordFacts` uses this exact origin with the turn stream id to accept later genuine first-visible/text observations without changing the final receipt. See [native completion](turn-observation.md#native-chat-completion) for durable ownership and write order.
`measureRequestOrigin({ rollout, lane?, revision?, since, until? })` selects persisted terminal rows by original `request_received_at`, from inclusive `since` to exclusive `until`, ordered by newest request receipt. A request that settles after the window still belongs to its request window once its terminal row exists. One shared percentile calculation spans all selected lanes. It sums `admissionMs + firstVisibleMs` only when both are known and reports raw failed count and denominator separately from unknown admission/visibility/text/model/lane/revision coverage. Omit `revision` for every revision; pass `null` for unknown revision only.

Rows with NULL request origins cannot be assigned to that request cohort. The separate `unassignedOrigins` bucket reports their count and raw failed count using the settlement `at` window, explicitly labeled `settled-at`; these rows never enter the request-window failure denominator or percentiles. Each population independently reports truncation beyond its newest 20,000 selected rows. Existing tables apply `ROLLOUT_TURN_TIMING_REQUEST_WINDOW_INDEX_MIGRATION_SQL` through their product migration runner after the request-origin column exists; new tables include its two indexes. These indexes bound reads to the selected epoch range and avoid a temporary sort for all-lane and selected-lane reads. Revision filtering can examine additional rows inside that range; the output limit does not claim a maximum number of rows read.

Neither population establishes coverage of pre-admission or missing-persistence attempts, and terminal-only results remain incomplete while matching requests are still running. `measureStage` keeps its settlement-time selection, lifecycle-relative percentiles and stricter missing-first-text failure rule unchanged. Historical request origins remain NULL; no backfill guesses them.
`summary.dispatchMs` is request to the first `model.call`: the wait the app owns before the model can start. `summary.admission` holds each `admission.*` span's duration by step (`authorize`, `history`, `lock`, `persist_user`, `gate`, `before_turn`, `produce`, ...), so the `agent_app_turn_trace` log line and the lifecycle `trace` name where admission went on every turn. `summary.inputTokens` and `summary.cachedInputTokens` sum the prompt tokens of every model call and the share the provider served from its prompt cache (the Router's `prompt_tokens_details.cached_tokens`, also on the `model.call` span as `gen_ai.usage.cache_read.input_tokens`). A Router turn keeps its prompt prefix byte-stable with `composeRouterTurnPromptSections`: per-turn sections go in `context`, everything else in the profile prompt or `stable`. Under a test runner (Vitest, Jest, `NODE_ENV=test`) the composition throws when the authored prefix carries a clock to the minute or repeats one of the turn's `context` sections (`perTurnPrefixBytes`), so an app's own tests catch a leak; production turns never run the check, and `checkStablePrefix: false` turns it off.

`summary.d1Queries` (root attribute `tangle.turn.d1_queries`) counts round trips through `withD1LimitAlarms`: batch is one, each first/all/raw/run is one, including failures. Chat routes isolate the counter per turn through AsyncLocalStorage; custom turn owners pass their scoped counter to `createTurnTrace({ d1QueryCounter })`. Read [the wiring contract](../README.md#shared-turn-defaults) for runtime and observation boundaries.
The prompt trace also projects the sidecar report's bounded startup `spans` as `sidecar.<name>` children of `sandbox.prompt`, preserving their durations on the same phase-offset origin. Invalid or out-of-window spans are ignored.

`summary.coveragePct` is the share of the turn's wall time inside at least one child span.
`summary.byKind` credits each instant to the deepest open span's kind (`admission`, `router`, `model`, `network`, `tool`, `sandbox`, `persist`, `other`), so it sums to the covered time, and `largestGapMs` is the longest stretch with no span open.
A span records metadata only: ids, durations, status codes, model names and token counts; never a prompt, an answer or a tool argument.

## The claim of a reused box

A reuse asks the platform for the box last used under that name (`sandbox.ensure.get_running`), and lists every running box (`list_running`) only when that id is unknown, gone or renamed. One found stopped is resumed at once, with neither list. The id is remembered in `reuseState`: the runtime's cache keeps it 15 minutes, and `createD1ReuseStore(env.DB)` (table `REUSE_STATE_TABLE_DDL`) until the box is replaced, which is what a product whose chats come hours apart needs.

To claim sooner, start `previewWorkspaceSandbox` once the caller is identified and `ensureWorkspaceSandbox(shell, { preview })` in `afterAuthorize`, once they are allowed. The preview only reads, so a refused turn wakes and charges nothing. When the turn's model key is still being made, give the shell `providerAtCreate`: only a new box waits for it.
For ten minutes after a check passed on a box, the same reuse skips it: the exec probe (`liveness`), the egress read, the runtime environment push and the deferred-corpus marker read.
A request is not promised the isolate that served the last one (eight consecutive Legal turns found no check from the turn before), so the box id and its checks are also kept in the Workers Cache API under the box name (`SandboxRuntimeConfig.reuseState` replaces it; `null` keeps them in the isolate): one read when the isolate has not seen the box, a write only when a check changed.
The checks belong to the box's identity, its `startedAt` and `filesystemIncarnationId` (the Sandbox API reports no `startedAt` today); a box that is not running when read, a resume, a delete and a failed probe forget them.
A `strict` or `blocked` egress verdict stands in for the read only when the reuse sends the box no credentials: a changed runtime environment, or a shell `bootstrap`, waits for a fresh read.
The spend gate (`sandbox.spend.before_provision`) and the box report (`sandbox.spend.observe`) run when the exec probe runs, and before any create, resume or restart.
`sandbox.claim` carries `sandbox.probe_trusted` when the probe was skipped.
A product whose first call on that box fails calls `dropTrustedBox(box)`; `true` means the ensure had skipped the probe, so it ensures once more and the second ensure checks everything.
`streamSandboxPrompt` does this itself when a prompt fails before its first event.
`reuseWorkspaceSandbox` is the ensure that never creates, resumes, restarts or deletes; a product's single-flight passes it as `reuse`, so a turn on a running box takes no lease and an ensure that needs a lifecycle step takes it as before.

## Wiring a product

1. `createChatTurnRoutes` exports every turn by default, from agent-app 0.60.221: with no `turnTrace` option its sink is `createIntelligenceTurnTraceSink({ project: projectId })`. Pass `turnTrace: { labels }` to label the root span, or `turnTrace: { sink, labels }` to send the trace elsewhere; `turnTrace: false` is the only opt-out, and `agent-app-signoff defaults` fails it until the app's `signoff.config.mjs` gives the reason. Every turn also writes one `agent_app_turn_trace` JSON log line (`firstVisibleMs`, `firstTextMs`, `coveragePct`, `byKind`, `largestGapMs`, `toolCalls`, `otlpTraceId`), so a host's Workers Logs hold the numbers without Intelligence access. The sink reads the Sandbox product key from the first of `SANDBOX_PRODUCTION_API_KEY`, `TCLOUD_SANDBOX_API_KEY` and `SANDBOX_API_KEY` that is set (Legal's Worker `TANGLE_API_KEY` was refused with HTTP 401, so a refusal is a console warning, not silence), and every failure (no key, a non-2xx answer, a rejected span) is a console warning unless `onError` takes it. The route runs the sink under `waitUntil` after the lifecycle hooks and after the turn lock is released, so a slow collector never holds the next send; `lifecycle.onTurnComplete` and `onTurnError` also receive `trace` (the summary). Follow-up work that only decorates a finished answer belongs in `lifecycle.afterSettle`, which runs under `waitUntil` once the assistant row is persisted and the lock is released: Legal's model-written checklist moved there from the producer's stream, where it held the lock for 8.8 to 19.6 s after the answer. That work records its own trace with `createTurnTrace` and sends it to the same sink, because this turn's trace has ended.
2. Pass `args.trace` to what the turn runs: `createRouterTurnProducer({ trace })` or `runRouterTurn({ trace })`, `streamSandboxPrompt(..., { trace })` and `ensureWorkspaceSandbox(..., { trace })`. A product that calls `box.streamPrompt` itself sends `traceId: trace.traceId` with the prompt and wraps the stream in `traceSandboxPromptEvents`. A call that gets no trace records nothing, and the turn's coverage says so.
3. A product that owns its turn without `createChatTurnRoutes` (a Durable Object turn) calls `createTurnTrace({ startedAt, executionId })`, records its own admission spans with `trace.record`, passes `trace` to `runRouterTurn`, and sends `trace.finish()` to the same sink.

Admission's serial reads are the history, the turn lock, the history recheck under the lock, and the user-row insert.
`admission.lock_warm` runs alongside the history read and ends when the lock's Durable Object answers; on a thread's first turn it holds that object's creation, which `admission.lock` then waits out.
The running-index read under `admission.history` runs only when its answer can change the turn: no client `turnId`, an assistant row trailing the thread, and the user row behind it repeating this content.
`produce` and the seams see `userMessageInserted: true` when this turn's insert created `userMessageId`, so a gate that refuses an already-answered retry skips its own read for a fresh row.

`afterAuthorize` starts a turn's box, keys and session as soon as `authorize` and the model policy admit it, so `sandbox.acquire` begins beside `admission.history` and the lock instead of after `admission.produce`.
The work it starts is never awaited by the route; a turn that ends before `produce` (a held lock, a changed history, a gate's answer) calls the release function the seam returned.

`authorize` receives the turn's `trace` and the `admission.authorize` span, and `beforeTurn` receives the `admission.before_turn` span as its second argument; a product records its own steps with `trace.measure(name, 'admission', work, undefined, span)` so each wait inside the seam is named and nested.

A turn handed to a durable owner with `handoffCompletion` ends its trace when this request's live projection ends, and the route exports it then (`tangle.turn.handed_off`), failed only when the projection saw an error; the owner settles everything else and never needs `args.trace`. A `contextGate` that answers `{ proceed: 'handoff' }` ends the trace at the gate the same way.
Sandbox SDK 0.62.2 sends `traceId` on `exec`; an older SDK ignores the field, and the prompt path has sent `traceId` since 0.60.

## Reading a turn

One id finds the turn in every store.
The trace id is `turnTraceId(executionId)`; the OTLP trace id Intelligence stores it under is `otlpTraceId(traceId)`.

| Where | How to read it |
|---|---|
| The turn's owner | the turn receipt (the stream's `turn` event, after any progress events) names `traceId` (the OTLP id) and `traceUrl`; `routes.trace` serves it, below |
| The turn response | `Server-Timing` on a turn sent without the progress-first header: `admission` (request to stream) and each `admission.*` span in start order, so `curl -sD - -o /dev/null` names where admission went; a progress-first stream reads the same spans from the sink |
| Inside the turn | `args.trace.spans()` returns the spans recorded so far, so a product's own log line can carry the route's admission steps |
| Tangle Intelligence (spans) | `GET /v1/traces/<otlpTraceId>/spans`; the root span `agent_app.turn` carries `tangle.trace_id`, `tangle.turn.coverage_pct`, `tangle.turn.wall_ms` and `tangle.turn.<kind>_ms` |
| Router dispatch audit row | `GET /api/admin/provider-dispatches?trace_id=<traceId>` (the admin-cli service identity); every model request of the turn, and every model call the box agent made, carries it |
| Hospitality | the turn's `web_turn_timing.record` JSON (`traceId`, `trace`) and its `hospitality_web_turn_timing` line |
| Workers Logs | the `agent_app_turn_trace` line every `createChatTurnRoutes` turn writes: `project`, `executionId`, `otlpTraceId`, `failed`, `handedOff`, then the summary (`firstVisibleMs`, `firstTextMs`, `dispatchMs`, `admission`, `inputTokens`, `cachedInputTokens`, `wallMs`, `coveragePct`, `largestGapMs`, `byKind`, `modelCalls`, `toolCalls`) |
| Legal | the `legal_turn_trace` log line (wall time, `coveragePct`, `byKind`, `largestGapMs`) |

When a live request fails, the same log entry includes `failedTimeline` even if the trace upload later fails.
`startedAt` is the Worker’s turn start in Unix milliseconds. Each row in `spans` gives a fixed phase label or a generic span kind and two offsets from that start, `startMs` and `endMs`.
Rows retain the recorder’s start order. Times are rounded to milliseconds, so equal offsets do not establish an order. Spans can overlap.
`clipped` marks a span that crosses a request boundary. `unfinished` marks one still open at settlement.

For traces longer than `limit` (64 rows), the log selects the first and last 32 by start time.
`omitted` counts recorded spans left out of this view, including invalid intervals and spans wholly outside the request. The existing top-level `dropped` counts spans the recorder refused.
A failed upload alone does not trigger this field. The timeline describes the request’s projection, which may finish before a durable owner settles the turn.

## The owner's view

A member hill-climbs their own product from their own turns, so the route serves each turn's trace to whoever may read its thread.
The turn receipt `{ type: 'turn', turnId, traceId, traceUrl }` names it; `traceId` appears whenever the turn exports, `traceUrl` when the route can read the trace back.
`traceUrl` is the turn's path plus `/turns/<execution id>/trace` (`/api/chat` gives `/api/chat/turns/tax-agent%3A<thread>%3A3/trace`); mount `routes.trace(request, { turnId })` there, since a receipt names the URL whether or not the product serves it, and the execution id names the turn in history as well as live.
The route takes the thread from the execution id (`deriveExecutionId` must reproduce it), runs the product's `authorize` as `running` on that thread, and answers OTLP JSON with `Cache-Control: private, no-store`.
A refusal other than 401 or 5xx, an id of another project and a trace not exported yet all answer 404, so a non-owner learns nothing about whether the turn exists; Intelligence not answering is 502.
The default reader, `createIntelligenceTurnTraceReader({ project })`, reads `GET /v1/traces/<otlpTraceId>/spans` with the key the default sink sends; a product with its own sink passes `turnTrace: { sink, read }` built from the same options.
It returns only spans under this package's `turn-trace` scope beneath a root whose `tangle.execution_id` is this turn: another exporter's spans in the same trace and tenant (a box agent, the Router) can hold prompt or answer text, and the turn exporter writes metadata only.
It also leaves out each failed span's error text (`error.message` and the status message): a thrown error can quote a prompt, an answer or a query's parameters, so a failed span keeps only its error status, and the root keeps `tangle.turn.failure_code`.
The scope is read from the stored attributes, so an exporter holding the app's ingest key could claim it; today only the app's own sink holds that key.
In the browser, `TurnTraceButton` (put it in `ChatMessages`' `renderExtras` or a product's message row) opens `TurnTraceDrawer` from `/web-react`: the turn's summary, the host's own facts when it passes `renderFacts` (it reads the root's labels from `trace.attributes`: checks, scores, costs), its span waterfall (charts `FlowWaterfall`; pass sandbox-ui's `traceSpanMark` as `renderIcon` for brand marks) and Download OTLP.
The summary's "in all" is the drawn root, the whole the waterfall shows; a host that adds lanes outside its own wall time (a browser click before it, a Workflow tail after) gets a longer root, and the summary names the host's part separately (`turnTraceSummary`).
For a turn in history, `turnTraceUrlForMessage(turnPath, message.id)` gives the same URL from the assistant row's id; `turnTraceFlow` is the projection the drawer draws.

## Limits

- A trace is exported when the route's drain finishes, or for a handed-off turn when its live projection ends. A host that cancels the invocation first loses it: Legal's sandbox lane turn that outlived its invocation (330 s, `waitUntil() tasks did not complete ... cancelled`) exported nothing, and no lifecycle hook ran for it either.
- `sandbox_exec` and the sandbox prompt are timed from this side. The SDK's `onTiming` is per client and its entries carry no trace id, so a tool call's network and server time are not split yet; `sdk.request` timing needs `traceId` on `SdkTimingEntry` in the Sandbox SDK.
- Coverage counts any span, including one a product names `other`. A product that does not pass `args.trace` to its producers shows a low coverage rather than a made-up span.

## Rollout evidence decisions

`decideRollout` measures the current declared stage for holds, narrowings and widenings. A narrowing remains allowed even if measurement fails. A finite kill-line breach returns `refused` with `recommendation: 'narrow'`; insufficient samples or missing metrics return `undecided` with `recommendation: 'hold'` and `turnsNeeded` per lane. Structural violations still recommend `refuse`.

A hold (the deploy keeps the value) given `liveSince` judges only turns served since the deployed commit went live: `measure` receives `{ since }`, and a breach refuses only when the measurement's `window.from` is at or after it. A breach on a window that starts earlier or states no start, such as a fixed 7-day window that ignores `since`, is `undecided` with `recommendation: 'narrow'`, so a deploy that keeps the list is never refused on turns the previous deploy served (Legal's QA stage, run 39714417347: 7 of 89 Oct 20 turns failed, none since). The CLI sets `liveSince` to the commit time of `--base`. The D1 store's `measureStage({ since })` reads only rows at or after `since` and reports it as `window.from`.

A measurement can name its stage lane with `lane` and additional comparator floors with `sampleRequirements: { sandbox: { samples, minSamples } }`. The stage's `minSamples` still applies. Legacy minimum kill lines whose metric names end in `samples` are also treated as evidence floors. The CLI prints `UNDECIDED` and remaining turns, exits 3 for a widening short of evidence, 1 for refusal, 0 for allowed changes or undecided holds, and 2 for usage errors. An undecided hold can ship the migration and instrumentation needed to gather its evidence. Its durable decision record includes the measurement for a hold as well as a widening.

Rollout measurement is bounded by `measurementTimeoutMs` on `decideRollout` or the CLI configuration. The instrument receives an abort signal and should forward it to its reads. If it still does not settle, a narrowing returns allowed with the observation error; other changes remain undecided. The CLI finishes after flushing its recorded decision even if an instrument ignores cancellation. The D1 store includes its selected `lane` in each measurement, so deficits retain the actual lane name.
