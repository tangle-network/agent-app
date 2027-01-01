# Ask a person for something and get it back

`@tangle-network/agent-app/reach` lets an app ask someone outside it for files or answers. The person needs no account. They answer on a private page, or reply by email, text, WhatsApp or iMessage. What comes back is checked, kept, filed on your record, and your next step starts.

What people see:

1. In your app, a draft shows the exact words, who gets them, what is asked and which days it reminds. One press approves all of it.
2. The person gets one message with one private link. The page says who asks and for what, takes a photo, file or answer, and has "Stop messages".
3. When everything required is in, your `onAnswer` runs with the files and words. When the request ends with only part of it, `onAnswer` gets that part, marked `complete: false`.

## A complete app

This is everything one app wrote to ask a client for last year's return: the draft in the app or from the assistant, the approval, the email, the page, the reply, the filing and the reminders. It uses a D1 database, an R2 bucket and your mail client. What it imports from `./app` is what an app like this already has: who is signed in, who may file, its contacts, its documents and its mail.

The setup, with what is asked and where the answer goes:

```ts reach.server.ts
import { decryptBytes, deriveKey, encryptBytes } from '@tangle-network/agent-app/crypto'
import { createR2ObjectStore } from '@tangle-network/agent-app/object-store'
import { createEmailSender, createReach, createReachTool, reachBrief, type NewReach } from '@tangle-network/agent-app/reach'
import { contactOf, emailMembers, mayFile, owners, saveDocument, threadRecord, wakeAgent, type Env } from './app'

let key: Promise<CryptoKey> | undefined
const keyOf = (env: Env) => key ??= deriveKey(env.FILE_SECRET, { salt: 'reach', iterations: 100_000 })

export const reachFor = (env: Env, ctx?: ExecutionContext) => {
  const reach = createReach({
    db: env.DB,
    objects: createR2ObjectStore({ bucket: env.FILES }),
    seal: { encrypt: async (bytes) => encryptBytes(bytes, await keyOf(env)), decrypt: async (bytes) => decryptBytes(bytes, await keyOf(env)) },
    linkUrl: (token) => `${env.APP_URL}/r/${token}`,
    senders: {
      email: createEmailSender({
        from: `Books Agent <${env.MAIL_FROM}>`, replyDomain: env.REPLY_DOMAIN, product: { name: 'Books Agent', url: env.APP_URL },
        client: { send: (message, { idempotencyKey }) => env.MAIL.send(message, { idempotencyKey }) },
      }),
    },
    // Asked before every button, and again when the answer arrives, because people leave.
    canFile: (userId, request) => mayFile(env, userId, request.workspaceId, request.record.client!),
    // Runs again if it throws or when more is filed later, always with everything so far. So save under the ids it is given.
    async onAnswer(request, received, filer) {
      for (const { id, file } of received) {
        const bytes = file && await reach.read(file)
        if (bytes) await saveDocument(env, { ...request.record, filer, id, bytes, type: file!.type })
      }
      await wakeAgent(env, { ...request.record, once: `${request.id}:${received.length}`, text: reachBrief(request, received) })
    },
    // Everything that waits for a person comes here, see "Who is told what".
    async notify({ id, workspaceId, to, text, url }) {
      await emailMembers(env, to ? [to] : await owners(env, workspaceId), { once: id, text: url ? `${text}\n\n${url}` : text })
    },
    waitUntil: ctx && ((work) => ctx.waitUntil(work)),
  })
  return reach
}

/** What is asked, and of whom. The words are the only part someone writes each time. */
export const lastReturn = async (env: Env, workspaceId: string, { client, year }: { client: string; year: string }): Promise<Omit<NewReach, 'workspaceId'> | null> => {
  const found = await contactOf(env, workspaceId, client)
  return found && {
    from: found.firm, title: `Your ${Number(year) - 1} tax return`, person: found.person, channel: 'email', record: { client, year }, remind: { days: [3, 7] },
    asks: [{ id: 'return', kind: 'file', label: `The ${Number(year) - 1} return, every page`, accept: ['application/pdf', 'image/*'] }],
  }
}

/** Add it to your tools. The conversation settles the client and the year, so the model only writes the words. */
export const askClientTool = (env: Env) => createReachTool({
  reach: reachFor(env), name: 'ask_client', description: 'Ask this client for last year’s return when it is missing.',
  async fixed({ workspaceId, threadId }) {
    const record = await threadRecord(env, workspaceId, threadId)
    return record && lastReturn(env, workspaceId, record)
  },
})
```

