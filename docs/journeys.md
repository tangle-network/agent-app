# Recorded journeys

A journey drives an agent app's real UI the way a person does, as a test identity, and records it: a captioned video, a highlights cut of at most three minutes, desktop and phone screenshots, a scrubbed Playwright trace, and every chat turn's timings and outcome.
They live in `@tangle-network/agent-app/journeys`, so every app proves its product flows with the same recorder, the same turn scorer and the same report.
The `prove-journeys` skill runs the method end to end: record each flow in parallel, review the evidence skeptically, and write one INDEX.md with a ranked fix list.

GTM's recorded journeys proved 2 of its 4 minimum-customer-path checks, and the hand-built harness that recorded them scored 6 of 6 failed turns "completed".
This kit is that harness made app-agnostic, with the scoring rule fixed: see [How a turn is scored](#how-a-turn-is-scored).

## Adopt the kit

1. Add `journeys.config.mjs` at the app root, beside `launch-invariants.config.mjs`.

   ```js
   import { defineJourneys } from '@tangle-network/agent-app/journeys'

   export default defineJourneys({
     app: 'gtm',
     baseUrl: 'https://gtm.tangle.tools',
     identities: {
       owner: { emailEnv: 'GTM_CHAT_SMOKE_EMAIL', passwordEnv: 'GTM_CHAT_SMOKE_PASSWORD', signIn: 'password' },
       member: { emailEnv: 'PLATFORM_WORKFLOW_SMOKE_EMAIL', passwordEnv: 'PLATFORM_WORKFLOW_SMOKE_PASSWORD', signIn: 'tangle' },
     },
     chat: {
       transcript: '#main-content',
       assistant: '.gtm-assistant-markdown',
       failureText: [/stopped before finishing/i, /Chat responses require a running sandbox/i],
       stoppedText: [/You stopped this turn/i],
       threadPath: /^\/app\/(?<workspaceId>[^/]+)\/chat\/(?<threadId>[0-9a-f]{32})\/?$/,
       runningTurns: ({ workspaceId, threadId }) => `/api/chat/running?workspaceId=${workspaceId}&threadId=${threadId}`,
     },
   })
   ```

   The config names environment variables; it never holds a credential.
   `signIn: 'tangle'` signs in through the app's "Log in with Tangle" route; `'password'` uses the app's own email sign-in.
   The `chat` defaults are agent-app's own components (`ChatComposer`, the transcript's failure rows), so an app on the shared composer needs only what it renders itself: its assistant text, its failure-card copy, its thread URL and, when it has one, its running-turns endpoint.
   `JOURNEYS_BASE_URL` points the same journeys at a local stack.

2. Install the optional `playwright` peer. The default captioned MP4 and highlights require `ffmpeg` and `ffprobe`. On a recording host without them, call `j.finish({ format: 'webm' })` for each browser’s native WebM and an SRT track on the recording clock. This keeps the timing, trace and secret checks. Frame extraction still requires FFmpeg.

3. Write a journey script. It runs with Node's type stripping, so it may be a `.ts` file.

   ```ts
   import { startJourney } from '@tangle-network/agent-app/journeys'

   const j = await startJourney('core-path')
   try {
     const page = await j.open('founder', 'member')               // recorded, already signed in
     await j.step('Founder opens a new thread', () => page.goto(`/app/${WS}/chat/new`), page)
     await j.shot('first-screen', page)                           // first-screen-desktop.png + -phone.png
     const phone = await j.open('founder-phone', 'member', { device: 'phone' }) // a recorded 390x844 touch phone
     const t = await j.sendNew(page, 'Research the three competitors most likely to lose me deals…')
     // t: { outcome, error, failures, firstProgressS, firstTextS, completeS, replyChars, stages, threadId, replyFile }
     await j.wait('Waiting for the file list', () => page.getByText('knowledge').waitFor({ timeout: 60_000 }), page)
     await j.sendInThread(page, 'Cut it to one page.', { stopAfter: 'first-text' }) // presses Stop like a person
     // Pills staged first (an `@agent`, a file) survive only with keepDraft: sendNew and
     // sendInThread otherwise replace the draft before typing.
     await j.sendNew(page, 'name three risks', { keepDraft: true })
   } finally {
     await j.finish()                                             // always: videos, captions, scrubbed trace, timings
   }
   ```

   `j.step` adds a chapter and times the step; `j.mark` adds a bare chapter; `j.wait` marks a span that the highlights cut speeds up and labels with its real length.
   `j.click`, `j.type` and `j.typePrompt` act at a person's pace with a visible pointer; `typePrompt` types a line break as Shift+Enter, because Enter sends.
   `j.checkChatContract(page)` reports which chat parts the page shows without sending anything; run it once on a new app before trusting its turn timings.
   A journey sends at most `maxTurns` chat turns (default 6).

