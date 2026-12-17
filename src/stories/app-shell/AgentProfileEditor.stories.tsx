import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import type { AgentProfile } from '@tangle-network/agent-interface/profile'
import { Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@tangle-network/ui/primitives'
import { ChoicePicker } from '../../web-react/agent-session-controls'
import { AgentProfileEditor, type AgentProfileEditorConfig, type AgentProfileEditorProps, type AgentProfileEditorSaveState } from '../../web-react/agent-profile-editor'
import { productProfile, profileEditorGitHubPort, profileEditorMcpPort, profileEditorModels } from '../fixtures/profile-editor'

const example: AgentProfile = {
  name: 'Research assistant',
  description: 'Checks current sources and drafts concise answers.',
  prompt: {
    systemPrompt: 'Research the supplied brief, check original sources, and prepare a draft for review. Do not publish or send messages.',
    instructions: ['Check source dates before answering.', 'Cite claims that may change.'],
    appendSystemPrompt: 'Keep answers clear and direct.',
  },
  model: { default: 'provider/model', reasoningEffort: 'medium' },
  tools: { web_search: true, publish: false },
  permissions: { web_search: 'allow', publish: 'ask' },
  resources: {
    skills: [{ kind: 'github', repository: 'example/agent-skills', path: 'research/SKILL.md' }],
    tools: [{ kind: 'github', repository: 'example/agent-tools', path: 'tools/search.ts', ref: 'main' }],
    files: [
      { path: 'guides/front-desk.md', resource: { kind: 'inline', name: 'front-desk.md', content: '# Front desk\nConfirm the guest name before changing a booking.' } },
      { path: 'scripts/check-booking.ts', resource: { kind: 'github', repository: 'example/agent-tools', path: 'scripts/check-booking.ts' }, executable: true },
    ],
  },
  mcp: { catalog: { transport: 'http', url: 'https://example.test/mcp' } },
  hooks: { beforeTurn: [{ command: 'check-policy' }] },
}

type ResourceConstraints = Pick<AgentProfileEditorProps, 'allowedResourceKinds' | 'filePathPrefix' |
  'allowExecutableFiles' | 'requireGitHubCommitSha' | 'requireUniqueSkillNames' | 'showToolsAndPermissions' |
  'publicHttpsMcpOnly'>

function Preview({ initial, registry, config, ...constraints }: { initial: AgentProfile } & ResourceConstraints
  & Pick<AgentProfileEditorProps, 'registry' | 'config'>) {
  const [profile, setProfile] = useState(initial)
  const [saveState, setSaveState] = useState<AgentProfileEditorSaveState>({ pending: false, invalid: false })
  const [saved, setSaved] = useState<AgentProfile | null>(null)
  return <main className="min-h-screen bg-background p-4 text-foreground sm:p-8">
    <div className="mx-auto max-w-5xl space-y-5">
      <header><h1 className="text-2xl font-semibold">Agent profile</h1></header>
      <AgentProfileEditor value={profile} onChange={setProfile} onSaveStateChange={setSaveState} registry={registry} config={config} {...constraints} />
      <button type="button" className="rounded-lg border border-border bg-card px-4 py-2 text-sm disabled:opacity-50" disabled={saveState.pending || saveState.invalid} onClick={() => setSaved(profile)}>Save profile</button>
      {saveState.pending && <p role="status">Apply or discard unfinished edits before saving.</p>}
      {saved && <pre aria-label="Saved profile" className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(saved, null, 2)}</pre>}
      <details className="rounded-xl border border-border bg-card p-4"><summary className="cursor-pointer text-sm font-medium">Current profile data</summary>
        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(profile, null, 2)}</pre></details>
    </div>
  </main>
}

const meta: Meta<typeof AgentProfileEditor> = {
  title: 'App Shell/Agent profile editor',
  component: AgentProfileEditor,
  parameters: { layout: 'fullscreen' },
  args: { value: example, onChange: () => {} },
  render: args => <Preview initial={args.value} allowedResourceKinds={args.allowedResourceKinds}
    filePathPrefix={args.filePathPrefix} allowExecutableFiles={args.allowExecutableFiles}
    requireGitHubCommitSha={args.requireGitHubCommitSha} requireUniqueSkillNames={args.requireUniqueSkillNames}
    showToolsAndPermissions={args.showToolsAndPermissions} publicHttpsMcpOnly={args.publicHttpsMcpOnly}
    registry={args.registry} config={args.config} />,
}
export default meta
type Story = StoryObj<typeof AgentProfileEditor>
export const Complete: Story = {}
export const Empty: Story = { args: { value: {} } }
export const RepositoryNeeded: Story = {
  args: { value: { resources: { tools: [{ kind: 'github', path: 'tools/search.ts' }] } } },
}
export const LimitedResources: Story = {
  args: { value: example, allowedResourceKinds: ['files', 'skills', 'instructions'] },
}

const fixedCommit = '0123456789abcdef0123456789abcdef01234567'
const referenceResources: AgentProfile = {
  name: 'Reference assistant',
  tools: { read: false, skill: true },
  permissions: { read: 'deny', skill: 'allow' },
  mcp: { catalog: { transport: 'http', url: 'https://catalog.example.com/mcp' } },
  resources: {
    files: [
      { path: 'reference/arrival.md', resource: { kind: 'inline', name: 'arrival.md', content: '# Arrivals\nConfirm the booking reference.' } },
      { path: 'reference/terms.md', resource: { kind: 'github', repository: 'example/agent-guides', path: 'terms.md', ref: fixedCommit } },
    ],
    skills: [{ kind: 'inline', name: 'booking-guide', content: 'Use the declared reference files when answering booking questions.' }],
  },
}