The routes and the clock:

```ts worker.ts
import { createReachPage, isAutomaticMail, reachRequestId } from '@tangle-network/agent-app/reach'
import { mayFile, readMail, signedIn, type Env } from './app'
import { lastReturn, reachFor } from './reach.server'

export default {
  async fetch(http: Request, env: Env, ctx: ExecutionContext) {
    const { pathname, searchParams } = new URL(http.url), reach = reachFor(env, ctx), none = new Response(null, { status: 404 })
    if (pathname.startsWith('/r/')) return createReachPage({ reach, name: 'Books Agent' })(http, pathname.slice(3))
    if (pathname === '/hooks/mail') {
      // `readMail` checks the webhook's signature.
      const mail = await readMail(http, env)
      await reach.receive({
        externalId: mail.id, channel: 'email', from: mail.from, at: Date.parse(mail.receivedAt), subject: mail.subject, text: mail.text,
        files: mail.attachments.map(({ name, bytes, disposition }) => ({ name, bytes, inline: disposition === 'inline' })),
        requestId: reachRequestId(mail.to, env.REPLY_DOMAIN), verified: mail.senderVerified, automatic: isAutomaticMail(mail.headers),
      })
      return new Response()
    }

    // The company and the member come from the session, never from the body. Whatever takes `me` asks `canFile` itself.
    const { workspaceId, userId } = await signedIn(http, env), me = { workspaceId, by: userId }
    if (pathname === '/api/asks/do') return Response.json(await reach.act(me, await http.json()))
    if (pathname === '/api/asks/held') return Response.json(await reach.held(me))
    if (pathname === '/api/asks/file') {
      const file = (await reach.item(me, searchParams.get('item') ?? ''))?.file, bytes = file && await reach.read(file)
      return bytes ? new Response(bytes, { headers: { 'content-type': file.type, 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff' } }) : none
    }
    const record = { client: searchParams.get('client') ?? '', year: searchParams.get('year') ?? '' }
    if (pathname !== '/api/asks' || !await mayFile(env, userId, workspaceId, record.client)) return none
    if (http.method === 'GET') return Response.json(await reach.current({ ...me, record }))
    const ask = await lastReturn(env, workspaceId, record)
    return ask ? Response.json(await reach.draft({ ...ask, workspaceId }, userId)) : none
  },
  // Every minute: sends what waited for morning, reminds, checks deliveries, tells, retries and ends.
  async scheduled(_event: unknown, env: Env) {
    const { errors } = await reachFor(env).tick()
    for (const error of errors) console.error(error)
  },
}
```

The card, wherever the record is shown:

```tsx ask-client.tsx
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@tangle-network/ui/primitives'
import type { ReachCurrent, ReachHeld } from '@tangle-network/agent-app/reach'
import { ReachCard, ReachHeldList, type ReachActed } from '@tangle-network/agent-app/reach-react'

const post = async (path: string, body?: object): Promise<ReachActed> => (await fetch(path, { method: 'POST', body: JSON.stringify(body) })).json()
const fileHref = (item: { id: string }) => `/api/asks/file?item=${item.id}`
function useLoaded<T>(path: string) {
  const [value, setValue] = useState<T>(), load = useCallback(async () => setValue(await (await fetch(path)).json()), [path])
  useEffect(() => { void load() }, [load])
  return { value, send: async (to: string, body?: object) => { const done = await post(to, body); await load(); return done } }
}

export function AskClient(record: { client: string; year: string }) {
  const path = `/api/asks?${new URLSearchParams(record)}`, { value: current, send } = useLoaded<ReachCurrent | null>(path)
  if (current === undefined) return null
  if (current === null) return <Button onClick={() => void send(path)}>Ask for last year’s return</Button>
  return <ReachCard current={current} onAction={(action) => send('/api/asks/do', action)} fileHref={fileHref} />
}

/** For the page where people start their day: all that waits for them, from any client. */
export function WaitsForYou() {
  const { value: held, send } = useLoaded<ReachHeld[]>('/api/asks/held')
  return held ? <ReachHeldList held={held} onAction={(action) => send('/api/asks/do', action)} fileHref={fileHref} /> : null
}
```

