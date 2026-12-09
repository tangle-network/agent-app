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
