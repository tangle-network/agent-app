import type { Meta, StoryObj } from '@storybook/react'
import { FileCheck2, History, House, Inbox, KeyRound } from 'lucide-react'
import { DropdownMenuItem } from '@tangle-network/ui/primitives'

import { AgentWorkspaceLayout } from '../../workspace-react'

const mark = <span className="block h-5 w-5 rounded bg-primary" />

function RailIdentityStory({ name, sessions }: { name: string; sessions?: boolean }) {
  return (
    <AgentWorkspaceLayout
      navItems={[{ id: 'home', label: 'Home', icon: House, href: '/app/ws_1' }]}
      activeRoute={{ pathname: '/app/ws_1', base: '/app/ws_1', routes: [{ id: 'home', path: '/' }] }}
      sessions={sessions ? {
        icon: History,
        href: '/app/ws_1/history',
        hrefForSession: id => '/app/ws_1/chat/' + id,
        defaultOpen: true,
        sessions: [
          { id: 'summary', title: 'Weekly review', updatedAt: '2026-12-12T12:00:00Z' },
          { id: 'second', title: 'Match December reservations', updatedAt: '2026-12-12T11:38:59Z' },
          { id: 'first', title: 'Match December reservations', updatedAt: '2026-12-12T11:38:20Z' },
        ],
      } : undefined}
      product={{ name: 'Hospitality', mark, href: '/app' }}
      workspace={{
        id: 'ws_1',
        name,
        options: [{ id: 'ws_1', name }, { id: 'ws_2', name: 'ReCenter Santa Teresa' }],
        hrefForWorkspace: (id) => '/app/' + id,
        listHref: '/app',
        createHref: '/app/new',
      }}
    >
      <main className="min-h-screen bg-background p-8 text-foreground">
        <p className="text-sm text-muted-foreground">
          A name that fits one line keeps the product beneath it. A longer name takes the second line, and the product
          moves to the tooltip.
        </p>
      </main>
    </AgentWorkspaceLayout>
  )
}

const meta: Meta<typeof RailIdentityStory> = {
  title: 'Workspace/Rail identity',
  component: RailIdentityStory,
}

export default meta
type Story = StoryObj<typeof RailIdentityStory>

/** A dedicated review account has no workspace switcher. Account tools stay in its menu. */
export const ReviewDesk: Story = {
  args: { name: 'Invoice review' },
  render: ({ name }) => (
    <AgentWorkspaceLayout
      product={{ name, mark: <FileCheck2 aria-hidden className="size-5 text-primary" />, href: '/' }}
      navItems={[{ id: 'inbox', label: 'Review inbox', icon: Inbox, href: '/?view=reviews' }]}
      activeId="inbox" user={{ name: 'Reviewer', email: 'desk@example.test' }} settingsHref={null}
      profileMenuItems={<DropdownMenuItem asChild>
        <a href="/?view=api-access"><KeyRound aria-hidden />API access</a>
      </DropdownMenuItem>}
      contentClassName="flex h-dvh min-h-0 flex-col overflow-hidden"
    >
      <section className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-8">
          <h1 className="text-2xl font-medium">Review inbox</h1>
          <p className="mt-6 text-muted-foreground">No copies awaiting review.</p>
        </div>
      </section>
    </AgentWorkspaceLayout>
  ),
}

export const RepeatedSessions: Story = { args: { name: 'Casa Azul', sessions: true } }
export const ShortName: Story = { args: { name: 'Casa Azul' } }
export const NameNeedsTwoLines: Story = { args: { name: 'Operator QA 1011' } }
export const NameLongerThanTwoLines: Story = { args: { name: 'ReCenter Nosara Wellness Retreat and Guest Residences' } }