The tables, as a migration of your own:

```sh
node -e "import('@tangle-network/agent-app/reach').then((reach) => console.log(reach.REACH_D1_SCHEMA_SQL))" > migrations/0042_reach.sql
```

That is 111 lines without the blank ones: 52 for the setup, 37 for the routes and the clock, and 22 for the card and the list. Two things in `./app` may need work first. `MAIL.send` has to return `{ id }`, return `{ error }` only when the message certainly did not go, and throw when it does not know; most mail clients need about ten lines for that. `readMail` has to say whether your mail service found the visible sender to be real.

### What to set up outside the code

The code cannot set these up, and most of them fail in silence when they are missing:

- **A domain that receives the replies**, such as `in.example.com`, in `REPLY_DOMAIN`. Add your mail service's MX records to it, and have the service call `/hooks/mail` for every address there. Use a name of its own, because MX records on your main domain would take over your company's mail.
- **Records that let you send**: the SPF and DKIM records your mail service shows for the domain in `MAIL_FROM`, and a DMARC record. Without them the messages land in spam.
- **The timer**: `[triggers] crons = ["* * * * *"]` in `wrangler.toml`. Without it nothing waits for morning, reminds or retries.
- **A private bucket**, bound as `FILES`, with public access off.
- **The secret** `FILE_SECRET`: at least 32 random bytes, such as from `openssl rand -base64 32`, set with `wrangler secret put` and kept somewhere safe as well. Nothing that was sealed can be read without it, so it cannot simply be changed later.
- **The tables**, from the migration above, before the first deploy.

To check all of it, ask yourself for a file, answer by email with an attachment, and see it on the card.

Every call returns `{ succeeded: true, value }`, or `{ succeeded: false, code, error }` where `error` is a sentence you can show.

## The card and the list

`ReachCard` from `@tangle-network/agent-app/reach-react` shows the exact words, the person, the address, the channel, what is asked and the reminders. A member can approve, change the words, copy the link or stop. Then it shows where the request stands, the answer and the files, and what waits for a person. `ReachHeldList` shows everything that waits for this member, from any record. Put it where people start their day: a reply that comes after the end, one to an older request, and one that fits no request are on no card. Neither of them fetches, and only this subpath needs React.

Give it what `current({ workspaceId, record, by })` returns: the newest request that was not cancelled, what came back, `unread` words and voice messages that hold up the next message, and `blocked` when the draft, or `request.change`, cannot go. `by` is the member who looks. Unread words from the same address about another record come along only when `canFile` lets them see that record. When they could answer several requests, it has to allow all of them. Without `by`, neither is shown. Give the list what `held({ workspaceId, by })` returns. `act({ workspaceId, by }, action)` does what a button of either asks. It checks what the browser sent and asks `canFile` first. `item({ workspaceId, by }, id)` gives one thing that came back, for the route that opens a file. It can change the words, the reminder's words and the channel, and nothing else.

To build your own instead, show `words` (`{link}` is where the private link goes), the address, `asks`, `remind` and `expiresAt`, and send `contentHash` back to `approve`, with the ids of the `unread` words you showed as `read`. For `channel: 'link'`, `approve` returns the `url` to copy.

A request is `draft`, then `approved` while it waits for its time, `sending`, `sent`, `delivered` and `opened`. It can also be `failed`, `uncertain` or `stopped`. It ends as `answered` and then `done`, or as `expired` or `cancelled`. More states and more reasons for a notice may come, so show `reason` and `text` for one you do not know. `complete` says whether everything required came. `reason` says in words why it waits or stopped, and `get(ref)` returns the events and everything that came back.

