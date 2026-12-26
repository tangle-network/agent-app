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
    verb: calls.some((c) => c.status === 'running') ? 'Searching the projects for' : 'Searched the projects for',
    object: calls.map((c) => ({ kind: 'query' as const, text: String(c.args.q ?? '') })),
    meta: `${calls.reduce((n, c) => n + (((c.result as { results?: unknown[] } | undefined)?.results?.length) ?? 0), 0)} results`,
  }),
  card: (calls) => (
    <ResultList items={calls.flatMap((c) => ((c.result as { results?: Array<{ title: string; snippet: string }> } | undefined)?.results ?? [])
      .map((r) => ({ title: r.title, snippet: r.snippet, badge: 'project' })))} />
  ),
  summarize: (n) => (n > 1 ? `searched the projects ${n}×` : 'searched the projects'),
}

const score: ToolRenderer = {
  icon: <toolGlyphs.ListChecksGlyph />,
  summary: () => ({ verb: 'Checked the question', meta: 'passes · 16 of 20' }),
  card: () => (
    <ScoreBars verdict="Passes" verdictTone="success" note="every dimension at or above its floor" total="16/20 · floor 13" dims={[
      { name: 'Impact', score: 4, max: 4, floor: 3, reason: 'Every service that parses logs would ship it.' },
      { name: 'Novelty', score: 3, max: 4, floor: 3, reason: 'No published parser vectorizes number decoding this way.' },
      { name: 'Effort', score: 2, max: 4, floor: 2, reason: 'The ARM path needs a second implementation.' },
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
  { title: 'Streaming JSON parser', snippet: 'A SIMD parser that reads 4 GB/s on one core, with a fuzzed test suite.' },
  { title: 'json-parse-arm', snippet: 'The same parser on ARM NEON, two releases behind.' },
] })

const calls: ChatToolCallInfo[] = [
  t('skill', 'skill', { name: 'project-planner' }, '<skill_content name="project-planner">\n# Skill: Project planner\n\nPlan the person’s project.\n\n## Search, then read\n## Check the idea\n## Save the plan\n</skill_content>', 'done', 17),
  t('title', 'bash', { command: `${wrapper}\napp -X PATCH "$APP_URL/api/app/sessions/a7d4d2bb47dea7d580f8ca84d24c9a18" -d '{"title":"Fastest possible JSON parser"}'` },
    '{"thread":{"id":"a7d4d2bb47dea7d580f8ca84d24c9a18","title":"Fastest possible JSON parser"}}\nHTTP 200\n', 'done', 547),
  t('search', 'bash', { command: `app "$APP_URL/api/app/search?q=json%20parser"; app "$APP_URL/api/app/search?q=simd%20number%20decoding"` },
    `${results('json parser')}\nHTTP 200\n${results('simd number decoding')}\nHTTP 200\n`, 'done', 20_500),
  t('read', 'read', { filePath: '/workspace/json-parse/README.md' }, '<file>\n00001| # json-parse\n00002| \n00003| A streaming SIMD JSON parser.\n</file>', 'done', 8),
  t('fetch', 'webfetch', { url: 'https://example.com/papers/simd-json', format: 'markdown' }, { ok: false, message: 'Request failed with status 403' }, 'error', 350),
  t('score', 'app_score', { title: 'Fastest possible JSON parser' }, '{"pass":true,"sum":16}', 'done', 12_400),
  t('write', 'write', { filePath: '/tmp/draft-plan.json', content: '{\n  "title": "Fastest possible JSON parser",\n  "impact": "high"\n}\n' }, 'Wrote file', 'done', 8),
  t('todo', 'todowrite', { todos: [{ content: 'Read the repository', status: 'completed' }, { content: 'Draft the plan', status: 'in_progress' }, { content: 'Check the idea', status: 'pending' }] }, ''),
  t('unknown', 'get_credit_balance', { account: 'acct_123' }, { ok: true, result: { balance: 42.5, currency: 'USD', api_key: 'sk-proj-abcdefghijklmnopqrstuvwx' } }),
]

const settled: ChatUiMessage[] = [
  { id: 'u1', role: 'user', content: 'Plan the fastest JSON parser we could build, starting from what exists.' },
  {
    id: 'a1', role: 'assistant', content: '',
    segments: [
      { kind: 'reasoning', content: 'Title the chat first, then look for an existing parser to build on.', startedAt: 999_000, endedAt: 1_000_000 },
      ...calls.map((call) => ({ kind: 'tool' as const, call })),
      { kind: 'text', content: 'I read the repository and drafted the plan. It passes the idea check at 16 of 20.' },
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
      { kind: 'reasoning', content: 'Search found json-parse and an ARM variant. Neither vectorizes number decoding, so this is a new plan that builds on them rather than a copy of either. Before drafting I should read both READMEs and the benchmark notes', startedAt: Date.now() - 4_000 },
    ],
  },
]

const meta: Meta<typeof ChatMessages> = {
  title: 'Chat/ToolRenders',
  component: ChatMessages,
  parameters: { layout: 'fullscreen' },
  decorators: [(Story) => <div className="mx-auto w-[760px] max-w-full bg-background p-4 text-foreground"><Story /></div>],
  args: { messages: settled, tools: registry, models: [], chrome: 'quiet' },
}
export default meta

type Story = StoryObj<typeof ChatMessages>

/** The settled turn: one fold line with what happened in words; the failed fetch stays in view. */
export const SettledTurn: Story = {}

/** Split workspace with the transcript size set explicitly. */
export const NarrowSummary: Story = {
  decorators: [(Story) => <div className="mx-auto w-[480px] max-w-full"><Story /></div>],
  args: { messageSize: 'large' },
}

/** The turn while it runs: every step as it happens, the running search shimmering with its hairline, and thinking
 *  streaming into a four-line window. */
export const LiveTurn: Story = { args: { messages: live, loading: true } }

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

const looked = (verb: string, text: string, ...facts: string[]): ToolRenderer => ({
  icon: <toolGlyphs.FolderSearchGlyph />,
  summary: () => ({ verb, object: { kind: 'query', text }, meta: facts }),
})
const steps: Array<[ToolRenderer, number]> = [
  [{ icon: <toolGlyphs.PencilGlyph />, summary: () => ({ verb: 'Saved 2 plans', meta: 'no spend' }) }, 0],
  [looked('Opened', 'What a street gives back after sunset', '1 page'), 0],
  [looked('Searched the web and the projects for', 'street trees surface temperature after sunset', '1 page', '1 paper', '1 post'), 0],
  [looked('Searched for', 'tree shade', '12 pages', '4 papers', '3 posts', '2 datasets', '9 projects', '5 people', '1 benchmark', '7 notes'), 9_400],
  [looked('Searched for', 'how much cooler does a street with mature trees stay between sunset and midnight than the same street without them, measured on the ground', '2 papers', '1 post'), 0],
]

/** Short and long steps in one size. A dot stands only between two things on the same line, never at its start or end. */
export const LongSteps: Story = {
  render: () => (
    <div className="flex flex-col gap-1 [--transcript-font-size:1.0625rem]">
      {steps.map(([renderer, ms], i) => (
        <ActivityRow key={i} calls={registry.resolveTurn([t(`step-${i}`, 'app_step', {}, '', 'done', ms)]).calls} renderer={renderer} ctx={{ turn: [], labels: registry.labels }} />
      ))}
    </div>
  ),
}

/** A phone-width column: chips shorten, meta stays whole, score reasons sit under their bars. */
export const Phone: Story = {
  decorators: [(Story) => <div className="mx-auto w-[390px] max-w-full bg-background p-2 text-foreground"><Story /></div>],
  render: EachKindOpen.render,
}
