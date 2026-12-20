---
"@tangle-network/agent-app": patch
---

A handed-off turn whose request dies now has its answer written within about 25 s of its work ending, not about 120 s (Disco #1015). The answer to an operator-API turn of 35 s was written at 159 s: the Workflow renewed the admission's lease for 120 s on each observation of live work, then waited for that lease after the work ended.

The lease now means that a request is still projecting the turn. `createNativeCompletionOwner().register()` passes it as `projection` in its `handoffCompletion` options. The chat route renews it on each event it forwards and every 5 s while the box is quiet, and ends it when its stream ends. The lease lasts 20 s after the last renewal (`NATIVE_COMPLETION_PROJECTION_LEASE_MS`), and the Workflow's observation no longer renews it. The registration returns `renew()` for a product that projects the turn itself.

To adopt, forward the options: `handoffCompletion: options => args.handoffCompletion!(options)`. Without that line, the lease lapses 20 s after registration, so a dead request's answer still arrives on time. A live request on a longer turn then races the Workflow to write it.

The request's early release (`projectionEnded(true)`) now writes the answer only if it closed the admission itself. Before, an early release that ran after the Workflow closed the admission could overwrite the transcript the Workflow had prepared or settled.