## The rules it keeps for you

- **One open request for one thing.** While this person has an open request for the record, `draft` returns it with `existing: true`, even from two tabs at once. The database holds the place. Pass `separate: true` to ask for a second thing on purpose.
- **One approval, one message.** The approval covers the words, asks, address, channel, template, reminder and dates. Any change needs an approval of its own.
- **A blocked draft says why.** `draft` returns `blocked: { reason, instead }`, where `instead` lists this person's other channels that could go now. It never switches by itself. Copying a link always works.
- **A change is another message of the same request.** Once a message is out, `revise` puts the change in `request.change`, and until it is approved and sent nothing else is different. Answers stay, every old link keeps working and shows what is open now, and reminders follow the newest message that went out. If that message fails, the request goes on as it was. `drop(ref, by)` takes a change back. A question that asks something else needs its own id, so that no answer is taken for another. Someone else, another record, or another address on a channel you already used is another request: `close` this one, and its page says that nothing more is needed. An address can still be put right when no message arrived there, and then the old link opens nothing.
- **Uncertain is not failed.** A send that throws becomes `uncertain` and is never sent again. A person calls `settle` with what happened, or `revise` to ask another way. When the person opens the page, that settles it.
- **Every channel that interrupts waits for daytime** in the person's own time zone, so texts and calls need `person.timezone`. Email does not wait. `quiet` changes the hours or turns them off, and a time it cannot read throws when the app starts.
- **Stop works from the page, a reply or a mail app's button.** It belongs to the address the message went to, for that company, on every channel that uses it: a stop by text also ends WhatsApp, iMessage and calls to that number, and none of them is offered instead. A stop written from another mailbox also stops the addresses the request wrote to. The page still takes an answer. Only a yes given after the stop, through `allow`, starts messages again, on the channel it was given for.
- **Nobody guesses what a person meant.** All they write is kept as it came, without the private links of your requests. By itself Reach files an option of a choice, a file that fits when nothing beside it needs a person, and a short reply that carries what the question asks for: one of the two things it offers, or a number or a date. Everything else is `held` with the reason. See "Replies".
- **Nothing goes to an address while words from it are unread**, or a voice message, because any of them may ask for no more messages, in any language. A person reads them where they approve the next message, and that one press settles what this request got. What belongs to another request, or could, no longer holds this message up and keeps waiting there. `approve` refuses when there are words it did not show, or any that may ask for no more messages: those keep a question of their own. What was settled as read can still be filed, and a stop stays a stop when its words are. A message approved before they came waits until they are settled.
- **A machine's reply is not an answer.** An out-of-office reply is kept on the trace and nobody is told. A small picture inside an email, such as a logo, never answers.
- **A file never disappears.** One that could not be kept leaves something held that names it, except on the page, where the person sees it at once.
- **Reminder days count from sending.** They wait while anything that came back is held. A copied link has no address, so its reminders go to the member who approved it, through `notify` with a fresh link. The report counts those apart, as `reminders.toTeam`.
- **A private link lives as long as its request.** New ones never push out old ones.

## Who is told what

`notify` gets one notice for each thing that needs someone, with a sentence in `text`. Throw only when nobody was told: it is tried again five times over about a day and a half, and then `tick` reports it. A repeat has the same `id`. `to` is the member to tell: whoever files the answer, or else the last one who worked on it and whom `canFile` still allows. When it is null nobody is left who may open it, or it fits no request, so tell whoever looks after the app. The text then names nobody, and for `held` you get `waits: { items, requests }`, ids without a word of what was written.

