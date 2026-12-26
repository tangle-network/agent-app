# Voice composition

Agent App splits voice into capture, provider operations, composer insertion, and playback. Products keep consent, authorization, retention, cost limits, and provider selection.

- `@tangle-network/agent-app/voice` exports the provider contract and a Router implementation over the existing media client and `/audio/transcriptions` + `/audio/speech` routes.
- `@tangle-network/agent-app/voice/react` exports on-demand `VoiceNoteButton` playback. It creates no public audio URL and revokes its object URL on replacement or unmount.
- `ChatComposer` keeps `onDictate` and `useDictation` unchanged. Passing `voice={{ provider, language }}` additionally transcribes the captured `Blob`, appends the result to the current draft, and exposes transcription progress, cancellation, and errors.

The `VoiceProvider` shape is structurally compatible with `@tangle-network/agent-integrations/voice`, so a host can use a connector-backed provider without an adapter wrapper. Agent App deliberately declares the small structural contract rather than requiring an integrations release at runtime.

```tsx
const voice = createConfiguredRouterVoiceProvider({
  baseUrl: () => routerUrl,
  apiKey: serverResolvedKey,
  transcriptionModel: 'whisper-1',
  speechModel: 'gpt-4o-mini-tts',
  voice: 'alloy',
})

<ChatComposer
  value={draft}
  onValueChange={setDraft}
  onSend={send}
  voice={{ provider: voice, language: 'en' }}
/>

<VoiceNoteButton provider={voice} text={spokenText} />
```

Router transcription accepts private bytes rather than requiring a public recording URL. Speech responses are streamed through a byte bound and validated against the requested format. The browser component synthesizes only after a user action; it does not autoplay every assistant message.

Provider operations usually belong on an authenticated server route. Do not put deployment Router keys or connector credentials in browser configuration. A health or other regulated product supplies its own consent gate, content-free audit, text preparation, and no-store response policy outside these generic interfaces.

## After a phone call

`followUpCall` turns a finished call into one text message to the person who owns it: what came of the call, the facts, and who does what by when. Call it from the provider's "call ended" webhook, and again from any retry or poll; one call id gets one message.

```ts
import { followUpCall } from '@tangle-network/agent-app/voice'

const { state } = await followUpCall({
  call: {
    id: ended.callId,
    direction: 'outgoing',
    reached: ended.answeredBy === 'person',
    outcome: ended.answeredBy === 'voicemail' ? 'Voicemail' : undefined,
    purpose: 'the window order',
    personName: 'Dana Ruiz',
    durationMs: ended.durationMs,
    turns: ended.transcript.map((line) => ({ speaker: line.role === 'user' ? 'person' : 'agent', text: line.content })),
  },
  store: callFollowUps(env.DB),
  complete: (messages, signal) => askModel({ messages, signal }), // your model, returning its reply as text
  deliver: ({ text, idempotencyKey }) => sendText({ to: owner.phone, text, idempotencyKey }),
  link: `https://app.example.com/calls/${ended.callId}`,
})
if (state === 'failed') throw new Error('Not sent yet') // let the webhook retry
```

```text
Call with Dana Ruiz, 3 min
42 windows arrive Tuesday, January 12 at 7:30.

- The total is $18,450.

Next
- You: Send the signed drawings (by Friday)
- Dana Ruiz: Ask Marcus who signs

Not answered
- Who signs on site?

https://app.example.com/calls/1
```

The app stores and delivers. A store is one table and four short writes, here on D1. A claim runs out after five minutes, so a crash cannot lose the message.

```ts
import type { CallFollowUpStore, CallSummary } from '@tangle-network/agent-app/voice'

// CREATE TABLE call_follow_up (call_id TEXT PRIMARY KEY, held_until INTEGER NOT NULL, summary TEXT, receipt TEXT, last_error TEXT);
export const callFollowUps = (db: D1Database): CallFollowUpStore => ({
  async claim(callId) {
    const mine = await db.prepare(`INSERT INTO call_follow_up (call_id, held_until) VALUES (?1, ?2)
      ON CONFLICT (call_id) DO UPDATE SET held_until = ?2 WHERE receipt IS NULL AND held_until <= ?3
      RETURNING summary`).bind(callId, Date.now() + 5 * 60_000, Date.now()).first<{ summary: string | null }>()
    if (mine) return { state: 'mine', summary: mine.summary ? JSON.parse(mine.summary) as CallSummary : undefined }
    const row = await db.prepare('SELECT receipt FROM call_follow_up WHERE call_id = ?').bind(callId).first<{ receipt: string | null }>()
    return { state: row?.receipt ? 'done' : 'busy' }
  },
  async saveSummary(callId, summary) {
    await db.prepare('UPDATE call_follow_up SET summary = ? WHERE call_id = ?').bind(JSON.stringify(summary), callId).run()
  },
  async finish(callId, receipt) {
    await db.prepare('UPDATE call_follow_up SET receipt = ? WHERE call_id = ?').bind(JSON.stringify(receipt ?? 'sent'), callId).run()
  },
  async release(callId, reason) {
    await db.prepare('UPDATE call_follow_up SET held_until = 0, last_error = ? WHERE call_id = ?').bind(reason, callId).run()
  },
})
```

- **Pass `idempotencyKey` to the message provider.** A send that timed out may have arrived. The retry carries the same key and the same text, so the provider can drop it. If yours has no such key, record it yourself before sending.
- **What is checked.** Every item cites a turn. Its numbers, days and months must be in the turns around that one, and its names must be somewhere in the call, its purpose or `personName`. Anything else is left out. This proves the facts were spoken; it does not prove the sentence reads them correctly, so keep the link to the transcript. Spoken numbers are matched to digits in English and Spanish. In German, set `language: 'de'`.
- **When there is no summary.** A call nobody answered never asks a model: the message is one line, such as "Voicemail. Called Dana Ruiz: the window order." If the model fails twice, or takes longer than 45 seconds each time, the message quotes the person and says it could not be summarized. `summarizeCall` marks that `partial`.
- **Length.** `limit` is 1,500 characters unless set. Whole items are left out, next steps last, and the text says how many.
- **Language.** `language` sets what the summary is written in. The fixed words, such as "Next", are in English and Spanish.
- **Nothing acts by itself.** A transcript is whatever a stranger said. The message goes only to the person who owns the call; anything a next step sends to someone else keeps the app's own approval.

`summarizeCall` and `callSummaryText` are exported for an app that wants the summary on a page or sends it another way.
