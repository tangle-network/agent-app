/**
 * Companies, who is in them and what each person may do. The rules are the
 * shared team parts; this file names this app's tables and the three routes.
 */

import { createTeamTables, createWorkspaceAccess } from '@tangle-network/agent-app/teams/drizzle'
import { createMembersApi } from '@tangle-network/agent-app/teams/members-api'
import type { WorkspaceRole } from '@tangle-network/agent-app/teams'
import type { TaskMember, TaskRole } from '@tangle-network/agent-app/tasks'
import { drizzle } from 'drizzle-orm/d1'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { users } from '../db/schema'

const companies = sqliteTable('company', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull(),
  name: text('name').notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
})
const tables = createTeamTables({ userTable: users, workspaceTable: companies })

export interface User { id: string; email: string }
export interface Company { id: string; name: string; role: WorkspaceRole }
export type Member = TaskMember & { user: User; companyName: string }

/** What each role may do with the work. Owners and admins approve; editors prepare; viewers read. */
const TASK_ROLE: Record<WorkspaceRole, TaskRole> = { owner: 'decide', admin: 'decide', editor: 'work', viewer: 'view' }

export function companyAccess(DB: D1Database) {
  const db = drizzle(DB)
  const access = createWorkspaceAccess({ db, tables, workspaceTable: companies })
  const members = createMembersApi({ db, tables, access, userTable: users, workspaceTable: companies })

  /** The person as a member of this company, or null. Every read and write starts here. */
  async function member(companyId: string, user: User): Promise<Member | null> {
    const found = await access.getWorkspaceAccess(companyId, user.id)
    return found && {
      workspaceId: companyId, companyName: String(found.workspace.name), role: TASK_ROLE[found.role], user,
      actor: { type: 'person', id: user.id },
    }
  }

  async function list(userId: string): Promise<Company[]> {
    return (await access.listUserWorkspaces(userId)).map((row) => ({ id: String(row.id), name: String(row.name), role: row.role }))
  }

  /** One company, owned by the person who made it. All of it is written, or none. */
  async function create(name: string, user: User): Promise<Company> {
    const id = crypto.randomUUID()
    const organizationId = crypto.randomUUID()
    await DB.batch([
      DB.prepare("INSERT INTO organization (id, name, slug, kind, created_by) VALUES (?, ?, ?, 'team', ?)").bind(organizationId, name, organizationId, user.id),
      DB.prepare("INSERT INTO organization_member (organization_id, user_id, role) VALUES (?, ?, 'owner')").bind(organizationId, user.id),
      DB.prepare('INSERT INTO company (id, organization_id, name) VALUES (?, ?, ?)').bind(id, organizationId, name),
    ])
    return { id, name, role: 'owner' }
  }

  return { member, list, create, members }
}
