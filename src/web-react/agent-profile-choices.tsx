import { ComposerAgentTiles, type ComposerChoice } from '@tangle-network/ui/chat'
import type { AgentProfilePickerProps } from '@tangle-network/sandbox-ui/chat'

export interface AgentProfileChoicesProps extends Pick<AgentProfilePickerProps, 'value' | 'profiles' | 'onChange' | 'disabled' | 'locked' | 'lockReason' | 'onNewChat'> {
  label?: string
}

/** Selection-only profile rows for an existing settings surface, with no nested portal or authoring policy. */
export function AgentProfileChoices({ value, profiles, onChange, disabled, locked, lockReason, onNewChat, label = 'Agent profile' }: AgentProfileChoicesProps) {
  const selected = profiles.find((profile) => profile.id === value)
  if (locked) {
    return <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p className="font-medium text-foreground">{selected?.name ?? value}</p>
      <p className="text-muted-foreground">{lockReason ?? 'This conversation stays on its current profile.'}</p>
      {onNewChat && !disabled && <button type="button" onClick={onNewChat} className="text-sm font-medium text-primary underline underline-offset-4">New chat to switch profile</button>}
    </div>
  }
  if (!profiles.length) return <p role="status">No profiles available.</p>
  return <fieldset disabled={disabled} aria-label={label}>
    <ComposerAgentTiles agents={profiles.map(profile => ({ value: profile.id, label: profile.name }))}
      value={value} onChange={onChange} />
  </fieldset>
}
