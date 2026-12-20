# Customize a chat agent-app

This project composes the shared chat application shell from `@tangle-network/agent-app`.
Read [CUSTOMIZE.md](CUSTOMIZE.md) for required configuration and deployment setup.

Start with one real handoff. Who brings the evidence, what can they do
with the answer, who decides, and what must each person see on return?
Use the [Agent App bible](https://github.com/tangle-network/agent-app/blob/main/docs/agent-app-lessons.md) and
[architecture map](https://github.com/tangle-network/agent-app/blob/main/ARCHITECTURE.md) to find the owner.
Confirm every import against the installed package exports before adopting a newer example.

| Decision | Start here |
| --- | --- |
| Product identity and layout | `task.json`, `web/product.tsx`, [shell](https://github.com/tangle-network/agent-app/blob/main/docs/app-shell.md) and [workspace example](https://github.com/tangle-network/agent-app/blob/main/examples/default-workspace.md) |
| Typography, spacing and emphasis | [Brand design bible](https://github.com/tangle-network/brand/blob/main/docs/design-bible.md), [one stylesheet](https://github.com/tangle-network/agent-app/blob/main/docs/design-tokens.md#one-stylesheet-entry) and [legibility review](https://github.com/tangle-network/agent-app/blob/main/docs/legibility-rubric.md) |
| Records, review and settings | [product surfaces](https://github.com/tangle-network/agent-app/blob/main/docs/product-surfaces.md), [work product review](https://github.com/tangle-network/agent-app/blob/main/docs/work-product-review.md) and [shared pickers](https://github.com/tangle-network/agent-app/blob/main/docs/ui-picker-canon.md) |
| Evaluate a real handoff | [Record a review](CUSTOMIZE.md#record-a-review) with `@tangle-network/agent-eval/multishot` and the [session runner](https://github.com/tangle-network/agent-app/blob/main/docs/journeys.md#resume-a-journey) |

When writing the result, [check what each person can explain](https://github.com/tangle-network/agent-app/blob/main/docs/legibility-rubric.md#4-explain-what-changed).
Who did what, and why does it change their decision? Keep source titles exact.
Read each control label alone and predict what it does.

Compare the actual product at phone and desktop sizes. Save before and after views and
[record the decision the evidence changed](https://github.com/tangle-network/brand/blob/main/docs/design-evidence-contract.md).

## DATA vs CODE

- `agent.config.ts` contains identity, prompt, model, backend, and renderable interaction choices as plain values.
- `prompts/system.md` supplies domain intent and evidence requirements.
  State desired behavior; let the executing agent choose tools instead of embedding command or installation scripts.
- `src/chat.ts` composes the shell's authentication, persistence, streaming, upload, and interaction factories.
- `src/journey.ts` projects the next action. `src/reviews.ts` authorizes each write and `src/review-ledger.ts` stores versions.
- `src/sandbox.ts` resolves sandbox access and profiles. Domain reasoning belongs in the agent.
- `src/worker.ts` routes requests to those handlers.
- `migrations/` must match the persisted schema; the generated application's tests execute the real migration.
- `web/` composes the maintained React workspace from public package paths, with real auth, navigation, History, and chat callbacks.

Extend supported configuration and callbacks before duplicating a shell mechanism or forking the package.

## Required boundaries

Derive user and workspace identity from the authenticated session, never request bodies or model output.
An inaccessible thread returns 404 without disclosing that it exists.
Missing sandbox credentials produce an explicit failure, never a canned agent response.
Agents own reasoning and tools; the application owns durable records, billing, and approval enforcement.
Agent writes use schema-validated tools rather than records parsed from prose.
Preserve the persona's fabrication rule: a real record or an explicit "NOT ON FILE" outcome.

Keep the maintained `AgentWorkspaceLayout`, session rail, History, composer, and message surfaces.
Do not add a parallel primitive library, token palette, sidebar, or picker.
Use only public package imports in `web/`; never import the server config or a repository source alias.
Keep `/?threadId=...` links and `/api/*` and `/v1/*` routes stable.
Do not add a transcript title row or a fabricated connection indicator.
Omit controls without real product data and callbacks.
The upload adapter preserves inline/sandbox `parts`; it is not the store-backed attachment contract.
Keep browser DOM types separate from Worker types and scan installed UI package classes in the CSS build.

## Defaults

This app inherits agent-app's defaults: the hybrid turn (the Router answers first and escalates to the box through `sandbox_run`), the shared prewarm route, a trace per turn sent to Intelligence, limit alarms on D1, and the shared Worker settings.
`pnpm signoff` runs the checks in `signoff.config.mjs` and reports which defaults the app has (`agent-app-signoff defaults` prints the same report alone).
Turn a default off only with an exemption and its reason in `signoff.config.mjs`; the placement exemption there is temporary.

## Verification

Run `pnpm build` and `pnpm test`.
The turn test uses real migrations and shell factories with a fake sandbox event feed; it does not prove live sandbox access.
Run `pnpm check:journey` after changing the task. The packed generator gate
covers local Chromium and D1, including review in a second account with a
recorded producer. Label this separately from live inference. The generated
`pnpm record:review` uses the configured product and can spend money.
For deployment, complete environment configuration, apply the required database migrations, and exercise the actual page and turn flow.
`pnpm deploy` requires both a plain turn and a computer turn during signoff. Keep both on the local Worker with synthetic streams and judge the persisted transcript. On the deployed origin, `scripts/release-canary.mjs` verifies signed reads, authentication and the thread listing. Never submit an automated model turn to the deployed app.
Record hosted/model/disconnect proofs separately; do not claim them from compilation or an injected producer.
Fix failures without weakening the protected behavior.

Customer agents discover `/agent-setup.md` and `/api/operator/v1`; this file is
only the coding-agent contract. Keep the public docs, key scopes and actual
operator capabilities aligned. Never advertise Platform signup, durable async
admission, safe artifact bytes, MCP, or A2A unless their implementations exist.
Capped keys must not bypass spending enforcement through the operator adapter.

External-agent execution is disabled by default (`OPERATOR_RUN_ENABLED="false"`).
Account signup and an account owner selecting a scope do not authorize spending
the deployment payer’s funds. Before explicitly enabling `"true"`, the deployment
payer must review signup/access controls, funding and admission policy. Read-only
keys continue to work. Previously issued run keys are denied while disabled.
