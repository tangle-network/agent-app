import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import { AgentSessionControls, type AgentSessionControlsProps } from '../../web-react/agent-session-controls'
import { ModelPicker } from '../../web-react/model-picker'
import { ChatComposer } from '../../web-react/chat-composer'
import { buildCatalog } from '../../runtime/model-catalog'
import type { Harness } from '../../harness'

export default { title: 'Chat controls/Choosing a model', component: AgentSessionControls, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof AgentSessionControls>
type Story = StoryObj

const priced = (id: string, name: string, provider: string, read: number, write: number, more = {}) =>
  ({ id, name, _provider: provider, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: String(read / 1e6), completion: String(write / 1e6) }, ...more })
const { models } = buildCatalog([
  priced('google/gemini-4-argon', 'Google: Gemini 4 Argon', 'google', 4, 20), priced('google/gemini-3.8-flash', 'Google: Gemini 3.8 Flash', 'google', .75, 3.75),
  priced('xai/grok-4.7', 'xAI: Grok 4.7', 'xai', 2, 6), priced('zai/glm-5.3', 'Z.ai: GLM 5.3', 'zai', .6, 2.2), priced('moonshot/kimi-k3', 'MoonshotAI: Kimi K3', 'moonshot', .9, 3.5),
  priced('deepseek/deepseek-v4.1-flash', 'DeepSeek: DeepSeek V4.1 Flash', 'deepseek', .45, 1.8), priced('anthropic/claude-opus-5-5', 'Anthropic: Claude Opus 5.5', 'anthropic', 5, 25),
  priced('openai/gpt-6.1-sol', 'OpenAI: GPT-6.1 Sol', 'openai', 10, 40, { availability: { status: 'unavailable', reason: 'provider_quota_exhausted' } }),
])

/** The person's own plans run two of them, and the app groups its models itself. */
const payers: Record<string, string> = { anthropic: 'Your Claude plan', google: 'Your Google AI Ultra plan, work' }
const onPlan = models.map(row => ({ ...row, paidBy: payers[row.provider] }))
const planGroups: AgentSessionControlsProps['modelGroups'] = [
  { key: 'now', label: 'Runs now', match: row => ['deepseek', 'zai'].includes(row.provider) }, { key: 'plan', label: 'On your own plan', match: row => !!row.paidBy },
  { key: 'more', label: 'More models', match: row => row.status !== 'unavailable' }, { key: 'refused', label: 'Not available right now', match: () => true },
]

/** The Sandbox app's composer: a new chat has it in the middle of the page, an open one at the foot. */
function SandboxApp({ middle = false, agents = false, plan = false }: { middle?: boolean; agents?: boolean; plan?: boolean }) {
  const [model, setModel] = useState('deepseek/deepseek-v4.1-flash')
  const [harness, setHarness] = useState<Harness>('opencode')
  const [effort, setEffort] = useState('medium')
  const [agent, setAgent] = useState('builder')
  return <main className={`flex min-h-dvh flex-col bg-[var(--chat-panel)] px-3 pb-4 sm:px-8 ${middle ? 'justify-center' : 'justify-end'}`}>
    <div className="mx-auto w-full max-w-[760px]">
      <ChatComposer twoRows placeholder="Ask the agent to build something…" onSend={() => {}} controls={<AgentSessionControls panel models={plan ? onPlan : models} modelGroups={plan ? planGroups : undefined} model={model} onModelChange={setModel}
        harness={harness} onHarnessChange={setHarness} availableHarnesses={['opencode', 'claude-code', 'codex', 'kimi-code', 'pi']} harnessNote="Another program starts a new chat. This one stays as it is."
        effort={effort} onEffortChange={setEffort} agents={agents ? { value: agent, onChange: setAgent, onNew: () => {}, options: [
          { value: 'builder', label: 'Builder', description: 'Builds and runs apps' }, { value: 'reviewer', label: 'Code reviewer', description: 'Reads a change before it lands' }] } : undefined} />} />
    </div>
  </main>
}
export const InTheSandboxApp: Story = { render: () => <SandboxApp /> }
export const InANewSandboxChat: Story = { render: () => <SandboxApp middle /> }
export const WithAgents: Story = { render: () => <SandboxApp agents /> }
export const OnYourOwnPlan: Story = { render: () => <SandboxApp plan /> }

/** Platform's workflow editor: a form field in the settings of a step, and the model on the step itself. */
function Platform() {
  const [model, setModel] = useState('zai/glm-5.3')
  return <main className="min-h-dvh bg-background p-4 text-foreground sm:p-10">
    <section className="mx-auto grid max-w-md gap-5 rounded-[var(--radius-card)] border border-border bg-card p-5">
      <h1 className="text-lg font-semibold">Summarise the ticket</h1>
      <div className="grid gap-2"><span id="step-model" className="text-sm font-medium">Model</span>
        <ModelPicker variant="field" aria-labelledby="step-model" value={model} models={models} onChange={setModel} /></div>
      <div className="grid gap-2"><span id="other-model" className="text-sm font-medium">When it fails</span>
        <ModelPicker variant="field" aria-labelledby="other-model" value="" models={models} onChange={() => {}} defaultOption={{ label: 'Same as the workflow' }} /></div>
    </section>
    <div className="mx-auto mt-6 w-72 max-w-full rounded-[var(--radius-card)] border border-border bg-card p-2"><ModelPicker value={model} models={models} onChange={setModel} /></div>
  </main>
}
export const InPlatform: Story = { render: () => <Platform /> }
