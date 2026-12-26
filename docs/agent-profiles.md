# Agent profile revisions and chat bindings

## Capability ownership

| Layer | Existing capability | This work uses or adds |
|---|---|---|
| `agent-interface` | `AgentProfile`, `agentProfileSchema`, `snapshotAgentProfile`, `canonicalAgentProfileDigest`, `diffAgentProfiles`, `applyAgentProfileDiff` | Reuse the canonical profile, immutable snapshot, identity and diff. Do not define another profile format. |
| `agent-runtime` | Executes a bound `AgentProfile`; `profileChatClient` binds exact model and execution settings | Keep execution and model policy there. Chat choices do not enter the runtime as model tools. |
| `agent-app` | `/profile` composes deployment profiles; `/chat-routes` admits turns; `/chat-store` and `/store` provide D1/Drizzle patterns | Add `/agent-profiles` for revision, member/channel binding, deterministic switch and turn-pin policy; add `/agent-profiles/drizzle` for durable writes. |
| `agent-profile-materialize` in ADC | `WorkspacePlan`, `hashWorkspacePlan`, `takeSystemPromptBinding`, `applyWorkspacePlanWithSecretProvider` | Prepare a digest-addressed managed plan for the same conversation. Resolve secrets for the binding owner at apply time. The app shell never reimplements plan hashing or file writes. |
| Hospitality | Web chat choice table and new-conversation switch; phone allowlist, choice and message receipt tables; revision snapshots and `workspace.profile.read/update` | Migrate rows into shared revisions/bindings/receipts, keep the phone owner allowlist, and remove replaced local switch/edit paths. |

## Contract

`TEXT` is name, description, system prompt, instructions and business knowledge.
`AUTHORITY` is every other profile field: model, harness, tools, MCP, resources (including files, skills and subagents), hooks, credentials, permissions, voice clone and extensions.
Unknown fields stay in `AUTHORITY`.
`appendSystemPrompt` stays in `AUTHORITY` because it uses a distinct launch control that the text binding does not replace.
The authority digest is the canonical digest of the profile with only the text fields removed.
Each revision records ADC's hash of its public profile plan.
The turn pin records the effective plan digest selected by the executor.
Trusted product attachments may change the effective digest without changing the saved profile.

`proposeRevision` appends one immutable profile snapshot, parent, author kind (`person`, `agent`, `optimizer`), reason and canonical diff.
`createTextProfile` is the shared path for a user-created second profile in a one-profile app: it copies only the active baseline's consented authority, sets a distinct name, appends the user's instruction to the baseline instructions, and delegates ADC's exact plan hash to the product. The caller supplies the complete authenticated workspace catalog for duplicate-name refusal and a trusted owner/manager role. A normalized workspace/name pair maps to one profile id, so concurrent creates of the same name conflict instead of making the text command ambiguous. A name that was used and later renamed remains reserved by that id. Products still authenticate the endpoint, scope catalog reads, prepare the managed plan, and use `switchProfile` to move the binding; this helper never grants new tools, model, MCP, secrets or sandbox permissions.
An owner or manager may activate a text edit for the next message using an expected active revision; a conflict says the text changed since it was opened and requires review.
Authority edits require a verified consent decision before activation.
Optimizer proposals remain candidates until promoted.
Revision rows, activation events, binding events, receipts and turn pins are append-only.
The current revision and member/channel binding are derived from the latest event version.

| Change | Admission | Conversation | Cleanup |
|---|---|---|---|
| Text edit | Automatic | Same | None inline |
| Same-authority switch | Prepare managed plan, health-check, then guarded binding event | Same | None inline |
| Different-authority switch | Prepare managed plan, health-check, then guarded binding event | Same | None of the user's workspace files inline |
| Authority edit | Editor and verified consent | Same | None inline |
| Optimizer revision | Candidate until evaluated and promoted | Same | None inline |
| Destructive action | Product retention owner | No chat action | Reference and retention checks |

The internal `PROFILE_CHANGE_POLICY` is the enforced code counterpart of this table.