| `why` | What happened | What a person can do |
| --- | --- | --- |
| `held` | Something came back that nobody could file for certain. It is in `received` | `file(ref, by, { requestId, askId, text })`, `dismiss(ref, by)`, or `dismiss(ref, by, { stop: true })` when they want no more messages |
| `failed`, `uncertain` | A first message or a reminder did not arrive, or may not have | `revise`, `settle`, or `link` to copy one by hand |
| `expired` | It ran out with no answer | `revise` to ask again |
| `incomplete` | It ended with part of an answer, which `onAnswer` got | `revise` asks for the rest |
| `no_access` | The member who approved it can no longer file | Someone who can calls `takeOver` |
| `stuck` | `onAnswer` threw six times and is not tried again | Fix the cause, then `takeOver` |
| `send_again` | A copied link had no answer. `url` is a fresh one | Send it |
| `stopped` | An address wants no more messages on `stop.channels`. On a channel that is not listed they have agreed again | Tell any other system that writes to it on those channels |

`held({ workspaceId, by }, { limit, before })` lists what waits and what this member may open, newest first, each `item` with the `requests` it belongs to or could answer. Pass the last item as `before` for the next page. `ref` is the item.

**At least one person, such as the owner, must be able to file everywhere.** Words that could be about two records are only for someone `canFile` allows on both. When there is nobody like that, nobody sees them, and nothing goes to that address until they are settled. If your app has no such person, settle them from the server with the ids in the notice: `dismiss({ workspaceId, id: waits.items[0] }, by)`, `file` or `erase`. Called directly, these do not ask `canFile`.

`close(ref, by)` ends a request, and hands over what came back as all there will be. On the page people can say so themselves with "I don't have this".

## Knowing it arrived

`tick` asks a sender's `check` a minute after sending and then less and less often for two days. Give `createEmailSender` a `client.check(id)` when your mail service can look a message up. When it calls you instead, put the `idempotencyKey` in the message's tags and pass the report on. It holds only letters, digits and `-`, and the part before the `-` is the request's id:

```ts
await reach.settle({ id: key.split('-')[0] }, { key, state: 'failed', reason: 'The address does not exist.', code: 'no_such_address' })
```

Each message keeps its own outcome in `request.messages`, so a late failure of one never undoes another. `reason` is shown on the request. `code` is what the report counts, so it takes small letters and `_` only.

`tick` handles 50 requests a call, so 1,000 texts that waited for morning take 20 minutes. Pass `tick(200)` for more, if your sender allows it.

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

Texts need a yes from the person and then a yes from the phone, because a typed number can be wrong. Record the first with `allow({ workspaceId, personId, channel, address, wording, source, at })`, where `at` is when they agreed, not when you save it. A yes from before their last stop, or within a minute after it, changes nothing, so a form or a sync can send it again. A stop always wins over a yes given before it, in whatever order they are saved. A stop counts from when it reaches you, so one that arrives late also ends a yes given meanwhile, and they have to agree again. A YES from the phone confirms only a yes given before it was sent, or up to a minute after, by the `at` you pass to `receive` in milliseconds. One that comes later is held for a person: ask for a new one.

When two people share a number, it belongs to whoever agreed last. The other one is blocked there with "has not agreed", and only a newer yes of theirs takes it over. A stop from either ends messages to both. A reply that could be about a request of each waits for a person. Reach the second one by email or a copied link. The second is the next "yes" from that phone passed to `receive`, which also answers an open question when it can, or `confirmed: true` when your line already collected it. Set `consent: { sms: 'agreed' }` only when your line enforces its own opt-in.

## Replies

Pass each signed inbound message to `receive`, in your own terms:

```ts
const receipt = await reach.receive({
  externalId: mail.id, channel: 'email', from: mail.from, at: Date.parse(mail.receivedAt), subject: mail.subject, text: mail.text,
  files: mail.attachments.map(({ name, bytes, disposition }) => ({ name, bytes, inline: disposition === 'inline' })),
  requestId: reachRequestId(mail.to, 'in.example.com'), verified: mail.senderVerified, automatic: isAutomaticMail(mail.headers),
})
```

