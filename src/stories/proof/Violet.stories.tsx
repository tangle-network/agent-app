/** Proof only: one email as sent, and the two dark buttons to choose from. */
import type { Meta, StoryObj } from '@storybook/react'
import type { CSSProperties } from 'react'
import { Button } from '@tangle-network/ui/primitives'

import { approvalDigestEmail } from '../../email'

const meta: Meta = { title: 'Proof/Violet', parameters: { layout: 'fullscreen' } }
export default meta
type Story = StoryObj

const email = approvalDigestEmail({ name: 'GTM Agent', url: 'https://example.com' }, {
  actions: [
    { summary: 'Send email to reviewer@example.com', detail: 'Sandbox pilot: two dates for a setup call', conversation: 'Launch week',
      url: '/chat/1', approveUrl: '/approve/1', denyUrl: '/deny/1' },
    { summary: 'Open PR: Keep the hero headline on two lines', detail: 'example-team/website', conversation: 'Launch week',
      url: '/chat/2', approveUrl: '/approve/2', denyUrl: '/deny/2' },
  ],
  reviewUrl: '/approvals',
  footer: { workspaceName: 'Example team', reason: 'You own this workspace.', manageUrl: '/settings/notifications', unsubscribeUrl: '/unsubscribe' },
})

/** The logo travels as an attachment, so the picture reads it from there. */
export const Email: Story = {
  render: () => <iframe title="Email" style={{ border: 0, display: 'block', width: '100%', height: '100vh' }}
    srcDoc={(email.attachments ?? []).reduce((html, file) => html.replaceAll(`cid:${file.contentId}`, `data:${file.contentType};base64,${file.content}`), email.html)} />,
}

const sandbox = { '--agent-app-accent-hsl': 'var(--hsl-primary)', '--agent-app-accent-foreground-hsl': 'var(--hsl-primary-foreground)' } as CSSProperties
function Side({ name, rule, style }: { name: string; rule: string; style?: CSSProperties }) {
  return (
    <section className="dark" data-theme="dark" style={style}>
      <div className="space-y-4 rounded-2xl border border-border bg-card p-6 text-foreground">
        <h2 className="text-lg font-semibold">{name}</h2>
        <p className="text-sm text-muted-foreground">{rule}</p>
        <div className="flex flex-wrap gap-3">
          <Button>Approve</Button>
          <Button variant="outline">Deny</Button>
          <Button disabled>Approve</Button>
        </div>
        <p className="text-sm">Words and links stay pale on both: <a className="text-primary underline" href="#link">View in chat</a></p>
      </div>
    </section>
  )
}
export const DarkButtons: Story = {
  render: () => (
    <div className="grid min-h-screen content-center gap-6 bg-background p-6 md:grid-cols-2">
      <Side name="A. The shared package" rule="Pale violet, dark words" />
      <Side name="B. The Sandbox app today" rule="Deep violet, white words" style={sandbox} />
    </div>
  ),
}