The command `Switch to <name>` is parsed before model dispatch and accepts a whole message only.
Names match exactly after whitespace normalization and case folding.
The picker calls the same binding operation by id.
Unknown, ambiguous, paused or unauthorized targets produce a refusal receipt and leave the binding unchanged.
Each member/channel binding selects a profile and may pin a revision.
Phone access still requires the product's owner allowlist.
Command receipts are keyed by message id and input hash so a retry cannot change its meaning.

Turn admission persists profile id, immutable revision id, authority digest and the executor's effective managed plan digest with the message identity.
When per-turn product attachments change the revision's public plan digest, the product must attest that the effective plan derives from that revision and the authenticated turn.
An in-flight turn keeps that pin if the binding moves later.
A retry with the same message id and input hash returns its original pin before reading the current binding.
Every switch stays in the same conversation and shows `Now talking to <name>`.
For a text edit, the product prepares the newly active revision's plan before the next turn, even when the member binding still names the prior plan; the turn pin records the new plan digest.
For a text-only switch, the next turn uses the selected text through a per-turn prompt binding.
Every switch prepares and health-checks its target managed plan before appending the binding event, including when the public plan digest matches the current binding. A missing external secret must leave the prior binding in place.
The runtime selects the pinned managed digest for each turn, so an in-flight turn keeps its old profile.
If preparation fails, the old binding remains and a failure receipt is appended.

Workspace materialization is digest addressed and writes profile-managed skills, hooks, prompt files and MCP/model configuration only under reserved managed paths.
The same digest is a no-op; another digest stages the entire replacement set and records it in a per-box manifest.
User and agent workspace files are never overwritten or deleted by a switch or edit.
A profile resource that collides with a workspace path is written beside it with a profile-specific name, and the receipt names the conflict.
The executor resolves secrets for the binding owner at apply time; old authority secrets are not readable in the newly selected managed paths.
The current ADC apply primitive does not yet provide that staged managed-set contract, so consumers cannot safely use authority switching until its owner exports it.

Historical knowledge events and tombstones remain append-only persistence records with a shared storage contract.
Cleanup of those records or unused managed resources belongs to the product retention owner, which checks live bindings and in-flight pins before deletion.
Credentials from an old authority expire by TTL instead of being revoked during a switch.

## Live self-mounting (the safe self-improve subset)

The revision system above owns durable profile evolution: authority edits need
editor consent, optimizer revisions promote through eval. **Self-mounting** is
the complementary live dimension: the sandboxed agent adjusts its own mounted
context (skills) through one audited verb — `createMountProfileChangeTool`
from `./agent-profiles`.

- **Permitted dimensions are schema-level**: `skills` today. Model, permissions,
  tool denials and billing identity are not agent-changeable; refusals name
  the permitted list.
- **Idempotent**: dedupe by identity; re-applying a delta reports a no-op.
- **Catalog-validated and capped**: only registry ids mount; context is a
  budget (default cap 12). The baseline skill cannot be removed.
- **Product-wired**: the product supplies its skill catalog, a storage port
  (`{ get, set }`) and the persistence scope key.

Self-improve means context and tooling — never self-authorize.

## Profiles are a family, sandboxes are plural

A sandbox carries no one-profile limit. The sidecar exposes per-session
profiles (`POST /agents/sessions` with `backend.profile`, plus fork/list/
abort/rebind), the sandbox SDK multiplexes them (`createSession`, per-run
`runStream` profiles), and the provider accepts a per-turn
`providerOptions.backend.profile` validated through `agentProfileSchema`.
`create({ agentProfile })` is the provision-time convenience, not the ceiling:
N agents with N profiles in one box is the supported shape, bounded only by
the box's resources — which the payer owns. Every dynamic path materializes
through the same validated door.

### Verified Sandbox profile boundary

The current development cohort uses Interface 5.7.0 and Runtime 0.337.2 with
Sandbox 0.63.10. The App-to-Sandbox path was verified on Sandbox 0.60.49 for
ordinary profile file mounts, including the `/profile` composer's `knowledge`
channel, which produces `resources.files`; it has not been re-verified live on
0.63.10.

