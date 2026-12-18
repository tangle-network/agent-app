/**
 * What a connected agent may do. Roles are cumulative scope sets and are not
 * stored: a key holds scopes, and `roleOf` names the role whose set equals
 * them, so no key is ever shown with more access than it has. A key that
 * matches none is Custom.
 */
export interface AgentAccessRole {
  /** Stable id an agent asks for, e.g. `reader`. */
  id: string
  /** The words a person decides by, e.g. "Can read". */
  label: string
  /** One line under the label in the open role list. */
  line: string
  /** What the approval sheet says this role will do. */
  card: string
  scopes: readonly string[]
}

export function roleOf<R extends AgentAccessRole>(roles: readonly R[], scopes: readonly string[]): R | null {
  const held = new Set(scopes)
  return roles.find(role => role.scopes.length === held.size && role.scopes.every(scope => held.has(scope))) ?? null
}

/** The position of a role in its cumulative list; -1 for Custom. */
export function roleRank(roles: readonly AgentAccessRole[], id: string | null | undefined): number {
  return id ? roles.findIndex(role => role.id === id) : -1
}
