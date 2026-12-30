/** The task contract: what an app declares, what is stored and what callers get back. */

/** How a task can end. A `succeeded` state is only entered through verification. */
export type TaskTerminal = 'succeeded' | 'failed' | 'cancelled'

/**
 * A time trigger, counted from entering the state. With `action`, it runs every
 * `ms` up to `max` times (default 1); one more `ms` later it moves to `goto`.
 * With only `goto`, it moves once `ms` has passed. Late ticks never fire a
 * backlog: the next one is due `ms` after the last one actually fired.
 */
export interface TaskTimer {
  ms: number
  action?: string
  goto?: string
  max?: number
}

export interface TaskStateSpec {
  /** What a person reads. */
  label: string
  /** Set when only a person here can move the task on: what they must do, in words they read. */
  needsPerson?: string
  terminal?: TaskTerminal
  /**
   * Event name to next state. Besides the app's own events the engine raises
   * `<action>:done`, `<action>:failed` and `<action>:rejected`. A failure no
   * state handles stops the task for a person.
   */
  on?: Readonly<Record<string, string>>
  /** Actions queued each time the state is entered. */
  enter?: readonly string[]
  after?: readonly TaskTimer[]
}

export interface TaskActionSpec {
  /** What the action does, for people and for {@link taskBrief}. */
  label: string
  /** Reaches someone or something outside the app. Runs only after a person approves the exact payload. */
  external?: boolean
  /** Attempts before the action counts as failed. Default 3. */
  maxAttempts?: number
  /** How long one attempt may hold the task before another tick may take over. Default 10 minutes. */
  leaseMs?: number
  /**
   * What to do when an attempt ended without a recorded result. `retry` runs it
   * again with the same `runId`. `ask` stops for a person, because the effect may
   * already have happened. Default: `ask` for external actions, else `retry`.
   * Choose `retry` for an external action only if its provider drops a repeated `runId`.
   */
  onUnknown?: 'retry' | 'ask'
}

export interface TaskVerifySpec {
  /** The declared action that checks the outcome. Its result must carry a `verdict`. */
  action: string
  /** Where the task goes with its gaps when the outcome is not met. */
  unmet: string
  /** Also require a person to accept the verified outcome. */
  signoff?: boolean
  /** Failed checks before the task stops for a person, or moves to `exhausted`. Default 5. */
  max?: number
  exhausted?: string
}

export interface TaskKindInput {
  kind: string
  /** What the task stands for, in the app's words. */
  label?: string
  initial: string
  states: Readonly<Record<string, TaskStateSpec>>
  actions: Readonly<Record<string, TaskActionSpec>>
  /** Required when any state is `terminal: 'succeeded'`. */
  verify?: TaskVerifySpec
}

/** A checked definition from {@link defineTaskKind}. */
export interface TaskKind extends TaskKindInput {
  /** The state `cancel` moves to. Added as `cancelled` when the app declares none. */
  readonly cancelledState: string
}

/** Who acted. Take it from the authenticated server context, never from a model's arguments. */
export interface TaskActor {
  type: 'person' | 'agent' | 'system'
  id: string
}

export interface TaskEvidence {
  /** Index into the task's `acceptance`. */
  criterion: number
  text: string
  /** Pointer to the source: a file id, a message id, a page. */
  ref?: string
}

/**
 * The result of checking an outcome. `met` holds only when there are no gaps and
 * every acceptance criterion has evidence; otherwise the engine treats it as unmet
 * and adds the uncovered criteria to the gaps.
 */
export interface TaskVerdict {
  met: boolean
  evidence: TaskEvidence[]
  gaps: string[]
}

export type TaskRunStatus =
  | 'queued'
  /** Holds an exact payload a person has not approved yet. */
  | 'awaiting_approval'
  | 'running'
  /** Ended without a recorded result; a person says whether it happened. */
  | 'uncertain'
  /** Out of attempts; waits for `resume`. */
  | 'failed'

/** One open action on a task. A settled run leaves the record and stays in the history. */
export interface TaskRun {
  /** Stable across attempts. Hand it to the provider as the idempotency key. */
  id: string
  action: string
  purpose: 'action' | 'verify'
  status: TaskRunStatus
  /** The visit to a state that queued this run. A result from an earlier visit never moves the task. */
  entry: number
  /** `undefined` until prepared. */
  payload?: unknown
  payloadHash?: string
  approval?: { payloadHash: string; by: TaskActor; at: number }
  /** What caused the run. */
  trigger?: { event: string; payload?: unknown; actor?: TaskActor }
  attempts: number
  notBefore: number
  leaseId?: string
  leaseUntil?: number
  /** Pointer to work still going on elsewhere, such as a sandbox session. */
  ref?: string
  error?: string
}

