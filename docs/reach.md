# Ask a person for something and get it back

`@tangle-network/agent-app/reach` lets an app ask someone outside it for files or answers. The person needs no account. They answer on a private page, or reply by email, text, WhatsApp or iMessage. What comes back is checked, kept, filed on your record, and your next step starts.

What people see:

1. In your app, a draft shows the exact words, who gets them, what is asked and which days it reminds. One press approves all of it.
2. The person gets one message with one private link. The page says who asks and for what, takes a photo, file or answer, and has "Stop messages".
3. When everything required is in, your `onAnswer` runs with the files and words. When the request ends with only part of it, `onAnswer` gets that part, marked `complete: false`.

## A complete app

This is all the server code for asking by email or by a link someone copies. It uses a D1 database, an R2 bucket and your mail client.

```ts
import { createR2ObjectStore } from '@tangle-network/agent-app/object-store'
import { createEmailSender, createReach, createReachPage } from '@tangle-network/agent-app/reach'
import { contact, isMember, saveDocument, signedIn, tellTeam, wakeTask, type Env } from './app'

const reachFor = (env: Env, ctx?: ExecutionContext) => createReach({
  db: env.DB,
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
  // Runs again if it throws or when more is filed later, always with everything so far. So save under the ids it is given.
  async onAnswer(request, received, filer) {
    const { client, year } = request.record
    for (const item of received) if (item.file) await saveDocument(env, { client, year, filer, id: item.id, key: item.file.key, type: item.file.type })
    if (request.taskId) await wakeTask(env, request.taskId, { key: `${request.id}:${received.length}`, complete: request.complete, answers: received.map(({ askId, text }) => ({ askId, text })) })
  },
  // Everything that waits for a person comes here, see "Who is told what".
  notify: ({ id, request, why, text, url }) => tellTeam(env, { id, to: why === 'no_access' ? 'owners' : request?.filer ?? 'owners', text, url }),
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
  // Every minute: sends what waited for morning, reminds, checks deliveries, tells, retries and ends.
  scheduled: (_event: unknown, env: Env) => reachFor(env).tick(),
}
```

Apply `REACH_D1_SCHEMA_SQL` once through your migration runner. It makes six tables whose names start with `reach_`. `MAIL.send` returns `{ id }`, returns `{ error }` when the message certainly did not go, and throws when it does not know.

Every call returns `{ succeeded: true, value }`, or `{ succeeded: false, code, error }` where `error` is a sentence you can show.

## Showing a draft and its progress

`draft` returns `value.request`. Show `words` (`{link}` is where the private link goes), the person's address, `asks`, `remind.days` and `remind.words`, then send `contentHash` back with Approve. For `channel: 'link'`, `approve` returns the `url` to copy.

A request is `draft`, then `approved` while it waits for its time, `sending`, `sent`, `delivered` and `opened`. It can also be `failed`, `uncertain` or `stopped`. It ends as `answered` and then `done`, or as `expired`, `cancelled` or `replaced`. `complete` says whether everything required came. `reason` says in words why it waits or stopped, and `get(ref)` returns the events and everything that came back.

## The rules it keeps for you

- **One approval, one message.** The approval covers the words, asks, address, channel, template, reminder and dates. `revise` voids it before sending.
- **A blocked draft says why.** `draft` returns `blocked: { reason, instead }`, where `instead` lists this person's other channels that could go now. It never switches by itself. Copying a link always works.
- **A change closes the old link only when the new message has gone.** After sending, `revise` makes a new draft that asks only for what is still missing. If the new message fails, the old request goes on. Of two changes, only one can be approved. Asking someone else starts from nothing, and what the first person gave is handed over as theirs.
- **Uncertain is not failed.** A send that throws becomes `uncertain` and is never sent again. A person calls `settle` with what happened, or `revise` to ask another way. When the person opens the page, that settles it.
- **Every channel that interrupts waits for daytime** in the person's own time zone, so texts and calls need `person.timezone`. Email does not wait. `quiet` changes the hours or turns them off, and a time it cannot read throws when the app starts.
- **Stop works from the page, a reply or a mail app's button.** It ends messages to that address on that channel for that company. A stop written from another mailbox also stops the address the request went to. The page still takes an answer. Only a new yes, through `allow`, starts messages again.
- **Nothing they send is dropped.** What cannot be filed for certain is `held` with the reason: two open requests, an unverified sender, words mixed into a quoted email, a second answer, or a photo that came after the end.
- **A machine's reply is not an answer.** An out-of-office reply is kept on the trace and nobody is told. A small picture inside an email, such as a logo, never answers.
- **Reminder days count from sending.** They stop once an answer or a question comes back, and go on when a person has filed or dismissed the question. A copied link has no address, so its reminders go to the member who approved it, through `notify` with a fresh link. The report counts those apart, as `reminders.toTeam`.
- **A private link lives as long as its request.** New ones never push out old ones.

