/**
 * The role picker both team panels and the settings sections share: the ui
 * `Select`, with each role named by what it lets a person do and, in the open
 * list, one line on what it adds, so choosing one never needs a help page.
 * The trigger shows the name alone and fills its container; give the
 * container the width.
 */

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@tangle-network/ui/primitives'
import { ASSIGNABLE_WORKSPACE_ROLES, type AssignableWorkspaceRole, type WorkspaceRole } from '../../teams/roles'

/** Each workspace role in the words a person decides by. */
export const ROLE_CAPABILITY: Record<WorkspaceRole, string> = {
  viewer: 'Can view',
  editor: 'Can edit',
  admin: 'Can manage settings and people',
  owner: 'Owner',
}

// What each assignable role adds, under its name in the open list; chatting
// with the agent is what a viewer cannot do. Each line fits a phone-width
// trigger, so the open list is never wider than the screen.
const ROLE_DESCRIPTION: Record<AssignableWorkspaceRole, string> = {
  viewer: 'Reads everything; can’t chat or edit',
  editor: 'Also chats with the agent and edits',
  admin: 'Also invites people and sets roles',
}

/** A product's own role, such as a connected agent's access: its label and the line under it in the open list. */
export interface RoleSelectOption {
  id: string
  label: string
  line: string
}

interface RoleSelectCommon {
  /** Shown when `value` matches no offered role (default "Custom access"). */
  customLabel?: string
  /** Accessible name (no visible label — the panels label the row). */
  ariaLabel: string
  id?: string
  disabled?: boolean
}

/** The workspace roles, or with `roles` a product's own; a value none of them has shows `customLabel`. */
export type RoleSelectProps = RoleSelectCommon & (
  | { roles?: undefined; value: WorkspaceRole; onChange(role: WorkspaceRole): void }
  | { roles: readonly RoleSelectOption[]; value: string; onChange(role: string): void }
)

const WORKSPACE_OPTIONS: readonly RoleSelectOption[] = ASSIGNABLE_WORKSPACE_ROLES.map((role) => ({
  id: role, label: ROLE_CAPABILITY[role], line: ROLE_DESCRIPTION[role],
}))

export function RoleSelect(props: RoleSelectProps) {
  const { value, roles, customLabel = 'Custom access', ariaLabel, id, disabled } = props
  const options = roles ?? WORKSPACE_OPTIONS
  const shown = options.find((role) => role.id === value)?.label
    ?? (roles ? customLabel : ROLE_CAPABILITY[value as WorkspaceRole] ?? customLabel)
  // Radix offers only the listed ids, so the chosen one is always of the caller's kind.
  const choose = props.onChange as (role: string) => void
  return (
    <Select value={value} onValueChange={choose} disabled={disabled}>
      <SelectTrigger id={id} aria-label={ariaLabel}>
        <SelectValue>{shown}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((role) => (
          <SelectItem key={role.id} value={role.id} textValue={role.label}>
            <span className="block">{role.label}</span>
            <span className="block font-normal text-muted-foreground" data-role-description>{role.line}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
