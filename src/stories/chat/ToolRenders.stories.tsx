import type { Meta, StoryObj } from '@storybook/react'
import {
  ActivityRow, ChangeCard, ChatMessages, createToolRegistry, nativeAliases, nativeTools, ResultList, ScoreBars, toolGlyphs,
  type ChatToolCallInfo, type ChatUiMessage, type ToolRenderer,
} from '../../web-react'

/**
 * Tool renders through a registry: every step of a turn is one row (icon, sentence, object chip, state), a settled
 * turn folds into "Worked for …", and an opened row shows a card for its kind plus masked Details. The example app
 * reaches its own API through `curl` in `bash` and through one typed tool, to show both paths landing on one card.
 * The data is illustrative.
 */

const rename: ToolRenderer = {
  icon: <toolGlyphs.PencilGlyph />,
  summary: (calls) => ({
    verb: calls[0]!.status === 'running' ? 'Renaming this chat to' : 'Renamed this chat to',
    object: { kind: 'title', text: String(calls[0]!.args.title ?? '') },
  }),
  card: (calls) => <ChangeCard was="Untitled chat" now={String(calls[0]!.args.title ?? '')} />,
  summarize: () => 'renamed the chat',
}

const search: ToolRenderer = {
  icon: <toolGlyphs.FolderSearchGlyph />,
  merge: true,
  summary: (calls) => ({
    verb: calls.some((c) => c.status === 'running') ? 'Searching the catalog for' : 'Searched the catalog for',
    object: calls.map((c) => ({ kind: 'query' as const, text: String(c.args.q ?? '') })),
    meta: `${calls.reduce((n, c) => n + (((c.result as { results?: unknown[] } | undefined)?.results?.length) ?? 0), 0)} results`,
  }),
  card: (calls) => (
    <ResultList items={calls.flatMap((c) => ((c.result as { results?: Array<{ title: string; snippet: string }> } | undefined)?.results ?? [])
      .map((r) => ({ title: r.title, snippet: r.snippet, badge: 'play' })))} />
  ),
  summarize: (n) => (n > 1 ? `searched the catalog ${n}×` : 'searched the catalog'),
}

const score: ToolRenderer = {
  icon: <toolGlyphs.ListChecksGlyph />,
  summary: () => ({ verb: 'Checked the question', meta: 'passes · 16 of 20' }),
  card: () => (
    <ScoreBars verdict="Passes" verdictTone="success" note="every dimension at or above its floor" total="16/20 · floor 13" dims={[
      { name: 'Stakes', score: 4, max: 4, floor: 3, reason: 'Proof-system teams and inference providers can act on it.' },
      { name: 'Novelty', score: 3, max: 4, floor: 3, reason: 'Proving full outputs on a tuned prover is new.' },
      { name: 'Tractability', score: 2, max: 4, floor: 2, reason: 'The largest models will not fit the budget.' },
    ]} footer={<><span>Tick marks each floor</span><span>No compute spent</span></>} />
  ),
}

const registry = createToolRegistry({ ...nativeTools, app_title: rename, app_search: search, app_score: score }, {
  base: '/api/app',
  aliases: nativeAliases,
  maskLabels: { bearer: 'agent token' },
  routes: [
    { method: 'PATCH', path: /^\/sessions\/[^/]+$/, key: 'app_title', args: (h) => ({ title: (h.body as { title?: string } | undefined)?.title }) },
    { method: 'GET', path: /^\/search$/, key: 'app_search', args: (h) => ({ q: h.query.q }) },
  ],
})

const wrapper = `app() { curl -sS -w '\\nHTTP %{http_code}\\n' -H "Authorization: Bearer $APP_TOKEN" -H 'content-type: application/json' "$@"; }`
const t = (id: string, name: string, args: Record<string, unknown>, result?: unknown, status: ChatToolCallInfo['status'] = 'done', ms = 0): ChatToolCallInfo =>
  ({ id, name, args, result, status, startedAt: 1_000_000, endedAt: 1_000_000 + ms })

const results = (q: string) => JSON.stringify({ query: q, results: [
  { title: 'Magnetar zkVM in Rust', snippet: 'Can agents build a correct Rust proof system that matches the paper?' },
  { title: 'magnetar-rust-peers4', snippet: 'Four peer roots claim distinct paths from 22a rc2.' },
] })

