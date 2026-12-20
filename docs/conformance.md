# Conformance

Use `--checks access` for every automated check against a deployed agent app.
It verifies sign-in, the served revision and access to exactly one workspace.
The runner mints a short-lived read-only key and revokes it even if workspace
selection fails. Neither the CLI nor the library starts turns.
The [generated Worker](../create-agent-app/template-chat/README.md#release-canary)
covers streamed replies, computer work and persisted results with synthetic data.

```sh
CONFORMANCE_EMAIL=… CONFORMANCE_PASSWORD=… \
  agent-app-conformance --checks access --app-url https://gtm.tangle.tools --auth password --workspace "GTM release canary"
```

Read the member from the environment, not from `--email` and `--password`, which a process listing shows.
`import { checkDeployedApp } from '@tangle-network/agent-app/conformance'` accepts `checks: 'access'`.
Access is the only mode. Pass `--checks access` explicitly so older CLIs reject
the request before attempting any work. The former `--computer` and model flags
are retired. Do real work with the application and judge the result separately.

## The checks

Each check prints one JSON line when it ends: `at`, `app`, `url`, `check`, `status` (`pass`, `fail` or `blocked`), `ms`, and `cause` for a failure or `detail` for what a pass observed.
A `blocked` check depends on one that failed, so nothing was measured; it fails the run, and its cause names the check that blocked it.

| Check | Passes when |
| --- | --- |
| `sign-in` | The member signs in (`--auth password`, or `sso` through Tangle Platform) and the app accepts the session. |
| `revision` | The app says what it is running: `GET /api/health` carries `revision` (or `release.sha`, `release.tag`), or any response carries an `x-<app>-revision` or `x-<app>-version` header. `--expect-revision` also requires it to match. |
| `operator-access` | An operator key with `operator:read` reaches the canary workspace. Without `CONFORMANCE_OPERATOR_KEY`, the signed-in member mints a one-hour key at `POST /api/keys`. |
| `key-revoke` | The member revoked the key this run minted. |

## What an app must provide

- A canary member that can sign in, and an isolated workspace the runner may read (`--workspace`, an id or exact name). Never point it at a customer's workspace.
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
