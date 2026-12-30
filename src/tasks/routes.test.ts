import { describe, expect, it } from 'vitest'
import { sqliteD1 } from '../../tests/launch-invariants/sqlite-d1'
import {
  createD1TaskStore, createTaskRoutes, createTaskService, defineTaskKind, TaskInputError, TASKS_D1_SCHEMA_SQL,
  type TaskMember, type TaskPageData, type TaskRole, type TaskRoutesOptions,
} from './index'

const letter = defineTaskKind({
  kind: 'letter', label: 'Letter', initial: 'writing',
  states: {
    writing: { label: 'Writing it', on: { ready: 'sending', later: 'resting' }, needsPerson: 'Say who it goes to' },
    resting: { label: 'Waiting for the right day', on: { ready: 'sending' } },
    sending: { label: 'Sending it', enter: ['send'], on: { 'send:done': 'sent', 'send:rejected': 'writing' } },
    sent: { label: 'Sent', terminal: 'succeeded' },
  },
  actions: { send: { label: 'Send the letter', external: true }, check: { label: 'Check it was sent' } },
  verify: { action: 'check', unmet: 'writing', signoff: true },
})

function app(options: Partial<TaskRoutesOptions> = {}, now?: () => number) {
  const store = createD1TaskStore(sqliteD1(TASKS_D1_SCHEMA_SQL).d1)
  const sent: unknown[] = []
  const service = (workspaceId: string) => createTaskService({
    store, workspaceId, kinds: [letter], ...(now ? { now } : {}),
    actions: {
      send: { prepare: async ({ task }) => ({ to: String(task.data.to), text: 'Hello' }), run: async ({ payload }) => { sent.push(payload) } },
      check: async () => ({ verdict: { met: true, gaps: [], evidence: [{ criterion: 0, text: 'The provider accepted it' }] } }),
    },
  })
  const routes = createTaskRoutes({
    kinds: [letter], service,
    start: { letter: ({ to }) => {
      if (typeof to !== 'string') throw new TaskInputError('Say who it goes to.')
      return { title: `Letter to ${to}`, goal: 'It arrives.', acceptance: ['It was sent'], data: { to } }
    } },
    change: async (task, input, member, tasks) => {
      const moved = await tasks.dispatch(task.id, input.later ? 'later' : 'ready', { idempotencyKey: String(input.key), actor: member.actor })
      if (!moved.succeeded) throw new TaskInputError(moved.error)
    },
    ...options,
  })
  const member = (workspaceId = 'one', role: TaskRole = 'decide', id = 'ana'): TaskMember => ({ workspaceId, role, actor: { type: 'person', id } })
  const call = async (who: TaskMember, path: string, body?: unknown, type = 'application/json') => {
    const response = await routes.handle(new Request(`https://app.test/tasks${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body),
    }), who, { path: path.split('?')[0]! })
    return { status: response.status, body: await response.json() as any }
  }
  const start = async (who = member(), requestId = 'request-1') => (await call(who, '', { kind: 'letter', requestId, input: { to: 'Bo' } })).body.task.id as string
  return { routes, sent, member, call, start }
}

describe('task routes', () => {
  it('takes one task from a press to an accepted result, and says at each step what the person must do', async () => {
    const h = app()
    const ana = h.member()
    const id = await h.start()
    expect((await h.call(ana, '')).body).toMatchObject({ needsYou: 1, more: false, tasks: [{ ask: 'Say who it goes to' }] })

    let page = (await h.call(ana, `/${id}`, { action: 'change', input: { key: 'k' } })).body as TaskPageData
    expect(page.task).toMatchObject({ ask: 'Approve: Send the letter', waiting: [{ payload: { to: 'Bo', text: 'Hello' } }] })
    expect(h.sent).toEqual([])

    const [run] = page.task.waiting
    page = (await h.call(ana, `/${id}`, { action: 'approve', runId: run!.runId, payloadHash: run!.payloadHash })).body
    expect(h.sent).toEqual([{ to: 'Bo', text: 'Hello' }])
    expect(page.task).toMatchObject({ ask: 'Accept the result', signOff: { met: true } })

    page = (await h.call(ana, `/${id}`, { action: 'sign_off', accept: true, verdictAt: page.task.signOff!.at })).body
    expect(page.task).toMatchObject({ open: false, needsYou: false, ask: null, state: 'sent' })
    expect((await h.call(ana, '')).body).toMatchObject({ tasks: [], needsYou: 0 })
    expect((await h.call(ana, '?all=1')).body.tasks).toHaveLength(1)
  })

  it('shows a second workspace nothing, whatever it asks for', async () => {
    const h = app()
    const id = await h.start()
    const other = h.member('two')
    expect((await h.call(other, '?all=1')).body.tasks).toEqual([])
    expect((await h.call(other, `/${id}`)).status).toBe(404)
    expect((await h.call(other, `/${id}`, { action: 'cancel', note: 'mine now' })).status).toBe(404)
    // The same request id in another company starts its own task.
    expect(await h.start(other)).not.toBe(id)
    expect((await h.call(h.member(), `/${id}`)).body.task.open).toBe(true)
  })

  it('starts one task however often the press is repeated', async () => {
    const h = app()
    expect(await h.start()).toBe(await h.start())
    expect((await h.call(h.member(), '')).body.tasks).toHaveLength(1)
  })

  it('shows a colleague nothing of a task they do not see, not even by repeating its request', async () => {
    const asked: string[] = []
    const h = app({
      sees: (task, { actor }) => task.ownerId === actor.id,
      start: { letter: ({ to }, { actor }) => { asked.push(actor.id); return { title: `Letter to ${to}`, goal: 'It arrives.', acceptance: ['It was sent'], data: { to } } } },
    })
    const bo = h.member('one', 'decide', 'bo')
    const id = await h.start()
    expect((await h.call(bo, `/${id}`)).status).toBe(404)
    expect(await h.call(bo, '', { kind: 'letter', requestId: 'request-1', input: { to: 'Cy' } })).toEqual({ status: 422, body: { error: 'That task id is taken.', code: 'invalid' } })
    expect(await h.routes.start('letter', { to: 'Cy' }, 'request-1', bo)).toEqual({ succeeded: false, code: 'invalid', error: 'That task id is taken.', conflict: false })
    // The app's own code never ran for Bo, so it wrote nothing to the row of that task.
    expect(asked).toEqual(['ana'])
    expect(await h.start()).toBe(id)
  })

  it('finds a person’s older work behind more of their colleagues’ than one page holds', async () => {
    let clock = 0
    const h = app({ sees: (task, { actor }) => task.ownerId === actor.id }, () => Math.floor(clock++ / 40))
    const mine = await h.start()
    const bo = h.member('one', 'decide', 'bo')
    for (let i = 0; i < 205; i += 1) await h.start(bo, `request-of-bo-${i}`)
    expect(await h.routes.inbox(h.member())).toMatchObject({ tasks: [{ id: mine }], needsYou: 1, more: false })
    // All of Bo's 205 are counted, and the list says that it does not show them all.
    const { tasks, ...rest } = await h.routes.inbox(bo)
    expect(rest).toEqual({ needsYou: 205, more: true })
    expect(tasks).toHaveLength(200)
  })

  it('never leaves out work that needs a person for newer work that does not, open or finished', async () => {
    let clock = 0
    const h = app({}, () => clock++)
    const ana = h.member()
    const old = await h.start()
    const many = async (name: string, body: object) => {
      for (let i = 0; i < 200; i += 1) await h.call(ana, `/${await h.start(ana, `${name}-request-${i}`)}`, body)
    }
    await many('resting', { action: 'change', input: { key: 'k', later: true } })
    const open = await h.routes.inbox(ana)
    expect(open).toMatchObject({ needsYou: 1, more: true })
    expect(open.tasks).toHaveLength(200)
    expect(open.tasks[0]).toMatchObject({ id: old, needsYou: true })

    await many('stopped', { action: 'cancel', note: 'No longer needed' })
    const all = await h.routes.inbox(ana, {})
    expect(all).toMatchObject({ needsYou: 1, more: true })
    expect(all.tasks.map((task) => task.open)).toEqual([true, ...Array.from({ length: 199 }, () => false)])
    expect(all.tasks[0]!.id).toBe(old)
    // Exactly one list's worth is all there is.
    expect(await h.routes.inbox(ana, { open: false })).toMatchObject({ needsYou: 0, more: false })
  }, 30_000)

  it('refuses an approval or an edit of words that changed since they were shown', async () => {
    const h = app()
    const ana = h.member()
    const id = await h.start()
    const shown = ((await h.call(ana, `/${id}`, { action: 'change', input: { key: 'k' } })).body as TaskPageData).task.waiting[0]!
    const edit = (text: string) => h.call(ana, `/${id}`, { action: 'revise', runId: shown.runId, payload: { to: 'Bo', text }, payloadHash: shown.payloadHash })
    expect((await edit('Hi')).status).toBe(200)
    expect(await edit('Hey')).toMatchObject({ status: 409, body: { code: 'stale_payload' } })
    expect(await h.call(ana, `/${id}`, { action: 'approve', runId: shown.runId, payloadHash: shown.payloadHash })).toMatchObject({ status: 409 })
    expect(h.sent).toEqual([])
  })

  it('refuses an acceptance of a result that was checked again since it was shown', async () => {
    let clock = 1_000
    const h = app({}, () => clock++)
    const ana = h.member()
    const id = await h.start()
    const finish = async (key: string) => {
      const [run] = ((await h.call(ana, `/${id}`, { action: 'change', input: { key } })).body as TaskPageData).task.waiting
      return ((await h.call(ana, `/${id}`, { action: 'approve', runId: run!.runId, payloadHash: run!.payloadHash })).body as TaskPageData).task.signOff!.at
    }
    const shown = await finish('first')
    await h.call(ana, `/${id}`, { action: 'sign_off', accept: false, verdictAt: shown, note: 'It went to the wrong Bo' })
    const now = await finish('second')
    expect(await h.call(ana, `/${id}`, { action: 'sign_off', accept: true, verdictAt: shown })).toMatchObject({ status: 409, body: { code: 'stale_payload' } })
    expect((await h.call(ana, `/${id}`, { action: 'sign_off', accept: true })).status).toBe(400)
    expect((await h.call(ana, `/${id}`, { action: 'sign_off', accept: true, verdictAt: now })).body.task.state).toBe('sent')
  })

  it('says why content cannot go before anyone approves it, and refuses the press', async () => {
    const h = app({ blocked: (_, payload) => payload ? 'Bo asked us to stop writing.' : null })
    const ana = h.member()
    const id = await h.start()
    const run = ((await h.call(ana, `/${id}`, { action: 'change', input: { key: 'k' } })).body as TaskPageData).task.waiting[0]!
    expect(run.blocked).toBe('Bo asked us to stop writing.')
    expect(await h.call(ana, `/${id}`, { action: 'approve', runId: run.runId, payloadHash: run.payloadHash }))
      .toEqual({ status: 422, body: { error: 'Bo asked us to stop writing.', code: 'cannot_go' } })
    expect(h.sent).toEqual([])
  })

  it('keeps each role to what it may do', async () => {
    const h = app()
    const id = await h.start()
    const viewer = h.member('one', 'view')
    const worker = h.member('one', 'work')
    expect((await h.call(viewer, '', { kind: 'letter', requestId: 'request-2', input: { to: 'Bo' } })).status).toBe(403)
    expect((await h.call(viewer, `/${id}`)).status).toBe(200)
    expect((await h.call(worker, `/${id}`, { action: 'cancel', note: 'no' })).status).toBe(403)
    expect((await h.call(worker, `/${id}`, { action: 'steer', note: 'Be brief' })).status).toBe(200)
  })

  it('refuses bad input in words, and a post another site could send', async () => {
    const h = app()
    const ana = h.member()
    expect(await h.call(ana, '', { kind: 'letter', requestId: 'request-3', input: {} })).toEqual({ status: 422, body: { error: 'Say who it goes to.' } })
    expect((await h.call(ana, '', { kind: 'constructor', requestId: 'request-3' })).status).toBe(422)
    expect((await h.call(ana, '', { kind: 'letter', requestId: 'request-3', input: { to: 'Bo' } }, 'text/plain')).status).toBe(415)
    expect((await h.call(ana, '/a/b')).status).toBe(404)
  })
})
