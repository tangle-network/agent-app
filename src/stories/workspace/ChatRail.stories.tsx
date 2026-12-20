import type { Meta, StoryObj } from '@storybook/react'
import { Clock3, Layers, Orbit, SquarePen } from 'lucide-react'
import { useState } from 'react'
import { AgentWorkspaceLayout } from '../../workspace-react'
import { ChatComposer } from '../../web-react/chat-composer'

function ChatWorkspace() {
  const [theme, setTheme] = useState<'dark' | 'light' | 'system'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light')
  return <AgentWorkspaceLayout
    product={{ name: 'Observatory', mark: <Orbit aria-hidden />, href: '#' }}
    navItems={[{ id: 'new', label: 'New chat', href: '#new', icon: SquarePen },
      { id: 'projects', label: 'Projects', icon: Layers, href: '#projects' }]}
    user={{ name: 'Alex Rivera', email: 'alex@example.test', tier: 'pro' }}
    appearance={{ value: theme, onChange: next => {
      setTheme(next)
      const dark = next === 'dark' || (next === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    } }}
    sessions={{ label: 'Recents', icon: Clock3, href: '#recent', hrefForSession: id => '#' + id,
      activeSessionId: 'survey', presentation: 'group', sessions: [
        { id: 'survey', title: 'Field survey', status: 'running', updatedAt: null },
        { id: 'digest', title: 'Weekly digest', status: 'scheduled', updatedAt: null },
        { id: 'draft', title: 'Review the brief', status: 'attention', updatedAt: null },
        { id: 'notes', title: 'Observation notes', updatedAt: null },
      ] }}
  >
    <section className="mx-auto flex min-h-[70vh] max-w-2xl flex-col justify-center gap-6 px-6">
      <h1 className="text-2xl font-semibold">Field survey</h1>
      <ChatComposer onSend={() => {}} placeholder="Message the agent…" />
    </section>
  </AgentWorkspaceLayout>
}

export default { title: 'Workspace/Chat rail', component: ChatWorkspace, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof ChatWorkspace>
export const Workspace: StoryObj<typeof ChatWorkspace> = {}
