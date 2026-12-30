import { taskSummary, type TaskSummary } from './summary'
import type { TaskActor, TaskCallResult, TaskEvent, TaskKind, TaskRecord, TaskRefusalCode, TaskService } from './types'

/** `view` reads. `work` also starts tasks and adds guidance. `decide` also approves, signs off, resolves, resumes and cancels. */
export type TaskRole = 'view' | 'work' | 'decide'

/** The signed-in person, resolved by the app from its session. Never take any of it from the request body. */
export interface TaskMember {
  workspaceId: string
  actor: TaskActor & { type: 'person' }
  role: TaskRole
}

/** What an app returns to start a task from a person's input. */
export interface StartTask {
  title: string
  goal: string
  /** Checkable statements. The kind's verify action answers each one with evidence. */
  acceptance: string[]
  data?: Record<string, unknown>
  parentId?: string
}

/** Throw it from `start` or `change` with a sentence the person can act on. */
export class TaskInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskInputError'
  }
}

export interface TaskRoutesOptions<Member extends TaskMember = TaskMember> {
  kinds: readonly TaskKind[]
  /** The service confined to one workspace: `createTaskService({ ..., workspaceId })`. */
  service(workspaceId: string): TaskService
  /**
   * Narrower than the workspace, such as the jobs this person is on. Default: every task in it. One list asks it for up
   * to 2,000 tasks, so answer from what `member` already carries and not with a query for each.
   */
  sees?(task: TaskRecord, member: Member): boolean | Promise<boolean>
  /**
   * Turns a person's input into a task, by kind. A kind without one cannot be started from outside the app's code.
   * A repeated request asks again with the same `taskId`, so key the app's own row by it.
   */
  start?: Readonly<Record<string, (input: Record<string, unknown>, member: Member, taskId: string) => StartTask | Promise<StartTask>>>
  /**
   * Why this content cannot go now, or why the result cannot be accepted yet (`payload` is null). Asked when it is
   * shown and again when it is pressed, so nobody approves a message to a closed channel. It is a check, not a lock:
   * what must still hold when the action runs belongs in the condition of the action's own write.
   */
  blocked?(task: TaskRecord, payload: unknown, member: Member): string | null | undefined | Promise<string | null | undefined>
  /** The app's own rows for the task's page. */
  details?(task: TaskRecord, member: Member): unknown
  /** The app's own change to a task, such as a corrected figure. Refuse with {@link TaskInputError}. */
  change?(task: TaskRecord, input: Record<string, unknown>, member: Member, service: TaskService): Promise<void>
}

export interface TaskInbox {
  /** What needs a person first, then what moved last. At most 200. */
  tasks: TaskSummary[]
  /** Open tasks that need a person, also those `tasks` has no room for. Use it for the badge, the email and the chat answer. */
  needsYou: number
  /** There is more than `tasks` shows. Past 2,000 tasks not all are read, and `needsYou` is "at least". */
  more: boolean
}

export interface TaskPageData {
  task: TaskSummary
  history: Pick<TaskEvent, 'revision' | 'index' | 'type' | 'message' | 'actor' | 'at'>[]
  details: unknown
  role: TaskRole
}

export interface TaskRequestContext {
  /** What follows the mount point: `''` for the list, `'/<task id>'` for one task. */
  path: string
  /** The Worker's `ctx.waitUntil`. Without it the next step runs before the answer. */
  waitUntil?(work: Promise<unknown>): void
}

const STATUS: Record<TaskRefusalCode, number> = {
  not_found: 404, invalid: 422, terminal: 409, person_required: 403, stale_payload: 409, idempotency_conflict: 409, conflict: 409,
}
const MAX_BODY = 200_000
const LIST_LIMIT = 200
/** Pages one list reads at most. */
const LIST_PAGES = 10

const answer = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
const refuse = (error: string, status: number, code?: string) => answer({ error, ...(code ? { code } : {}) }, status)
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A same-origin JSON body, or the refusal. The content type keeps another site's form from posting with the person's cookie. */
async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return refuse('Send JSON.', 415)
  const text = await request.text()
  if (text.length > MAX_BODY) return refuse('This is too large. Attach it as a file.', 413)
  try {
    const value: unknown = JSON.parse(text)
    if (isObject(value)) return value
  } catch { /* Refused below. */ }
  return refuse('Check the request.', 400)
}

/**
 * The HTTP side of `/tasks`: list, start, read and decide, for the app to mount
 * once. The app resolves who is asking; this decides what they may do, keeps a
 * second workspace out and starts the next step without waiting for the schedule.
 *
 * `POST ''` starts `{ kind, requestId, input }`. `POST '/<id>'` takes `action`:
 * `approve`, `revise`, `reject`, `resolve`, `sign_off`, `resume`, `cancel`,
 * `steer` or `change`. `/tasks-react` has the screens for it.
 */
