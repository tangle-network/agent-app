import { describe, expect, it, vi } from 'vitest'
import { sqliteD1 } from '../../tests/launch-invariants/sqlite-d1'
import {
  createD1TaskStore, createInMemoryTaskStore, createTaskService, defineTaskKind, taskNeeds, TaskActionNotStarted, TASKS_D1_SCHEMA_SQL,
  type TaskActionContext, type TaskActionHandlers, type TaskActionResult, type TaskActor, type TaskCallResult, type TaskKindInput, type TaskStore,
} from './index'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const START = Date.UTC(2026, 11, 22)
const gc: TaskActor = { type: 'person', id: 'ethan' }
const inbox: TaskActor = { type: 'system', id: 'inbox' }
const agent: TaskActor = { type: 'agent', id: 'runner' }

const discrepancy: TaskKindInput = {
  kind: 'drawing-discrepancy',
  initial: 'asking',
  states: {
    asking: { label: 'Asking the architect', enter: ['send_request'], on: { 'send_request:done': 'waiting' } },
    waiting: {
      label: 'Waiting for a corrected drawing',
      on: { reply: 'closed' },
      after: [{ ms: 2 * DAY, action: 'follow_up', max: 3, goto: 'escalated' }],
    },
    escalated: { label: 'No answer, needs a call', on: { reply: 'closed' } },
    closed: { label: 'Corrected', terminal: 'succeeded' },
  },
  actions: {
    send_request: { label: 'Email the discrepancy', external: true },
    follow_up: { label: 'Send a reminder', external: true },
    check: { label: 'Compare the new drawing with the request' },
  },
  verify: { action: 'check', unmet: 'asking', signoff: true },
}

const met = { met: true, gaps: [], evidence: [{ criterion: 0, text: 'A1.1 shows the shaft', ref: 'file:2#p4' }, { criterion: 1, text: 'Rated 2 hours on A5.2' }] }
const stores: [string, () => TaskStore][] = [
  ['memory', createInMemoryTaskStore],
  ['D1', () => createD1TaskStore(sqliteD1(TASKS_D1_SCHEMA_SQL).d1)],
]

function value<T>(result: TaskCallResult<T>): T {
  if (!result.succeeded) throw new Error(`${result.code}: ${result.error}`)
  return result.value
}

/** An app over one store with a clock the test moves. */
function app(store: TaskStore, overrides: { kind?: Partial<TaskKindInput>; actions?: TaskActionHandlers } = {}) {
  let now = START
  const sent: { runId: string; payload: unknown }[] = []
  const send = {
    prepare: async ({ task, history }: TaskActionContext) => ({ to: 'architect', text: `${task.title} #${history.filter((e) => e.type === 'run.done').length}` }),
    run: async ({ runId, payload }: TaskActionContext) => { sent.push({ runId, payload }); return { summary: 'Sent' } },
  }
  const check = vi.fn(async (_: TaskActionContext): Promise<TaskActionResult> => ({ verdict: met }))
  const actions: TaskActionHandlers = { send_request: send, follow_up: send, check, ...overrides.actions }
  const options = { store, kinds: [defineTaskKind({ ...discrepancy, ...overrides.kind })], actions, now: () => now }
  const tasks = createTaskService(options)
  return {
    tasks, sent, check, options,
    pass: async (ms: number) => { now += ms; return tasks.tick() },
    create: async (extra: { id?: string; workspaceId?: string } = {}) => value(await tasks.create({
      workspaceId: 'ws', kind: 'drawing-discrepancy', title: 'Missing fire-rated shaft', goal: 'The architect issues corrected drawings.',
      acceptance: ['A1.1 shows the kitchen exhaust shaft', 'The shaft carries a fire rating'], actor: agent, ...extra,
    })).task,
    read: async (id: string) => (await tasks.get(id))!,
    approveOnly: async (id: string) => {
      const [run] = (await tasks.get(id))!.runs.filter((item) => item.status === 'awaiting_approval')
      return value(await tasks.approve(id, run!.id, { payloadHash: run!.payloadHash!, actor: gc }))
    },
  }
}