const referenceConstraints = {
  allowedResourceKinds: ['files', 'skills', 'instructions'],
  filePathPrefix: 'reference/',
  allowExecutableFiles: false,
  requireGitHubCommitSha: true,
  requireUniqueSkillNames: true,
  showToolsAndPermissions: false,
  publicHttpsMcpOnly: true,
} as const

export const ReferenceOnly: Story = { args: { value: referenceResources, ...referenceConstraints } }

const storyRegistry: NonNullable<AgentProfileEditorProps['registry']> = {
  async searchSkills(query) {
    await new Promise(resolve => setTimeout(resolve, 300))
    const skills = [{
      name: 'booking-guide',
      description: 'Answer booking questions from the declared reference files.',
      catalog: 'Tangle Network skills',
      permissions: ['files.read'],
      ref: { kind: 'github' as const, repository: 'tangle-network/skills', path: 'plugins/booking/skills/booking-guide/SKILL.md', ref: fixedCommit, name: 'booking-guide' },
    }]
    return { skills: skills.filter(skill => skill.name.includes(query.toLowerCase()) || !query), unavailable: [] }
  },
  async searchMcpServers(query) {
    await new Promise(resolve => setTimeout(resolve, 300))
    const servers = [{
      name: 'property-data',
      description: 'Read property availability and reservations.',
      catalog: 'Official MCP Registry',
      server: { transport: 'http' as const, url: 'https://mcp.example.com/property-data' },
    }]
    return { mcpServers: servers.filter(server => server.name.includes(query.toLowerCase()) || !query), unavailable: [] }
  },
}

export const RegistryDiscovery: Story = {
  args: { value: referenceResources, ...referenceConstraints, registry: storyRegistry },
}

export const ExistingResourcesToRepair: Story = {
  args: { value: { resources: {
    files: [{ path: 'docs/old-guide.md', resource: { kind: 'github', repository: 'example/agent-guides', path: 'old-guide.md', ref: 'main' }, executable: true }],
    skills: [{ kind: 'github', repository: 'example/agent-guides', path: 'skills/booking/SKILL.md', ref: fixedCommit, name: 'booking-guide ' }],
  }, mcp: { local: { command: 'local-mcp' }, insecure: { transport: 'http', url: 'http://example.com/mcp' } } }, ...referenceConstraints },
}

/** A product's configuration: catalog-backed selectors, GitHub and MCP checks, and file upload limits. */
const productConfig: AgentProfileEditorConfig = {
  sections: ['identity', 'prompts', 'model', 'skills', 'mcp', 'files', 'advanced'],
  identity: { nameEditable: false },
  models: { models: profileEditorModels, defaultLabel: 'Product default' },
  harnesses: ['opencode', 'codex', 'claude-code', 'pi'],
  github: { port: profileEditorGitHubPort(), storage: 'inline', connectHref: '#integrations' },
  mcp: { port: profileEditorMcpPort() },
  files: { accept: ['.md', '.txt', '.json'], maxFileBytes: 64 * 1024 },
}

const productConstraints = {
  filePathPrefix: 'profile-trials/',
  allowExecutableFiles: false,
  requireGitHubCommitSha: true,
  requireUniqueSkillNames: true,
  showToolsAndPermissions: false,
  publicHttpsMcpOnly: true,
} as const

export const ProductConfigured: Story = {
  args: { value: productProfile, config: productConfig, ...productConstraints },
}

/** The host validates approved resources; this editor only changes identity and prompt text. */
export const PreservedHiddenResources: Story = {
  args: { value: example, ...productConstraints,
    config: { sections: ['identity', 'prompts'], preserveHiddenResources: true } },
}

/** Revealing files restores the same constraints; preserving other hidden resources is not a bypass. */
export const PreservedResourcesWithEditableFiles: Story = {
  args: { ...PreservedHiddenResources.args,
    config: { sections: ['identity', 'prompts', 'files'], preserveHiddenResources: true } },
}

export const GitHubNotConnected: Story = {
  args: { value: productProfile, config: { ...productConfig, github: { ...productConfig.github!, port: profileEditorGitHubPort({ connected: false }) } }, ...productConstraints },
}

export const ProductEmpty: Story = {
  args: { value: {}, config: productConfig, ...productConstraints },
}

/** The picker must stay in the sheet's focus boundary and clear its scrolling edges. */
function InstructionSheet() {
  const [audience, select] = useState('private')
  const [profile, change] = useState<AgentProfile>({
    resources: { skills: [{ kind: 'inline', name: 'Check the source', content: 'Quote the exact measurement and give its units.' }] },
  })
  return <Sheet defaultOpen>
    <SheetTrigger asChild><Button>Edit profile</Button></SheetTrigger>
    <SheetContent className="flex flex-col gap-4 overflow-y-auto">
      <SheetHeader>
        <SheetTitle>Research editor</SheetTitle>
        <SheetDescription>Choose how to use this profile for the next message.</SheetDescription>
      </SheetHeader>
      <ChoicePicker aria-label="Audience" variant="field" value={audience} onChange={select}
        options={[
          { value: 'private', label: 'Private notes' },
          { value: 'draft', label: 'Article draft' },
          { value: 'reply', label: 'Reply to a reader' },
        ]}/>
      <AgentProfileEditor config={{ sections: ['skills'], inlineSkillDelivery: 'instructions' }}
        value={profile} onChange={change} allowedResourceKinds={['skills']}/>
    </SheetContent>
  </Sheet>
}

export const InlineInstructionsInSheet: Story = { render: () => <InstructionSheet/> }