const calls: ChatToolCallInfo[] = [
  t('skill', 'skill', { name: 'research-director' }, '<skill_content name="research-director">\n# Skill: Research director\n\nRun the person’s research.\n\n## Search, then read\n## Check the question\n## Save a play\n</skill_content>', 'done', 17),
  t('title', 'bash', { command: `${wrapper}\napp -X PATCH "$APP_URL/api/app/sessions/a7d4d2bb47dea7d580f8ca84d24c9a18" -d '{"title":"Mega-swarm magnetar to fastest physically possible"}'` },
    '{"thread":{"id":"a7d4d2bb47dea7d580f8ca84d24c9a18","title":"Mega-swarm magnetar to fastest physically possible"}}\nHTTP 200\n', 'done', 547),
  t('search', 'bash', { command: `app "$APP_URL/api/app/search?q=magnetar%20zkVM"; app "$APP_URL/api/app/search?q=prove%20LLM%20inference"` },
    `${results('magnetar zkVM')}\nHTTP 200\n${results('prove LLM inference')}\nHTTP 200\n`, 'done', 20_500),
  t('read', 'read', { filePath: '/workspace/magnetar-rust/README.md' }, '<file>\n00001| # magnetar-rust\n00002| \n00003| A zkVM prover in Rust.\n</file>', 'done', 8),
  t('fetch', 'webfetch', { url: 'https://eprint.iacr.org/2024/325', format: 'markdown' }, { ok: false, message: 'Request failed with status 403' }, 'error', 350),
  t('score', 'app_score', { title: 'Mega-swarm magnetar' }, '{"pass":true,"sum":16}', 'done', 12_400),
  t('write', 'write', { filePath: '/tmp/draft-play.json', content: '{\n  "title": "Mega-swarm magnetar",\n  "stakes": "high"\n}\n' }, 'Wrote file', 'done', 8),
  t('todo', 'todowrite', { todos: [{ content: 'Read the repository', status: 'completed' }, { content: 'Draft the play', status: 'in_progress' }, { content: 'Check the question', status: 'pending' }] }, ''),
  t('unknown', 'get_credit_balance', { account: 'acct_123' }, { ok: true, result: { balance: 42.5, currency: 'USD', api_key: 'sk-proj-abcdefghijklmnopqrstuvwx' } }),
]

const settled: ChatUiMessage[] = [
  { id: 'u1', role: 'user', content: 'Build on Magnetar and make it the fastest physically possible, then use it to prove an LLM’s outputs.' },
  {
    id: 'a1', role: 'assistant', content: '',
    segments: [
      { kind: 'reasoning', content: 'Title the chat first, then look for a Magnetar play to build on.', startedAt: 999_000, endedAt: 1_000_000 },
      ...calls.map((call) => ({ kind: 'tool' as const, call })),
      { kind: 'text', content: 'I read the repository and drafted the play. The revised draft passes at 16 of 20.' },
    ],
  },
]

const live: ChatUiMessage[] = [
  settled[0]!,
  {
    id: 'a1', role: 'assistant', content: '',
    segments: [
      { kind: 'reasoning', content: 'Title the chat first.', startedAt: Date.now() - 40_000, endedAt: Date.now() - 31_000 },
      { kind: 'tool', call: { ...calls[0]!, startedAt: undefined, endedAt: undefined } },
      { kind: 'tool', call: { ...calls[1]!, startedAt: undefined, endedAt: undefined } },
      { kind: 'tool', call: { ...calls[2]!, status: 'running', result: undefined, startedAt: Date.now() - 6_000, endedAt: undefined } },
      { kind: 'reasoning', content: 'Search found magnetar-rust and two variants. None of them goes below the Rust layer, and none proves an LLM’s outputs, so this is a new play that builds on them rather than a press of an existing one. Before drafting I should read all three pages', startedAt: Date.now() - 4_000 },
    ],
  },
]

const meta: Meta<typeof ChatMessages> = {
  title: 'Chat/ToolRenders',
  component: ChatMessages,
  decorators: [(Story) => <div className="w-[760px] max-w-full bg-background p-4 text-foreground"><Story /></div>],
  args: { messages: settled, tools: registry, models: [], chrome: 'quiet' },
}
export default meta

type Story = StoryObj<typeof ChatMessages>

/** The settled turn: one fold line with what happened in words; the failed fetch stays in view. */
export const SettledTurn: Story = {}

/** The turn while it runs: every step as it happens, the running search shimmering with its hairline, and thinking
 *  streaming into a four-line window. */
export const LiveTurn: Story = { args: { messages: live } }

/** Each kind opened: its card and the masked Details. */
export const EachKindOpen: Story = {
  render: () => {
    const turn = registry.resolveTurn(calls)
    const ctx = { turn: turn.calls, labels: registry.labels }
    return (
      <div className="flex flex-col gap-1">
        {calls.flatMap((call) => (turn.rows.get(call.id) ?? []).map((group) => (
          <ActivityRow key={group[0]!.id} calls={group} renderer={registry.renderer(group[0]!.key)} ctx={ctx} defaultOpen />
        )))}
      </div>
    )
  },
}

/** A phone-width column: chips shorten, meta stays whole, score reasons sit under their bars. */
export const Phone: Story = {
  decorators: [(Story) => <div className="w-[390px] bg-background p-2 text-foreground"><Story /></div>],
  render: EachKindOpen.render,
}
