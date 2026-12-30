import { sha256Hex } from '../crypto/digest'
import { canonicalRecordJson } from '../record/model'
import { taskBrief } from './brief'
import { DEFAULT_LEASE_MS, DEFAULT_MAX_ATTEMPTS, DEFAULT_MAX_UNMET } from './define'
import { isOpenTask } from './needs'
import { TaskActionNotStarted } from './types'
import type {
  TaskActionContext, TaskActionDone, TaskActionHandler, TaskActionResult, TaskActor, TaskCallResult, TaskEvent,
  TaskEventType, TaskKind, TaskRecord, TaskRefusalCode, TaskRun, TaskService, TaskServiceOptions, TaskVerdict,
} from './types'

const SYSTEM: TaskActor = { type: 'system', id: 'tasks' }
/** Below D1's 2 MB row limit with room for the indexed columns. */
const MAX_RECORD_CHARS = 900_000
const WRITE_ATTEMPTS = 6
const LEFT_OPEN = new Set<TaskRun['status']>(['queued', 'awaiting_approval', 'failed'])

class Refusal {
  constructor(readonly code: TaskRefusalCode, readonly error: string) {}
}

type Trigger = NonNullable<TaskRun['trigger']>
type Prepared = { payload: unknown; payloadHash: string }

/** One pending write: the changed record and the timeline lines that explain it. */
class Draft {
  readonly events: Omit<TaskEvent, 'revision' | 'index'>[] = []
  changed = true
  private queued = 0

  constructor(readonly task: TaskRecord, readonly kind: TaskKind, readonly now: number) {}

  log(type: TaskEventType, message: string, actor: TaskActor, data: Record<string, unknown> = {}, idempotencyKey: string | null = null) {
    this.events.push({ taskId: this.task.id, workspaceId: this.task.workspaceId, type, message, actor, data, idempotencyKey, at: this.now })
  }

  label(action: string): string {
    return this.kind.actions[action]?.label ?? action
  }

  queue(action: string, purpose: TaskRun['purpose'], actor: TaskActor, trigger?: Trigger, prepared?: Prepared) {
    const external = this.kind.actions[action]?.external === true
    const run: TaskRun = {
      id: `${this.task.id}:${this.task.revision + 1}:${this.queued++}`,
      action, purpose, status: external && prepared ? 'awaiting_approval' : 'queued',
      entry: this.task.entry, attempts: 0, notBefore: this.now, ...(trigger ? { trigger } : {}), ...prepared,
    }
    this.task.runs.push(run)
    this.log(run.status === 'queued' ? 'run.queued' : 'run.proposed', this.label(action), actor,
      { runId: run.id, action, ...(run.status === 'queued' ? {} : prepared) })
  }

  /** Drop work the task no longer needs. Work that may already have reached outside stays until its result is known. */
  private leave() {
    this.task.runs = this.task.runs.filter((run) => {
      const inFlight = run.ref !== undefined && this.kind.actions[run.action]?.external
      if (!LEFT_OPEN.has(run.status) || inFlight) return true
      this.log('run.void', `No longer needed: ${this.label(run.action)}`, SYSTEM, { runId: run.id, action: run.action })
      return false
    })
    this.task.attention = null
    this.task.closing = null
  }

  /** Go to a state; a `succeeded` one is held until its outcome is verified. */
  move(target: string, actor: TaskActor, reason: string, trigger?: Trigger) {
    if (this.kind.states[target]!.terminal !== 'succeeded') return this.enter(target, actor, reason, trigger)
    this.leave()
    this.task.closing = { target, phase: 'verify' }
    this.queue(this.kind.verify!.action, 'verify', actor, trigger)
  }

  enter(target: string, actor: TaskActor, reason: string, trigger?: Trigger, hold = false) {
    this.leave()
    const { task, now } = this
    const from = task.state
    const state = this.kind.states[target]!
    task.state = target
    task.entry++
    task.enteredAt = now
    task.timers = (state.after ?? []).map((timer) => ({ fired: 0, dueAt: now + timer.ms }))
    this.log('task.state', state.label, actor, { from, to: target, reason })
    if (state.terminal) task.completedAt = now
    else if (!hold) for (const action of state.enter ?? []) this.queue(action, 'action', actor, trigger)
  }

