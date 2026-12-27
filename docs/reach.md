# Ask a person for something and get it back

`@tangle-network/agent-app/reach` lets an app ask someone outside it for files or answers. The person needs no account. They answer on a private page, or reply by email, text, WhatsApp or iMessage. What comes back is checked, kept, filed on your record, and your next step starts.

What people see:

1. In your app, a draft shows the exact words, who gets them, what is asked and which days it reminds. One press approves all of it.
2. The person gets one message with one private link. The page says who asks and for what, takes a photo, file or answer, and has "Stop messages".
3. When everything required is in, your `onAnswer` runs once with the files and words.

## A complete app

This is all the server code for asking by email or by a link someone copies. It uses a D1 database, an R2 bucket and your mail client.

```ts
import { createR2ObjectStore } from '@tangle-network/agent-app/object-store'
import { createD1ReachStore, createEmailSender, createReach, createReachPage } from '@tangle-network/agent-app/reach'
import { contact, isMember, saveDocument, signedIn, tellTeam, wakeTask, type Env } from './app'

const reachFor = (env: Env, ctx?: ExecutionContext) => createReach({
  store: createD1ReachStore(env.DB),
  objects: createR2ObjectStore({ bucket: env.FILES }),
  linkUrl: (token) => `${env.APP_URL}/r/${token}`,
  senders: {
    email: createEmailSender({
      from: `Books Agent <${env.MAIL_FROM}>`, product: { name: 'Books Agent', url: env.APP_URL },
      client: { send: (message, { idempotencyKey }) => env.MAIL.send(message, { idempotencyKey }) },
    }),
  },
  // Whose records these are. Asked again when the answer arrives, because people leave.
  canFile: (userId, request) => isMember(env, userId, request.workspaceId),
  // Runs again only if it throws, so save under the ids it is given.
  async onAnswer(request, received, filer) {
    const { client, year } = request.record
    for (const item of received) if (item.file) await saveDocument(env, { client, year, filer, id: item.id, key: item.file.key, type: item.file.type })
    if (request.taskId) await wakeTask(env, request.taskId, { key: request.id, answers: received.map(({ askId, text }) => ({ askId, text })) })
  },
  // `send_again`: a copied link had no answer. `no_access`: someone else has to take the answer over.
  notify: ({ request, why, text, url }) => tellTeam(env, { to: why === 'send_again' ? request.filer : 'owners', text, url }),
  waitUntil: ctx && ((work) => ctx.waitUntil(work)),
})

export default {
  async fetch(http: Request, env: Env, ctx: ExecutionContext) {
    const { pathname } = new URL(http.url), reach = reachFor(env, ctx)
    if (pathname.startsWith('/r/')) return createReachPage({ reach, name: 'Books Agent' })(http, pathname.slice(3))

    // Your own signed-in routes. `workspaceId` and `userId` come from the session, never from the body.
    const { workspaceId, userId } = await signedIn(http, env), body = await http.json()
    if (pathname === '/api/ask') return Response.json(await reach.draft({
      workspaceId, from: body.firmName, title: 'Last year’s tax return', channel: 'email',
      person: await contact(env, workspaceId, body.personId), record: { client: body.client, year: body.year },
      asks: [{ id: 'return', kind: 'file', label: 'Your 2025 federal return', accept: ['application/pdf', 'image/*'] }],
      remind: { days: [3, 7] },
    }, userId))
    // The hash the person was shown. Any change since then voids it.
    if (pathname === '/api/approve') return Response.json(await reach.approve({ workspaceId, id: body.id }, { contentHash: body.contentHash, by: userId }))
    return new Response(null, { status: 404 })
  },
  // Every minute: sends what waited for morning, reminds, checks deliveries, retries and ends.
  scheduled: (_event: unknown, env: Env) => reachFor(env).tick(),
}
```

Apply `REACH_D1_SCHEMA_SQL` once through your migration runner. It makes four tables: `reach_request`, `reach_event`, `reach_consent` and `reach_received`. `MAIL.send` returns `{ id }`, returns `{ error }` when the message certainly did not go, and throws when it does not know.

Every call returns `{ succeeded: true, value }`, or `{ succeeded: false, code, error }` where `error` is a sentence you can show.

## Showing a draft and its progress

`draft` returns `value.request`. Show `words` (`{link}` is where the private link goes), the person's address, `asks`, `remind.days` and `remind.words`, then send `contentHash` back with Approve. For `channel: 'link'`, `approve` returns the `url` to copy.

A request is `draft`, then `approved` while it waits for its time, `sending`, `sent`, `delivered` and `opened`. It can also be `failed`, `uncertain` or `stopped`. It ends as `answered` and then `done`, or as `expired`, `cancelled` or `replaced`. `reason` says in words why it waits or stopped, and `get(ref)` returns the events and everything that came back.

## The rules it keeps for you

- **One approval, one message.** The approval covers the words, asks, address, channel, reminder and dates. `revise` voids it before sending. After sending, `revise` makes a new draft, and approving that closes the old link.
- **A blocked draft says why.** `draft` returns `blocked: { reason, instead }`, where `instead` lists this person's other channels that could go now. It never switches by itself. Copying a link always works.
- **Uncertain is not failed.** A send that throws becomes `uncertain` and is never sent again. Show it to a person, who calls `settle` with what happened, or `revise` to ask another way.
- **Every channel that interrupts waits for daytime** in the person's own time zone, so texts and calls need `person.timezone`. Email does not wait.
- **Stop works from the page, a reply or a mail app's button.** It ends messages to that address on that channel for that company. The page still takes an answer. Only a new yes, through `allow`, starts messages again.
- **Doubt is held for a person.** Two open requests, an unverified sender, a file the scan could not check, or "I don't have it" are saved as `held` with the reason. List them with `held(workspaceId)` and file one with `file(ref, by, { requestId, askId })`.
- **Reminder days count from sending.** They stop once an answer or a note comes back. A copied link has no address, so its reminders go to the member who approved it, through `notify` with a fresh link. The report counts those apart, as `reminders.toTeam`.