describe.each(stores)('tasks on the %s store', (_, makeStore) => {
  it('follows up for days, checks the reply, asks again with the gaps and closes only on sign-off', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0)
    expect(h.sent).toHaveLength(0)
    await h.approveOnly(id)
    await h.pass(0)
    expect(h.sent).toHaveLength(1)
    expect((await h.read(id)).state).toBe('waiting')

    await h.pass(2 * DAY - 1)
    expect((await h.read(id)).runs).toHaveLength(0)
    await h.pass(1)
    await h.approveOnly(id)
    await h.pass(0)
    expect(h.sent).toHaveLength(2)

    h.check.mockResolvedValueOnce({ verdict: { met: true, gaps: [], evidence: [met.evidence[0]!] } })
    expect(value(await h.tasks.dispatch(id, 'reply', { idempotencyKey: 'mail-1', payload: { file: 'rev2.pdf' }, actor: inbox })).moved).toBe(true)
    expect((await h.read(id)).state).toBe('waiting')
    await h.pass(HOUR)
    const again = await h.read(id)
    expect(again.state).toBe('asking')
    expect(again.verdict).toMatchObject({ met: false, gaps: ['No evidence for: The shaft carries a fire rating'] })
    expect(h.check.mock.calls[0]![0].trigger).toMatchObject({ event: 'reply', payload: { file: 'rev2.pdf' } })

    await h.approveOnly(id)
    await h.pass(0)
    value(await h.tasks.dispatch(id, 'reply', { idempotencyKey: 'mail-2', actor: inbox }))
    await h.pass(0)
    const { brief } = h.check.mock.calls[1]![0]
    for (const known of ['No evidence for: The shaft carries a fire rating', 'rev2.pdf', 'Missing fire-rated shaft #0', 'Compare the new drawing']) expect(brief).toContain(known)
    const waiting = await h.read(id)
    expect(waiting).toMatchObject({ state: 'waiting', nextWakeAt: null, closing: { phase: 'signoff' } })
    expect(taskNeeds(waiting)).toEqual([{ type: 'signoff', target: 'closed' }])

    expect(await h.tasks.signOff(id, { accept: true, actor: agent })).toMatchObject({ code: 'person_required' })
    expect(value(await h.tasks.signOff(id, { accept: true, actor: gc }))).toMatchObject({ state: 'closed', completedAt: expect.any(Number) })
    const history = await h.tasks.history(id)
    expect(history.map((event) => [event.revision, event.index])).toEqual(
      history.map((event) => [event.revision, event.index]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!))
    expect(history.filter((event) => event.type === 'task.state').map((event) => event.data.to)).toEqual(['asking', 'waiting', 'asking', 'waiting', 'closed'])
  })

  it('sends three reminders over a week of silence, then escalates, and a late tick sends no backlog', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    await h.pass(5 * DAY - 1)
    await h.approveOnly(id)
    await h.pass(0)
    for (let reminder = 2; reminder <= 3; reminder++) {
      await h.pass(2 * DAY - 1)
      expect((await h.read(id)).runs).toHaveLength(0)
      await h.pass(1)
      expect((await h.read(id)).runs).toHaveLength(1)
      await h.approveOnly(id)
      await h.pass(0)
    }
    expect(h.sent).toHaveLength(4)
    await h.pass(2 * DAY)
    expect(await h.read(id)).toMatchObject({ state: 'escalated', nextWakeAt: null })
  })

  it('holds one unapproved reminder instead of stacking them, and drops it when the reply arrives first', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    for (let i = 0; i < 6; i++) await h.pass(2 * DAY)
    const [run, ...others] = (await h.read(id)).runs
    expect(others).toHaveLength(0)
    value(await h.tasks.dispatch(id, 'reply', { idempotencyKey: 'mail-1', actor: inbox }))
    expect(await h.tasks.approve(id, run!.id, { payloadHash: run!.payloadHash!, actor: gc })).toMatchObject({ code: 'not_found' })
    await h.pass(0)
    expect(h.sent).toHaveLength(1)
    expect((await h.tasks.history(id)).some((event) => event.type === 'run.void' && event.data.action === 'follow_up')).toBe(true)
  })

  it('runs an action once under overlapping ticks', async () => {
    const h = app(makeStore())
    const ids = await Promise.all([h.create(), h.create(), h.create()].map(async (task) => (await task).id))
    await Promise.all([h.pass(0), h.pass(0), h.pass(0)])
    for (const id of ids) await h.approveOnly(id)
    const second = createTaskService(h.options)
    const reports = await Promise.all([h.tasks.tick(), second.tick(), h.tasks.tick(), second.tick()])
    expect(h.sent).toHaveLength(3)
    expect(new Set(h.sent.map((item) => item.runId)).size).toBe(3)
    expect(reports.flatMap((report) => report.errors)).toEqual([])
  })

  it('applies a repeated event once, refuses a reused key and keeps events the state does not name', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0)
    const early = { idempotencyKey: 'mail-0', payload: { text: 'on holiday' }, actor: inbox }
    expect(value(await h.tasks.dispatch(id, 'reply', early))).toMatchObject({ moved: false, duplicate: false })
    await h.approveOnly(id); await h.pass(0)
    const mail = { idempotencyKey: 'mail-1', payload: { file: 'rev2.pdf' }, actor: inbox }
    const results = await Promise.all([h.tasks.dispatch(id, 'reply', mail), h.tasks.dispatch(id, 'reply', mail), h.tasks.dispatch(id, 'reply', mail)])
    expect(results.map((result) => value(result).duplicate).sort()).toEqual([false, true, true])
    expect(await h.tasks.dispatch(id, 'reply', { ...mail, payload: { file: 'other.pdf' } })).toMatchObject({ code: 'idempotency_conflict' })
    await h.pass(0)
    expect(h.check).toHaveBeenCalledTimes(1)
    expect((await h.tasks.history(id)).filter((event) => event.type === 'task.event').map((event) => event.data.payload)).toEqual([early.payload, mail.payload])
  })

  it('voids an approval when the content changes', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0)
    const [shown] = (await h.read(id)).runs
    await h.approveOnly(id)
    value(await h.tasks.revise(id, shown!.id, { payload: { to: 'architect', text: 'Pay us now' }, actor: agent }))
    await h.pass(0)
    expect(h.sent).toHaveLength(0)
    expect(await h.tasks.approve(id, shown!.id, { payloadHash: shown!.payloadHash!, actor: gc })).toMatchObject({ code: 'stale_payload' })
    expect(await h.tasks.approve(id, shown!.id, { payloadHash: (await h.read(id)).runs[0]!.payloadHash!, actor: agent })).toMatchObject({ code: 'person_required' })
    await h.approveOnly(id)
    await h.pass(0)
    expect(h.sent.map((item) => item.payload)).toEqual([{ to: 'architect', text: 'Pay us now' }])
  })

  it('never sends content that no longer matches the approved hash', async () => {
    const store = makeStore()
    const h = app(store)
    const { id } = await h.create()
    await h.pass(0)
    const task = await h.approveOnly(id)
    task.runs[0]!.payload = { to: 'someone else' }
    task.revision++
    await store.commit(task, task.revision - 1, [])
    await h.pass(0)
    expect(h.sent).toHaveLength(0)
  })

  it('stops for a person when a send crashed before its result was saved, and does not send again', async () => {
    const store = makeStore()
    const h = app(store)
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id)
    const commit = store.commit
    store.commit = async (task, revision, events) => {
      if (events.some((event) => event.type === 'run.done')) throw new Error('worker evicted')
      return commit(task, revision, events)
    }
    expect((await h.pass(0)).errors).toEqual([{ taskId: id, error: 'worker evicted' }])
    store.commit = commit
    await h.pass(HOUR)
    await h.pass(DAY)
    expect(h.sent).toHaveLength(1)
    const [run] = (await h.read(id)).runs
    expect(run!.status).toBe('uncertain')
    expect(value(await h.tasks.resolve(id, run!.id, { happened: true, note: 'It is in Sent', actor: gc })).state).toBe('waiting')
  })

  it('retries a crashed attempt with the same run id when that is declared safe', async () => {
    const store = makeStore()
    const h = app(store, { kind: { actions: { ...discrepancy.actions, send_request: { label: 'Email', external: true, onUnknown: 'retry' } } } })
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id)
    const commit = store.commit
    store.commit = async (task, revision, events) => {
      if (events.some((event) => event.type === 'run.done')) throw new Error('worker evicted')
      return commit(task, revision, events)
    }
    await h.pass(0)
    store.commit = commit
    await h.pass(HOUR)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[0]!.runId).toBe(h.sent[1]!.runId)
    expect((await h.read(id)).state).toBe('waiting')
  })

  it('asks again when the approved content can no longer go, instead of trying the same approval for ever', async () => {
    let text = 'Meet on Monday'
    const run = vi.fn(async ({ payload }: TaskActionContext): Promise<void> => {
      if (payload !== text) throw new TaskActionNotStarted('The day changed.', { retry: false })
    })
    const h = app(makeStore(), { actions: { send_request: { prepare: async () => text, run } } })
    const { id } = await h.create()
    await h.pass(0)
    text = 'Meet on Tuesday'
    await h.approveOnly(id); await h.pass(0); await h.pass(DAY)
    expect(run).toHaveBeenCalledTimes(1)
    expect(await h.read(id)).toMatchObject({ runs: [], attention: { reason: 'Email the discrepancy failed: The day changed.' } })
    value(await h.tasks.resume(id, { actor: gc })); await h.pass(0)
    expect((await h.read(id)).runs).toMatchObject([{ status: 'awaiting_approval', payload: 'Meet on Tuesday' }])
    await h.approveOnly(id); await h.pass(0)
    expect((await h.read(id)).state).toBe('waiting')
  })

  it('refuses an answer about an attempt that was already answered and made again', async () => {
    const run = vi.fn(async (_: TaskActionContext): Promise<void> => { throw new Error('socket closed') })
    const h = app(makeStore(), { actions: { send_request: { prepare: async () => 'hello', run } } })
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    const [shown] = (await h.read(id)).runs
    const answer = () => h.tasks.resolve(id, shown!.id, { happened: false, attemptId: shown!.leaseId!, actor: gc })
    value(await answer()); await h.pass(0)
    expect(run).toHaveBeenCalledTimes(2)
    expect(await answer()).toMatchObject({ code: 'stale_payload' })
    await h.pass(DAY)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('separates a send that failed before starting from one that may have gone out', async () => {
    const run = vi.fn(async (_: TaskActionContext): Promise<void> => {})
    const h = app(makeStore(), { actions: { send_request: { prepare: async () => 'hello', run } } })
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id)
    run.mockRejectedValueOnce(new TaskActionNotStarted('no line'))
    await h.pass(0)
    expect((await h.read(id)).runs[0]!.status).toBe('queued')
    run.mockRejectedValueOnce(new Error('socket closed'))
    await h.pass(HOUR)
    expect((await h.read(id)).runs[0]!.status).toBe('uncertain')
    await h.pass(DAY)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('polls long work by its reference and ignores a result from an attempt that lost its lease', async () => {
    const seen: (string | undefined)[] = []
    let release = () => {}
    const h = app(makeStore(), {
      kind: {
        initial: 'reading',
        states: { ...discrepancy.states, reading: { label: 'Reading', enter: ['read'], on: { 'read:done': 'asking' } } },
        actions: { ...discrepancy.actions, read: { label: 'Read the drawings', leaseMs: 1_000 } },
      },
      actions: {
        read: async ({ ref }) => {
          const call = seen.push(ref)
          if (call === 1 || call === 3) return { status: 'pending', ref: 'session-1', afterMs: HOUR }
          if (call === 2) { await new Promise<void>((resolve) => { release = resolve }); return { data: { from: 'stale' } } }
          return { data: { from: 'fresh' } }
        },
      },
    })
    const { id } = await h.create()
    await h.pass(0)
    await h.pass(HOUR - 1)
    expect(seen).toEqual([undefined])
    const slow = h.pass(1)
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    await h.pass(2_000)
    release()
    await slow
    expect(await h.read(id)).toMatchObject({ state: 'reading', data: {} })
    await h.pass(HOUR)
    expect(seen).toEqual([undefined, 'session-1', 'session-1', 'session-1'])
    expect(await h.read(id)).toMatchObject({ state: 'asking', data: { from: 'fresh' } })
  })

  it('stops after repeated failures and resumes the failed action only', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    value(await h.tasks.dispatch(id, 'reply', { idempotencyKey: 'mail-1', actor: inbox }))
    h.check.mockRejectedValue(new Error('model quota exhausted'))
    for (let i = 0; i < 5; i++) await h.pass(HOUR)
    expect(h.check).toHaveBeenCalledTimes(3)
    const stopped = await h.read(id)
    expect(stopped).toMatchObject({ state: 'waiting', nextWakeAt: null })
    expect(taskNeeds(stopped)[0]).toMatchObject({ type: 'attention', reason: expect.stringContaining('model quota exhausted') })
    h.check.mockResolvedValue({ verdict: met })
    value(await h.tasks.resume(id, { actor: gc }))
    await h.pass(0)
    expect((await h.read(id)).closing?.phase).toBe('signoff')
    expect(h.sent).toHaveLength(1)
  })

  it('stops asking after the allowed number of unmet checks', async () => {
    const h = app(makeStore(), { kind: { verify: { action: 'check', unmet: 'escalated', max: 2 } } })
    h.check.mockResolvedValue({ verdict: { met: false, evidence: [], gaps: ['Still no shaft'] } })
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    for (const key of ['a', 'b']) {
      value(await h.tasks.dispatch(id, 'reply', { idempotencyKey: key, actor: inbox }))
      await h.pass(0)
    }
    expect(await h.read(id)).toMatchObject({ state: 'escalated', unmetCount: 2, attention: { reason: 'The outcome was not met after 2 checks.' } })
  })

  it('queues what an agent step proposes, with outside actions held for approval', async () => {
    const h = app(makeStore(), {
      kind: { initial: 'escalated', states: { ...discrepancy.states, escalated: { label: 'Deciding', enter: ['decide'] } }, actions: { ...discrepancy.actions, decide: { label: 'Decide the next step' } } },
      actions: { decide: async () => ({ propose: [{ action: 'follow_up', payload: { text: 'Can we call you?' } }] }) },
    })
    const { id } = await h.create()
    await h.pass(0)
    expect((await h.read(id)).runs).toMatchObject([{ action: 'follow_up', status: 'awaiting_approval', payload: { text: 'Can we call you?' } }])
    await h.approveOnly(id)
    await h.pass(0)
    expect(h.sent).toHaveLength(1)
  })

  it('lets a person ask for an action, decline it with a reason, and steer the next one', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    const ask = { action: 'follow_up', payload: { text: 'Any news?' }, actor: gc, idempotencyKey: 'click-1' }
    value(await h.tasks.propose(id, ask))
    value(await h.tasks.propose(id, ask))
    const { runs } = await h.read(id)
    expect(runs).toMatchObject([{ status: 'awaiting_approval', payload: { text: 'Any news?' } }])
    expect(await h.tasks.reject(id, runs[0]!.id, { actor: agent })).toMatchObject({ code: 'person_required' })
    value(await h.tasks.reject(id, runs[0]!.id, { note: 'He is on site today', actor: gc }))
    value(await h.tasks.steer(id, 'Call the office instead', { actor: gc }))
    expect(await h.read(id)).toMatchObject({ runs: [], attention: null, state: 'waiting' })
    value(await h.tasks.dispatch(id, 'reply', { idempotencyKey: 'mail-1', actor: inbox }))
    await h.pass(0)
    expect(h.sent).toHaveLength(1)
    const { brief } = h.check.mock.calls[0]![0]
    expect(brief).toContain('He is on site today')
    expect(brief).toContain('Call the office instead')
    expect(await h.tasks.propose(id, { action: 'check', actor: gc })).toMatchObject({ code: 'invalid' })
  })

  it('keeps tenants apart, creates once per id and cancels with nothing left to run', async () => {
    const h = app(makeStore())
    const { id } = await h.create({ id: 'from-mail-9' })
    expect(value(await h.tasks.create({ id, workspaceId: 'ws', kind: 'drawing-discrepancy', title: 'x', goal: 'y', acceptance: ['z'], actor: agent }))).toMatchObject({ duplicate: true, task: { title: 'Missing fire-rated shaft' } })
    const stranger = createTaskService({ ...h.options, workspaceId: 'other' })
    expect(await stranger.get(id)).toBeNull()
    expect(await stranger.history(id)).toEqual([])
    expect(await stranger.list({ workspaceId: 'ws' })).toEqual([])
    expect(await stranger.cancel(id, { reason: 'no', actor: gc })).toMatchObject({ code: 'not_found' })
    expect(await stranger.create({ id, workspaceId: 'other', kind: 'drawing-discrepancy', title: 'x', goal: 'y', acceptance: ['z'], actor: agent })).toMatchObject({ code: 'invalid' })

    value(await h.tasks.steer(id, 'Copy the owner', { actor: gc }))
    expect(value(await h.tasks.cancel(id, { reason: 'Job lost', actor: gc }))).toMatchObject({ state: 'cancelled', runs: [], nextWakeAt: null })
    expect(await h.tasks.cancel(id, { reason: 'again', actor: gc })).toMatchObject({ code: 'terminal' })
    expect(await h.tasks.list({ workspaceId: 'ws', open: true })).toEqual([])
    expect(await h.tasks.list({ workspaceId: 'ws', open: false, kind: 'drawing-discrepancy' })).toHaveLength(1)
  })

  it('reads a long list page by page, each task once, also when several moved at the same moment', async () => {
    const h = app(makeStore())
    for (const id of ['b', 'd', 'a']) await h.create({ id })
    await h.pass(1)
    for (const id of ['e', 'c']) await h.create({ id })
    const pages: string[][] = []
    for (let before: { updatedAt: number; id: string } | undefined; pages.length < 5;) {
      const page = await h.tasks.list({ workspaceId: 'ws', limit: 2, ...(before ? { before } : {}) })
      if (!page.length) break
      pages.push(page.map(({ id }) => id))
      before = page.at(-1)
    }
    expect(pages.flat()).toEqual((await h.tasks.list({ workspaceId: 'ws' })).map(({ id }) => id))
    expect(pages.map((page) => page.length)).toEqual([2, 2, 1])
  })

  it('reaches one workspace\'s due work behind a longer queue from others, and touches nothing else', async () => {
    const h = app(makeStore())
    const others = []
    for (let i = 0; i < 4; i++) others.push(await h.create({ workspaceId: 'busy' }))
    const mine = await h.create({ workspaceId: 'quiet' })
    const quiet = createTaskService({ ...h.options, workspaceId: 'quiet' })
    expect((await quiet.tick({ limit: 2 })).steps).toEqual([{ taskId: mine.id, step: 'ran send_request' }])
    expect((await h.read(others[0]!.id)).runs[0]!.status).toBe('queued')
  })

  it('lets a running timer lapse when a newer definition drops its target', async () => {
    const h = app(makeStore())
    const { id } = await h.create()
    await h.pass(0); await h.approveOnly(id); await h.pass(0)
    const shorter = { ...discrepancy, states: { ...discrepancy.states, waiting: { label: 'Waiting', on: { reply: 'closed' }, after: [{ ms: DAY, action: 'follow_up', max: 1 }] } } }
    for (let i = 0; i < 2; i++) { await h.pass(2 * DAY); await h.approveOnly(id); await h.pass(0) }
    const next = createTaskService({ ...h.options, kinds: [defineTaskKind(shorter)] })
    expect((await next.tick({ now: START + 30 * DAY })).errors).toEqual([])
    expect(await h.read(id)).toMatchObject({ state: 'waiting', nextWakeAt: null })
  })

  it('writes no timeline lines for a write that lost its race', async () => {
    const store = makeStore()
    const h = app(store)
    const task = await h.create()
    const before = await store.history(task.id)
    expect(await store.commit({ ...task, revision: 9, title: 'lost' }, 8, before.map((event) => ({ ...event, revision: 9 })))).toBe(false)
    expect(await store.insert(task, before.map((event) => ({ ...event, revision: 7 })))).toBe(false)
    expect(await store.history(task.id)).toEqual(before)
  })
})

describe('task definitions', () => {
  it('names every mistake when the app loads', () => {
    expect(() => defineTaskKind({
      ...discrepancy, initial: 'nowhere',
      states: { ...discrepancy.states, waiting: { label: 'Waiting', on: { reply: 'gone' }, after: [{ ms: 0, action: 'shout' }] } },
    })).toThrow(/"nowhere".*"gone".*positive ms.*"shout"/)
    expect(() => defineTaskKind({ ...discrepancy, verify: undefined })).toThrow('a kind with a succeeded state needs verify')
  })

  it('refuses an outside action nothing prepares, and an action without a handler', () => {
    const kinds = [defineTaskKind(discrepancy)]
    const run = async () => {}
    expect(() => createTaskService({ store: createInMemoryTaskStore(), kinds, actions: { send_request: run, follow_up: run, check: run } })).toThrow('needs prepare')
    expect(() => createTaskService({ store: createInMemoryTaskStore(), kinds, actions: {} })).toThrow('no handler for "send_request"')
  })
})