  /** Apply an event to the current state. False when the state does not name it. */
  raise(event: string, actor: TaskActor, payload?: unknown): boolean {
    const next = this.kind.states[this.task.state]?.on
    if (!isOpenTask(this.task) || !next || !Object.hasOwn(next, event)) return false
    this.move(next[event]!, actor, event, { event, payload, actor })
    return true
  }

  stop(reason: string) {
    if (!isOpenTask(this.task)) return
    this.task.attention = { reason, at: this.now }
    this.log('task.attention', reason, SYSTEM)
  }

  drop(run: TaskRun) {
    this.task.runs = this.task.runs.filter((item) => item.id !== run.id)
  }

  /** True while the run belongs to the visit the task is still in. */
  current(run: TaskRun): boolean {
    return isOpenTask(this.task) && run.entry === this.task.entry
  }

  /** `over`: this approval can never run, so it goes, and resuming enters the state again to prepare another. */
  fail(run: TaskRun, error: string, over = false) {
    this.log('run.failed', `${this.label(run.action)} failed: ${error}`, SYSTEM, { runId: run.id, action: run.action, error })
    if (!this.current(run)) return this.drop(run)
    const event = `${run.action}:failed`
    if (run.purpose === 'action' && Object.hasOwn(this.kind.states[this.task.state]?.on ?? {}, event)) {
      this.drop(run)
      this.raise(event, SYSTEM, { error })
      return
    }
    if (over) this.drop(run)
    else {
      run.status = 'failed'
      run.error = error
      delete run.leaseId
      delete run.leaseUntil
    }
    this.stop(`${this.label(run.action)} failed: ${error}`)
  }

  retryOrFail(run: TaskRun, error: string) {
    if (run.attempts >= (this.kind.actions[run.action]?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)) return this.fail(run, error)
    run.status = 'queued'
    run.error = error
    run.notBefore = this.now + Math.min(30_000 * 4 ** (run.attempts - 1), 60 * 60_000)
    delete run.leaseId
    delete run.leaseUntil
    this.log('run.retry', `${this.label(run.action)} will be tried again: ${error}`, SYSTEM, { runId: run.id, action: run.action, error })
  }

  unknown(run: TaskRun, error: string) {
    run.status = 'uncertain'
    run.error = error
    delete run.leaseUntil
    this.log('run.uncertain', `It is not known whether this happened: ${this.label(run.action)}`, SYSTEM, { runId: run.id, action: run.action, error })
  }

  verdict(raw: TaskVerdict) {
    const { task, kind } = this
    const uncovered = task.acceptance.filter((_, index) => !raw.evidence.some((item) => item.criterion === index && item.text.trim()))
    const gaps = [...raw.gaps, ...(raw.met ? uncovered.map((text) => `No evidence for: ${text}`) : [])]
    const met = raw.met && gaps.length === 0
    if (!met && !gaps.length) gaps.push('The outcome was not met and the check gave no reason.')
    task.verdict = { met, evidence: raw.evidence, gaps, at: this.now }
    const verify = kind.verify!
    if (met) {
      this.log('verify.met', 'The outcome was checked and met.', SYSTEM, { evidence: raw.evidence })
      if (verify.signoff) task.closing!.phase = 'signoff'
      else this.enter(task.closing!.target, SYSTEM, 'verified')
      return
    }
    task.unmetCount++
    this.log('verify.unmet', `Not there yet: ${gaps.join('; ')}`, SYSTEM, { gaps, evidence: raw.evidence })
    if (task.unmetCount < (verify.max ?? DEFAULT_MAX_UNMET)) return this.enter(verify.unmet, SYSTEM, 'unmet')
    if (verify.exhausted) return this.enter(verify.exhausted, SYSTEM, 'exhausted')
    this.enter(verify.unmet, SYSTEM, 'unmet', undefined, true)
    this.stop(`The outcome was not met after ${task.unmetCount} checks.`)
  }

  timers(): boolean {
    const { task, now } = this
    const specs = this.kind.states[task.state]?.after ?? []
    for (const [index, timer] of task.timers.entries()) {
      const spec = specs[index]
      if (timer.dueAt === null || timer.dueAt > now) continue
      if (!spec) { timer.dueAt = null; return true }
      const max = spec.max ?? 1
      if (spec.action && timer.fired < max) {
        // One reminder at a time: while the last one is still open, wait another turn without counting it.
        if (!task.runs.some((run) => run.action === spec.action && this.current(run))) {
          timer.fired++
          this.queue(spec.action, 'action', SYSTEM, { event: 'timer', payload: { afterMs: spec.ms, count: timer.fired } })
        }
        timer.dueAt = timer.fired < max || spec.goto ? now + spec.ms : null
      } else if (!spec.goto) {
        // A newer definition dropped the target this timer was waiting for.
        timer.dueAt = null
      } else {
        this.move(spec.goto, SYSTEM, `after ${spec.ms} ms`, { event: 'timer', payload: { afterMs: spec.ms } })
      }
      return true
    }
    return false
  }
}

