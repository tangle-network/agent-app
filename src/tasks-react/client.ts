import type { TaskInbox, TaskPageData, TaskRole } from '../tasks/routes'
import type { TaskSummary } from '../tasks/summary'

export type TaskAction =
  | { action: 'approve'; runId: string; payloadHash: string }
  | { action: 'revise'; runId: string; payload: unknown; payloadHash: string }
  | { action: 'reject'; runId: string; note?: string }
  | { action: 'resolve'; runId: string; attemptId: string; happened: boolean; note?: string }
  | { action: 'sign_off'; accept: boolean; verdictAt: number; note?: string }
  | { action: 'resume'; note?: string }
  | { action: 'cancel'; note: string }
  | { action: 'steer'; note: string }
  | { action: 'change'; input: Record<string, unknown> }

export type TaskListData = TaskInbox & { role: TaskRole }

/** A refusal in the server's own words. `status` 0 means no answer came, so it may still have happened. */
export class TaskRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code = '') {
    super(message)
    this.name = 'TaskRequestError'
  }
}

export interface TaskClient {
  list(options?: { all?: boolean; signal?: AbortSignal }): Promise<TaskListData>
  read(taskId: string, options?: { signal?: AbortSignal }): Promise<TaskPageData>
  /** Keep the same `requestId` when a press is repeated, and one task starts. */
  start(kind: string, input: Record<string, unknown>, requestId: string): Promise<TaskSummary>
  act(taskId: string, action: TaskAction): Promise<TaskPageData>
}

/** Talk to `createTaskRoutes` mounted at `base`, such as `/api/companies/<id>/tasks`. */
export function createTaskClient(base: string, request: typeof fetch = (...args) => fetch(...args)): TaskClient {
  async function call<T>(path: string, init: RequestInit, lost: string): Promise<T> {
    const response = await request(base + path, { credentials: 'same-origin', ...init }).catch((cause: unknown) => {
      if (init.signal?.aborted) throw cause
      throw new TaskRequestError(lost, 0, 'network')
    })
    const value = await response.json().catch(() => null) as { error?: unknown; code?: unknown } | null
    if (response.ok && value) return value as T
    throw new TaskRequestError(typeof value?.error === 'string' ? value.error : 'This could not be loaded.', response.status,
      typeof value?.code === 'string' ? value.code : '')
  }
  const get = <T>(path: string, signal?: AbortSignal) => call<T>(path, { ...(signal ? { signal } : {}) }, 'The connection dropped.')
  const post = <T>(path: string, body: unknown) => call<T>(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    // The request may have arrived. Never claim that nothing happened.
  }, 'The connection dropped, so this may have gone through. Check before you try again.')
  const one = (taskId: string) => `/${encodeURIComponent(taskId)}`
  return {
    list: (options = {}) => get<TaskListData>(options.all ? '?all=1' : '', options.signal),
    read: (taskId, options = {}) => get<TaskPageData>(one(taskId), options.signal),
    start: async (kind, input, requestId) => (await post<{ task: TaskSummary }>('', { kind, input, requestId })).task,
    act: (taskId, action) => post<TaskPageData>(one(taskId), action),
  }
}