4. Run it with the credentials in the process environment.

   ```bash
   agent-app-journeys env-names                 # the variable names to load from the host's vault
   agent-app-journeys run journeys/core-path.ts
   agent-app-journeys frames core-path founder  # one PNG per chapter, to look at before judging
   agent-app-journeys index ~/flows/2026-10-11 --critic ~/flows/2026-10-11/critic-result.json
   ```

## Resume a journey

Use `runJourneySessions` for a handoff that has to survive a closed browser, a role change or an interrupted write. Each leg signs in again, records its own chapter and film, and closes the context. A returning role sees only its own previous verified receipt.

```ts
import { runJourneySessions, startJourney } from '@tangle-network/agent-app/journeys'

const journey = await startJourney(recordingId)
try {
  const receipts = await runJourneySessions({
    journey, runId,
    legs: [
      { id: 'submit', identity: 'author', caption: 'Submit a request' },
      { id: 'review', identity: 'reviewer', caption: 'Request a correction', device: 'phone' },
      { id: 'correct', identity: 'author', caption: 'Send a revised request' },
    ],
    checkpoint: await loadCheckpoint(runId), // undefined on first run
    save: value => replaceCheckpoint(runId, value),
    stopAfter, // optionally 'review' on the first run, undefined when resuming
    act: async ({ page, leg, previousReceipt }) => {
      const saved = await useProduct(page, leg, previousReceipt)
      return { caseId: saved.id, committedKey: saved.revision }
    },
    read: async ({ context, leg, receipt }) => {
      const stored = await readRevision(context.request, runId, leg, receipt?.caseId)
      return { caseId: stored.id, committedKey: stored.revision, observations: stored.body }
    },
  })
  await checkProductState(receipts)
} finally {
  await journey.finish()
}
```

The app supplies the functions in the example. Link an immutable revision to **this run, role and action**. Use a separate authenticated read of the saved revision. A current record with a matching title can hide a lost edit. Grade the returned observations against the actual request. A saved draft, a delivered message and an approved change are separate outcomes.