## Knowing it arrived

`tick` asks a sender's `check` a minute after sending and then less and less often for two days. Give `createEmailSender` a `client.check(id)` when your mail service can look a message up. When it calls you instead, put the request id in the message's tags (it is the part of `idempotencyKey` before the first `:`), and pass the report on:

```ts
await reach.settle({ workspaceId, id: requestId }, { state: 'failed', reason: 'The address does not exist.', providerId: mailId })
```

A failure stops the reminders and shows on the request with its reason.

## Checking files

Every file is judged by what is inside it and by size, and kept under its hash. Add a malware check with `scan: (file) => ...`, which returns `clean`, `blocked` or `unavailable`. Only a `clean` file answers. Without `scan`, files answer unscanned and are marked `scan: 'none'`.

## Records with more than one key

`record` is one to six named ids, such as `{ client, year }` or `{ job }`. Nothing is packed into one string. `list({ workspaceId, record: { client } })` finds every year.

## Who files the answer

An answer is filed with the authority of the member who approved the request, passed to `onAnswer` as `filer`. Just before that, `canFile` is asked again. If that member has lost access, the answer is kept, nothing is filed, the request stays `answered`, and `notify` runs with `why: 'no_access'`. Someone who has access calls `takeOver(ref, userId)`, and `onAnswer` runs as them.

## Texts, WhatsApp, iMessage and calls

Add a sender for each channel. `createLineSender` works over a Hub line, and a call is any `{ send(message) }` that returns `{ state, providerId, reason, costMicros }`.

```ts
sms: createLineSender({ lines: hub.lines, lineId: env.LINE_ID, member: (number) => memberIdFor(env, number) }),
```

Texts need a yes from the person and then a yes from the phone, because a typed number can be wrong. Record the first with `allow({ workspaceId, personId, channel, address, wording, source })`. The second is any "yes" from that phone passed to `receive`, or `confirmed: true` when your line already collected it. Set `consent: { sms: 'agreed' }` only when your line enforces its own opt-in.

## Replies

Pass each signed inbound message to `receive`, in your own terms:

```ts
const receipt = await reach.receive({
  externalId: mail.id, workspaceId, channel: 'email', from: mail.from, at: Date.parse(mail.receivedAt), text: mail.text,
  files: mail.attachments, requestId: reachRequestId(mail.to, 'in.example.com'), verified: mail.senderVerified,
})
```

- Set `replyDomain` on the email sender and each request gets its own reply address. `reachRequestId` reads it back.
- `verified` is your mail service's own verdict on the visible sender. Read only the first copy of a repeated header, because a sender can add their own. Anything but `true` is held.
- `receipt.choices` lists the open requests when a reply could answer several. Ask which, or let a person file it. For `stopped`, `confirmed` and `start`, your line or your own words answer the person.

## Letting the agent ask

`createReachTool({ reach, resolve, policy })` gives the agent `ask_person`. It can only draft. `resolve` turns ids into the person, address and record from your data, so the model never supplies an address. `policy` may return the name of a stored rule that already allows this kind of ask, and then it goes out as the signed-in member.

Give a model `reachBrief(request, received)`, not the raw rows. It leaves out file names, which the sender chose, and marks the person's words as data. The contents of a file need the same care.

## Numbers

`report({ workspaceId, since })` counts from the saved events: median and 90th percentile time to deliver, open, answer and finish, failures by channel and reason, and cost. `cost.unknown` is how many messages had no reported cost. `times.deliver` is null when no sender reports delivery. "Opened" means the page was loaded, and an unknown mail scanner can still do that.

## The page

`createReachPage({ reach, name, mark, theme, maxBytes })` returns `(request, token) => Response`. It uses plain forms, so it works with scripts off. `theme` takes your `AgentAppTheme`, and `mark` is your own inline SVG. English and Spanish follow `person.language`. One press of Send carries up to 25 MB by default, all held in memory while it is checked. Put your own rate limit in front of the route, as for any public page.

## Moving a live app onto it

Do this one kind of ask at a time, and leave requests already out on the old code until they end. In our live records app these roles are what Reach replaces:

| Role today | Files | Reach |
| --- | --- | --- |
| Private upload links, their storage and limits | `guest-intake.ts`, `tasks/upload-link.ts` | `createReach`, `createD1ReachStore` |
| The page a guest sees | `guest-page.ts`, `texts/page.ts` | `createReachPage` |
| Checking a guest's file | `guest-file-check.ts` | file checks and `scan`; the malware service stays in the app |
| Reading an emailed answer | `inbound-email.ts` | `receive`; checking the webhook's signature and fetching the mail stay |
| Sending email and choosing a channel | `tasks/senders.ts`, `tasks/outbox.ts`, `delivery.ts` | `createEmailSender`, `approve` |
| Sending texts and following them up | `texts/send.ts`, `texts/outcomes.ts`, `texts/deliveries.ts` | `createLineSender`, `tick` |
| Matching a text to its question | `texts/inbox.ts` | `receive`, `file` |
| Consent, joining and stopping | `texts/consent.ts`, `texts/join.ts` | `allow`, `receive`, `stop` |
| Waking the work after an answer | `tasks/replies.ts` | `onAnswer` |

What stays: ordering numbers, message templates and WhatsApp's 24-hour window in Hub, very large resumable uploads, reading what a document says, and everything about the trade itself.
