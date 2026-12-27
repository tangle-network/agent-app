/** The task service and its routes for this app's work. Add a second kind of work beside `billKind`. */

import { createD1TaskStore, createTaskRoutes, createTaskService } from '@tangle-network/agent-app/tasks'
import { billKind, billWork } from './bill'
import type { Member } from './companies'

export function work(DB: D1Database) {
  const bill = billWork(DB)
  const kinds = [billKind]
  const service = (workspaceId?: string) =>
    createTaskService({ store: createD1TaskStore(DB), kinds, actions: bill.actions, ...(workspaceId ? { workspaceId } : {}) })
  const routes = createTaskRoutes<Member>({
    kinds, service, start: { bill: bill.start }, change: bill.change, blocked: bill.blocked, details: bill.details,
  })
  return { service, routes }
}
