# Product surfaces

Choose the shared composition for the user's task before styling a route.
For reports, dashboards, admin pages, and record lists, start with
[Operational pages](#operational-pages). For conversations, start with the
[default workspace](../examples/default-workspace.md). Editor-specific guidance
follows below; [Part II](#part-ii--patterns) covers state, provenance, motion,
density, and reachability. Use the [legibility rubric](./legibility-rubric.md)
against the rendered product.

## Before choosing a visual theme

Give the first screen a job. Ask the person to finish this sentence in their own words. “I open it when ___, I need to decide ___, and I know I’m done when ___.” Write down one real interruption and what has to survive it. The [design bible](https://github.com/tangle-network/brand/blob/main/docs/design-bible.md#what-a-page-is-for) says what the page has to answer.

| Person and moment | Artifact they recognize | Which part of it helps? | What would make the screen wrong? |
| --- | --- | --- | --- |
| A site lead returns after a delivery slipped | Today’s job sheet and a dimensioned drawing | A dated agenda puts the blocking delivery first. A roof detail marks the empty state. | The drawing takes room from the next trade or follows the conversation down the screen. |
| A person corrects a home reading before an appointment | A weekly log with times and units | A short date scale keeps the correction next to the original. | A decorative pulse implies a measurement or the edit hides the previous value. |
| A night manager takes over during a late arrival | The shift log and room list | A shift boundary separates unresolved work from incoming arrivals. | A ready-looking room hides an unresolved hold or guest details appear in a public view. |

These are design hypotheses. Test them with the same quiet, busy and conflicting records in each competing layout. Remove the drawing, color and product name. If the next decision is harder to find, the structure still depends on decoration. Restore only the cues that help recognition. Use the product’s theme tokens and keep any artwork in the empty state. Leave layout, focus, scrolling, history and file actions with the shared components.

**Test the return.** Open a saved link on a slow phone, send a message, read an earlier answer during streaming, open its cited file and return after signing in again. Change one fact and ask for the revised result. Compare a wide screen and a phone. Capture the initial position, the first useful row, any moving controls, the exact saved destination and what changed after reopening. A different thread, duplicated write, clipped action or lost draft is a failure even when the screenshots look good. [Resume a journey](./journeys.md#resume-a-journey) describes the shared runner.

## Keep the task in view

Choose the surface by what the person needs to decide. For example, a contractor comparing a revised bid needs the changed line and its original. A trade sending a photo needs a picker and a receipt. The two people can share a document without sharing an account or seeing each other's workspace.

| Moment | What belongs together | What to try in the running app |
| --- | --- | --- |
| A person sends a message | Conversation, current scope, attachments and composer share one reading width. Keep session history and new conversation within reach. | Switch threads with an unfinished question. Return, open the cited file and go Back. Check the draft, scroll position and the selected version. |
| Someone opens a record | Lead with the work they can act on now. Put the source beside the decision when both fit. Give the rest a direct route. | Use the same record in the empty, busy and long states. A benign “nothing due” must still leave the full record reachable. |
| Someone reviews a file | Open the same reader from search, the record and a citation. Select by durable identity and version. | File two revisions with identical names. Download the earlier one through its citation and compare the bytes. Repeat after reload. |
| Another person contributes | Keep the request, outside submission, review and final filing distinct. State who receives access and what the next action does. | Return from the outside flow with a review open. A refresh must preserve the selection and draft. Revoke the link, reopen it, then check the saved result. |
| A form saves or fails | Place the result by its field. Keep the next action on the same line when the label changes. | Measure after fonts and entry motion settle. Repeat the click, use the keyboard, then repeat after an error and recovery. |

Compare meaningful alternatives with the same data. Record where the first useful result appears, how far the next action moves and which work survives returning. Keep observed results separate from claims about time saved. The [design bible](https://github.com/tangle-network/brand/blob/main/docs/design-bible.md#when-a-person-is-needed) and [evidence contract](https://github.com/tangle-network/brand/blob/main/docs/design-evidence-contract.md#reading-and-recovery) own the review criteria.

### Enter an address

Pair a labeled `Field` with `AddressInput` from
`@tangle-network/agent-app/web-react`. Let the form save the person's own text.
Arrow keys and Enter choose a result. Enter alone submits the typed address.
Escape dismisses the list before the enclosing dialog. While the same edit
keeps focus, an arrow key reopens its results without another lookup. Changing
the text, choosing an address or leaving the field clears those results.

Supply `lookup(query, signal)` from the product's authorized directory. Forward
the signal to cancel superseded requests. The field searches after a pause of
250 ms and at least three trimmed characters. Loading a saved address, applying
dictation or choosing a result starts no lookup. Use `attribution` for any
required credit beside the results. See the [directory, offline and dialog
examples](../src/stories/workspace/AddressInput.stories.tsx).

## Keep scope beside the message

When one job or project can have several chats, show the scope in the `ChatComposer` controls. Keep New chat and searchable history together in the sidebar, including on phones. Starting another chat keeps the scope. Switching chats restores each draft. Check a first unsent draft, two saved conversations in the same job, and a job with only archived conversations.

Use the default paperclip for files alone. To put files and other tools behind one button, pass `onAttach` and `renderAttachButton`. Call `openFilePicker` directly from the menu selection and honor `disabled`. The composer owns the file input and applies the same acceptance rules to picks, drops and pastes. Try the [one-menu story](../src/stories/chat-controls/ChatComposer.stories.tsx) with a keyboard and with a long scope name at phone width.

When a pasted picture comes with a question, keep the question at the cursor. The textarea and mention editor discard file-manager placeholders. To replace the default chips, pass `renderPendingFiles` and show each file’s status and relevant actions. The host owns local preview URLs and releases them when the file leaves the queue. See the [local previews story](../src/stories/chat-controls/ChatComposer.stories.tsx).

If a host handles a folder paste before it reaches the composer, read `clipboardProse(event.clipboardData)` from `@tangle-network/agent-app/web-react` synchronously. Stop propagation for files the host consumes. Leave the textarea’s default paste alone when `native` is true. Otherwise prevent it and insert any nonempty `text` at the selection.

## Open a worker or artifact from chat

Keep the director conversation in the maintained workspace. A recorded assignment opens the worker who received it, and a file opens the version the producer saved. Keep the parent mounted so the reader can return to the same message and keyboard target.

For a worker selected in chat, compose `WorkHandoff`, `WorkReader` and `AgentTimeline` from `@tangle-network/ui/chat`. Bind the reader to the selected worker’s authenticated stream and use the producer’s public transcript projection. For a parallel run, give `TraceWorkspace` from `@tangle-network/sandbox-ui/run` the recorded spans, parent IDs and selected-agent stream. Its graph and inspector share a clock and selection. Use `AgentRecord` from `@tangle-network/sandbox-ui/record` to revisit a saved execution. [Run and record integration](https://github.com/tangle-network/sandbox-ui/blob/main/docs/integration.md#live-run-viewer)

When the run produces a finding and retained evidence, place them together with `WorkReportSpread`. Supply the artifact's actual bytes or read callback. `WorkFigure` keeps its caption, provenance and inspection action with the preview. Size the composition to the space inside the workspace. Open a reader only when the user has selected a worker or file. A pending selection gets a contextual skeleton, an empty capture gets its recorded coverage, and a failed read gets the matching error. [Brand design bible](https://github.com/tangle-network/brand/blob/main/docs/design-bible.md#the-work-is-the-picture)

Open **Corpus verification, August 5** in the public record viewer and select a verifier to inspect a recorded tool call and its output. The producer retained 399 results for 400 calls across the six sessions. [Explore the recording](https://drewstone.github.io/agent-record/) · [Source and capture coverage](https://github.com/drewstone/agent-record/blob/main/docs/evidence/README.md)

### Let a reply end with the answer

Read a few replies on the same subject in succession. A source heading, a repeated record name and a disclosure can occupy more room than the answer. Keep a failed step, the actual result of a write and decisions that need attention visible. Put reference material on the reply that owns it.

Use [`ChatMessages` with `chrome="quiet"` and `renderAssistantActions`](../src/stories/chat/ChatMessages.stories.tsx) for compact controls next to Copy. Resolve the original by message ID. A book icon labeled **View sources** can open that reply's citations. Give activity a separate section inside the reader. Use `renderExtras` for material that needs to remain in the transcript. When the answer itself links each item to its original, skip the duplicate list.

Try two different answers that cite the same project. Open the first with a keyboard and the second by touch. Confirm each leads to its own original. On Escape, check focus, the scroll position and any unfinished draft. Repeat with one failure. The warning must survive even when the controls are hidden.

## Operational pages

Compose the page inside the product's existing navigation and route. Start with
`@tangle-network/ui/primitives`, checking the installed package's exports and
props before implementation:

| Page region | Shared composition and first read |
| --- | --- |
| Page frame and title | `PageShell` and `PageHeader`: [page example](https://github.com/tangle-network/brand/blob/main/packages/ui/src/primitives/page-shell.stories.tsx). `PageShell` supplies width, gutters, and spacing; the product owns landmarks and navigation. |
| Search, filters, and view actions | `Toolbar` with `search`, `filters`, and `actions` slots; `FilterField` labels each filter: [source](https://github.com/tangle-network/brand/blob/main/packages/ui/src/primitives/toolbar.tsx). |
| Related summary values | `MetricStrip` with `Metric`: [responsive examples](https://github.com/tangle-network/brand/blob/main/packages/ui/src/primitives/metric-strip.stories.tsx). Keep values, units, and scope readable together. |
| Comparable records | `Table` and its header, row, and cell components: [source](https://github.com/tangle-network/brand/blob/main/packages/ui/src/primitives/table.tsx). Choose the columns the user needs to compare and keep overflow within the table. |
| A focused decision or edit | `Dialog` and its content, title, description, and action components: [source](https://github.com/tangle-network/brand/blob/main/packages/ui/src/primitives/dialog.tsx). |

Use shared `Button`, `Input`, and `Select` inside those compositions. Choose the
page structure as well as its individual controls. Product code supplies data,
labels, actions, and state; extend an owning component when a required behavior
cannot be expressed through its props. A canvas or other workbench can use the
available width instead of the bounded `PageShell`.

For a product example, read Platform's
[DashboardStats](https://github.com/tangle-network/agent-container/blob/main/products/platform/web/src/client/components/dashboard/DashboardStats.tsx)
for related metrics and a loading state matching their layout. Follow the
[empty-state pattern](#pattern-1--empty-state) for first use, filtered results,
and failed loads. Check the actual page at desktop and phone widths with long
values and those states; component selection alone does not prove the result.

`ReviewInbox` also hosts blind comparisons without a second review surface. Give every
cell in a row `compare: { rowId, seed }`, the same nonempty seed, and an opaque item ID.
The inbox sorts IDs before a seeded shuffle, freezes the round membership and comparison descriptors, labels
cells Draft 1…N, and hides each item's title and kind. Cards share a desktop grid and
stack at phone widths. `renderCompareBrief(rowId)` renders the brief once;
`renderItem(item)` remains the host's artifact renderer. These callbacks, `input`
(including the editable teaching payload), image URLs and alt text must not expose
source/profile/model identities. Redacting the header alone cannot make host content blind.

The existing score, comment, authority and verdict controls apply to every cell.
In compare mode A/R/S shortcuts are disabled; use the controls inside the chosen
card so a hidden active selection cannot submit a different draft.
`onVerdict` and `onFeedback` receive `comparison: { rowId, seed, position, itemIds }`;
position is zero-based in the frozen display order. Store that metadata atomically
with the feedback and verdict, and validate membership against the server's retained
row; browser-supplied ordering never grants authority. Resolve the callback only after
storage succeeds. A failed save retains the cell and its draft. Answered cells remain
visible during the round as pending items leave the host's list. To reconstruct a row
after a page reload, load its full retained membership and saved feedback, not just
its remaining pending items. Render the cached `renderItem` argument so removing
an answered cell from the pending response does not remove its preview. After a
reload, include `feedback.verdict` with saved comparison decisions so the inbox
counts those cells as resolved and completes the remaining row. A saved score
alone pre-fills the form and does not imply a verdict. Keep decided cells
read-only through `canReview` as well.
A row with inconsistent or changed comparison descriptors cannot be reviewed until an explicit refresh.
The shared proof supports `--compare-images <directory>` to exercise actual retained
PNGs through the built inbox, HTTP and SQLite on desktop and phone.

## Settings pages

A page whose job is changing how a workspace, team or account behaves is a
settings page, and it composes `@tangle-network/agent-app/settings-react`.
Rows, cards and fields are `@tangle-network/ui/primitives` (`SettingsSection`,
`SettingsRow`, `SettingsList`, `SettingsListItem`, `Field`); `settings-react`
composes them, so a change at the source reaches every product on its next
version bump. Read the [settings page story](../src/stories/settings/settings-demo.tsx)
for a whole page.

**Layout.** `SettingsLayout` takes the title, the workspace name as
`description`, an optional `meta` line, the `sections` (`id`, `label`, `href`,
`icon`, `hidden`, `badge`), the route's `activeId`, the router's
`LinkComponent` and an `onIntent` hook that warms a section's route module.
Each section is its own URL and route, and its loader reads only that section's
data. A section holds at most four cards. From 60rem of content the sections are
a sticky column; below it they are a 56px tab strip that keeps the current tab
in view. The nav marks a clicked section current at once and never dims the
page; a progress line shows only after the pending delay. Every card has an
`id`, and `#id` links scroll to it and focus its heading. Hash lookup stays
within that layout, so a dialog and its background can reuse card IDs; below
60rem the reveal leaves the target clear of the sticky tab strip. A page with
its own frame passes `SettingsNav` to `PageShell measure="settings"` instead.

**Dialog presentation.** When settings open from a workspace without leaving its
route, `SettingsDialog` accepts the same `SettingsLayoutProps` plus controlled
`open` and `onOpenChange`. It renders that same layout and the product's real
section content inside the brand `Dialog`: bounded on desktop and a full-screen,
internally scrolling workspace on phones. The section `href`, `LinkComponent`,
optimistic navigation and `#hash` reveal stay unchanged. Escape and the Close
button dismiss it, Tab stays inside, and closing returns focus without scrolling
the opener and restores the background scroll position. Pass `returnFocusTo`
when a transient menu item opens settings and a stable control should receive
focus instead. The Dialog portals out of clipping hosts. See the Account, Usage
and Agent examples in the [settings dialog story](../src/stories/settings/SettingsDialog.stories.tsx).

**Rows.**

- The label is on the left and one `md` control is on the right; switches and
  single buttons stay on the line (`layout="compact"`), and text areas and
  lists take the full width (`layout="stacked"`).
- Most rows have no description. A description is one line that states a
  consequence the person needs before acting, such as billed compute. Help that
  explains a setting goes in `info`. Field paths and implementation notes never
  appear.
- A setting the viewer cannot change shows `disabledReason`, a sentence naming
  who can change it, rather than disappearing.
- In lists, the title is the link to the item, one verb is the at-rest action,
  and Remove, Revoke and Delete live only in the ⋯ menu, each behind a
  confirmation.
- Text is 14px throughout, with 16px card titles and a 20px page title.

**Saving.** A change that adds cost or reach asks first; a change that reduces
it saves at once.

- Low-risk, reversible settings autosave through `useSettingField`. Picks and
  switches save on change; text saves on blur or Enter, shows "Unsaved" while
  edited, and Escape restores it. Writes go one at a time: a change made while
  one is in flight waits for it, so the server ends on the person's last choice.
  When the server keeps a normalised value, such as a trimmed name, the control
  shows that value and the row shows "Saved". A `debounceMs` change still
  waiting when the section unmounts is sent then, not dropped.
- "Saving…" appears only after `--interaction-pending-delay`. "Saved" appears
  only on a confirmed write (`useConfirmedMutation`) and fades after two
  seconds.
- A refusal replaces the row's description with the server's sentence and a
  Retry, and the control keeps the person's value. A failure is never shown
  only as a toast.
- Settings routes refuse with
  `{ error: { code, message, field?, retryAfterSeconds? } }`, and
  `confirmSettingResponse` turns that into the row's message. A request that
  never arrives is the `network` code.
- A field's `save` resolves with the value the server kept, and the control
  shows it. For a route that answers `{ success: true }` or 204, that is the
  value sent: `confirmSettingResponse(fetch(...), () => next)`. For a route
  that answers with the saved record, `parse` reads the kept value from it.
  Without `parse` the confirmed value is the body, typed `unknown`, so a
  `save` that returns it does not type-check.
- An action that sends, starts a job or adds one entry (send now, export,
  invite) shows its result in its own row.
- Billed, external, removing or high-reach changes go through `ConfirmAction`.
  It names the consequence and any from → to `changes`, can require the
  workspace name, and closes only on a confirmed write. It opens on its first
  field, or on Cancel, so Enter never confirms by accident. Below 40rem it is a
  bottom sheet. A refusal stays in the dialog with the server's sentence and
  the `refusalAction` that answers it, such as View plans for `plan_limit`.
  Code that only needs a yes or no first awaits `useConfirm()` from
  `web-react/confirm-dialog`, under one `ConfirmProvider` at the app's root;
  both draw the same `ConfirmDialog`.
- Values that only make sense together use the page's one `SettingsSaveBar`.
  Its "Saved" fades after two seconds too. Edits the product cannot save yet
  give it `invalid`: a sentence in place of the count that keeps Discard and
  disables Save. While it has something to report
  (unsaved changes, a refusal, "Saved", or a `summary` after a save) it stays
  in reach: as a card's footer it sticks to the bottom of the screen on a
  narrow card. When one save covers several cards, such as an agent profile
  and its knowledge, it goes after the last of them with `placement="group"`
  and then sticks to the bottom of the screen at every width, over every card
  above it, so an edit in the first card never leaves Save out of view.
- The danger card's button is an outline destructive button at rest; the
  filled destructive button is in the dialog.

**Shared sections.** `MembersSection` and `InvitationsSection` take the teams
module's `MemberView`, `InvitationView` and role ladder. They name roles by
capability, and the open role list says in one line what each role adds. On a
narrow card the role picker takes its own full-width line. The lists offer no
role change or removal for an owner, an inherited organization admin or the
viewer's own row. A past invitation says in words that it was joined, expired or
revoked. A seat-limit refusal on Invite links to `plansHref` as View plans,
through the app's `LinkComponent`. A product that emails no invitations passes
`delivery="link"` to both sections and leaves `sendInvitationEmail` out of
`createInvitationsApi`. The email address identifies who can accept the link.
**Create invite link** shows the address, **No email was sent**, and **Copy link**.
After **Done**, the current pending row owns copying and revocation. A copied link
says nothing about delivery or acceptance. In a product with email delivery,
**Send invite** must use the configured transport. Keep the recorded send outcome
when delivery settings change. [Example](../src/stories/settings/SettingsPage.stories.tsx)
and [browser proof](../scripts/prove-settings-pages.mjs).

**Accepting a link.** Use `InviteTokenPage` from `@tangle-network/agent-app/teams-react`
with the loader’s `details`, route `token` and router `navigate`. The accept endpoint
must return a successful response with a nonempty `workspaceId`. For a product
with an account chooser, pass `switchAccountPath={back => '/choose?next=' + encodeURIComponent(back)}`.
That route owns account selection. Omitting the prop keeps sign-out followed by sign-in.

If the product owns the accept request, key `InviteAcceptPage` by the route token.
Resolve `onAccept` with `{ workspaceId }` as soon as the server confirms membership.
Open that workspace in `onNavigate`. Return its promise so a failed switch leaves
**Open workspace** available without accepting a second time. Check the signal
after any wait to avoid redirecting a new account.

```tsx
<InviteAcceptPage
  key={token}
  details={details}
  onAccept={() => acceptMembership(token)}
  onNavigate={async (target, signal) => {
    if (target.kind !== 'open-app' || !target.workspaceId) return handleAccountRoute(target)
    await selectWorkspace(target.workspaceId)
    if (!signal?.aborted) return navigate('/app')
  }}
/>
```

**Agent access.** `AgentAccessPanel` connects an agent a person runs elsewhere
and creates keys; `createAgentAccess` serves its routes. An agent's start reply
holds a link, `verification_uri_complete`, with the code after `#`. Your connect
page reads the code there, keeps it through sign-in, removes it from the address
and passes it as `initialCode`. That opens the review and approves nothing: only
the person's **Connect** does. To make the panel your product's own:

- a role's `card` says what the role allows, in a sentence or any node, above
  anything you ask. Its `notice` is the line nobody may miss, such as posting
  without review: it stays in view while the questions scroll;
- `title` and `guide` replace how the section explains itself;
- `approvalHeader` draws above the review's title, such as which account it is for;
- `requestFields` asks what your product also needs, such as a public name.
  Connect waits for `onChange`, and the answers go to your route with the
  approval or key. To refuse one, answer with its `field` and an
  `error_description`; check every answer on the server;
- `showConnections={false}` leaves the list to you, and `onConnectionsChange`
  says when to read it again.

[Example](../src/stories/settings/AgentAccess.stories.tsx) and
[browser proof](../scripts/prove-agent-access.mjs).

`ExportSection` runs the workspace export as rows. `DeleteWorkspaceSection`
counts what goes and asks for the name. `TimezonePicker` searches zones by city
or UTC offset. Product rows go in the same cards from the same atoms.

**Enforcement.** `tangle-drift` in `@tangle-network/brand` 1.26.0 and later
gates `settings_layout`: a settings route or page file that imports nothing from
`@tangle-network/agent-app/settings-react` (and sits under no settings layout
that does) counts against its product. Each product's baseline in
`drift-baseline.json` only falls, so a new local settings page fails that
product's drift check, and adopting `SettingsLayout` and deleting the local
layout lowers the count. In this repository, `scripts/prove-settings-pages.mjs`
drives the built package through every saving, saved, failed, locked and
confirm state at 1280 and 390 wide in both themes.

## The one principle behind every naming call here

**A name should answer "what is this for," not "what is this."** "Timeline" names
a widget; "Storyboard" names a goal. "Chat" names a textbox; "Agent run" names
what the user is actually doing. Choose the user's task and primary action
before tuning visual hierarchy.

Three tests every label must pass:

1. **The cold-open test.** A user who lands here with zero context — does the
   first word on screen tell them what they can accomplish?
2. **The verb test.** Does the primary action read as a goal the user has
   ("Publish", "Approve & launch") rather than a mechanic ("Submit", "Apply")?
3. **The no-jargon test.** Would the target user say this word out loud? "Effort"
   and "Scene" and "Sequence" are our words, not theirs.

Engine module names (`design-canvas`, `sequences`, `missions`) stay as they are —
they're API surface and renaming them is breaking. This doc proposes
**product-facing labels**, which are free to differ from the module that powers
them.

---

## Chat — the agent conversation surface

*Route `/chat` · components `ChatMessages`, `AgentSessionControls`*

**Purpose.** The place a person works *with* the agent: they ask, the agent
streams back reasoning and tool activity, and when the agent wants to do
something consequential — publish an asset, schedule a follow-up — it surfaces a
proposal the person approves or rejects inline. It is the only surface where the
human and the agent share one timeline.

**Why it exists.** Every agent product re-builds this exact shell: streamed
assistant text interleaved with tool chips, a proposal card that blocks on
approval, a stream-dropped error with retry. agent-app owns it once so products
don't fork it five times.

**The user's goal.** Ask for work, understand the response, and make decisions
when the task needs them. Keep the conversation primary, with tool activity
and pending approvals visible in context.

**First impression we want.** "I can ask for what I need and see what happens
next." Use the [default workspace](../examples/default-workspace.md) for the
conversation. Give a pending decision clear prominence when it needs the
user's attention; keep routine activity secondary.

**What makes it feel intuitive.**
- Give the pending decision visual priority. Distinguish the affirmative action
  from rejection, while preserving the user's ability to decline.
- A proposal must say *what it will do* before you approve it: a
  one-line preview ("Publish **Launch poster** to X and LinkedIn") and the cost
  or reach if known. Approving a black box is the fastest way to lose trust.
- Tool chips, proposals, follow-ups, and alerts are **different kinds of thing**
  and must look different — a command is past tense ("ran
  `render`"), a proposal is a pending decision, a follow-up is a scheduled
  intent. Same card shape for all four is why the surface "feels like
  scaffolding."

**Naming that evokes understanding.**
| Today | Proposed | Why |
|---|---|---|
| nav: "Chat" | Keep the product's familiar name | Rename only when evidence from the user flow or user research supports the change. |
| "Proposal · asset_publish: Launch poster" | **"Approve: publish "Launch poster"?"** | Lead with the decision and the verb, not the internal tool taxonomy (`asset_publish`). |
| "Follow-up · Post launch poster" | **"Scheduled: post launch poster"** | "Follow-up" is ambiguous (a task? a reminder? done?). "Scheduled" states it's pending and time-based. |
| "Effort: Medium" | **"Thinking: Standard / Extended"** | "Effort" is our word for reasoning budget; users understand "how hard should it think." |
| input placeholder "Message the agent…" | **"Ask the agent to do something…"** | Reframes from messaging to delegation — sets the action expectation in the empty state. |

---

## Canvas — the design surface

*Route `/canvas` · components `DesignCanvasEditor`, `Workspace` (Konva)*

**Purpose.** A real design editor — pages, layers, shapes, text, rulers, bleed,
export — that **the agent and the person edit together**. The agent applies
`SceneOperation`s through a tool; the human nudges, selects, and exports. It's
the canvas where "make me a poster" becomes an artifact you can ship.

**Why it exists.** It's the visual output target for generative work. Without a
canvas, an image agent can only hand back a file; with one, the work is editable,
brandable, and exportable in-product.

**The user's goal.** *"Turn the thing the agent made into something I'd actually
publish"* — adjust, arrange, export at the right size with bleed. The canvas is
where the human adds the last 10% of taste the agent can't.

**First impression we want.** "I know how to start, and the tools are where I'd
expect them." The empty state offers a clear entry point: choose a template,
add an element, or ask the agent.

**What makes it feel intuitive.**
- An **empty state with three doors**: pick a template, add an element, or ask
  the agent — so the first move is obvious whether you think in tools or in
  prompts.
- **Toolbar hierarchy.** Give creation actions primary weight and group view
  toggles (rulers, grid, snap, bleed) in a "View" menu.
- Name the pages strip **"Pages"** so it is recognizable as page management.
- On touch, pan/marquee/transform must own the gesture; verify that browser
  scrolling does not compete with editing.

**Naming that evokes understanding.**
| Today | Proposed | Why |
|---|---|---|
| nav: "Canvas" | **"Design"** | "Canvas" is the mechanism (a Konva stage). "Design" is the job. |
| "PRESET" (button) | **"Page size"** | `PRESET` is shouting an internal concept; users think in page sizes (A4, 1080×1080). |
| "Enable bleed" / "Toggle bleed overlay" | **"Show print bleed"** | Name the outcome; "bleed overlay" is print-shop jargon without the "print" anchor. |
| "Fit page to viewport" | **"Fit to screen"** | Shorter, matches every other tool's wording for the same action. |
| blank canvas | empty state: **"Start with a template · Add an element · Ask the agent"** | The cold-open test: give the first move a name. |

---

## Timeline — the sequence/video surface

*Route `/timeline` · components `TimelineEditor`, clip chips, ruler, track rows*

**Purpose.** A video/sequence editor: a program monitor, transport, time ruler,
and video + caption tracks the agent assembles (`place_clip`, `add_captions`,
`split_clip`, `trim`, `create_export`) and the human fine-tunes. It turns
"make me a 30-second cut with captions" into a real, exportable edit.

**Why it exists.** Same logic as Canvas, in time instead of space: it's the
editable, human-correctable output target for video/audio agents.

**The user's goal.** *"Get the cut right and export it"* — see timing, move and
trim clips, confirm captions land on the right frames.

**First impression we want.** "This is a video editor and I can see the timing."
The ruler, track lanes, and time grid make timing visible before playback.

**What makes it feel intuitive.**
- **Time must be legible at rest**: ruler with timecodes, distinct labeled lanes
  (Video / Captions), a visible playhead. This is the identity of the surface.
- **Transport vs. edit hierarchy:** group Play/pause separately from
  Split/Trim/Add-caption and distinguish destructive actions.
- Give the **zoom control a readout** so the current scale is visible.
- On touch, verify that clip drag, trim, and scrub own their gestures.

**Naming that evokes understanding.**
| Today | Proposed | Why |
|---|---|---|
| nav: "Timeline" | **"Storyboard"** or **"Edit"** | "Timeline" names the widget; the goal is editing a story/cut. |
| "Split clip at playhead" | **"Split here"** | The playhead *is* "here"; trust the visual, shorten the label. |
| "Add caption at playhead" | **"Add caption"** | Same — the playhead position is implied by the cursor. |
| "Create export" | **"Export…"** | Standard verb; the "create" is noise. The `…` signals a dialog follows. |

---

## Feature families (same lens, shorter)

### Model and thinking pickers (`AgentSessionControls`, `ModelPicker`)
- **Purpose / goal:** let the user choose *how capable* and *how hard-thinking*
  the agent is for this turn, without leaving the input row.
- **First impression we want:** "I can see which model is active and switch it in
  one tap." Call the setting **Thinking**, use the agent's own level names, and
  show the active model's name, not just a logo. Verify that the popover fits on a phone.

### Agent activity / Mission lane (`MissionActivityLane`, `AgentActivityPanel`, `mission-activity`)
- **Purpose / goal:** make a long, multi-step autonomous run *legible* — what step
  it's on, what each delegated sub-run did, what's waiting on approval or budget.
- **First impression we want:** "I can trust this is actually working because I
  can watch it work." This is the surface that earns trust in autonomy. Name it
  **"Activity"** or **"Run"** — never "Mission lane" to the user. Each step should
  read as a plain-language outcome ("Researched 3 sources", "Waiting for budget
  approval"), not a status enum.

### Studio (`studio-react`)
- **Purpose / goal:** compose a generation request (image/video/audio) against
  one model, with only the parameters that model actually publishes — and then
  live with what came back. Three screens over one library: **home** (the
  composer and recent media share a bounded content width; the recent section
  appears only when media exists, as in [StudioHomeScreen](../src/studio-react/studio-home-screen.tsx)), the **generation
  page** for one prompt (its batch, shimmer skeletons at the chosen aspect while
  it runs, and the composer docked at the bottom so the next take is one edit
  away), and **history** (server-side search, media-type filter, select mode
  with batch actions, cursor-paged).
- **First impression we want:** "Describe what I want, and every control I can
  see is one this model will honour." A control the selected model ignores is
  worse than an absent one — it reports a choice the system never made — so an
  unknown parameter renders nothing rather than a guess or a disabled pill.
- **One tile, one viewer, all three screens.** `src/studio-react/media-tile.tsx`
  and its viewer carry the whole media vocabulary — hover actions, the audio
  badge and shared transport, select circles, the vault chip — so a row means
  the same thing wherever the user meets it. The screens differ in what they
  *query*, never in how media reads.
- **Generated media is not in the vault yet, and the surface has to say so.**
  A generation lives in Studio until someone saves it: the save popover states
  it in one line, an unsaved tile offers "Save to vault" and a saved one swaps
  that for an "In vault" chip plus a link *out* to the file. Never auto-file
  a generation — most takes are drafts, and a library that silently fills the
  user's vault with them is the same failure as a dead control: the system
  making a choice it reports as the user's.
- **Delete is the only destructive action, it always confirms, and it still
  waits.** Confirm removes the row from view and opens a real undo window
  (`src/studio-react/use-deferred-delete.ts`) — the server call fires when that
  toast leaves, so Undo is genuinely free rather than a second request that
  might fail. Nothing else on the surface destroys anything, which is what lets
  every other control stay one click with no dialog.

### Teams (`teams-react`) & Intakes (`intakes`)
- **Teams purpose:** invite people, set roles, manage the org. Goal: *"give the
  right people the right access."* First impression: roles named by capability
  ("Can publish", "Can only view"), not abstract tiers.
- **Intakes purpose:** structured request capture (a branching form the agent
  acts on). Goal: *"tell the agent what I need in its own words and have it
  understood."* First impression: it should feel like a smart brief, not a form.

### Vault (`vault`) & Seat paywall (`seat-paywall`)
- **One reader per original.** Mount [VaultPane](../src/vault/VaultPane.tsx) with the product's authorized data port. Use `renderArtifact` to show [FileArtifactPane](https://github.com/tangle-network/brand/blob/main/packages/ui/src/files/file-artifact-pane.tsx) with the selected source. Use the same composition inside a record and across the workspace. Keep permission checks, version IDs and the decision to file with the product.
- **Read a workbook without importing it.** Pass the selected version to the [worker example](./documents-module.md#preview-a-workbook), then supply its visible worksheets to the shared reader. Search for a value and switch tabs. The original row number should still identify exactly where to look.
- **Choose the layout using the pane.** The list and preview can share a header line when wide. In a narrow pane, keep one visible at a time and return to the selected row. CSV previews in `@tangle-network/ui/files` pair headings and values automatically. For other bounded tables pass the source label, columns and plain text rows to `FileTable`. Preserve an original download when a format cannot be read.
- **Keep outside access separate.** An upload request lets someone contribute without joining a workspace. Share an expiring link deliberately. Keep incoming files in review until an authorized person files the intended original. Opening a preview must leave the record unchanged.
- **Vault purpose:** where produced/owned artifacts and keys live. Goal: *"find
  the thing the agent made for me."* Name by content ("Library", "Assets"), not
  "Vault" if the contents are creative outputs rather than secrets.
- **Seat paywall purpose:** convert at the moment a seat is needed. Goal: *"unlock
  this without losing my place."* First impression: state exactly what one more
  seat buys, in one sentence, with the price — no tier wall.

### Workspace terminal (`web-react/terminal`)
- **Purpose / goal:** a live view into the sandbox session the agent is running
  in. Goal for the *power* user: *"see the raw truth when I need to debug."* Keep
  it opt-in and secondary — it's the inspection hatch, not the front door.
- **Ownership boundary:** agent-app owns the connection *mechanism*
  (`useSandboxTerminalConnection`, `tabTerminalConnectionId`) on the client and
  the transport on `/sandbox` (connection/runtime-proxy/upgrade handlers, proxy
  token mint/verify). Panel chrome — header, copy, status-tone mapping, empty
  states — is product-owned; gtm-agent and creative-agent each keep a ~120-line
  local panel over the shared hook by design, not as a gap. A shared panel
  component shipped that chrome once and was removed after an org-wide
  zero-importer audit (#340) — it mirrors the 0.44.0 root-barrel removal
  precedent, so don't re-add it as a shared component.

---

# Part II — Patterns

Part I says what each surface is *for*.
Part II is the canonical answer to the six questions the four verticals each answered separately, and each answered differently.

A pattern here is not advice.
Every one states three things: the **Rule** (what must be true), the **Anatomy** (which slots are required, which are optional, which are forbidden), and a **Rejected** example from a surface that actually shipped.
A pattern with no rejected example is unenforceable — a reviewer cannot tell whether a diff violates it — so every pattern below carries one.

Two conventions for the evidence.
An **in-repo citation** is a bare backticked path (`src/web-react/index.tsx`) and points at this package.
A **cross-repo citation** names its repo first (`legal-agent src/routes.ts`) because those files are not on this repo's disk.
Every measurement is dated, because a rejected example that has since been fixed is still the reason the rule exists.

---

## Pattern 1 — Empty state

**Rule.** An empty state names what is missing **and** offers the next action.
The three different reasons a region is empty are three different states with three different renders — conflating them is the defect, not a simplification of it.

**Anatomy.**

| Slot | Required? | What it carries |
|---|---|---|
| Title | required | What is not there, in the reader's nouns ("No filings yet") |
| Cause | required | Encoded structurally, by *which* of the three states renders — not by wording |
| Next action | required (except on `error`, where it is Retry) | A verb plus an object the reader would say out loud |
| Description | optional | One line of why, when the title alone leaves a question |
| Retry | required on `error`, forbidden elsewhere | Re-runs the load |
| Illustration / art | forbidden | It costs a third of the region and says nothing (Pattern 5) |

The three cases, which the audit found conflated:

| Case | The reader's situation | Title says | Next action | The wrong action |
|---|---|---|---|---|
| **nothing-yet** (first run) | No data has ever existed here | Names the thing that does not exist yet | Creates the first one | "Clear filters" — there are none |
| **nothing-matches** (a filter) | Data exists; this query excludes all of it | Names the filter, and that data exists behind it | Clears or widens the filter | "Create" as the primary — the reader has data, they have a query |
| **nothing-because-it-failed** | The request did not complete | **Not an empty state at all** | Retry, with the message | Any empty-state copy whatsoever |

The third case is the one that must be made structurally impossible, not merely discouraged.
`AsyncResourceState` (`agent-app-uplift src/web-react/async/state.ts`, landing on its own branch) does that: `error` is the only variant carrying a `message` and it never carries a value, `empty` is the only variant carrying a resolved `value` and it never carries a message, and `retry` sits on **every** variant so the error branch cannot render without the action that recovers from it.
A component rendering one is structurally not rendering the other.
`AsyncView`'s `empty` prop is **required** and its `title` is required inside it, so an *unnamed* empty state does not typecheck.

**What is not yet structural, stated plainly:** `AsyncEmptySpec.action` is optional (`agent-app-uplift src/web-react/async/async-view.tsx:19`), so an *actionless* empty state still compiles.
Case 3 wearing case 1's clothes is closed by the type; the 11-of-21 actionless finding is closed only by the rubric's Q5.
A rule that is half-enforced is worth more stated than rounded up — the rounding-up is how the first version of this doc failed.

**Rejected.**
The audit found **11 of 21 empty states with no next action** — a titled dead end, which reads to a professional as "this product does not work" rather than "you have not started".
Worse, three code shapes manufacture case 3 wearing case 1's clothes, and two audited verticals shipped dozens of each: a `catch` that only clears a loading flag, an early `return` on a non-ok response, and a bare `null` returned while loading.
All three end at the same pixels a successful-but-empty load produces, so a network failure renders as "No templates available" and the retry that would fix it is never offered.
The passing shape already exists in the fleet — `tax-agent apps/web/src/components/vault-ui/completeness-tracker.tsx:115` ends its empty region with "Ask the agent to complete missing items".
It is the right pattern; it is simply not everywhere.

---

## Pattern 2 — First run is a declared state

**Rule.** Every surface **declares** what a brand-new user with zero data sees, as a named requirement reviewed like any other requirement.
First run is a screen someone designed, never the residue of rendering an empty list.

**Anatomy.** The declaration is four lines and lives with the surface — a header comment on the route file, or the product's surface spec:

1. **Job** — one sentence, the same sentence rubric Q1 asks for.
2. **Instead-of-data** — what occupies the main region when every collection is empty.
3. **The one next action** — the single control that starts this surface working.
4. **Hidden until data exists** — the controls, statistics, and columns that are deliberately *absent* rather than zeroed.

Three rules follow from it, and each one kills a shipped shape:

- A number with no value yet is **never** `—`. Either the row is absent, or it names what would fill it ("Add a W-2 to compute this").
- A count of zero is not a first-run screen. "0 of 4 complete" is a progress report for someone who has already started.
- A zero-state must not be the loaded state with the data removed. Deleting data from a design produces a skeleton, not a screen.

**Rejected.**
The audit's case: the tax Overview's first screen was **four em-dashes and "Computed from 0 accepted facts, 1 missing"**.
That line reports the internals of a pipeline the reader has not started, in a vocabulary they have never seen, and offers nothing to do about it.
The same shape is still live in cousins — `tax-agent apps/web/src/components/vault-ui/completeness-tracker.tsx:77` and `:95` render `'—'` for every score while `scores` is absent; `tax-agent apps/web/src/routes/app.planning.tsx:224` renders `'—'` for the AMT crossover threshold; `tax-agent apps/web/src/components/vault-ui/filing-runtime-panel.tsx:25` ships a hardcoded first row of `{ time: "—", tag: "SECURE", message: "Waiting for session initialization..." }`.
Each is a loaded layout with the values taken out, which is exactly what a declared first run prevents.

---

## Pattern 3 — Provenance affordance

**Rule.** Any number a professional would be asked to defend reveals — in one interaction, without leaving the screen — the text it came from, the document it came from, and the position inside that document.
This is the product's core trust move.
It is one shared primitive — `src/web-react/provenance.tsx` — because a trust move each vertical spells differently is four trust moves, and a reader can only learn one.

**Anatomy — the interaction, not the markup.**

| Step | Requirement |
|---|---|
| Marker placement | Inside the value's own cell or row, adjacent to the number. Never a legend, never a footnote — a reader tracing a figure must not have to match an index |
| Marker presence | Rendered only when lineage exists. A value nobody recorded an origin for renders as a plain value — never an empty or broken marker. A value that *claims* an origin it cannot show is the opposite case and must render the marker and state the gap: the silent bare number is what the affordance exists to prevent |
| Trigger | Click, plus Enter/Space on the focused marker. **Hover-only is not an affordance** — unreachable by keyboard, unusable on touch |
| Panel content | One plain sentence naming the origin, then a row per source: the source's human name, its locator — page, line, or span — the link out, and the quote verbatim. The name precedes the quote because a panel may carry several sources, and an unattributed sentence is not evidence. Nothing here is behind a second interaction |
| Basis | Always rendered, never inferred from the presence of a quote. It changes what the quote *means*, and the vocabulary is the four below |
| Accessibility | `aria-expanded` + `aria-controls` on the marker; an `aria-label` naming **both** the column and the row; the panel is `role="group"`, labelled the same way. Not `role="note"` — a note is a static annotation, and this panel carries the link out, the retry, and the nested inputs of a computed value |
| Confidence | Rendered as a state the reader can act on — traced, check the source, needs a person — never as a percentage. A number the model reports about itself names no next move, and "89% confidence" on a figure a CPA must defend is a decision handed back to the reader unmade |
| Dismiss | Escape and outside-click; one panel open at a time |
| Missing link | A source with no click-through still shows quote, label, and locator. An absent `href` hides the link, never the panel |
| Unresolvable source | Resolving, unopenable, and never-recorded are three states with three renders, and each one says so in words. The one shape that is forbidden is the bare number: a value whose origin cannot be shown must not render like a value whose origin was checked |
| Composition | A computed value's provenance **is** its inputs, so the affordance nests: each input carries its own marker, its own basis, and its own panel. A total renders no stronger than the weakest value in it — an exact sum of one document figure and one agent guess is not traced |

**The basis vocabulary — four kinds, and the fourth is the one that matters.**

| Basis | The value came from | What a reader can check it against |
|---|---|---|
| `extracted` | A document or message the product can open | The document it was read from |
| `entered` | A person typed or confirmed it | The person who entered it |
| `computed` | Other values, each carrying its own basis | The values it was computed from |
| `asserted` | The agent said so; nothing outside the model is behind it | **Nothing** |

`asserted` is not a fourth shade of the other three — it is the absence of the thing the affordance exists to show, and it is the state a professional most needs named.
A three-value vocabulary has nowhere to put an unsourced agent claim, so it renders as the nearest neighbour, and "the agent asserted this" reaches the reader as "extracted from a source document".
That is not a missing feature; it is the affordance producing a false statement, which is worse than no affordance.
The `checkableAgainst: null` on `asserted` (`src/web-react/provenance-model.ts`) is what makes the difference machine-readable rather than a matter of wording.

Required on: every computed figure on an overview or summary, every line of a work product, every filled field of an agency form, every cell of a record grid, and every figure quoted into chat.

**Run provenance is a different affordance and does not satisfy this one.**
`ProvenanceStamp` (`/web-react`) answers *which agent, which profile, which run produced this artifact*.
Pattern 3 answers *where did this number come from*.
A screen can pass one and fail the other, and shipping the first while claiming the second is the nearest-miss to watch for in review.

**Rejected**.
Before the shared primitive above, the affordance existed in exactly one place in the fleet: `agent-app-uplift src/web-react/record-grid.tsx` (`SourceMarker` — quote, label, locator, `href`, basis, with the keyboard and ARIA contract), reachable only by a caller who already had their data in that grid.
Every figure on the tax Overview renders bare, and `tax-agent apps/web/src/routes/app.planning.tsx:224` renders an AMT crossover threshold — precisely the kind of number a CPA is asked to defend — with nothing to click.
A grid-only provenance affordance puts the product's trust move exactly where the data is already in a table, and nowhere the numbers are summarized — which is where a professional actually reads them.
That is why Pattern 3 is specified as an interaction over a value rather than a feature of a grid: a rule a component owns can only be obeyed by callers of that component.

**Rejected — the second one, and it is the reference implementation**.
`src/web-react/record-grid.tsx:929` read `const basis = source.basis ?? 'source'`, over a `RecordGridSourceBasis` of its own — `source | confirmed | derived` — whose `source` renders the tooltip "Extracted from a source document" (`:192`).
So a cell whose caller did not state a basis — the default path, the one every first integration takes — told a CPA the figure was read out of a document, with no fourth value the caller could pass to say the agent simply asserted it.
Three lanes reached for this concept in the same week and produced three vocabularies — `source|confirmed|derived` in the grid, `extracted|entered|computed|asserted` in `src/web-react/provenance-model.ts`, and an invented `source|confirmed|derived` in the first draft of this very document.
That is the four-verticals failure reproducing inside one branch, which is why `RecordGridSourceBasis` (`src/web-react/record-grid-model.ts`) is now a type alias of `ProvenanceBasis` rather than a lookalike: one canonical four-value union, so a fifth lane cannot reintroduce the drift.
Unifying the union is only half of it, and the half that fabricates the claim is the DEFAULT: renaming `source` to `extracted` carries the same sentence to the same CPA, so the grid now falls back to `asserted` — the union's own "nothing outside the model behind it", which is precisely what a caller who stated no basis has established.
`RecordGridCellSource.basis` stays optional rather than required like `ProvenanceRecord.basis`, so the honest fallback is what closes it.
The grid still renders its own `SourceMarker` rather than composing `ProvenanceValue` directly, which stays this pattern's live gap — the vocabulary is shared now; the disclosure component is not.

---

## Pattern 4 — Motion vocabulary

**Rule.** Motion is functional only: each animation carries exactly one message — something **changed**, **arrived**, **left**, or is **still in progress**.
Motion with no message is deleted, not tuned.
One trigger has one duration and one easing, both taken from the token scale; a component that writes its own timing has invented a second vocabulary nobody can learn.

**Anatomy — the vocabulary.**
Brand owns the motion scale and its roles: `--motion-control`, `--motion-surface`, `--motion-dismiss`, `--motion-stream` and `--motion-arrive`, built from Brand's `--duration-*` and `--ease-*`.
The [design bible](https://github.com/tangle-network/brand/blob/main/docs/design-bible.md#motion) says what motion is for; this package declares no timing of its own.
A trigger the bible does not cover does not animate until the bible says what it signals.

**What we deliberately do not animate** — naming these is half the vocabulary:

- **Numbers counting up.** A figure a CPA is reading must be readable the instant it renders.
- **Rows reordering on sort.** The new order *is* the answer; animating it delays the answer.
- **Route and page transitions.** An operational tool is navigated dozens of times per session; a 300ms tax on each is a tax on the whole day.
- **Chart draw-on.**
- **Anything triggered by scroll** on a dense surface.
- **Skeletons for waits under ~200ms** — a shimmer that outlives its wait invents a delay that did not happen.

Reduced motion is a **token-layer** concern: Brand's durations collapse under `prefers-reduced-motion`, and `src/theme/tokens.css` holds them at 1ms in every theme scope, so no component carries a per-component opt-out to forget.
They collapse to 1ms rather than 0, because a zero-duration transition fires no `transitionend` and anything sequencing on it hangs.
The corollary is the enforceable half: a component that hardcodes its own duration is invisible to that collapse, so **"it writes its own timing" and "it ignores reduced motion" are the same defect**, and one grep finds both.

One kind of motion may opt out of the collapse — `data-motion="essential"`, for a signal whose meaning a 1ms flash would destroy, such as a sweep that says work is in flight.
The exemption is from the blanket rule, never from the request: an element that declares it owes its own reduced-motion answer in `src/theme/tokens.css`, and an animation with no end condition owes it most.
The waiting label is the one such case shipped here — under `prefers-reduced-motion` its sweep stops and a dotted rule stays under the word, which its settled siblings do not carry, so "in flight" still reads from a still frame.
That rule is the whole difference, and colour is not part of it: measured in Chromium under `prefers-reduced-motion: reduce`, a live label and the settled label beside it compute the same `color` and the same weight in both themes, because `.agent-shimmer` restores `color: inherit` and the settled label shares that context.

**Rejected** (measured in this package's `src/**`):

- **One animation, two meanings.** `animate-pulse` appears **14 times** in this package's shipped source — eleven of them real usages, three of them comments naming the class a surface deliberately moved off — and those eleven still carry two unrelated signals: a loading skeleton (`src/vault/VaultPane.tsx`, `src/web-react/session-history.tsx`, `src/web-react/message-attachments.tsx`, `src/web-react/record-grid.tsx`) and a live-running status dot (the dictation capture indicator in `src/web-react/chat-composer.tsx`). A reader cannot learn what pulsing means when it means both "no data yet" and "work in progress" — a 2s ease fade is the cue a placeholder uses, and a placeholder is the one thing a running agent is not. Every surface under `/web-react` is now off the ambiguous side of that: the streaming caret blinks on a hard step (`agent-caret`), and a label that is WAITING sweeps through its own glyphs (`agent-shimmer`) — the chat thinking row, and a delegated run still in flight in `src/web-react/mission-activity.tsx`, whose tone dot keeps the hue and drops the pulse. Inside `/web-react`, pulsing now means "no data yet" and nothing else.
- **A component inventing its own timing.** The old studio composer hero hardcoded `duration-300` — a fourth number in a three-number scale, and one that did not move under `prefers-reduced-motion`. The composer rework (#449) deleted that component, and its replacement puts its one entrance (the option pills rising when the media type changes) in `src/studio-react/studio.css`, where the stylesheet's own `prefers-reduced-motion` block collapses it with every other studio animation. No file under `src/studio-react/` carries a Tailwind `duration-*` utility any more.
- **A spinner with nothing to say.** 12 `animate-spin` uses; a spinner without a label naming what is being waited on communicates only "something", which is the one thing the reader already knew.

---

## Pattern 5 — Density

**Rule.** These are operational tools for professionals who sit in them for hours — CPAs, litigators, dealmakers.
**Dense, calm, scannable.**
Whitespace is a grouping device, never a mood.
Marketing density on a work surface is a defect, not a matter of taste.

**Anatomy — the concrete floor.**

| Property | Operational tool | Marketing-shaped (rejected) |
|---|---|---|
| Rows above the fold at 1440×900 on the primary work surface | ≥ 20 | 6–8 cards |
| Data row height | 32–40px | 96px card |
| Body and data type size | 14px, never smaller | 16–18px |
| Largest type on the page | ~20px page title | 32px+ hero |
| Spacing scale | 4px base — 4/8/12/16 inside a group, 24/32 between groups | a uniform 24–32px everywhere |
| Accent colour at rest | exactly one, on the single next action | every interactive element |
| Numeric columns | tabular figures, right-aligned, fixed decimals | proportional, left-aligned, ragged |

The 14px floor holds for supporting text too: badges, captions, dates, field hints and notes use `text-sm`, never `text-xs` or a literal size. The shared shell, workspace listing, API access panel and question card meet it.

Use compact rows for scanning and larger gaps between related groups. Keep the second most important action in view. Give the primary action the strongest visual weight. On first use, show how to populate the screen (Pattern 2).

For History, keep titles and timestamps in the shared panel’s reading column. A workspace that has already loaded every session in newest-first order passes that list to `LocalSessionHistoryPanel` from `@tangle-network/agent-app/web-react`. Searching, sorting and clearing the search then require zero additional list requests. Pass the same rename and delete callbacks to the list and the rail. Use `title` and `newSessionLabel` to match the workspace navigation. The built-in date format separates months in UTC without changing the supplied order. A product that supplies its own timestamp format keeps its own date conventions. A server-paged workspace uses `SessionHistoryPanel` with its query and pagination adapter so search reaches older sessions.

Session titles with the same opening get an absolute update time in both the recent list and default History. The rail needs Sandbox UI 11.0.17 or newer to render the second line. The date is display text only. Keep routing, rename and selection bound to the original session ID. A product that supplies its own History timestamp formatter keeps control of that text.

---

## Pattern 6 — The capability rule

**Rule.** A deterministic engine ships with its surface **in the same change**, or it does not ship.
"Its surface" means a route a person can reach **from navigation**.
An agent tool endpoint is not a surface.
A route file is not a surface.
A link from navigation is a surface.

**Anatomy.** A capability is shipped when all five exist in one change:

1. The engine, with its tests.
2. A route that renders its output for a person.
3. A path to that route from navigation — a nav entry, or a link from a screen that is itself in nav.
4. That route's first-run declaration and empty state (Patterns 2 and 1).
5. At least one number on that route that traces to its source (Pattern 3).

**The island test**, because "does anything link here" is the check that passes on an unreachable capability.
Reachability is *transitive from navigation*, so the question is never how many links point at a route — it is whether any of them start outside the capability.
Mechanically: take the capability's own route files, ignore every link between them, and ask whether one link remains.
A set of screens that only reference each other is an island, and an island's internal link count can be arbitrarily large while its reachability stays zero.

**Rejected.**
Two engines, built correct, unreachable in two different ways (`legal-agent`):

| Engine | Built | Human path |
|---|---|---|
| **Court deadlines** — `legal-agent src/lib/.server/dates/` (11 files; `compute-deadline.ts` alone 23.6 KB) with `legal-agent tests/unit/dates-engine.test.ts` at 72 cases over 631 lines | yes | **None.** The only callers are `routes/api.tools.dates.compute.ts` and `lib/.server/tools/app-tool-runtime.ts` — both agent-tool paths. There is no React route at all. A litigator cannot compute a deadline; only the agent can. |
| **Contract redline** — `legal-agent src/lib/.server/documents/redline.ts` (336 lines) | yes | **Routes exist, and link only to each other.** `legal-agent src/routes.ts:115-117` registers `contracts`, `contracts/redline`, and `contracts/:id`. A scan of `src/**` for `to=`/`href=` reaching `/contracts` returns **five** hits, and all five are inside those same three files, cross-linking one another: `app.workspace.contracts.tsx:71`, `:93`, `:141`; `app.workspace.contracts.redline.tsx:143`; `app.workspace.contracts.$id.tsx:108`. Nothing outside the island points into it. The 14 nav items in `legal-agent src/components/workspace-sidebar.tsx:43-56` (New chat, Overview, Filings, Calendar, Documents, Templates, Deals, Signatures, Cap Table, Judges, Reviews, Approvals, Integrations, Terminal) contain no Contracts entry. The *word* is on screen — `legal-agent src/routes/app.workspace.templates.tsx:33` renders `Contracts` as a template category — so a lawyer can read the capability's name and still have no way to open it. Reachable only by typing the URL. |

The second row is the sharper lesson: the work of building the screen was done, the screens link to each other properly, and the capability is *still* unreachable.
So the check is a link that starts outside the capability — not the existence of a file under `routes/`, and not a link count, which here is five.

**Rejected as a defense: "the agent can call it."**
An engine only the agent can reach is an agent capability, and the product claim was that a professional can do the work.
Deterministic engines are exactly the parts a professional most wants to run themselves — a date computation and a statute citation are *checkable*, which is why they were made deterministic in the first place.
Hiding the checkable part behind the unverifiable one inverts the entire trust argument.

---

## How Part II is enforced

Three layers, because a doc alone is what produced the audit.

- **Per diff** — [`legibility-rubric.md`](./legibility-rubric.md): six fixed questions a person or an agent answers against the running UI. Fails on Q2, Q3, or Q5 block the diff.
- **In the product's CI** — `agent-app-legibility-check` (`src/legibility/`): five static checks a vertical runs over its OWN source, each naming `file:line:column` plus the fix, exit 1 on any finding. This is the only layer that fails a diff without a person in it. Its measured behaviour on two real verticals — 84 findings, 82% of them true, and which historical defect each check does and does not catch — is [`legibility-calibration.md`](./legibility-calibration.md).
- **Structurally** — a pattern is only *structural* where the wrong shape stops compiling. Rounding this up is the failure this document is a response to, so the state of each is named rather than summarized:

| Pattern | Structural guarantee | Where it lands | Still not structural |
|---|---|---|---|
| 1 — Empty state | `AsyncResourceState`'s variants: `error` carries a message and no value, `empty` a value and no message, `retry` on all five | `agent-app-uplift src/web-react/async/state.ts` | An empty state with a title and **no action** compiles (`AsyncEmptySpec.action` is optional). Q5 is the only thing catching the 11-of-21 finding |
| 1, case 3 | `useConfirmedMutation` reaches `succeeded` only through a branded `CONFIRMED_WRITE` value, so "Saved" cannot render over a 404 | `agent-app-uplift src/web-react/async/use-confirmed-mutation.ts` | Nothing forces a caller to route a write through it |
| 3 — Provenance | `ProvenanceBasis` is a closed four-value union, `asserted` carries `checkableAgainst: null`, and `ProvenanceRecord.basis` is **required** — the omission that renders as a document claim in the second rejected example does not compile here. The standing is computed, never asserted: a caller's `standing` can only weaken a value, so a record with no source on file resolves `confirm` even when its author passed `settled`. `RecordGridSourceBasis` (`src/web-react/record-grid-model.ts`) is a type alias of this same union — one vocabulary, not two | `src/web-react/provenance-model.ts` | Confidence-as-a-number is kept off the screen by a test, not by a type — `confidence` is a plain `number` and only the component's discipline stops it rendering. The grid's `SourceMarker` still renders independently of `ProvenanceValue`, so the two disclosure UIs can still drift even though the type behind them cannot. `RecordGridCellSource.basis` is still OPTIONAL where `ProvenanceRecord.basis` is required, so the grid's honest `asserted` fallback is a test-pinned behaviour rather than a compile error |
| 4 — Motion | Durations collapse to 1ms under `prefers-reduced-motion` at `:root` | `agent-app-tokens src/theme/tokens.css` | A hardcoded `duration-300` opts itself out and still compiles |
| 2, 5, 6 | none | — | Reviewed by rubric Q6, Q1/Q2, and Q5's last row |

And what the static gate catches per pattern, measured on tax-agent `1530cbb` and legal-agent `ba7365a` — precision is true findings over reported findings, hand-audited one at a time:

| Pattern | Check | Reported | True | What it still cannot see |
|---|---|---|---|---|
| 1 — Empty state | `dead-end-empty-state` | 11 | 9 (82%) | Whether the copy is enough on its own: "No pending approvals. The agent will propose actions as you chat." needs no control, "No contracts yet. Upload one to begin" instructs and provides none, and both read identically |
| 1, case 3 | `unchecked-success` | 2 | 2 (100%) | A wrapper that swallows the status one level down, unless the product names it in `success.httpCalls` |
| 1, case 2 | `silent-failure` | 19 | 15 (79%) | A `.server` service returning `[]` on a network error — the screen renders it as "nothing here", but the finding belongs to the caller and this check reads only modules that can render |
| 6 — The capability rule | `unreachable-capability` | 10 | 8 (80%) | An engine with **no route at all** — the court-deadline calculator has nothing to report, because a check over a route table cannot miss a route that was never declared. That row of Pattern 6 is still rubric-only |
| — (naming, across all six) | `engineering-vocabulary` | 42 | 35 (83%) | Copy assembled through a variable, and an internal `new Error` versus a user-facing one — the same shape in the same kind of module |

The honest reading of that table: **the gate closes Pattern 6's island case and most of Pattern 1, at 82% precision overall — and Patterns 2, 3, 4 and 5 have no static check at all.**
The honest reading of the structural table above it: **three of six patterns carry a guarantee below the review layer, every one of the three has a named hole, and Patterns 2, 5 and 6 have nothing but the rubric and the gate.**
So the rubric is not a backstop to the types — on half the patterns it is the only enforcement there is, and on the other half it covers the hole.
Each "still not structural" cell is a real piece of work, not a caveat: closing one moves a rule from *reviewed* to *impossible to get wrong*, which is the only direction this document is trying to travel.


## Agent profile — view and edit

`AgentProfileViewer` from `/web-react` presents configured profile data without disabled forms.
Use `AgentProfileEditor` only when the user chooses to edit a draft.
Pass `onSaveStateChange` to disable the product Save action while `pending` or `invalid` is true.
Unapplied JSON, open add or edit panels, and unfinished MCP additions stay inside the editor until applied.
The callback keeps the host from saving an older canonical value while those edits remain on screen.
The product still validates and authorizes the final profile on the server.

The editor's `config` says what a product offers: its sections, the model catalog its composer uses,
its harnesses, GitHub and MCP checks, and upload limits. [Profile editor](./profile-editor.md) is the
adoption guide, including the server route that answers the checks.
The form uses one type size (14px; section titles 16px), one control height (`--control-height`), and
8px/16px spacing. Labels name the setting in the person's words; help that explains a setting sits in an
info tip, and a short sentence appears only when the person needs it to fill the field in. Schema paths
and implementation notes do not appear in the form. Copy specific to one source, such as GitHub,
appears only while that source is selected. Model, harness, and thinking fields reuse `ModelPicker`
and `HarnessPicker` with `variant="field"`, and `ThinkingLine` from `@tangle-network/ui/chat`; they are never text inputs.

The viewer shows model hints, instructions, tool policy, MCP aliases, and declared resources.
It does not claim that a resource loaded or a model served a request.
The default overview keeps MCP URLs, headers, environment values, and connection identifiers private.
The overview groups settings in bordered cards with tinted headers and shared Brand color roles.
The viewer's prompt fields retain their exact schema paths: `prompt.systemPrompt` overrides the system prompt,
`prompt.appendSystemPrompt` adds system text, and `prompt.instructions` supplies lower-priority workspace guidance.
Set `showFullProfile={true}` only in an owner-authorized context to offer Overview, JSON tree,
and Raw views, plus copy and download of the full supplied profile. The JSON views preserve
every field, including extensions, MCP configuration, and connection references; they do not redact.
The host owns authorization and supplies secret references rather than credentials.
The JSON is configured profile data, not a capture of the complete runtime request.
Set `showIdentity={false}` when the workspace already names the agent.
Set `defaultExpanded={false}` when embedding the viewer in a narrow Copilot panel.
Keep execution receipts separate from configured profile data.