This does not qualify Interface 5's named `resources.knowledge` generation pins
for that Sandbox path. Sandbox 0.63.10, like 0.60.49, still validates profiles
with its own Interface 4 dependency and rejects those pins before making the HTTP request.
App's Interface peer range does not replace the SDK's nested schema. Keep the
pins intact; do not strip them, override the dependency, or copy its validator
into App. Named-generation execution requires separately qualified,
owner-authorized resolution and a compatible published Sandbox contract.

## Let users choose what runs a profile

A researcher can keep one profile for their instructions, tools and permissions, use a personal coding subscription in one conversation, and use a lab API key in another. Give the connection an account-owned record. Store a reference and the requested model on the conversation or run. A new choice takes effect on the next execution. The existing profile revision and earlier run receipts remain addressable.

For account settings, render `ModelPlansSection` with `useModelPlans({ endpoint })` from `@tangle-network/agent-app/settings-react`. The endpoint belongs to your app and authenticates the signed-in user. It returns display names, connection IDs, scope and eligible models. The hook supports adding a connection, changing a preference and revoking a connection. Send credentials only to the account service responsible for them.

When sign-in can change in another tab, supply a stable `request` function to `useModelPlans`. Keep the request on the same origin, preserve its redirect policy and abort signal, and attach the workspace identity the person opened. Check that identity against the current session before reading a plan or saving a key. Reject a mismatch and ask the person to reload. The session determines access. A browser header can only narrow it.

`ModelPlansSection` lists every plan the account service offers. A connected one is a row. Each of the others is a tile with the vendor's logo and name, and the whole tile connects it: the tile becomes the last row, says what to do, and stays there once it is connected. The plans most people have come first, then the server's order. `ConnectPlans` is the same list without the surrounding section, for a step inside another screen. A plan whose provider says `how: 'sign-in'` connects through these routes under your endpoint:

| Request | Reply |
|---|---|
| `POST /sign-ins {provider, connection?}` | The sign-in. `201` when new, `200` when this person already has one open for that provider. With `connection`, the ID of a saved plan, it renews that plan's login: the plan keeps its ID and its apps. |
| `GET /sign-ins/:id` | The sign-in as it stands. |
| `POST /sign-ins/:id/answer {text}` | The sign-in, after the vendor's code was handed over. `400` with `error`, one sentence for the person, when the text cannot be the whole code. The sign-in still waits and the row asks for it again. |
| `DELETE /sign-ins/:id` | Ends it. |

A sign-in is `{ id, provider, state, open?, connection?, problem?, expiresAt }`. Its `state` is `opening`, `waiting`, `checking`, `connected`, `failed` or `expired`. `open` holds the vendor's page, a `code` to type there, and `wantsAnswer` when the vendor hands a code back. `problem` holds one sentence for the person and `next`, which picks the one button that fixes it.

The press opens the vendor's window, because a browser blocks a window opened later. Several vendors isolate their page from the one that opened it, so the browser reports that window as closed while it is still open. The row therefore never says the window was closed. When your server holds plans under an account the person must link first, answer `personalSandbox: { connected: false, connectHref, connectFields }`. The press then posts `connectFields` to `connectHref` in the same window, and links there when the browser refused the window. The page your consent returns to calls `continuePlanWindow(show)`, which copies the vendor's code and goes on to the vendor.

Where the vendor gives the person a code to bring back, the window says so before the vendor's page takes its place, and "Continue" goes there. Where the person takes a code along, the window shows it with "Copy code and continue". The row keeps the code, or the field for it, until the plan is connected. A person who comes back to the page sees the sign-in as it stands: a read that hung while the page was in the background is asked again at once.

A phone can stop the page behind the window. The window then asks the sign-in routes itself and goes on alone, also when that page was closed. It asks only while the page says nothing. It repeats the press at most twice, within a minute, and only while nobody has heard of the sign-in the press began, so your `POST /sign-ins` must answer a repeat with the sign-in that is open. It never starts one that was given up or has ended, and it has no address a link could open. With a `request` of your own, pass `windowRequest` with the credentials, mode and headers those routes need. Without it the window waits for the page.

