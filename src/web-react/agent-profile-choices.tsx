import { ChoiceList, type ComposerChoice } from '@tangle-network/ui/chat'
import type { AgentProfilePickerProps } from '@tangle-network/sandbox-ui/chat'

export interface AgentProfileChoicesProps extends Pick<AgentProfilePickerProps, 'value' | 'profiles' | 'onChange' | 'disabled' | 'locked' | 'lockReason' | 'onNewChat'> {
  label?: string
}

/** A stable picture for a product-defined agent. Products can provide their own artwork. */
export function withAgentPicture(choice: ComposerChoice): ComposerChoice {
  if (choice.icon) return choice
  let seed = 5381
  for (const character of choice.value) seed = Math.imul(seed, 33) ^ character.charCodeAt(0)
  seed ^= seed >>> 16
  let path = ''
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      if ((seed >>> (3 * y + Math.min(x, 4 - x))) & 1) path += `M${x + 1} ${y + 1}h1v1h-1z`
    }
  }
  return { ...choice, icon: <svg aria-hidden="true" width="22" height="22" viewBox="0 0 7 7"
    shapeRendering="crispEdges"><rect width="7" height="7" rx="1" fill="var(--accent-surface-soft)" />
    <path d={path || 'M3 3h1v1H3z'} fill="currentColor" /></svg> }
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
    <ChoiceList kind="agent" options={profiles.map(profile => withAgentPicture({ value: profile.id, label: profile.name, disabled }))}
      value={value} onChange={onChange} />
  </fieldset>
}