export function createTaskRoutes<Member extends TaskMember = TaskMember>(options: TaskRoutesOptions<Member>) {
  const kinds = new Map(options.kinds.map((kind) => [kind.kind, kind]))
  const sees = async (task: TaskRecord, member: Member) =>
    task.workspaceId === member.workspaceId && kinds.has(task.kind) && (await options.sees?.(task, member)) !== false
  const summary = (task: TaskRecord) => taskSummary(task, kinds.get(task.kind)!)

  /** What this person sees and what needs them. Chat tools, emails and the list all call this. */
  async function inbox(member: Member, filter: { open?: boolean } = { open: true }): Promise<TaskInbox> {
    const service = options.service(member.workspaceId)
    const found = new Map<string, TaskSummary>()
    let pages = 0
    let more = false
    // Only open work can need a person. All of it is read first, so older work that needs someone is never left out for
    // newer work that does not. Of finished work, one list's worth is enough.
    for (const open of filter.open === undefined ? [true, false] : [filter.open]) {
      let before: TaskRecord | undefined
      let unread = true
      let kept = 0
      while (unread && pages < LIST_PAGES && (open || kept < LIST_LIMIT)) {
        pages += 1
        const rows = await service.list({ workspaceId: member.workspaceId, open, limit: LIST_LIMIT + 1, ...(before ? { before } : {}) })
        unread = rows.length > LIST_LIMIT
        const page = rows.slice(0, LIST_LIMIT)
        before = page.at(-1)
        const seen = await Promise.all(page.map((task) => sees(task, member)))
        page.forEach((task, index) => {
          if (!seen[index]) return
          found.set(task.id, summary(task))
          kept += 1
        })
      }
      more ||= unread
    }
    const tasks = [...found.values()].sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.updatedAt - a.updatedAt)
    return { tasks: tasks.slice(0, LIST_LIMIT), needsYou: tasks.filter((task) => task.needsYou).length, more: more || tasks.length > LIST_LIMIT }
  }

  /** One task, or null when it is not theirs. */
  async function read(taskId: string, member: Member): Promise<TaskPageData | null> {
    const service = options.service(member.workspaceId)
    const task = await service.get(taskId)
    if (!task || !await sees(task, member)) return null
    const [history, details] = await Promise.all([service.history(taskId), options.details?.(task, member)])
    return {
      task: await standing(task, member), role: member.role, details: details ?? null,
      history: history.map(({ revision, index, type, message, actor, at }) => ({ revision, index, type, message, actor, at })),
    }
  }

  async function standing(task: TaskRecord, member: Member): Promise<TaskSummary> {
    const now = summary(task)
    if (!options.blocked) return now
    const waiting = await Promise.all(now.waiting.map(async (run) => {
      const blocked = await options.blocked!(task, run.payload, member)
      return blocked ? { ...run, blocked } : run
    }))
    const signOffBlocked = now.signOff ? await options.blocked(task, null, member) : null
    return { ...now, waiting, ...(signOffBlocked ? { signOffBlocked } : {}) }
  }

  /** Start a task for a person or for the agent acting on their message. The same `requestId` never starts two. */
  async function start(kind: string, input: Record<string, unknown>, requestId: string, member: Member): Promise<TaskCallResult<TaskSummary>> {
    const build = Object.hasOwn(options.start ?? {}, kind) ? options.start![kind] : undefined
    if (!build || !kinds.has(kind)) return { succeeded: false, code: 'invalid', error: 'Choose something this app does.', conflict: false }
    if (member.role === 'view') return { succeeded: false, code: 'person_required', error: 'Your access is read-only.', conflict: false }
    const id = `${member.workspaceId}.${requestId}`
    const service = options.service(member.workspaceId)
    // A repeated request id finds the task it started, which may be one this person does not see. Asked before the
    // app's own code writes to its row, and again for a task that was started in between.
    const hidden = async (task: TaskRecord | null) => task !== null && !await sees(task, member)
    const taken = { succeeded: false as const, code: 'invalid' as const, error: 'That task id is taken.', conflict: false }
    if (await hidden(await service.get(id))) return taken
    const created = await service.create({
      ...await build(input, member, id), id, workspaceId: member.workspaceId, kind,
      ownerId: member.actor.id, actor: member.actor,
    })
    if (!created.succeeded) return created
    if (created.value.duplicate && await hidden(created.value.task)) return taken
    return { succeeded: true, value: summary(created.value.task) }
  }

  async function act(task: TaskRecord, body: Record<string, unknown>, member: Member): Promise<Response | TaskCallResult<unknown>> {
    const service = options.service(member.workspaceId)
    const { actor } = member
    const text = (key: string) => typeof body[key] === 'string' && body[key].trim() ? body[key].trim() : undefined
    const note = text('note')
    const runId = text('runId') ?? ''
    const blocked = async (payload: unknown) => {
      const why = await options.blocked?.(task, payload, member)
      return why ? refuse(why, 422, 'cannot_go') : null
    }
    switch (body.action) {
      case 'approve': {
        const run = task.runs.find((item) => item.id === runId && item.payloadHash === body.payloadHash)
        return (run && await blocked(run.payload)) ?? service.approve(task.id, runId, { payloadHash: text('payloadHash') ?? '', actor })
      }
      case 'revise': {
        const payloadHash = text('payloadHash')
        if (!payloadHash || !('payload' in body)) return refuse('Send the content and the version you changed.', 400)
        return service.revise(task.id, runId, { payload: body.payload, payloadHash, actor })
      }
      case 'reject': return service.reject(task.id, runId, { ...(note ? { note } : {}), actor })
      case 'resolve':
        if (typeof body.happened !== 'boolean' || typeof body.attemptId !== 'string') return refuse('Say whether it happened, and which attempt you saw.', 400)
        return service.resolve(task.id, runId, { happened: body.happened, attemptId: body.attemptId, ...(note ? { note } : {}), actor })
      case 'sign_off':
        if (typeof body.accept !== 'boolean' || typeof body.verdictAt !== 'number') return refuse('Accept it or say what is wrong, and which result you saw.', 400)
        return (body.accept && await blocked(null)) || service.signOff(task.id, { accept: body.accept, verdictAt: body.verdictAt, ...(note ? { note } : {}), actor })
      case 'resume': return service.resume(task.id, { ...(note ? { note } : {}), actor })
      case 'cancel': return note ? service.cancel(task.id, { reason: note, actor }) : refuse('Say why it stops.', 400)
      case 'steer': return note ? service.steer(task.id, note, { actor }) : refuse('Write the guidance first.', 400)
      case 'change':
        if (!options.change || !isObject(body.input)) return refuse('This task has nothing to change.', 422)
        await options.change(task, body.input, member, service)
        return { succeeded: true, value: null }
      default: return refuse('Choose an action.', 400)
    }
  }

  async function handle(request: Request, member: Member, context: TaskRequestContext): Promise<Response> {
    const advance = async (taskId: string) => {
      const work = options.service(member.workspaceId).tick({ taskId, limit: 5 })
      if (context.waitUntil) context.waitUntil(work)
      else await work
    }
    const taskId = decodeSegment(context.path)
    if (taskId === null) return refuse('Not found', 404)
    try {
      if (request.method === 'GET') {
        if (taskId) {
          const page = await read(taskId, member)
          return page ? answer(page) : refuse('This is not available.', 404)
        }
        const all = new URL(request.url).searchParams.get('all') === '1'
        return answer({ ...await inbox(member, all ? {} : { open: true }), role: member.role })
      }
      if (request.method !== 'POST') return refuse('Method not allowed', 405)
      if (member.role === 'view') return refuse('Your access is read-only.', 403)
      const body = await readBody(request)
      if (body instanceof Response) return body
      if (!taskId) {
        const { kind, requestId, input } = body
        if (typeof kind !== 'string' || typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId)) return refuse('Send a kind and a request id.', 400)
        const started = await start(kind, isObject(input) ? input : {}, requestId, member)
        if (!started.succeeded) return refuse(started.error, STATUS[started.code], started.code)
        await advance(started.value.id)
        return answer({ task: (await read(started.value.id, member))?.task ?? started.value }, 201)
      }
      const task = await options.service(member.workspaceId).get(taskId)
      if (!task || !await sees(task, member)) return refuse('This is not available.', 404)
      if (member.role !== 'decide' && body.action !== 'steer' && body.action !== 'change') return refuse('Someone who can approve decides this.', 403)
      const result = await act(task, body, member)
      if (result instanceof Response) return result
      if (!result.succeeded) return refuse(result.error, STATUS[result.code], result.code)
      await advance(taskId)
      return answer(await read(taskId, member))
    } catch (error) {
      if (error instanceof Error && error.name === 'TaskInputError') return refuse(error.message, 422)
      throw error
    }
  }

  return { handle, inbox, read, start }
}

/** `''` for the list, the id for `/<id>`, null for anything deeper or malformed. */
function decodeSegment(path: string): string | null {
  const rest = path.replace(/^\/|\/$/g, '')
  if (rest.includes('/')) return null
  try { return decodeURIComponent(rest) } catch { return null }
}