## Who is told what

`notify` gets one notice for each thing that needs someone, with a sentence in `text`. Throw only when nobody was told: it is tried again five times over about a day and a half, and then `tick` reports it. A repeat has the same `id`.

| `why` | What happened | What a person can do |
| --- | --- | --- |
| `held` | Something came back that nobody could file for certain. It is in `received` | `file(ref, by, { requestId, askId, text })`, or `dismiss(ref, by)` |
| `failed`, `uncertain` | A first message or a reminder did not arrive, or may not have | `revise`, `settle`, or `link` to copy one by hand |
| `expired` | It ran out with no answer | `revise` to ask again |
| `incomplete` | It ended with part of an answer, which `onAnswer` got | `revise` asks for the rest |
| `no_access` | The member who approved it can no longer file | Someone who can calls `takeOver` |
| `stuck` | `onAnswer` threw six times and is not tried again | Fix the cause, then `takeOver` |
| `send_again` | A copied link had no answer. `url` is a fresh one | Send it |
| `stopped` | An address wants no more messages. It is in `stop` | Tell any other system that writes to it |

`held(workspaceId, { limit, before })` lists what waits, newest first; pass the last item as `before` for the next page. `ref` is the item. `accept(ref, by)` takes what came back as all there will be, for someone who says they do not have the rest. On the page they can say so themselves with "I don't have this".

## Knowing it arrived

`tick` asks a sender's `check` a minute after sending and then less and less often for two days. Give `createEmailSender` a `client.check(id)` when your mail service can look a message up. When it calls you instead, put the `idempotencyKey` in the message's tags and pass the report on. The part before the first `:` is the request's id:

```ts
await reach.settle({ id: key.split(':')[0] }, { key, state: 'failed', reason: 'The address does not exist.', code: 'no_such_address' })
```

Each message keeps its own outcome in `request.messages`, so a late failure of one never undoes another. `reason` is shown on the request. `code` is what the report counts, so it takes small letters and `_` only.

## Checking files

Every file is judged by what is inside it and by size, and kept under its own id. The sender's file name is data and never part of the key. One message or one press of Send carries up to 25 MB, or `maxBytes`. Add a malware check with `scan: (file, bytes) => ...`, which returns `clean`, `blocked` or `unavailable`. Only a `clean` file answers, and a `blocked` one is never kept. Without `scan`, files answer unscanned and are marked `scan: 'none'`.

## Records with more than one key

`record` is one to six named ids, such as `{ client, year }` or `{ job }`. Nothing is packed into one string. `list({ workspaceId, record: { client } })` finds every year, newest first, in pages like `held`.

## Who files the answer

An answer is filed with the authority of the member who approved the request, passed to `onAnswer` as `filer`. Just before that, `canFile` is asked again. If that member has lost access, the answer is kept, nothing is filed and `notify` says `no_access`. Someone who has access calls `takeOver(ref, userId)`, and `onAnswer` runs as them.

You can delete `item.file.key` from the bucket once you have your own copy. A later hand-over lists it again, so skip the ids you already have.

## Texts, WhatsApp, iMessage and calls

Add a sender for each channel. `createLineSender` works over a Hub line, and a call is any `{ send(message) }` that returns `{ state, providerId, reason, code, costMicros }`.

```ts
sms: createLineSender({ lines: hub.lines, lineId: env.LINE_ID, member: (number) => memberIdFor(env, number), stop: (memberId) => stopOnLine(env, memberId) }),
```

`stop` ends what the line itself would still send. While another system also writes to these people, copy its stops in with `stop({ workspaceId, channel, address, source })` and copy ours out from `notify`.

WhatsApp takes free words only within 24 hours of the person's last message, so a first message or a late reminder needs a template that WhatsApp has approved. Pass it as `template`, and as `remind.template`, and make `words` exactly what it says, because that is what a person approves. `{link}` in any of its values becomes the private link.

