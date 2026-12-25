/** Proof only: docks for apps the shared stories do not cover (own colour, red, unknown, owner decides, runs on its own). */
import type { Meta, StoryObj } from '@storybook/react'

import type { HubApprovalItem } from '../../hub-approvals'
import { HubApprovalDock, HubApprovalRow } from '../../hub-approvals-react'

const later = new Date(Date.now() + 22 * 60 * 60 * 1000).toISOString()
const earlier = new Date(Date.now() - 4 * 60 * 1000).toISOString()

const SLACK: HubApprovalItem = {
  id: 'p:slack', actionPath: 'slack.chat.postMessage', providerId: 'slack', account: 'example-team', phase: 'waiting',
  requestedAt: earlier, expiresAt: later,
  input: { channel: '#launch', text: 'The launch poster is ready. Please add comments before 15:00.' },
}
const ASANA: HubApprovalItem = {
  id: 'p:asana', actionPath: 'asana.tasks.create', providerId: 'asana', account: 'example-team', phase: 'waiting',
  requestedAt: earlier, expiresAt: later,
  input: { name: 'Check the poster copy', notes: 'Two lines at 390 px.', project: 'Launch' },
}
const YOUTUBE: HubApprovalItem = {
  id: 'p:youtube', actionPath: 'youtube.videos.insert', providerId: 'youtube', account: 'example-team', phase: 'waiting',
  requestedAt: earlier, expiresAt: later,
  input: { title: 'A tour of the sandbox', description: 'Two minutes, no sound.' },
}

const meta: Meta = { title: 'Proof/Approval marks', parameters: { layout: 'fullscreen' } }
export default meta
type Story = StoryObj

function Page({ items }: { items: HubApprovalItem[] }) {
  return (
    <div className="mx-auto max-w-[820px] space-y-5 bg-background px-4 py-6">
      {items.map((item) => (
        <div key={item.id} className="space-y-2">
          <HubApprovalRow item={item} onReview={() => undefined} />
          <HubApprovalDock items={[item]} onDecide={async () => undefined} onOpen={() => undefined} />
        </div>
      ))}
    </div>
  )
}

export const Apps: Story = { render: () => <Page items={[SLACK, ASANA, YOUTUBE]} /> }
export const Others: Story = {
  render: () => (
    <Page items={[
      { ...SLACK, id: 'p:blocked', phase: 'blocked' },
      { ...SLACK, id: 'p:auto', wait: { owner: false, reason: 'A standing permission runs this in a moment.' } },
      { ...SLACK, id: 'p:unknown', phase: 'unknown', error: 'The connection ended before the provider confirmed the result.' },
    ]} />
  ),
}
