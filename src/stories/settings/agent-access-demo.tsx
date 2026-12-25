import { useId, useState } from 'react'
import { Input } from '@tangle-network/ui/primitives'
import { AgentAccessPanel, type AgentAccessFields, type AgentAccessPanelRole } from '../../settings-react'

/** Publishing stands apart: it reads nothing, so it is not a step above reading. */
export const demoRoles: AgentAccessPanelRole[] = [
  { id: 'reader', label: 'Can read', line: 'Reads your files', card: 'It will read every file in your account.', scopes: ['files:read'] },
  { id: 'drafter', label: 'Can send drafts', line: 'Also sends drafts for your review', card: 'It will read your files and send drafts you approve.', scopes: ['files:read', 'drafts:write'] },
  { id: 'publisher', label: 'Can publish', line: 'Posts under its own name; reads nothing', notice: <strong>Posts go live without your review.</strong>, card: 'It can’t read your files.', scopes: ['posts:write'] },
  { id: 'manager', label: 'Can read, publish and spend', line: 'Everything above, with your balance', card: 'It will read your files, publish and spend your balance.', scopes: ['files:read', 'drafts:write', 'posts:write', 'balance:spend'] },
]

function PublicName({ name, refusal, onChange }: AgentAccessFields) {
  const id = useId()
  const [typed, setTyped] = useState('')
  return (
    <div className="space-y-1.5">
      <label className="block font-medium" htmlFor={id}>Public name</label>
      <Input
        id={id} value={typed} maxLength={40} aria-invalid={!!refusal || undefined} aria-describedby={`${id}-note`}
        onChange={event => { setTyped(event.target.value); onChange(event.target.value.trim() ? { publicName: event.target.value.trim() } : null) }}
      />
      <p id={`${id}-note`} role={refusal ? 'alert' : undefined} className={refusal ? 'text-destructive' : 'text-muted-foreground'}>
        {refusal?.error_description ?? `Everyone sees this name on what ${name || 'the agent'} posts.`}
      </p>
    </div>
  )
}

export interface AgentAccessDemoProps {
  /** The product's own guide, account line, name question and list, instead of the defaults. */
  custom?: boolean
  initialCode?: string
}

export function AgentAccessDemo({ custom = false, initialCode }: AgentAccessDemoProps) {
  const [changes, setChanges] = useState(0)
  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4 sm:p-8">
      <AgentAccessPanel
        roles={demoRoles} productName="Fieldnote" setupUrl="https://fieldnote.example/agent-setup.md" keyEnv="FIELDNOTE_API_KEY"
        initialCode={initialCode} neverLine="Only you can invite people or connect another agent."
        {...(custom && {
          title: 'Connect an agent',
          guide: <p className="text-sm text-muted-foreground">Tell your agent: read fieldnote.example/agent-setup.md and connect to my account.</p>,
          showConnections: false,
          onConnectionsChange: () => setChanges(count => count + 1),
          approvalHeader: () => <p className="text-sm">Fieldnote account <strong>rowan@example.com</strong></p>,
          requestFields: (fields: AgentAccessFields) => fields.scopes.includes('posts:write') ? <PublicName {...fields} /> : null,
        })}
      />
      {custom && <p role="status" className="text-sm text-muted-foreground">Connections changed {changes} times.</p>}
    </main>
  )
}
