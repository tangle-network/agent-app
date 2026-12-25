import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { AgentSessionControls, ChoicePicker, type SessionMode } from '../../web-react/agent-session-controls'
import { AutoClick, catalogModels, DEFAULT_MODEL_ID } from './fixtures'
import type { Harness } from '../../harness'
import { buildCatalog } from '../../runtime/model-catalog'
import { Button } from '@tangle-network/ui/primitives'
import { ChatWorkspace } from '../workspace/ChatRail.stories'

export default { title: 'Chat controls/Session settings', component: AgentSessionControls } satisfies Meta<typeof AgentSessionControls>
type Story = StoryObj
// The workspace fills the page; under the default centred layout it shrank to the width of its sidebar.
export const InChat: Story = { parameters: { layout: 'fullscreen' }, render: () => <ChatWorkspace /> }

/** Open the panel, then the model and the program it works in, find Claude Code to see why it is unavailable, then choose Pi. */
function SearchableHarnesses() {
  const [harness, choose] = useState<Harness>('opencode')
  const [model, select] = useState(DEFAULT_MODEL_ID)
  const [effort, setEffort] = useState('medium')
  return <AgentSessionControls models={catalogModels} model={model} onModelChange={select}
    harness={harness} onHarnessChange={choose} effort={effort} onEffortChange={setEffort}
    harnessOffer={{ opencode: {}, codex: {}, 'kimi-code': {}, pi: {}, prime: {}, exo: {},
      'claude-code': { unavailableReason: 'Connect an account first' } }} />
}
export const FindCodingAgent: Story = { render: () => <SearchableHarnesses /> }

/** The router's rows while its OpenAI and Anthropic accounts are out of credit (tangle-router#1294). */
const held = { status: 'unavailable', reason: 'provider_quota_exhausted' }
const heldCatalog = buildCatalog([
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', _provider: 'anthropic', availability: held },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', _provider: 'anthropic', availability: held },
  { id: 'gpt-6.1-sol', name: 'GPT 6.1 Sol', _provider: 'openai', availability: held },
  { id: 'gpt-5.6-luna', name: 'GPT 5.6 Luna', _provider: 'openai', availability: held },
  { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash', _provider: 'google', supported_parameters: ['tools', 'reasoning'] },
  { id: 'glm-5.3', name: 'GLM 5.3', _provider: 'zai', supported_parameters: ['tools', 'reasoning'] },
])

function UnavailableModels() {
  const [model, select] = useState(heldCatalog.defaultModelId ?? '')
  const [effort, setEffort] = useState('medium')
  return <AgentSessionControls models={heldCatalog.models} model={model} onModelChange={select}
    harness="opencode" onHarnessChange={() => {}} effort={effort} onEffortChange={setEffort} />
}
/** Open the model list: models that can run come first, and the rest say why they cannot. */
export const ModelsOutOfCapacity: Story = { render: () => <UnavailableModels /> }

// What `harnessModesFor('openai/gpt-6.3-astra')` from `@tangle-network/agent-interface` returns.
const astraModes: readonly SessionMode[] = [
  { id: 'ultra', harness: 'codex', label: 'Ultra', description: 'Thinks hardest and hands parts of the task to helpers', level: 'ultracode', setsThinking: true },
  { id: 'persistent', harness: 'codex', label: 'Persistent', description: 'Keeps working on a long task until it is done', setsThinking: true },
]
const modeCatalog = buildCatalog([
  { id: 'openai/gpt-6.3-astra', name: 'GPT-6.3 Astra', _provider: 'openai', supported_parameters: ['tools', 'reasoning'] },
  { id: 'zai/glm-5.3', name: 'GLM 5.3', _provider: 'zai', supported_parameters: ['tools', 'reasoning'] },
])

function OneAgentsModes() {
  const [harness, choose] = useState<Harness>('opencode')
  const [model, select] = useState('openai/gpt-6.3-astra')
  const [effort, setEffort] = useState('high')
  const [mode, setMode] = useState<string>()
  return <AgentSessionControls models={modeCatalog.models} model={model} onModelChange={select}
    harness={harness} onHarnessChange={choose} effort={effort} onEffortChange={setEffort}
    harnessNote="Another agent starts a new chat. This one stays as it is." modeMoveNote="Starts a new chat"
    modesFor={id => id === 'openai/gpt-6.3-astra' ? astraModes : []} mode={mode} onModeChange={setMode} />
}
/** Open the panel on OpenCode and choose Ultra, which only Codex has: the agent changes to Codex. Then turn on Persistent. */
export const ModesOfOneAgent: Story = { render: () => <OneAgentsModes /> }

const collections = ['Drafts', 'Saved'] as const
const documents = {
  Drafts: ['Workshop notes', 'Budget proposal', 'Design review'],
  Saved: ['Release checklist', 'Accessibility guide', 'Interview questions'],
}
const orders = [{ value: 'recent', label: 'Newest first' }, { value: 'title', label: 'By title' }]

// The choice belongs to its section. Switching sections or sorting remounts the pickers as a route change would.
function CollectionOrder() {
  const [section, select] = useState<(typeof collections)[number]>('Drafts')
  const [sort, setSort] = useState({ Drafts: 'recent', Saved: 'recent' })
  const [focus, restore] = useState<'menu' | 'trigger' | null>(null)
  const rows = documents[section].slice()
  if (sort[section] === 'title') rows.sort()
  return (
    <div className="w-[min(26rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-card-edge bg-card">
      <div role="group" aria-label="Document collections" className="flex border-b border-card-edge py-1">
        {collections.map(name => (
          <div key={name} className="flex flex-1 items-center justify-center">
            <Button type="button" variant="ghost" aria-pressed={section === name} className="min-h-11 px-2 aria-pressed:text-primary"
              onClick={() => { restore(null); select(name) }}>{name}</Button>
            <ChoicePicker key={section + sort[section]} variant="caret" aria-label={name + ' order'}
              options={orders} value={sort[name]}
              defaultOpen={section === name && focus === 'menu'}
              autoFocus={section === name && focus === 'trigger'}
              onOpenChange={open => { if (open && section !== name) { restore('menu'); select(name) } }}
              onChange={value => { restore('trigger'); setSort(previous => ({ ...previous, [name]: value })) }} />
          </div>
        ))}
      </div>
      <ul aria-label={section} aria-live="polite" className="divide-y divide-card-edge px-4">
        {rows.map(row => <li className="py-3 text-base" key={row}>{row}</li>)}
      </ul>
    </div>
  )
}

/** Open Saved order from Drafts, change the order, then press the label to switch back without opening a menu. */
export const ChoiceCaret: Story = { render: () => <CollectionOrder /> }

/** The second caret switches the collection and keeps its menu open outside the clipped card. */
export const ChoiceCaretOpen: Story = {
  render: () => <AutoClick selector="button[aria-label='Saved order']"><CollectionOrder /></AutoClick>,
}