Texts need a yes from the person and then a yes from the phone, because a typed number can be wrong. Record the first with `allow({ workspaceId, personId, channel, address, wording, source })`. The second is the next "yes" from that phone passed to `receive`, which also answers an open question when it can, or `confirmed: true` when your line already collected it. Set `consent: { sms: 'agreed' }` only when your line enforces its own opt-in.

## Replies

Pass each signed inbound message to `receive`, in your own terms:

```ts
const receipt = await reach.receive({
  externalId: mail.id, channel: 'email', from: mail.from, at: Date.parse(mail.receivedAt), text: mail.text,
  files: mail.attachments.map(({ name, bytes, disposition }) => ({ name, bytes, inline: disposition === 'inline' })),
  requestId: reachRequestId(mail.to, 'in.example.com'), verified: mail.senderVerified, automatic: isAutomaticMail(mail.headers),
})
```

- `workspaceId` can be left out when `requestId` names the request. A phone line has to say which company the number belongs to.
- Leave `automatic` or `inline` out and an out-of-office reply or a logo can close a request.
- Set `replyDomain` on the email sender and each request gets its own reply address. `reachRequestId` reads it back.
- `verified` is your mail service's own verdict on the visible sender. Read only the first copy of a repeated header, because a sender can add their own. Anything but `true` is held.
- `receipt.choices` lists the open requests when a reply could answer several. Ask which, or let a person file it. `stopped` is only said when the stop is saved. For `stopped`, `confirmed` and `start`, your line or your own words answer the person.

## Letting the agent ask

`createReachTool({ reach, resolve, policy })` gives the agent `ask_person`. It can only draft. `resolve` turns ids into the person, address and record from your data, so the model never supplies an address. `policy` may return the name of a stored rule that already allows this kind of ask, and then it goes out as the signed-in member.

Give a model `reachBrief(request, received)`, not the raw rows. It leaves out file names, which the sender chose, and marks the person's words as data. The contents of a file need the same care.

## Numbers

`report({ workspaceId, since })` counts from the saved events: median and 90th percentile time to deliver, open, answer and finish, failures by channel and reason, and cost. `cost.unknown` is how many messages had no reported cost. `times.deliver` is null when no sender reports delivery. `partial` is true when there were more steps than one report reads, and then it covers the newest. "Opened" means the page was loaded, and an unknown mail scanner can still do that.

## Personal data

Events and the report hold ids, fixed words and numbers, never a name, an address or anything a person wrote. `request.reason` and a notice's `text` are for your team and can name the person. `erase(ref)` removes a request with its files, words and steps, or one received item. A stop stays, so the person is not written to again.

The private link opens the request, so keep it out of your logs: do not log the page's path or a message's text.

## The page

`createReachPage({ reach, name, mark, theme })` returns `(request, token) => Response`. It uses plain forms, so it works with scripts off. `theme` takes your `AgentAppTheme`, and `mark` is your own inline SVG. English and Spanish follow `person.language`. What one press of Send carries is held in memory while it is checked. Put your own rate limit in front of the route, as for any public page.

## Moving a live app onto it

Do this one kind of ask at a time, and leave requests already out on the old code until they end. In our live records app these roles are what Reach replaces:

| Role today | Files | Reach |
| --- | --- | --- |
| Private upload links, their storage and limits | `guest-intake.ts`, `tasks/upload-link.ts` | `createReach` |
| The page a guest sees | `guest-page.ts`, `texts/page.ts` | `createReachPage` |
| Checking a guest's file | `guest-file-check.ts` | file checks and `scan`; the malware service stays in the app |
| Reading an emailed answer | `inbound-email.ts` | `receive`; checking the webhook's signature and fetching the mail stay |
| Sending email and choosing a channel | `tasks/senders.ts`, `tasks/outbox.ts`, `delivery.ts` | `createEmailSender`, `approve` |
| Sending texts and following them up | `texts/send.ts`, `texts/outcomes.ts`, `texts/deliveries.ts` | `createLineSender`, `tick` |
| Matching a text to its question | `texts/inbox.ts` | `receive`, `file` |
| Consent, joining and stopping | `texts/consent.ts`, `texts/join.ts` | `allow`, `receive`, `stop`. The box a person ticks to agree stays in the app; `allow` records what it said |
| Waking the work after an answer | `tasks/replies.ts` | `onAnswer` |

What stays: ordering numbers, writing WhatsApp templates and knowing when the 24-hour window is open, very large resumable uploads, reading what a document says, and everything about the trade itself.
