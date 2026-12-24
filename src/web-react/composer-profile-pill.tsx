import { AgentProfileChoices } from './agent-profile-choices'
import { AgentProfilePicker } from '@tangle-network/sandbox-ui/chat'
import type { AgentProfilePickerProps } from '@tangle-network/sandbox-ui/chat'

/** The selection half of a thread's profile: the picker's own field names, so a rename upstream cannot drift past this. */
export type ComposerProfileSelection = Pick<AgentProfilePickerProps, 'value' | 'onChange' | 'profiles' | 'disabled'>

export interface ComposerProfilePillProps extends Pick<AgentProfilePickerProps, 'locked' | 'lockReason' | 'onNewChat' | 'side' | 'capabilities' | 'onCreate' | 'onUpdate' | 'onDelete' | 'onEdit' | 'onNew'> {
  selection: ComposerProfileSelection
  /** @deprecated All selection controls belong inside the composer. */
  placement?: 'composer' | 'menu-row' | 'mode-strip'
  className?: string
}


/** @deprecated Use AgentSessionControls.agents. Remove in 5.0.0. */
export function ComposerProfilePill({ selection, placement, className, ...props }: ComposerProfilePillProps) {
  if (props.onEdit || props.onNew || props.onCreate || props.onUpdate || props.onDelete) {
    return <AgentProfilePicker {...selection} {...props} className={className} />
  }
  return <div className={className}><AgentProfileChoices {...selection} {...props} /></div>
}