function nextWake(task: TaskRecord): number | null {
  const times: number[] = []
  for (const run of task.runs) {
    if (run.status === 'queued') times.push(run.notBefore)
    if (run.status === 'running') times.push(run.leaseUntil!)
  }
  if (isOpenTask(task) && !task.closing && !task.attention) {
    for (const timer of task.timers) if (timer.dueAt !== null) times.push(timer.dueAt)
  }
  return times.length ? Math.min(...times) : null
}

function tooLarge(...rows: unknown[]): boolean {
  return rows.some((row) => JSON.stringify(row).length > MAX_RECORD_CHARS)
}

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1_000) || 'unknown error'
}

function validVerdict(verdict: unknown): verdict is TaskVerdict {
  const value = verdict as TaskVerdict | undefined
  return typeof value?.met === 'boolean' && Array.isArray(value.evidence) && Array.isArray(value.gaps)
    && value.evidence.every((item) => Number.isInteger(item?.criterion) && typeof item.text === 'string')
    && value.gaps.every((gap) => typeof gap === 'string')
}

/** JSON as it will be stored, so the hash a person approves covers exactly what runs. */
async function freeze(value: unknown): Promise<Prepared> {
  const payload = JSON.parse(JSON.stringify(value ?? null)) as unknown
  return { payload, payloadHash: await sha256Hex(canonicalRecordJson(payload)) }
}