Where a sign-in needs credit, pass `creditHref`. The row and the window then say so with a link there, for a problem with `code: 'CREDIT_EXHAUSTED'` or `next: 'credit'`. A refusal without either counts when its sentence names credit or a funded balance.

A sign-in that is still `opening` after 15 seconds says so in its row and in the window, each with a "Try again" button. It ends that sign-in and starts a new one in the same window. On your consent's last page `show(words, code, again)` gets `again` then: draw a button that calls it. A read of an opening sign-in that hangs for 10 seconds is given up and asked again.

Pass `apps` to show a switch for each app that may use a plan, by the app's own name. Pass `errand` when a person arrives from something that waits for a plan: the page says what is waiting, grants that app in the same step and sends them back. A provider with `how: 'key'` opens its `keyPage`, where it names one, and "Paste and finish" takes the key from the clipboard, or from the field beside it. One with `how: 'sign-in'` and a `keyPage` takes either: the press starts the sign-in, and its row offers "Use a key instead". A vendor's own condition goes in `note`, one sentence that never blocks the button: it shows on pointing at the tile, and in the row from the press until the plan is connected. When something has to happen first, `first: { said, label, href }` puts that link in place of the button.

In a dialog over a page that already lists what is connected, pass `adding` to `ConnectPlans`. It shows only what can be added, offers a connected plan as another account, and runs `errand.done` for whatever was added.

A plan that stopped says why in its own row: answer it with `unavailableReason`, one sentence. With `reconnect: true` the row has a Reconnect button, which takes the same steps as Connect and sends the plan's ID as `connection`, beside the provider in `POST /sign-ins` or beside the key. Whatever waits for the plan holds its ID, so the server must save the new login over the old one. When only another page may renew it, such as the account's own, answer `reconnect` with that page's address and the button links there. Without `reconnect` the vendor is offered among the tiles again. For a list of your own, `<ConnectPlans plans={plans} only={planId}/>` is that one plan's row, which offers Reconnect while the plan works too.

The [plans stories](../src/stories/settings/ModelSubscriptions.stories.tsx) show each state against recorded replies. `node scripts/prove-plan-connect.mjs --output <dir>` drives the same component in a browser against a vendor page on another origin, and writes pictures, films, and the clicks and seconds each plan took.

`ConnectionEditor` accepts public labels and opaque choice IDs. Key `ConnectionSecret` by provider so changing provider destroys the previous input. Read the password field only at submit and clear it before sending. A missing Sandbox link can coexist with Router keys. The server advertises only the sources the current user can connect.

For a composer, play editor or team canvas, place `InferenceConnectionPicker` beside the profile picker. Its controlled value is `{ connectionId, model? }`. Keep a draft in component state until the user submits. A cleared conversation override inherits the account preference. The working two-picker example is in [the profile run story](../src/stories/settings/ModelSubscriptions.stories.tsx).

At execution time, authorize the selected connection against the current actor, app, model and workload. Resolve the profile's stage and apply its authorized inference settings:

```ts
import { bindProfileInference } from '@tangle-network/agent-app/profile'

const executionProfile = bindProfileInference(stage.profile, {
  harness: grant.harness,
  provider: grant.runtimeProvider,
  model: grant.model,
  credentialSource: grant.kind === 'subscription' ? 'subscription' : 'api-key',
})
```

Pass the resolved shell, harness and model to `resolveSandboxBinding` for a native chat turn. Preserve the account that pays for Sandbox compute. Save the source revision, connection reference and requested model on the execution. Record the served model separately when the provider reports it. If a grant is revoked or the quota is exhausted, return that reason so the person can choose another connection.

Sandbox holds coding-plan memberships and their grants to named apps. Router holds provider API keys. Its server-side `createRouterConnections` helper registers a key for explicit selection. `routerConnectionBaseUrl` binds an OpenAI-compatible request to the selected key. A background play must resolve a connection eligible for that workload when its workers start.