export interface TaskRecord {
  id: string
  workspaceId: string
  kind: string
  state: string
  title: string
  goal: string
  /** Checkable statements that together mean the outcome is reached. */
  acceptance: string[]
  ownerId: string | null
  data: Record<string, unknown>
  parentId: string | null
  /** Rises on every write; a write against an older revision is refused. */
  revision: number
  /** Epoch ms of the next thing a tick must do; null when only a person or an event can move it. */
  nextWakeAt: number | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
  /** Count of state entries, and when the current one began. */
  entry: number
  enteredAt: number
  /** One per `after` of the current state, in order. */
  timers: { fired: number; dueAt: number | null }[]
  runs: TaskRun[]
  /** Set while a `succeeded` state is being verified or signed off. */
  closing: { target: string; phase: 'verify' | 'signoff' } | null
  verdict: (TaskVerdict & { at: number }) | null
  /** Checks that came back unmet. */
  unmetCount: number
  /** Why the task stopped for a person, when it did. */
  attention: { reason: string; at: number } | null
}

export type TaskEventType =
  | 'task.created'
  | 'task.event'
  | 'task.state'
  | 'task.steered'
  | 'task.attention'
  | 'run.queued'
  | 'run.proposed'
  | 'run.approved'
  | 'run.revised'
  | 'run.rejected'
  | 'run.started'
  | 'run.waiting'
  | 'run.retry'
  | 'run.done'
  | 'run.failed'
  | 'run.uncertain'
  | 'run.resolved'
  | 'run.void'
  | 'verify.met'
  | 'verify.unmet'
  | 'signoff.accepted'
  | 'signoff.declined'
  | 'task.resumed'

/** One line of the append-only timeline, ordered by `revision` then `index`. */
export interface TaskEvent {
  taskId: string
  workspaceId: string
  revision: number
  index: number
  type: TaskEventType
  /** A plain sentence for the timeline. */
  message: string
  actor: TaskActor
  data: Record<string, unknown>
  idempotencyKey: string | null
  at: number
}

export interface TaskActionContext {
  task: TaskRecord
  kind: TaskKind
  history: TaskEvent[]
  /** The approved payload for an external action. */
  payload: unknown
  runId: string
  /** 1 on the first attempt. */
  attempt: number
  ref?: string
  trigger?: TaskRun['trigger']
  /** The prompt for an agent doing this step. */
  brief: string
}

export interface TaskActionDone {
  status?: 'done'
  /** One sentence for the timeline. */
  summary?: string
  /** Merged into `task.data` at the top level. */
  data?: Record<string, unknown>
  /** Raised on the task when it is still in the state that queued the run. Default `<action>:done`. */
  event?: string
  /** Further declared actions to run. An external one waits for approval with this exact payload. */
  propose?: { action: string; payload?: unknown }[]
  /** Required from the kind's verify action. */
  verdict?: TaskVerdict
}

/** The work continues elsewhere. The same run is called again with `ref` after `afterMs`. */
export interface TaskActionPending {
  status: 'pending'
  ref: string
  afterMs: number
  summary?: string
}

export type TaskActionResult = TaskActionDone | TaskActionPending

export interface TaskActionHandler {
  /**
   * Build the exact payload of an external action. Must not reach outside: it
   * runs before approval and may run again.
   */
  prepare?: (context: TaskActionContext) => Promise<unknown>
  run: (context: TaskActionContext) => Promise<TaskActionResult | void>
}

export type TaskActionHandlers = Readonly<Record<string, TaskActionHandler | TaskActionHandler['run']>>

/**
 * Throw from an external action when its effect certainly did not happen. It is tried again with the same approval,
 * unless `retry: false` says the approved content can no longer go. That approval is then over: the engine raises
 * `<action>:failed`, or stops for a person, whose `resume` enters the state again and so asks for a new approval.
 */
export class TaskActionNotStarted extends Error {
  readonly retry: boolean
  constructor(message: string, options: { retry?: boolean } = {}) {
    super(message)
    this.name = 'TaskActionNotStarted'
    this.retry = options.retry ?? true
  }
}

export type TaskRefusalCode =
  | 'not_found'
  | 'invalid'
  | 'terminal'
  | 'person_required'
  | 'stale_payload'
  | 'idempotency_conflict'
  | 'conflict'

/** Callers must check `succeeded`. `conflict: true` means the task changed under the call; read it again and retry. */
export type TaskCallResult<T> =
  | { succeeded: true; value: T }
  | { succeeded: false; code: TaskRefusalCode; error: string; conflict: boolean }

export interface CreateTaskInput {
  /** Pass an id derived from the originating turn or message when the call may repeat. */
  id?: string
  workspaceId: string
  kind: string
  title: string
  goal: string
  acceptance: string[]
  ownerId?: string | null
  data?: Record<string, unknown>
  parentId?: string | null
  actor: TaskActor
}