- `workspaceId` can be left out when `requestId` names the request. A phone line has to say which company the number belongs to.
- Leave `automatic` or `inline` out and an out-of-office reply or a logo can close a request.
- Set `replyDomain` on the email sender and each request gets its own reply address. `reachRequestId` reads it back.
- `verified` is your mail service's own verdict on the visible sender. Read only the first copy of a repeated header, because a sender can add their own. Anything but `true` is held.
- Pass the `subject`. Some people write STOP there and nothing else. Your own subject is told apart.
- A voice message answers only an ask whose `accept` names `audio/*`. Any other one is held, and a person who has listened can file it on a question.
- When `receive` throws, nothing was kept, so let your provider deliver it again. A repeat is saved once.
- A sender that adds words of its own, such as a footer, should return all the person sees as `text`. Otherwise a quote of it looks like something they typed.
- `receipt.choices` lists the open requests when a reply could answer several. Ask which, or let a person file it. `stopped` is only said when the stop is saved. For `stopped`, `confirmed` and `start`, your line or your own words answer the person.

Names, and most sentences, are held, so a question with a free answer often needs one press to file it. The card offers the question it fits, or each option of a choice. Words that answer nothing need no press of their own when you write back. Ask with a `choice`, or send people to the page, where each answer has its own box, and less is held. A reader of your own makes the first offer right more often:

```ts
understand: async ({ request, text }) => readWithYourModel(request.asks, text), // { askId, text }, 'stop' or null
```

It sees one held reply, after everything to that address is already paused. What it says is kept in `suggests`, and the card and `file(ref, by)` start from it. Only a person files words or lets messages go on, but the reader can say that they ask for no more messages. If it throws, the reply stays held.

## Letting the agent ask

`createReachTool` gives the agent a tool that can only draft. Choose how much the model decides:

- `fixed(context)` returns the whole request, and the model only writes the words. Use it when the conversation already settles who and what. Give the tool your own `name` and `description`.
- `resolve(args, context)` lets the model choose the person, the record and what to ask, by id. You turn the ids into the person and address from your data, so the model never supplies an address.

`policy` may return the name of a stored rule that already allows this kind of ask, and then it goes out as the signed-in member.

Give a model `reachBrief(request, received)`, not the raw rows. It leaves out file names, which the sender chose, and marks the person's words as data. The contents of a file need the same care.

## Numbers

`report({ workspaceId, since })` counts from the saved events: median and 90th percentile time to deliver, open, answer and finish, failures by channel and reason, and cost. `cost.unknown` is how many messages had no reported cost. `times.deliver` is null when no sender reports delivery. `partial` is true when there were more steps than one report reads, and then it covers the newest. "Opened" means the page was loaded, and an unknown mail scanner can still do that.

## Sealing what is kept

Pass `seal: { encrypt, decrypt }` and everything goes through it before it is kept: the files, the messages, the answers, names, addresses, what someone agreed to, file names and notices. `read(file)` gives a file's bytes back. It is all or nothing. Without both functions `createReach` throws, and before the first thing is saved it checks that `encrypt` changes the bytes and `decrypt` gives them back.

These stay readable, because the database searches by them or because they name nobody:

- the address each request went to, so a reply or a stop finds it, and the address that agreed or stopped
- the ids you give for the company, the person and the record, so use ids and never a name or a tax number
- the channel, the state and the times
- the events, which hold ids, fixed words and numbers
- the size of a file, and its key, which is made of ids

What was kept before you turned it on is still read. A request is sealed the next time it changes, and a file already kept stays as it is. Keep the key: without it nothing here can be opened, and turning `seal` off makes what is sealed an error. `scan` gets the plain bytes.

## Personal data

Events and the report hold ids, fixed words and numbers, never a name, an address or anything a person wrote. `request.reason` and a notice's `text` are for your team and can name the person. `erase(ref)` removes a request with its files, words and steps, or one received item. A stop stays, and words nobody had read count as one, so the person is not written to again.

The private link opens the request, so keep it out of your logs: do not log the page's path or a message's text.

## The page

`createReachPage({ reach, name, mark, theme })` returns `(request, token) => Response`. It uses plain forms, so it works with scripts off. `theme` takes your `AgentAppTheme`, and `mark` is your own inline SVG. English and Spanish follow `person.language`. What one press of Send carries is held in memory while it is checked. Put your own rate limit in front of the route, as for any public page.
