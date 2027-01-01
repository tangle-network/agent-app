import type { Meta, StoryObj } from '@storybook/react'
import { Clock3, Layers, Orbit, SquarePen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { userEvent, within } from 'storybook/test'
import type { SessionSummary } from '../../session-shell'
import type { Harness } from '../../harness'
import { AgentSessionControls } from '../../web-react/agent-session-controls'
import { catalogModels, DEFAULT_MODEL_ID } from '../chat-controls/fixtures'
import { AgentWorkspaceLayout } from '../../workspace-react'
import { ChatComposer, type ComposerFile } from '../../web-react/chat-composer'

function sampleChats(): SessionSummary[] {
  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  yesterday.setHours(12, 0, 0, 0)
  return [
    { id: 'survey', title: 'Field survey', status: 'running', updatedAt: now.toISOString() },
    { id: 'brief', title: 'Review the brief', status: 'attention', reason: 'Choose a site', updatedAt: new Date(+now - 300000).toISOString() },
    { id: 'digest', title: 'Weekly digest', status: 'scheduled', updatedAt: yesterday.toISOString() },
    { id: 'sites', title: 'Which monitoring sites need another visit this spring?', updatedAt: yesterday.toISOString() },
    { id: 'readings', title: 'Sync station readings', status: 'failed', updatedAt: new Date(+now - 3 * 86400000).toISOString() },
    { id: 'notes', title: 'Compare the field notes from every station along the eastern ridge', status: 'finished',
      lastWords: 'Checked', isPinned: true, updatedAt: new Date(+now - 18 * 86400000).toISOString() },
  ]
}

export function ChatWorkspace({ empty = false, compact = false, framed = false, folders = false, singleLineSessionTitles = false, waiting = false } = {}) {
  const [open, onOpenChange] = useState(true)
  const [chats, setChats] = useState(sampleChats)
  const [collapsed, setCollapsed] = useState(compact)
  const [active, setActive] = useState('brief')
  useEffect(() => {
    const select = () => setActive(window.location.hash.slice(1) || 'brief')
    window.addEventListener('hashchange', select)
    return () => window.removeEventListener('hashchange', select)
  }, [])
  const [model, setModel] = useState(DEFAULT_MODEL_ID)
  const [agent, setAgent] = useState('Surveyor')
  const [harness, setHarness] = useState<Harness>('opencode')
  const [effort, setEffort] = useState('medium')
  const [files, setFiles] = useState<ComposerFile[]>([])
  const [running, setRunning] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light' | 'system'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light')
  return <AgentWorkspaceLayout
    product={{ name: 'Observatory', mark: <Orbit aria-hidden />, href: '#' }}
    railCollapsed={collapsed} onRailCollapsedChange={setCollapsed}
    framed={framed}
    phoneWaiting={waiting ? { count: empty ? 0 : 1, words: 'One chat needs your attention' } : undefined}
    singleLineSessionTitles={singleLineSessionTitles}
    navItems={[{ variant: 'primary', id: 'new', label: 'New chat', href: '#new', icon: SquarePen },
      { id: 'projects', label: 'Projects', icon: Layers, href: '#projects', ...(folders && {
        expandable: true, open, onOpenChange, subItems: [{ id: 'field', label: 'Field studies', href: '#field' }],
      }) }]}
    user={{ name: 'Rowan Vale', email: 'rowan@example.com', tier: 'pro' }}
    accountBalance={{ amount: '$48', detail: 'available', summary: '$48 balance', percent: 60 }}
    appearance={{ value: theme, onChange: next => {
      setTheme(next)
      const dark = next === 'dark' || (next === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    } }}
    sessions={{ label: 'Recent', icon: Clock3, href: '#recent', hrefForSession: id => '#' + id,
      activeSessionId: active, presentation: 'group', sessions: empty ? [] : chats,
      actions: { canEdit: true, extraActions: chat => [{
        id: 'pin', label: chat.isPinned ? 'Unpin' : 'Pin', onSelect: () => setChats(current =>
          current.map(row => row.id === chat.id ? { ...row, isPinned: !row.isPinned } : row)),
      }] },
      totalCount: empty ? 0 : chats.length + 1, overflowLabel: 'All chats',
    }}
  >
    <section className="mx-auto flex min-h-[70vh] max-w-2xl flex-col justify-center gap-6 px-6">
      <h1 className="text-2xl font-semibold">{empty ? 'New chat' : chats.find(chat => chat.id === active)?.title ?? 'All chats'}</h1>
      <ChatComposer onSend={() => { setFiles([]); setRunning(true) }} isStreaming={running}
        controls={<AgentSessionControls agents={{ value: agent, onChange: setAgent,
          options: ['Surveyor', 'Reviewer'].map(label => ({ value: label, label })) }}
          model={model} onModelChange={setModel} models={catalogModels}
          harness={harness} onHarnessChange={setHarness} effort={effort} onEffortChange={setEffort} />}
        onCancel={() => setRunning(false)} pendingFiles={files}
        onAttach={picked => setFiles(current => [...current, ...Array.from(picked, file => ({
          id: crypto.randomUUID(), name: file.name, kind: 'file' as const, status: 'ready' as const,
        }))])}
        onRemoveFile={id => setFiles(current => current.filter(file => file.id !== id))} sendVariant="icon" placeholder="Message the agent…" />
    </section>
  </AgentWorkspaceLayout>
}

export default {
  title: 'Workspace/Chat rail',
  component: ChatWorkspace,
  excludeStories: ['ChatWorkspace'],
  parameters: {
    layout: 'fullscreen',
    viewport: { options: {
      desktop: { name: 'Desktop', styles: { width: '1440px', height: '960px' } },
      phone: { name: 'Phone', styles: { width: '390px', height: '844px' } },
    } },
  },
} satisfies Meta<typeof ChatWorkspace>

type Story = StoryObj<typeof ChatWorkspace>
export const Workspace: Story = {}
export const Framed: Story = { args: { framed: true } }
export const Empty: Story = { args: { empty: true } }
export const ControlledSection: Story = { args: { folders: true } }
export const Compact: Story = { args: { compact: true } }
export const DarkDesktop: Story = { globals: { agentTheme: 'agent-dark', viewport: { value: 'desktop' } } }
export const LightDesktop: Story = { globals: { agentTheme: 'agent-light', viewport: { value: 'desktop' } } }
const openDrawer: Story['play'] = async ({ canvasElement }) => {
  if (window.matchMedia('(max-width: 63.999rem)').matches) {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Open sidebar' }))
  }
}

export const DarkPhone: Story = { play: openDrawer, globals: { agentTheme: 'agent-dark', viewport: { value: 'phone' } } }
export const LightPhone: Story = { play: openDrawer, globals: { agentTheme: 'agent-light', viewport: { value: 'phone' } } }
export const PhoneWaiting: Story = { args: { waiting: true }, globals: { viewport: { value: 'phone' } } }
export const PhoneCaughtUp: Story = { args: { waiting: true, empty: true }, globals: { viewport: { value: 'phone' } } }
export const SingleLineSessionTitles: Story = { args: { singleLineSessionTitles: true }, play: openDrawer }
