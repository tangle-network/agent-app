# CUSTOMIZE.md — fill this project, in order

Customize the agent's data and credentials, then use the generated React
workspace. The server vertical and frontend assembly already exist. Local
injected-producer tests are not a substitute for a live model turn.

## Turn an answer into a reviewed copy

With `--intent`, the app starts from your prompt and the public question and
action in `task.json`. Run `node --experimental-strip-types scripts/check-journey.mjs`
before installation. After installation run `pnpm test` to check two accounts
and an unrelated user against the Worker and real migrations. These use zero
model calls. Deploy with all migrations applied.

By default the author may edit and download a private copy. For one designated
reviewer, keep `review` enabled in `task.json`, verify the reviewer's account
in this deployment and set **both** server bindings in your deployment settings.

- `REVIEWER_USER_ID` is the exact authenticated account ID, never an email from a message.
- `REVIEWER_NAME` is the public name the author will see before consenting.

The reviewer's home page is **Review inbox**. Only the copy the author confirms enters
that queue. A change request goes back to the author on this conversation.
The author can revise and resubmit, and only a decision on the current version
counts. The server refuses a changed recipient. Review existing work before
rotating the reviewer. For multiple organizations replace this single recipient
with an authorized directory and use your product's membership rules.
Connect domain-specific actions to your authorized server routes. A completed
review never submits a filing, charges a card or sends email on its own.

## Record a review

Use `pnpm check:journey` for an offline check. The recording below sends
real turns to the configured app and makes real decisions in the review inbox.
Use a separate QA deployment with spending approval, synthetic evidence and
two dedicated accounts. Confirm that `REVIEWER_USER_ID` belongs to the second account.

1. Edit `journeys/review.example.json` for this product. Write the author's
   opening and correction yourself. Include verifiable facts in `mustInclude`,
   a unique detail to remove, a review request and an expected revision.
2. Supply `JOURNEYS_BASE_URL` and the four account variables named in
   `journeys.config.mjs` via the private QA environment. Set `JOURNEYS_OUT`
   to a private output folder. Keep `JOURNEYS_STATE_DIR` outside the checkout.
3. Run the first command pair below, inspect the request for changes, then
   continue with the same case, deployment, accounts and run ID.

```sh
pnpm exec playwright install --only-shell chromium
pnpm record:review --case journeys/review.example.json --run invoice-42 --until changes
pnpm record:review --case journeys/review.example.json --run invoice-42 --resume
pnpm exec agent-app-journeys index "$JOURNEYS_OUT"
```