export interface DispatchTaskInput {
  /** A repeat with the same key and content changes nothing. */
  idempotencyKey: string
  payload?: unknown
  /** The task's new name, when the event changed what it is about. */
  title?: string
  actor: TaskActor
}

export interface TaskListFilter {
  workspaceId: string
  kind?: string
  state?: string
  ownerId?: string
  parentId?: string
  /** `true` for tasks still open, `false` for finished ones. */
  open?: boolean
  limit?: number
  /** The last task of the page before, to read the next one. A list runs from the task that moved last to the oldest. */
  before?: Pick<TaskRecord, 'updatedAt' | 'id'>
}

export interface TickInput {
  /** Epoch ms. Omit in production so long actions are timed by the real clock. */
  now?: number
  /** Most steps (action attempts, timer firings) this tick may take. Default 25. */
  limit?: number
  /** Only this task, for example right after dispatching an event to it. */
  taskId?: string
}

export interface TickReport {
  steps: { taskId: string; step: string }[]
  /** Faults of the store or the engine itself. A failing action is on its task's timeline instead. */
  errors: { taskId: string; error: string }[]
}

export interface TaskService {
  create(input: CreateTaskInput): Promise<TaskCallResult<{ task: TaskRecord; duplicate: boolean }>>
  /** An event the current state does not name is kept on the timeline with `moved: false`; nothing is dropped. */
  dispatch(taskId: string, event: string, input: DispatchTaskInput): Promise<TaskCallResult<{ task: TaskRecord; moved: boolean; duplicate: boolean }>>
  /** Add guidance for the next step without moving the task. */
  steer(taskId: string, note: string, options: { actor: TaskActor; idempotencyKey?: string }): Promise<TaskCallResult<TaskRecord>>
  /** Queue a declared action now. An external one waits for approval of `payload`. */
  propose(taskId: string, input: { action: string; payload?: unknown; actor: TaskActor; idempotencyKey?: string }): Promise<TaskCallResult<TaskRecord>>
  /** `payloadHash` is the one shown to the person; a payload changed since then is refused. */
  approve(taskId: string, runId: string, input: { payloadHash: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  /**
   * Replace a payload that has not run. Any approval of the old one is void. Pass the `payloadHash` the person
   * was editing, and a change someone else saved meanwhile is refused instead of overwritten.
   */
  revise(taskId: string, runId: string, input: { payload: unknown; payloadHash?: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  reject(taskId: string, runId: string, input: { note?: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  /** Say whether an `uncertain` run happened. Pass the `attemptId` shown, and an answer about an earlier attempt is refused. */
  resolve(taskId: string, runId: string, input: { happened: boolean; attemptId?: string; note?: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  /**
   * Accept or decline a verified outcome. A decline needs a note, which becomes the gap. Pass the `verdictAt` of the
   * result shown, and an answer about an earlier result is refused.
   */
  signOff(taskId: string, input: { accept: boolean; verdictAt?: number; note?: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  /** Clear `attention`: retry the failed actions, or enter the current state again when none failed. */
  resume(taskId: string, input: { note?: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  cancel(taskId: string, input: { reason: string; actor: TaskActor }): Promise<TaskCallResult<TaskRecord>>
  get(taskId: string): Promise<TaskRecord | null>
  list(filter: TaskListFilter): Promise<TaskRecord[]>
  history(taskId: string): Promise<TaskEvent[]>
  /** Run what is due. Call it from the app's scheduled handler; overlapping calls are safe. */
  tick(input?: TickInput): Promise<TickReport>
}

/**
 * Persistence. `commit` must apply the record and its events together, and only
 * while the stored revision still equals `expectedRevision`.
 */
export interface TaskStore {
  /** False when the id is taken. */
  insert(task: TaskRecord, events: TaskEvent[]): Promise<boolean>
  load(taskId: string): Promise<TaskRecord | null>
  commit(task: TaskRecord, expectedRevision: number, events: TaskEvent[]): Promise<boolean>
  eventByKey(taskId: string, idempotencyKey: string): Promise<TaskEvent | null>
  history(taskId: string): Promise<TaskEvent[]>
  list(filter: TaskListFilter): Promise<TaskRecord[]>
  /** Tasks of these kinds with `nextWakeAt <= now`, earliest first, within one workspace when given. */
  due(query: { now: number; limit: number; kinds: string[]; workspaceId?: string; taskId?: string }): Promise<TaskRecord[]>
}

export interface TaskServiceOptions {
  store: TaskStore
  kinds: readonly TaskKind[]
  actions: TaskActionHandlers
  /** Epoch ms. Default `Date.now`. */
  now?: () => number
  /** Confine every call to one tenant. Set it in request handlers; leave it out only for the scheduled tick. */
  workspaceId?: string
}
