# Conformance

Use `--checks access` for every automated check against a deployed agent app.
It verifies sign-in, the served revision and access to exactly one workspace.
The runner mints a short-lived read-only key and revokes it even if workspace
selection fails. CI refuses to submit turns through the CLI or the library.
The [generated Worker](../create-agent-app/template-chat/README.md#release-canary)
covers streamed replies, computer work and persisted results with synthetic data.

```sh
CONFORMANCE_EMAIL=… CONFORMANCE_PASSWORD=… \
  agent-app-conformance --checks access --app-url https://gtm.tangle.tools --auth password --workspace "GTM release canary"
```

Read the member from the environment, not from `--email` and `--password`, which a process listing shows.
`import { checkDeployedApp } from '@tangle-network/agent-app/conformance'` accepts `checks: 'access'`.
Outside CI the legacy default, `--checks turns`, starts real work using the
app's selected account. Use it only for authorized manual work. Selecting
`--computer none` still starts a plain turn.

## The checks

Each check prints one JSON line when it ends: `at`, `app`, `url`, `check`, `status` (`pass`, `fail` or `blocked`), `ms`, and `cause` for a failure or `detail` for what a pass observed.
A `blocked` check depends on one that failed, so nothing was measured; it fails the run, and its cause names the check that blocked it.

| Check | Passes when |
| --- | --- |
| `sign-in` | The member signs in (`--auth password`, or `sso` through Tangle Platform) and the app accepts the session. |
| `revision` | The app says what it is running: `GET /api/health` carries `revision` (or `release.sha`, `release.tag`), or any response carries an `x-<app>-revision` or `x-<app>-version` header. `--expect-revision` also requires it to match. |
| `operator-access` | An operator key with `operator:read` (also `operator:run` for turns) reaches the canary workspace. Without `CONFORMANCE_OPERATOR_KEY`, the signed-in member mints a one-hour key at `POST /api/keys`. |
| `plain-turn` (turns only) | A turn on a new thread settles `succeeded` with a reply that has text, and no tool call in it was refused. An app on this release reports refused calls on the turn (`refusedToolCalls`, from turn-health's `tool_call_rejected`), so a refusal fails the check even when the turn recovered; the same rule applies to the computer turn. |
| `computer-turn` (turns only) | A turn only the workspace computer can answer settles `succeeded` and proves it. `--computer digest` (default) asks for the SHA-256 of a fresh random nonce, which the model cannot know without running the command; the reply must hold it. `--computer file` asks the computer to save a file holding the nonce, and the app must serve that file back through `GET /api/operator/v1/workspaces/:id/file`; use it for an app whose computer step cannot run a shell. `--computer none` skips this check and records no line for it, so the run asks once. The computer turn runs on `--computer-model` (default `glm-5.3`, the flat-rate plan); the plain turn keeps the app's own model and reports it, so the served model is still checked once. |
| `key-revoke` | The key this run minted is revoked, whether or not the turns ran. |

The verdict of a turn is the settled turn the app stored, read through the operator API, so a reply that claims success without the digest or the file fails with what the reply said. A failed turn's cause includes its bounded provider detail when the app retained it; the runner still redacts its credentials before printing the cause. Every admitted turn result names the caller-generated `turnId` beside the thread ID, including a terminal failure with no assistant reply.
A turn that waits on a decision fails: no one answers in a conformance run.

## What an app must provide

- A canary member that can sign in, and a canary or smoke workspace the turns run in (`--workspace`, an id or exact name). Never point it at a customer's workspace.
- `/api/operator/v1` with `operator:read` enabled, and `POST /api/keys` with `DELETE /api/keys/:id` (or `DELETE /api/keys` with `{ id }`), the routes the API access page uses. An app with no key route fails `operator-access` until it has an operator key to give the runner.
- A served revision, as above.

Sign-in answers 429 with `Retry-After` are waited out twice, so a run is not red because another run signed in the same member a moment before.

Exit 0 when every check passes, 1 when any fails or is blocked, 2 on a usage error.

## Opt-in crash/recovery composition

`checkCrashRecovery` from `@tangle-network/agent-app/conformance` runs a structural crash, Stop and child-quiescence drill over product adapters. It is for a pinned synthetic production stack, with no provider calls or customer content. The product owns the turn, crash, Stop, successor-generation and trusted-owner recovery operations; the runner only sequences them and validates normalized observations. It does not implement a Router, Cloudflare or Sandbox owner and keeps no dispatch witness or receipt ledger.

```ts
const report = await checkCrashRecovery({
  turnId: 'synthetic-original-turn',
  stopTurnId: 'synthetic-stop-turn',
  adapters: {
    start: async ({ turnId, scenario }) => startSyntheticTurn(turnId, scenario),
    crash: crashSyntheticOwner,
    stop: stopSyntheticTurn,
    recover: recoverExactOriginalGeneration,
    installSuccessor: installSyntheticSuccessorLock,
    observe: observeTrustedOwner,
  },
})
if (!report.pass) throw new Error('crash/recovery conformance failed')
```

`start` must admit the exact supplied ID. The crash scenario observes a live owner and active in-process tool and sandbox children, crashes into an explicitly unknown owner observation, reconciles the original generation, then installs a successor lock, observes it immediately, and runs the stale original recovery again. The Stop scenario must settle as `stopped`, and its idempotent recovery pass must not add a terminal. Every mutation is gated on the complete preceding proof: crash and Stop require their live/active baselines; recovery requires exact unknown/held/no-terminal evidence; successor installation requires exact abandoned/released/failed/quiescent evidence; stale recovery requires a held changed successor generation with one valid failure; and Stop recovery requires exact abandoned/released/stopped/quiescent evidence. An invalid prerequisite skips the dependent mutations while the independent other scenario continues. `recover` and `installSuccessor` compose the product's existing lifecycle primitives; they are not recovery implementations supplied by this package.

Each `observe` result supplies only:

- `identity`: the original `turnId` and opaque `generation`; `currentGeneration` names the generation holding the lock now.
- `owner`: `live`, `abandoned` or `unknown`; `lock`: `held`, `released` or `unknown`. Unknown and absent/unreachable evidence stay held. Only exact abandoned-owner evidence can pass crash recovery.
- `inProcessTools` and `sandboxChildren`: `active`, `quiescent`, `absent` or `unknown`. The drill must reach both children while live and prove both quiescent afterward. An absent sandbox is not quiescence or owner-abandonment proof.
- `terminals`: normalized `answered`, `failed` or `stopped` facts. A crash failure needs a typed retryable failure; duplicate terminals fail through the shared settlement checker.
- `dispatchedTurnIds`: actual dispatches, including duplicates, rather than observations or idempotent replays. Anything beyond the one pinned original ID fails the no-new-turn-retry check.

The report contains the supplied turn IDs, fixed check names and fixed failure codes. Adapter exceptions become `adapter-error`; their messages, transcript content, tool output, usage receipts and elapsed timings are never included and cannot substitute for owner proof. A passing report proves the adapter composition only; live vendor recovery remains separate evidence.