Use `--webm` on both recording commands for native video without ffmpeg.
[The session runner](https://github.com/tangle-network/agent-app/blob/main/docs/journeys.md#resume-a-journey) signs in afresh
for each role and checks saved state before continuing. A conflicting or
unverifiable write stops the run. Inspect the record before retrying.
Use a fresh ID for a new attempt. Keep recordings private until reviewed.

Pause the recording on each person's return, with captions hidden. From the
screen alone, explain who changed what and why the decision changed. Quote
the finding separately from the source title. Read the next button label
alone, predict its effect and compare it with the next frame. If you need
the script, rewrite the unclear line and repeat the same case.

Inspect the visible turns, reviewer's access, omitted detail, correction and
downloaded bytes. Compare the same case before and after each change. Extend
`journeys/review.mjs` with checks for the quality of your product's decision.
A passing receipt proves the handoff and specified facts. It cannot judge
the rest of the answer.

## Start with one interrupted task

Before naming controls, write down the person’s decision, one familiar record and the result they should find when they come back. Compare two layouts using the same busy record on a phone. Keep the shared workspace and change what the person sees first. Use [the worked examples](https://github.com/tangle-network/agent-app/blob/main/docs/product-surfaces.md#before-choosing-a-visual-theme) and the [design bible](https://github.com/tangle-network/brand/blob/main/docs/design-bible.md#what-makes-it-ours) to choose.

## ① Identity — `agent.config.ts` + `prompts/system.md`

Discovery: **Whose job does this agent do, in whose voice, under what hard rules?**

- [ ] Set the name in `agent.config.ts` and `web/index.html`. Set the product mark in `web/product.tsx` once for both desktop and mobile.
- [ ] Keep the `startupRecovery` plugin in `vite.config.mjs` and serve its same-origin startup assets. Only allow automatic recovery on read-only entry routes. The starter allows one retry at `/`.
- [ ] Rewrite `prompts/system.md` as the real persona: role, voice, remit, and hard rules. State intents, not tool or installation scripts.
- [ ] Keep the grounding rule: never fabricate; cite a record or NOT ON FILE.

## ② Model + harness — `agent.config.ts`

Discovery: **Which real model answers, on which harness?**

- [ ] Set `model.default` to a model your Tangle Router key can reach.
- [ ] Set `gateway.maxProviderInputTokens` to its full input limit, including retained tool and sidecar history.
- [ ] Choose a compatible harness. Vendor-locked harnesses must use their provider's models.
- [ ] Review the optional `MODEL_NAME` override. Detached automatic failover is disabled; fallback candidates require a separately verified non-admission/reconciliation policy.
- [ ] Keep unavailable model, effort, profile, and plan-mode controls hidden. Add a display catalog and real callbacks only when your server can honor them. Resolve prompts, tools, permissions, connections, resources, and backend policy server-side. Profile authoring belongs in settings, not a new composer picker.

The existing per-turn model/effort wire remains available. The template does
not manufacture a browser catalog or silently add a model-selection endpoint.

## ③ Infrastructure — `wrangler.toml` + `.dev.vars` + `migrations/`

Discovery: **Where does this app live and what may it spend?**

- [ ] `wrangler d1 create <name>` and set `database_id` in `wrangler.toml`.
- [ ] Copy `.dev.vars.example` to `.dev.vars`. Set a fresh `BETTER_AUTH_SECRET`, `TANGLE_API_KEY`, `SANDBOX_API_KEY`, and `SANDBOX_GATEWAY_URL`. Never commit credentials.
- [ ] Give `TURN_STREAM_AUTH_SECRET` a separate random value of at least 32 characters locally and set it with `wrangler secret put TURN_STREAM_AUTH_SECRET` in production. Run `CANARY_URL=https://your-app.example pnpm check:chat` to verify a signed read without creating a user, thread or model request.
- [ ] Keep `BETTER_AUTH_URL` equal to the Worker origin. The frontend and API use the same origin and cookies.
- [ ] Run `pnpm db:migrate:local` for auth, chat, turn buffer, API keys, usage, claims, and spending reservations.
- [ ] Upgrading an existing app: apply `0002_agent_gateway.sql` and `0003_gateway_reservations.sql` as needed. Add `sandbox_prewarm_claims` in a new migration. Never edit an already-applied `0001_init.sql`.
- [ ] Keep R2 disabled unless the product needs object storage.

## ④ Build and use the workspace

Discovery: **Does the public-package frontend work on the real Worker origin?**

- [ ] Run `pnpm build`. Worker and DOM typechecks are separate; Vite emits `dist/client`.
- [ ] Run `pnpm exec wrangler deploy --dry-run` to check the Worker bundle without deploying.
- [ ] Before `pnpm deploy`, export `CANARY_URL` (the deployed origin), `CANARY_EMAIL` and `CANARY_PASSWORD`. Signoff checks both turns on the Worker with local protocol peers. The served app must accept the member and return its thread listing.
- [ ] Run `pnpm dev`, open the Worker origin, sign up, open History, create a conversation, and retain its `?threadId=...` URL.
- [ ] Confirm desktop and mobile navigation, sign-out, fresh login, and reopening a saved thread after a local Worker restart.

Wrangler's custom build runs the same frontend compiler for development and
deployment. Refresh the browser after a rebuild. Do not point assets at source
TSX, add a second auth origin, or introduce an HTML fallback over `/api/*` or
`/v1/*`. `web/styles.css` imports `@tangle-network/agent-app/tailwind.css`, which
carries the shared styles and the sources for the installed Agent App,
sandbox-ui, and ui distributions. Keep that standalone setup; do not add
`node_modules` `@source` lines or a repository-local Tailwind alias.

## ⑤ Give the workspace its product identity

Discovery: **What product behavior belongs beside the maintained workspace?**

- [ ] Keep `AgentWorkspaceLayout` and the existing full `SessionHistoryPanel`. Do not add a second History surface or a local sidebar.
- [ ] Keep native thread links and real session/auth callbacks in `web/App.tsx`. The server remains authoritative after a reload.
- [ ] Keep the transcript full-space, with no repeated title row.
  Titles belong in History and the document title.
  The shared shell owns the mobile header, navigation drawer, and account menu.
  Do not add a second mobile bar or header inset.
- [ ] Configure `workspaceTools` in `web/workspace-tools.ts` when the product has authorized tool APIs.
  The shared companion supplies tabs, the expander, and remembered selection.
  Keep the list empty until file viewing, terminal connection, or preview is supported.
  The default conversation uses the full available space.
- [ ] Keep `settingsHref={null}` until the product provides Settings.
  Then pass its real route or `onSettingsClick` callback.
- [ ] Keep `ChatComposer`, `ChatMessages`, `streamChatTurn`, and the shared interaction cards. Their current callbacks target the existing routes.
- [ ] Keep the inline/sandbox upload adapter in `web/uploads.ts`. `ChatComposer.onSendParts` matches `/api/chat/upload`; `EntryComposer.uploadUrl` and `useComposerAttachments` expect stored attachment descriptors instead. Do not silently reinterpret those responses or change storage behavior to make a different UI fit.
- [ ] Add uploads, mentions, integrations, profiles, thread mutations, or plan controls only through real supported product contracts. No empty catalogs, placeholder URLs, or no-op callbacks.

Use the [product surface guide](https://github.com/tangle-network/agent-app/blob/main/docs/product-surfaces.md) for records and settings.
When model and effort selection are available, place one
[AgentSessionControls](https://github.com/tangle-network/agent-app/blob/main/docs/ui-picker-canon.md) in the composer.
For authorized integrations, see `@tangle-network/agent-app/integrations-react`.
Use the [default workspace](https://github.com/tangle-network/agent-app/blob/main/examples/default-workspace.md) for pane headers and workbenches.

## ⑥ Prove the real loop and extend through seams

Discovery: **Does a real message round-trip through a real sandbox and survive reload?**

- [ ] Complete a real model turn, inspect streamed text and tools, then reload the persisted transcript, typed parts, and usage. A second turn must continue the same session.
- [ ] Close the tab mid-turn and reopen the thread. Verify actual buffered replay and persisted results on the target deployment. Do not infer this from an empty-thread browser proof.
- [ ] Create a key through `/api/keys`, call `/v1/agents/<slug>/chat/completions`, and open the returned `X-Tangle-Thread-Url`. Finite-cap keys still require backend spending enforcement; the existing remote adapter rejects capped execution before compute.
- [ ] For saved artifacts, verify actual bytes through an authorized product reader. `/api/files` is metadata only, not a download route.

Use `onTurnComplete` in `src/chat.ts` for billing/audit/title extensions and
`transformFinalText` with `/redact` for persistence scrubbing. Structured writes
use schema-validated tools, not prose parsing. Team support uses `/teams` and
`createChatTables({ workspaceTable })` with a new migration.

## ⑦ Record verification honestly

Run `pnpm build` and `pnpm test`. The generated test suite uses real migrations,
auth, routes, persistence, and replay with one fake sandbox producer. The parent
repository's packed gate additionally exercises real local Worker/D1 auth and
thread persistence in Chromium, including a process restart, without model calls.

Record local build, injected-producer, browser/D1, hosted, live-model, and live
reconnect results separately. An unrun hosted/model proof stays unrun. Deploy
and apply remote migrations only after the product is configured and verified.

## External-agent onboarding

- [ ] Fetch `/agent-setup.md`, `/llms.txt`, `/llms-full.txt`, `/agent-api.md` and
      `/.well-known/tangle-agent.json` without a cookie. Check the configured public origin.
- [ ] Use `/?view=api-access` as a new and existing owner. Issue a read-only
      expiring key, discover its workspace, revoke it, and confirm 401.
- [ ] Grant run access deliberately; verify read-only, cross-owner and capped
      requests fail before execution. Operator work uses deployment credentials.
- [ ] Submit one client-generated UUID, repeat it after an ambiguous response,
      and verify one persisted turn. The start answers while the turn runs; follow
      it with `?wait=25`, then read its settled state and actual output.
- [ ] Configure product-owned safe artifact adapters when needed. Verify bytes
      and hashes rather than filenames; unsupported capabilities must stay absent.
- [ ] Exercise a pending owner decision; an external key cannot decide it.

External-agent execution is disabled by default (`OPERATOR_RUN_ENABLED="false"`).
Account signup and an account owner selecting a scope do not authorize spending
the deployment payer’s funds. Before explicitly enabling `"true"`, the deployment
payer must review signup/access controls, funding and admission policy. Read-only
keys continue to work. Previously issued run keys are denied while disabled.

All browser and API turns use the shared `TurnStreamDO` workspace lock. Configure
`TURN_STREAM_AUTH_SECRET` in local development and production; missing lock
configuration fails closed before model work. Apply the Wrangler Durable Object
migration when upgrading. A stuck lock needs reconciliation of the existing turn,
not an automatic retry of uncertain effects. Draft text is not terminal evidence.

Detached execution disables automatic model failover: losing observation before
visible output does not prove the previous backend refused its work. A real
backend result/done is required to release the workspace lock and interpret the
stream status as terminal. Transport loss or EOF retains unknown state and the
lock until an operator reconciles the exact backend execution.

### Recovery after lost observation

A workspace conflict names the original backend execution and thread. The
scaffold does not automatically release an uncertain detached execution or
provide an external-agent recovery endpoint. A production recovery adapter must
query that exact backend execution (a missing box, empty transcript or elapsed
time is insufficient), then use `/turn-stream`’s `releaseDurableTurnLock` with
the held executionId and lockId. Its authorization remains deployment-owned.
This is a supported typed adapter requirement, not database surgery or automatic
resubmission. Retained operator UUIDs continue to identify their original work.


The workspace prewarm route wakes its single-flight lock on page-open and
composer focus, including Router-only turns; Router warm does not provision a
box. Apply all `migrations/`, including warm receipts, before deployment.
Set `D1_REGION` beside the database configuration to match the primary's region.
It is the one setting used by chat and prewarm for new lock channel placement;
existing channel locations and IDs do not change.