- Use the same run ID and full leg list to resume, with a fresh recording ID each time. Each identity needs its own account. Change the run ID when changing a scenario or driver. For a conversation URL like `/?threadId=123` set `chat.threadQuery: 'threadId'` in place of `threadPath`. Set `chat.newSendName` when only the opening action has a different label.
- Use a distinct committed key for each action on the same record by the same account. A visit that only checks a previous action belongs in `read`.
- Store the checkpoint privately and replace it atomically. Use opaque IDs. Keep text, credentials and personal details out of them. The recorder checks the entire saved prefix against the app on resume, including the authenticated users. A checkpoint locates evidence and cannot establish the outcome alone.
- The recorder calls `save` before the action and again after a matching read. The read phase is `verify` for a new action, `resume` for a verified one and `recover` for an interrupted one. Recovery gets no expected ID. Find the effect by run and leg or fail and reconcile it before continuing. The recorder never automatically resends an uncertain write.
- Use [Agent Eval multi-turn conversations](https://github.com/tangle-network/agent-eval/blob/main/docs/multi-turn-optimization.md) inside a conversational leg. Make the agent transport drive the real product and supply an authored or approved reactive driver. Keep the same scenario and driver when comparing candidates. Use [observed stages and paths](https://github.com/tangle-network/agent-eval/blob/main/docs/stages-and-paths.md) to distinguish a broken handoff from a poor response. Identify any simulated dependencies alongside the recording.

## Prove that work survives a return visit

Use `runConversationVisit` inside the `act` callback above for a multi-turn chapter. The session runner owns sign-in, recordings, interruption and independent read-back. The conversation check verifies what the participant sees. Keep one private snapshot per identity and thread. Keep these snapshots outside publishable recordings and the session checkpoint. Set `maxTurns` to cover all questions.

```ts
import { runConversationVisit, followSavedResult } from '@tangle-network/agent-app/journeys'

// Inside act. A later leg can pass the previous snapshot on a different device.
const view = await runConversationVisit(journey, page, surface, {
  label: leg.id,
  enter: prior ? searchVisibleHistory : openNewThread,
  steps: [
    { caption: 'Read the bid', ask: askAboutBid, verify: verifyReturnedLines },
    {
      caption: 'Compare the revision', prepare: uploadRevisionAndReturn,
      ask: challengeAnswer,
      verify: async (page, view) => {
        await checkRevisedTotal(view.turns.at(-1)!.answer)
        await followSavedResult(page, page.getByRole('link', { name: 'Revised bid' }), checkVersionAndBytes)
      },
    },
  ],
}, prior)
await keepPrivateSnapshot(leg.identity, view)
return readWriteReceipt()
```

The product supplies the names in this example. Its `surface` identifies the scrollable `viewport`, plain-text `questions` and `answers` within it, a page-level `composer` input and a `thread(page)` reader for a stable conversation ID. Return an empty ID for a blank new chat. Keep controls, tool progress and receipt rows outside the two text selectors. Wait for the restored messages in `enter` and `prepare`. The recorder measures the viewport before clicking anything that could mask a scroll bug. It checks the last line, reachable input, horizontal overflow, submitted prompt and every saved prompt and response across restores. Wrapping may change.

For `ChatMessages`, spread `CHAT_MESSAGE_SELECTORS` into the surface. It
identifies the viewer's text and groups rendered answer segments around tools.
Use `CHAT_MESSAGE_SELECTORS.answers` for `chat.assistant` in the journey config.
The [generated review journey](../create-agent-app/template-chat/journeys/review.mjs)
pairs these checks with the Agent Eval multishot driver, two authenticated
roles and one [editable case](../create-agent-app/template-chat/journeys/review.example.json).

The participant's `ask` sees only the dialogue on this device. Let the participant follow up on the actual answer. Keep the next document, expected results and state mutations private until needed. In `verify`, compare the real record, object ID, version, download or delivery receipt and return to chat before another step. An answer claiming an action provides no evidence of that action. A restored chat with a changed answer, dropped turn, missing link or covered last line is a failed journey even if the model completed every turn.

Existing drivers can call `readConversation` and `checkConversation` directly. Record the failure and the original measurement if a campaign continues after a visual defect.

### Keep the participant's exact decision

For a return visit, `decidePersonaTurnWithEvidence` sends the complete visible dialogue in order. The existing `decidePersonaTurn` uses an excerpt and returns a trimmed string. Here is an `ask` callback for a journey that requires a complete answer and a composer that trims whitespace.

```ts
import { decidePersonaTurnWithEvidence } from '@tangle-network/agent-app/eval'
import type { ConversationTurn } from '@tangle-network/agent-app/journeys'

async function ask(turns: readonly ConversationTurn[]) {
  const history = turns.flatMap(({ question, answer }) => [
    { role: 'user' as const, content: question },
    { role: 'assistant' as const, content: answer },
  ])
  const decision = await decidePersonaTurnWithEvidence(chat, { ...driver, taskId, history })
  await keepPrivateDecision(decision)
  const { text, finishReason } = decision
  if (finishReason !== 'stop' || !text || text !== text.trim() || text === 'DONE') {
    throw new Error('No complete participant request to submit')
  }
  return text
}
```

Supply a stable `taskId`, a chat client that reports the served model, your driver options and private storage. Before reusing a prepared decision, recompute `userTurnContextDigest({ taskId, context: history })` from `@tangle-network/agent-eval/multishot` and compare it with `decision.contextDigest`. Verify the account, thread, brief and driver identity separately. Recover an interrupted submission through the session read-back before considering another send.

## Link edited videos to the work they show

After `finish()` and review, put the shareable clips and evidence in one folder.
Use `buildJourneyChapters` in Node with `ffprobe` on PATH. Give it each retained
MP4 or WebM in playback order. Each clip starts its own clock at zero. Use
integer milliseconds from the final edit, unique IDs and single-line captions.

```ts
import { buildJourneyChapters, journeyChapterAt, journeyChapterVtt, verifyJourneyChapters } from '@tangle-network/agent-app/journeys'

const timeline = await buildJourneyChapters(folder, [
  { file: 'video/start.mp4', device: 'desktop', chapters: [
    { id: 'save', atMs: 650, caption: 'Save the draft', href: 'proof/draft.json' },
  ] },
  { file: 'video/return.webm', device: 'phone', original: privateCapture, chapters: [
    { id: 'resume', atMs: 100, caption: 'Reopen the same draft', href: 'review.html#draft/1' },
  ] },
], checkLink)

const track = journeyChapterVtt(timeline, 1) // second clip, local clock
const active = journeyChapterAt(timeline, timeline.clips[1]!.startMs + 500)
const originals = new Map([['video/return.webm', privateCapture]])
await verifyJourneyChapters(folder, timeline, originals, checkLink)
```

Save the timeline as JSON alongside the clips. Omit the track index for the whole
edit. A chapter ends as the next one begins or its clip ends. Before the first
cue in a clip, the active chapter is `null`. Use `composite` for a mixed-device edit.

Both calls hash local files and reject symlinks and paths outside the folder.
Pass a `checkLink(href)` that returns a boolean or a promise of one to check that
the rendered page shows the intended record. Without it, only the file behind
the link is checked. Review captions and linked files for sensitive content.

Recheck the saved timeline against the delivered folder. An optional absolute
`original` path stays with the recorder. Only its digest goes into the timeline.
Verification returns `verifiedOriginals` and `unverifiedOriginals` so a reviewer
without the private files can distinguish the two. Keep a trusted copy of the
timeline for comparison. File checks alone cannot confirm the task succeeded.

## Rules every journey keeps

- Sign-in happens over HTTP and is cached per identity, so no frame shows a login form. Never press Sign out in a shared session; a journey that signs out opens its context with `{ fresh: true }`.
- `finish()` scrubs each trace (cookies, authorization headers, token query values, auth and session bodies, every password, cookie value and identity email) and then re-reads every output file, inside the zips too. It throws `REFUSING …` if a password or cookie value survived; copy nothing from that folder.
- After that scan, `finish()` removes stale recorder-owned media, screenshots and turn replies from earlier runs of the same journey id. Other evidence files are left untouched; a failed finish does not prune the previous run.
- Raw recordings and unscrubbed traces stay in the state directory on the recording host (`~/.local/state/agent-app-journeys/<app>`).
- Use test identities and test workspaces only, and press nothing that sends, posts, schedules, publishes, approves or pays for something outside the app.

## How a turn is scored

`scoreTurn` decides each turn from what the person saw, in this order:

| Outcome | When |
|---|---|
| `not-sent` | The send never reached the app. |
| `stopped` | A stop line appeared (`stoppedText`), or the journey pressed Stop and the turn ended. |
| `failed` | Failure evidence appeared during the turn: a failure-marked element, a failure line (`failureText`) anywhere in the transcript, or a new Retry control. |
| `timeout` | The turn was still running when the wait ended. |
| `empty` | The turn ended with no new reply text. |
| `completed` | The turn ended with reply text and no failure evidence. |

A turn has ended when, for two reads in a row, no Stop control shows and no status line has changed for 20 seconds, and the app's running-turns endpoint, when configured, lists none; a notice left on the page after a Stop (GTM's "Request was interrupted by the user") therefore does not hold the turn open.
Evidence is read from the transcript region, not from the reply alone, and only what follows the turn's own message counts once the page shows it; the turn's `evidenceScope` records `after-prompt`, or `whole-transcript` when the page never showed the prompt and only evidence that appeared after Send counts.
So an earlier failure in the thread does not fail a later turn, even when the page re-renders it after Send (GTM's stopped-turn card renders above the next message), and a Retry whose new failure repeats the old card's words still counts.
Failure-marked elements are read with `textContent`, so a typed code inside a collapsed details panel counts.
The default failure lines include agent-app's own sandbox failure copy, so an app adds only the copy it renders itself.
A turn that shows any failure is not a pass; read `failures` to tell a dead turn from a degraded one.

## Walk a path and read every screen

A **walk** is one path through the app by one person, at one width and in one theme.
Give `startJourney` a `walk`, and every `j.step` ends with a picture of the screen, the seconds from the last press to the next screen, the presses it took, and each fault with its box on the picture.

```ts
const j = await startJourney('asker', { walk: { kind: '390-dark', title: 'Asks a first question', candidate: commit, harness: 'onboarding-1' } })
const page = await j.open('person', 'anon')
await j.step('Presses Create account', () => j.click(page.getByRole('button', { name: 'Create account' })), page, { standIn: 'the sign-in page', check: false })
await j.finish()
```

`agent-app-journeys walk <journey.ts>` runs an existing script as four walks, both widths in both themes, with no change to it.

| `step` option | Meaning |
|---|---|
| `standIn` | What on this screen is not the real thing. The page says so under the picture. |
| `check: false` | The screen is not the app's own. It is pictured and timed, and nothing on it is a fault. |
| `detour` | How the person can go on when the step cannot be done. Without one the walk stops there. |
| `tab` | The second tab the step ends in. |

`await j.fault(text, locator)` adds something wrong that no check can see, with a mark on the element when you name one.
A walk keeps one film with only what the person did, and no trace.

**The checks** are the table `SCREEN_RULES` in `src/journeys/screen.ts`; `checkScreen(page)` runs them on any Playwright page.
Two need more than reading the page: letters count as cut only when a photograph of the box with its overflow let go shows ink that was hidden, and a press counts as dead only when nothing a person can see changed for 1.5 seconds.
A rule marked `counted` is a number to watch, never a fault, because screens that work show it too.

**Controls.** `provePlants` puts a shipped fault back on a working page, one `Plant` at a time, through the same recorder.
Its rule must find it and must be silent before it.
Write one for each fault your app has shipped, and include one `inert` plant (a blank page) and one `false-claim` plant (a button that does nothing), which the ledger needs before it admits the checks.

**The page.** `agent-app-journeys teardown <walks> --against <walks of the version before> --plants <folder>` writes one self-contained HTML file: each path as a filmstrip with numbered marks, the wait at every step beside the version before, and the film.
Beside it go `summary.md` and `ledger.jsonl`, an agent-eval measurement ledger whose paths are the journeys and whose stages are the steps.
Two walks are compared only under the same checks (`ruler`) and the same `harness`, and a fault is new only when the walk before it does not have it.
The ledger needs `@tangle-network/agent-eval` 3.0.6 or later.
Times from two machines differ by themselves, so read a small difference in seconds as none.

**What no check can measure** is asked as yes or no about the saved pictures, by an agent, away from CI:

```bash
agent-app-journeys questions <walks> --planted <folder> --out packet   # pictures under blind names, and packet.json
agent-app-journeys verdict packet answers.json --reader <name>         # what the answers say, and which to believe
```

`takePlanted` pictures the screens that were made to pass or to fail. Take them at the size you ask about, or the size gives them away.
The packet mixes them in without saying which, and a question counts only when the reader got every one of them right.

## Check an app nobody walked you through

A journey is written by someone who knows the app. `agent-app-journeys stranger` is for the opposite: a person who has never seen it, a job written outside the build, and known answers. See [the outside check](stranger-check.md).

## The report

Pause on each person's return with captions hidden. Use the
[legibility review](./legibility-rubric.md#4-explain-what-changed) to explain
what changed and why. Predict the next action from its label alone. If the
recording contradicts that prediction, cite the label and the moment it misled you.

`agent-app-journeys index <folder>` finds every journey folder under it (any folder with a `timings.json` or a `video/` folder) and writes INDEX.md: highlights first, the critic's scorecard, the ranked fixes (verified failures by rank, each with evidence, likely cause, fix, number to beat and the test that proves it), every recorded turn with its outcome, every video with its length, and what stayed unproven.
`--critic` takes the skeptical reviewer's JSON (`CriticResult`); without it the index still lists the videos and the scored turns.

## The readiness board

Every app's flows share one board, [Agent App Readiness](https://claude.ai/artifact/KLbML9ey4e4LvU6F2BjmuL), and one row schema: a `flows` row carries `app`, `flowId`, `status` (`pass`, `fail`, `stall`, `blocked-host`, `blocked`, `skipped`, `unrecorded`), the blocker, the first-text and done times, video, trace and evidence links, and the commit the run served; `meta/<app>` carries the run's origin, commit and time. Rows written before the board was shared have no `app` and belong to Hardware, at their bare flow id and `meta/board`; Hardware's runner passes `--legacy-ids` to keep writing there.

A run's runner writes a `summary.json` (`updatedAt`, `origin`, `sha`, and `journeys: [{ id, status, reason?, firstTextS?, completeS?, videoUrl?, traceUrl?, evidenceUrl? }]`), and `agent-app-journeys scoreboard summary.json --app <app> [--versions versions.json]` turns it into the batch of writes for the board's store. Pass the current version of every row that already exists (`{ "flows/casework-C3": 2, "meta/casework": 1 }`, read from the store first): those rows are merged, so the flow text and pass bar a person wrote survive, and anything the run no longer has, such as an old blocker, is cleared. A row with no version is created; the store refuses that write if the row exists after all, so nothing a person wrote is replaced. Only http(s) links are written; a host path is dropped with a warning.

Classify before you write: `stall` is a click-stability timeout with no app error in the trace; `blocked-host` is a failure whose trace shows `net::ERR_NETWORK_CHANGED` or requests that never got a response; `fail` is a wrong outcome or an app error.