/** The engine over a store. Every write is guarded on the revision it read, so concurrent callers never overwrite each other. */
export function createTaskService(options: TaskServiceOptions): TaskService {
  const { store, workspaceId } = options
  const clock = options.now ?? Date.now
  const kinds = new Map(options.kinds.map((kind) => [kind.kind, kind]))
  if (kinds.size !== options.kinds.length) throw new Error('Two task kinds share a name')
  const handler = (action: string): TaskActionHandler | undefined => {
    const found = Object.hasOwn(options.actions, action) ? options.actions[action] : undefined
    return typeof found === 'function' ? { run: found } : found
  }
  for (const kind of kinds.values()) {
    const started = new Set(Object.values(kind.states).flatMap((state) =>
      [...(state.enter ?? []), ...(state.after ?? []).flatMap((timer) => timer.action ?? [])]))
    for (const [name, spec] of Object.entries(kind.actions)) {
      if (!handler(name)) throw new Error(`Task kind "${kind.kind}" has no handler for "${name}"`)
      if (spec.external && started.has(name) && !handler(name)!.prepare) {
        throw new Error(`External action "${name}" of "${kind.kind}" needs prepare: the app starts it, so nothing else builds the content a person approves`)
      }
    }
  }

  const refuse = <T>(refusal: Refusal): TaskCallResult<T> =>
    ({ succeeded: false, code: refusal.code, error: refusal.error, conflict: refusal.code === 'conflict' })

  async function load(taskId: string): Promise<TaskRecord | null> {
    const task = await store.load(taskId)
    return task && (workspaceId === undefined || task.workspaceId === workspaceId) ? task : null
  }

  function sealed(draft: Draft): TaskEvent[] {
    draft.task.updatedAt = draft.now
    draft.task.nextWakeAt = nextWake(draft.task)
    return draft.events.map((event, index) => ({ ...event, revision: draft.task.revision, index }))
  }

  /** Read, change and write once per attempt; a lost race reads again. */
  async function mutate<T>(
    taskId: string, now: number, change: (draft: Draft) => T | Refusal,
    repeat?: { key: string; same: (event: TaskEvent) => boolean; value: (task: TaskRecord) => T },
  ): Promise<TaskCallResult<{ task: TaskRecord; value: T }>> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const task = await load(taskId)
      if (!task) return refuse(new Refusal('not_found', 'No such task.'))
      const kind = kinds.get(task.kind)
      if (!kind) return refuse(new Refusal('invalid', `Unknown task kind "${task.kind}".`))
      // The key is read after the record: a writer that used it since would also have moved the revision.
      const prior = repeat ? await store.eventByKey(taskId, repeat.key) : null
      if (prior) {
        return repeat!.same(prior) ? { succeeded: true, value: { task, value: repeat!.value(task) } }
          : refuse(new Refusal('idempotency_conflict', 'That idempotency key was used for something else.'))
      }
      const expected = task.revision
      const draft = new Draft(task, kind, now)
      const value = change(draft)
      if (value instanceof Refusal) return refuse(value)
      if (!draft.changed) return { succeeded: true, value: { task, value } }
      task.revision = expected + 1
      const events = sealed(draft)
      if (tooLarge(task, events)) {
        return refuse(new Refusal('invalid', 'The task record is too large. Store large content elsewhere and keep a pointer.'))
      }
      if (await store.commit(task, expected, events)) return { succeeded: true, value: { task, value } }
    }
    return refuse(new Refusal('conflict', 'The task kept changing. Read it again and retry.'))
  }

  async function change(taskId: string, edit: (draft: Draft) => void | Refusal, repeat?: { key: string; same: (event: TaskEvent) => boolean }) {
    const result = await mutate<void>(taskId, clock(), edit, repeat && { ...repeat, value: () => undefined })
    return result.succeeded ? { succeeded: true as const, value: result.value.task } : result
  }

  const person = (actor: TaskActor) => actor.type === 'person' ? undefined : new Refusal('person_required', 'Only a person can do this.')
  const open = (draft: Draft) => isOpenTask(draft.task) ? undefined : new Refusal('terminal', 'This task is finished.')
  const findRun = (draft: Draft, runId: string) => draft.task.runs.find((run) => run.id === runId)

  function invalidResult(kind: TaskKind, run: TaskRun, result: TaskActionDone): string | null {
    if (run.purpose === 'verify' && !validVerdict(result.verdict)) return 'The check returned no verdict.'
    for (const next of result.propose ?? []) {
      if (!Object.hasOwn(kind.actions, next.action)) return `Proposed the undeclared action "${next.action}".`
      if (kind.actions[next.action]!.external && next.payload === undefined && !handler(next.action)!.prepare) {
        return `Proposed "${next.action}" without its content.`
      }
    }
    return null
  }

  /** Take the next due thing on a task: free a dead attempt, claim a run, or fire a timer. */
  async function claim(taskId: string, now: number) {
    return mutate<{ step: string; run?: TaskRun } | null>(taskId, now, (draft) => {
      const { task, kind } = draft
      if (!Object.hasOwn(kind.states, task.state)) {
        draft.stop(`The state "${task.state}" no longer exists.`)
        task.runs = []
        task.timers = []
        return { step: 'stopped' }
      }
      const expired = task.runs.find((run) => run.status === 'running' && run.leaseUntil! <= now)
      if (expired) {
        const spec = kind.actions[expired.action]
        const reached = spec?.external && expired.payloadHash !== undefined && expired.ref === undefined
        if (reached && (spec.onUnknown ?? 'ask') === 'ask') draft.unknown(expired, 'The attempt ended without a result.')
        else if (!draft.current(expired) && !spec?.external) {
          draft.drop(expired)
          draft.log('run.void', `No longer needed: ${draft.label(expired.action)}`, SYSTEM, { runId: expired.id, action: expired.action })
        } else {
          draft.retryOrFail(expired, 'The attempt ended without a result.')
          if (expired.status === 'queued') expired.notBefore = now
        }
        return { step: `recovered ${expired.action}` }
      }
      const run = task.runs.find((item) => item.status === 'queued' && item.notBefore <= now)
      if (run) {
        const spec = kind.actions[run.action]
        if (!spec) {
          draft.fail(run, 'This action no longer exists.')
          return { step: `failed ${run.action}` }
        }
        if (spec.external && run.payloadHash !== undefined && run.approval?.payloadHash !== run.payloadHash) {
          run.status = 'awaiting_approval'
          return { step: `held ${run.action}` }
        }
        run.status = 'running'
        run.attempts++
        run.leaseId = crypto.randomUUID()
        run.leaseUntil = now + (spec.leaseMs ?? DEFAULT_LEASE_MS)
        if (run.ref === undefined) draft.log('run.started', `Started: ${spec.label}`, SYSTEM, { runId: run.id, action: run.action, attempt: run.attempts })
        return { step: `ran ${run.action}`, run: { ...run } }
      }
      if (!task.closing && !task.attention && draft.timers()) return { step: 'timer' }
      draft.changed = nextWake(task) !== task.nextWakeAt
      return null
    })
  }

  async function execute(task: TaskRecord, run: TaskRun, now: () => number) {
    const kind = kinds.get(task.kind)!
    const spec = kind.actions[run.action]!
    const action = handler(run.action)!
    const preparing = spec.external === true && run.payloadHash === undefined
    let outcome: { prepared: Prepared } | { result: TaskActionResult; proposals: (Prepared | undefined)[]; invalid: string | null } | { error: unknown }
    try {
      if (run.payloadHash !== undefined && (await freeze(run.payload)).payloadHash !== run.payloadHash) {
        throw new TaskActionNotStarted('The stored content does not match its hash.')
      }
      const history = await store.history(task.id)
      const context: TaskActionContext = {
        task: structuredClone(task), kind, history, payload: run.payload, runId: run.id, attempt: run.attempts,
        brief: taskBrief(task, history, kind, { action: run.action, trigger: run.trigger }),
        ...(run.ref !== undefined ? { ref: run.ref } : {}), ...(run.trigger ? { trigger: run.trigger } : {}),
      }
      if (preparing) {
        if (!action.prepare) throw new Error('Nothing builds the content of this action.')
        outcome = { prepared: await freeze(await action.prepare(context)) }
      } else {
        const result = (await action.run(context)) ?? {}
        const done = result.status === 'pending' ? {} : result
        const invalid = result.status === 'pending' ? null : invalidResult(kind, run, done)
        outcome = { result, invalid, proposals: invalid ? [] : await Promise.all((done.propose ?? []).map((next) =>
          next.payload === undefined ? undefined : freeze(next.payload))) }
      }
    } catch (error) {
      outcome = { error }
    }

    const settle = (refused: string | null) => mutate<void>(task.id, now(), (draft) => {
      const live = findRun(draft, run.id)
      // Another tick took over after the lease ran out; its result is the one that counts.
      if (!live || live.leaseId !== run.leaseId) { draft.changed = false; return }
      const failure = 'error' in outcome ? message(outcome.error) : refused
      if (failure !== null) {
        if (live.status === 'uncertain') { draft.changed = false; return }
        const thrown = 'error' in outcome ? outcome.error as Partial<TaskActionNotStarted> | null : null
        const certain = thrown?.name === 'TaskActionNotStarted'
        if (certain && thrown.retry === false) return draft.fail(live, failure, true)
        const mayHaveReached = spec.external && !preparing && live.ref === undefined && !certain
        if (mayHaveReached && (spec.onUnknown ?? 'ask') === 'ask') draft.unknown(live, failure)
        else if (!draft.current(live) && !spec.external) draft.drop(live)
        else draft.retryOrFail(live, failure)
        return
      }
      if ('prepared' in outcome) {
        if (!draft.current(live)) { draft.drop(live); return }
        Object.assign(live, outcome.prepared, { status: 'awaiting_approval', attempts: 0 })
        delete live.leaseId
        delete live.leaseUntil
        draft.log('run.proposed', draft.label(run.action), SYSTEM, { runId: run.id, action: run.action, ...outcome.prepared })
        return
      }
      const { result, invalid, proposals } = outcome as Extract<typeof outcome, { result: unknown }>
      if (result.status === 'pending') {
        if (live.ref !== result.ref || result.summary) {
          draft.log('run.waiting', result.summary ?? `In progress: ${spec.label}`, SYSTEM, { runId: run.id, action: run.action, ref: result.ref })
        }
        Object.assign(live, { status: 'queued', ref: result.ref, attempts: 0, notBefore: draft.now + Math.max(1_000, result.afterMs) })
        delete live.leaseId
        delete live.leaseUntil
        return
      }
      if (invalid && !spec.external) return draft.retryOrFail(live, invalid)
      draft.drop(live)
      if (result.data) Object.assign(draft.task.data, JSON.parse(JSON.stringify(result.data)))
      const isCurrent = draft.current(live)
      draft.log('run.done', result.summary ?? `Done: ${spec.label}`, SYSTEM, {
        runId: run.id, action: run.action, ...(isCurrent ? {} : { late: true }),
        // What actually went out belongs on the timeline.
        ...(spec.external ? { payload: live.payload } : {}),
      })
      if (!isCurrent) return
      if (invalid) return draft.stop(invalid)
      if (run.purpose === 'verify') {
        if (draft.task.closing?.phase === 'verify') draft.verdict(result.verdict!)
        return
      }
      const moved = draft.raise(result.event ?? `${run.action}:done`, SYSTEM, result.data)
      if (!moved && result.event !== undefined) {
        draft.stop(`${spec.label} raised "${result.event}", which "${draft.kind.states[draft.task.state]!.label}" does not handle.`)
      }
      if (isOpenTask(draft.task)) {
        for (const [index, next] of (result.propose ?? []).entries()) {
          draft.queue(next.action, 'action', { type: 'agent', id: run.action }, { event: `${run.action}:proposed` }, proposals[index])
        }
      }
    })
    const settled = await settle(null)
    if (!settled.succeeded && settled.code === 'invalid') await settle(settled.error)
    else if (!settled.succeeded) throw new Error(settled.error)
  }

  return {
    async create(input) {
      const kind = kinds.get(input.kind)
      if (!kind) return refuse(new Refusal('invalid', `Unknown task kind "${input.kind}".`))
      if (workspaceId !== undefined && input.workspaceId !== workspaceId) return refuse(new Refusal('invalid', 'That workspace is not this one.'))
      const acceptance = input.acceptance.map((text) => text.trim()).filter(Boolean)
      if (!input.title.trim() || !input.goal.trim()) return refuse(new Refusal('invalid', 'A task needs a title and a goal.'))
      if (!acceptance.length) return refuse(new Refusal('invalid', 'A task needs at least one checkable acceptance criterion.'))
      if (input.parentId) {
        const parent = await load(input.parentId)
        if (parent?.workspaceId !== input.workspaceId) return refuse(new Refusal('invalid', 'The parent task was not found.'))
      }
      const now = clock()
      const task: TaskRecord = {
        id: input.id ?? `task_${crypto.randomUUID()}`, workspaceId: input.workspaceId, kind: kind.kind, state: kind.initial,
        title: input.title.trim(), goal: input.goal.trim(), acceptance, ownerId: input.ownerId ?? null,
        data: JSON.parse(JSON.stringify(input.data ?? {})), parentId: input.parentId ?? null,
        revision: 0, nextWakeAt: null, createdAt: now, updatedAt: now, completedAt: null,
        entry: 0, enteredAt: now, timers: [], runs: [], closing: null, verdict: null, unmetCount: 0, attention: null,
      }
      const draft = new Draft(task, kind, now)
      draft.log('task.created', task.title, input.actor, { goal: task.goal, acceptance })
      draft.enter(kind.initial, input.actor, 'created')
      task.revision = 1
      const events = sealed(draft)
      if (tooLarge(task, events)) return refuse(new Refusal('invalid', 'The task record is too large.'))
      if (await store.insert(task, events)) return { succeeded: true, value: { task, duplicate: false } }
      const existing = await load(task.id)
      return existing?.workspaceId === task.workspaceId && existing.kind === task.kind
        ? { succeeded: true, value: { task: existing, duplicate: true } }
        : refuse(new Refusal('invalid', 'That task id is taken.'))
    },

    async dispatch(taskId, event, input) {
      const payload = JSON.parse(JSON.stringify(input.payload ?? null)) as unknown
      const content = canonicalRecordJson({ event, payload })
      const result = await mutate<{ moved: boolean; duplicate: boolean }>(taskId, clock(), (draft) => {
        draft.log('task.event', event, input.actor, { event, payload }, input.idempotencyKey)
        if (input.title?.trim()) draft.task.title = input.title.trim()
        return { moved: draft.raise(event, input.actor, payload), duplicate: false }
      }, {
        key: input.idempotencyKey,
        same: (prior) => canonicalRecordJson({ event: prior.data.event, payload: prior.data.payload }) === content,
        value: () => ({ moved: false, duplicate: true }),
      })
      return result.succeeded ? { succeeded: true, value: { task: result.value.task, ...result.value.value } } : result
    },

    steer: (taskId, note, { actor, idempotencyKey }) => change(taskId, (draft) => {
      if (!note.trim()) return new Refusal('invalid', 'Write the guidance first.')
      const closed = open(draft)
      if (closed) return closed
      draft.log('task.steered', note.trim(), actor, { note: note.trim() }, idempotencyKey ?? null)
    }, idempotencyKey ? { key: idempotencyKey, same: (prior) => prior.data.note === note.trim() } : undefined),

    async propose(taskId, input) {
      const prepared = input.payload === undefined ? undefined : await freeze(input.payload)
      const request = canonicalRecordJson({ action: input.action, hash: prepared?.payloadHash })
      return change(taskId, (draft) => {
        const closed = open(draft)
        if (closed) return closed
        const spec = Object.hasOwn(draft.kind.actions, input.action) ? draft.kind.actions[input.action] : undefined
        if (!spec || input.action === draft.kind.verify?.action) return new Refusal('invalid', `This task cannot run "${input.action}".`)
        if (spec.external && !prepared && !handler(input.action)!.prepare) return new Refusal('invalid', 'This action needs its content.')
        draft.log('task.event', `Requested: ${spec.label}`, input.actor, { request }, input.idempotencyKey ?? null)
        draft.queue(input.action, 'action', input.actor, { event: 'requested', actor: input.actor }, prepared)
      }, input.idempotencyKey ? { key: input.idempotencyKey, same: (prior) => prior.data.request === request } : undefined)
    },

    approve: (taskId, runId, { payloadHash, actor }) => change(taskId, (draft) => {
      const refused = person(actor)
      if (refused) return refused
      const run = findRun(draft, runId)
      if (!run) return new Refusal('not_found', 'This action is no longer waiting.')
      if (run.payloadHash !== payloadHash) return new Refusal('stale_payload', 'The content changed since it was shown. Review it again.')
      if (run.approval?.payloadHash === payloadHash) { draft.changed = false; return }
      if (run.status !== 'awaiting_approval') return new Refusal('invalid', 'This action is not waiting for approval.')
      run.status = 'queued'
      run.notBefore = draft.now
      run.approval = { payloadHash, by: actor, at: draft.now }
      draft.log('run.approved', `Approved: ${draft.label(run.action)}`, actor, { runId, action: run.action, payloadHash })
    }),

    async revise(taskId, runId, { payload, payloadHash, actor }) {
      const prepared = await freeze(payload)
      return change(taskId, (draft) => {
        const run = findRun(draft, runId)
        if (!run || !draft.kind.actions[run.action]?.external) return new Refusal('not_found', 'This action is no longer waiting.')
        if (run.payloadHash === undefined || run.ref !== undefined || (run.status !== 'awaiting_approval' && run.status !== 'queued')) {
          return new Refusal('invalid', 'This action already started.')
        }
        if (run.payloadHash === prepared.payloadHash) { draft.changed = false; return }
        if (payloadHash !== undefined && run.payloadHash !== payloadHash) return new Refusal('stale_payload', 'Someone else changed this since you opened it. Read theirs before you save yours.')
        Object.assign(run, prepared, { status: 'awaiting_approval' })
        delete run.approval
        draft.log('run.revised', `Changed: ${draft.label(run.action)}`, actor, { runId, action: run.action, ...prepared })
      })
    },

    reject: (taskId, runId, { note, actor }) => change(taskId, (draft) => {
      const refused = person(actor)
      if (refused) return refused
      const run = findRun(draft, runId)
      if (!run || run.ref !== undefined || (run.status !== 'awaiting_approval' && run.status !== 'queued')) {
        return new Refusal('not_found', 'This action is no longer waiting.')
      }
      const current = draft.current(run)
      const label = draft.label(run.action)
      draft.drop(run)
      draft.log('run.rejected', `Declined: ${label}${note ? ` (${note})` : ''}`, actor, { runId, action: run.action, note: note ?? null })
      if (current && !draft.raise(`${run.action}:rejected`, actor, { note }) && !draft.task.runs.length && nextWake(draft.task) === null) {
        draft.stop(`${label} was declined and nothing else is planned.`)
      }
    }),

    resolve: (taskId, runId, { happened, attemptId, note, actor }) => change(taskId, (draft) => {
      const refused = person(actor)
      if (refused) return refused
      const run = findRun(draft, runId)
      if (run?.status !== 'uncertain') return new Refusal('not_found', 'This action is not in question.')
      if (attemptId !== undefined && run.leaseId !== attemptId) return new Refusal('stale_payload', 'It was tried again since this was shown. Look again before you answer.')
      const current = draft.current(run)
      const answer = `${happened ? 'It happened' : 'It did not happen'}: ${draft.label(run.action)}${note ? ` (${note})` : ''}`
      draft.log('run.resolved', answer, actor, { runId, action: run.action, happened, note: note ?? null, ...(happened ? { payload: run.payload } : {}) })
      if (!happened && current) {
        Object.assign(run, { status: 'queued', attempts: 0, notBefore: draft.now })
        delete run.leaseId
        return
      }
      draft.drop(run)
      if (happened && current) draft.raise(`${run.action}:done`, actor, { note })
    }),

    signOff: (taskId, { accept, verdictAt, note, actor }) => change(taskId, (draft) => {
      const refused = person(actor)
      if (refused) return refused
      if (draft.task.closing?.phase !== 'signoff') return new Refusal('invalid', 'There is no verified outcome to sign off.')
      if (verdictAt !== undefined && draft.task.verdict?.at !== verdictAt) return new Refusal('stale_payload', 'The result changed since it was shown. Read it again.')
      if (accept) {
        draft.log('signoff.accepted', `Accepted${note ? `: ${note}` : ''}`, actor, { note: note ?? null })
        draft.enter(draft.task.closing.target, actor, 'signed off')
        return
      }
      if (!note?.trim()) return new Refusal('invalid', 'Say what is still wrong.')
      draft.task.verdict = { met: false, evidence: draft.task.verdict?.evidence ?? [], gaps: [note.trim()], at: draft.now }
      draft.log('signoff.declined', `Not accepted: ${note.trim()}`, actor, { note: note.trim() })
      draft.enter(draft.kind.verify!.unmet, actor, 'declined')
    }),

    resume: (taskId, { note, actor }) => change(taskId, (draft) => {
      const refused = person(actor)
      if (refused) return refused
      const { task, kind } = draft
      if (!task.attention) return new Refusal('invalid', 'This task is not stopped.')
      if (!Object.hasOwn(kind.states, task.state)) return new Refusal('invalid', 'The state this task is in no longer exists. Cancel it.')
      const stoppedFor = draft.now - task.attention.at
      draft.log('task.resumed', `Resumed${note ? `: ${note}` : ''}`, actor, { note: note ?? null })
      if (note?.trim()) draft.log('task.steered', note.trim(), actor, { note: note.trim() })
      task.unmetCount = 0
      const failed = task.runs.filter((run) => run.status === 'failed')
      if (!failed.length) return draft.enter(task.state, actor, 'resumed')
      for (const run of failed) Object.assign(run, { status: 'queued', attempts: 0, notBefore: draft.now })
      for (const timer of task.timers) if (timer.dueAt !== null) timer.dueAt += stoppedFor
      task.attention = null
    }),

    cancel: (taskId, { reason, actor }) => change(taskId, (draft) => {
      const closed = open(draft)
      if (closed) return closed
      draft.enter(draft.kind.cancelledState, actor, reason)
    }),

    get: load,
    async list(filter) {
      return workspaceId !== undefined && filter.workspaceId !== workspaceId ? [] : store.list(filter)
    },
    async history(taskId) {
      return await load(taskId) ? store.history(taskId) : []
    },

    async tick(input = {}) {
      const now = () => input.now ?? clock()
      const limit = input.limit ?? 25
      const report: Awaited<ReturnType<TaskService['tick']>> = { steps: [], errors: [] }
      const skip = new Set<string>()
      while (report.steps.length < limit) {
        const due = await store.due({
          now: now(), limit: limit - report.steps.length + skip.size, kinds: [...kinds.keys()],
          ...(workspaceId !== undefined ? { workspaceId } : {}), ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
        })
        const ready = due.filter((task) => !skip.has(task.id))
        if (!ready.length) break
        for (const { id } of ready) {
          if (report.steps.length >= limit) break
          try {
            const claimed = await claim(id, now())
            if (!claimed.succeeded) throw new Error(claimed.error)
            const taken = claimed.value.value
            // Nothing left to take: another tick has it.
            if (!taken) { skip.add(id); continue }
            report.steps.push({ taskId: id, step: taken.step })
            if (taken.run) await execute(claimed.value.task, taken.run, now)
          } catch (error) {
            skip.add(id)
            report.errors.push({ taskId: id, error: message(error) })
          }
        }
      }
      return report
    },
  }
}
