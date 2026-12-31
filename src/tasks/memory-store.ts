import { isOpenTask } from './needs'
import type { TaskEvent, TaskListFilter, TaskRecord, TaskStore } from './types'

/** {@link TaskStore} for tests and evaluation shells. Copies on every read and write, as a database would. */
export function createInMemoryTaskStore(): TaskStore {
  const tasks = new Map<string, TaskRecord>()
  const events = new Map<string, TaskEvent[]>()
  const append = (id: string, added: TaskEvent[]) => events.set(id, [...(events.get(id) ?? []), ...structuredClone(added)])
  const matches = (task: TaskRecord, filter: TaskListFilter) =>
    task.workspaceId === filter.workspaceId &&
    (filter.kind === undefined || task.kind === filter.kind) &&
    (filter.state === undefined || task.state === filter.state) &&
    (filter.ownerId === undefined || task.ownerId === filter.ownerId) &&
    (filter.parentId === undefined || task.parentId === filter.parentId) &&
    (filter.open === undefined || isOpenTask(task) === filter.open)
  return {
    async insert(task, added) {
      if (tasks.has(task.id)) return false
      tasks.set(task.id, structuredClone(task))
      append(task.id, added)
      return true
    },
    async load(id) {
      const task = tasks.get(id)
      return task ? structuredClone(task) : null
    },
    async commit(task, expectedRevision, added) {
      if (tasks.get(task.id)?.revision !== expectedRevision) return false
      tasks.set(task.id, structuredClone(task))
      append(task.id, added)
      return true
    },
    async eventByKey(id, key) {
      const found = events.get(id)?.find((event) => event.idempotencyKey === key)
      return found ? structuredClone(found) : null
    },
    async history(id) {
      return structuredClone(events.get(id) ?? [])
    },
    async list({ before, ...filter }) {
      const order = (a: Pick<TaskRecord, 'updatedAt' | 'id'>, b: Pick<TaskRecord, 'updatedAt' | 'id'>) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)
      return structuredClone([...tasks.values()].filter((task) => matches(task, filter) && (!before || order(before, task) < 0))
        .sort(order).slice(0, filter.limit ?? 100))
    },
    async due({ now, limit, kinds, workspaceId, taskId }) {
      return structuredClone([...tasks.values()]
        .filter((task) => task.nextWakeAt !== null && task.nextWakeAt <= now && kinds.includes(task.kind)
          && (workspaceId === undefined || task.workspaceId === workspaceId) && (taskId === undefined || task.id === taskId))
        .sort((a, b) => a.nextWakeAt! - b.nextWakeAt!).slice(0, limit))
    },
  }
}
