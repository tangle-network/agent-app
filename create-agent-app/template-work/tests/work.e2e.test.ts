/**
 * The business part through the real Worker: real sign-up, the real migrations,
 * two companies and three people. No model and no network.
 */

import { TASKS_D1_SCHEMA_SQL } from '@tangle-network/agent-app/tasks'
import { describe, expect, it } from 'vitest'
import type { AppEnv } from '../src/env'
import { productTools } from '../src/product'
import { billProblems, type Bill } from '../src/work/bill-rules'
import worker from '../src/worker'
import { localBucket, localD1 } from './d1'

const BASE = 'http://localhost:8787'
const BILL = {
  supplier: 'Northside Paper', reference: 'NP-104', dueOn: '2027-03-31', currency: 'USD', total: '1,240.00',
  lines: [{ what: 'Paper', amount: '1,000.00' }, { what: 'Delivery', amount: '240.00' }],
}
type Json = Record<string, any>

function open() {
  const { d1, sqlite } = localD1()
  const env = { DB: d1, FILES: localBucket(), BETTER_AUTH_URL: BASE, BETTER_AUTH_SECRET: 'work-test-secret-not-for-production-use' } as unknown as AppEnv
  const pending: Promise<unknown>[] = []
  const context = { waitUntil: (work: Promise<unknown>) => void pending.push(work), passThroughOnException() {}, props: {} } as unknown as ExecutionContext
  const send = async (path: string, init: RequestInit = {}) => worker.fetch!(new Request(BASE + path, init) as never, env, context) as unknown as Promise<Response>

  async function person(name: string) {
    const response = await send('/api/auth/sign-up/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ email: `${name}@example.test`, name, password: 'example-work-password' }),
    })
    expect(response.status).toBe(200)
    const id = ((await response.json()) as Json).user.id as string
    const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
    const call = async (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
      const answer = await send(path, { method, headers: { cookie, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      return { status: answer.status, body: await answer.json() as Json }
    }
    return { id, cookie, call }
  }
  const company = async (owner: Awaited<ReturnType<typeof person>>, name: string) =>
    (await owner.call('/api/companies', { name })).body.company.id as string
  async function invite(owner: Awaited<ReturnType<typeof person>>, workspaceId: string, email: string, role: string) {
    return (await owner.call('/api/members', { workspaceId, email, role })).body.inviteToken as string
  }
  return { env, sqlite, send, person, company, invite, settle: () => Promise.all(pending) }
}

/** What the runtime hands a tool with each call. */
const CALL = { emit: () => undefined, userMessage: '' }

describe('the business part', () => {
  it('takes a bill from an editor to an owner’s approval, and says who has to act', async () => {
    const h = open()
    const owner = await h.person('owner')
    const editor = await h.person('editor')
    const id = await h.company(owner, 'Oak Books')
    const token = await h.invite(owner, id, 'editor@example.test', 'editor')
    expect((await editor.call(`/api/companies/${id}/tasks`)).status).toBe(404)
    expect((await editor.call(`/api/invites?token=${token}`)).body).toMatchObject({ status: 'pending', workspaceName: 'Oak Books' })
    expect((await editor.call('/api/invites/accept', { token })).body.workspaceId).toBe(id)

    const tasks = `/api/companies/${id}/tasks`
    const started = await editor.call(tasks, { kind: 'bill', requestId: 'request-1', input: { ...BILL, total: '1,420.00' } })
    const task = `${tasks}/${encodeURIComponent(started.body.task.id)}`
    expect(started.body.task).toMatchObject({ state: 'fixing', needsYou: true })
    expect((await editor.call(task)).body.details.problems).toEqual(['The lines add up to 1240.00 USD, but the bill says 1420.00 USD.'])

    const fixed = (await editor.call(task, { action: 'change', input: { ...BILL, version: 1 } })).body
    const [run] = fixed.task.waiting
    expect(run.payload).toMatchObject({ supplier: 'Northside Paper', totalCents: 124_000, version: 2 })
    const approve = { action: 'approve', runId: run.runId, payloadHash: run.payloadHash }
    expect((await editor.call(task, approve)).status).toBe(403)

    const done = (await owner.call(task, approve)).body
    expect(done.task).toMatchObject({ state: 'approved', open: false, needsYou: false })
    expect(done.task.verdict.evidence).toHaveLength(2)
    expect(h.sqlite.prepare('SELECT approved_by FROM bill').get()).toEqual({ approved_by: owner.id })
    expect((await editor.call(task, { action: 'change', input: { ...BILL, total: '1.00', version: 2 } })).status).toBe(422)
  })

  it('refuses an approval of figures that were corrected after they were shown', async () => {
    const h = open()
    const owner = await h.person('owner')
    const tasks = `/api/companies/${await h.company(owner, 'Oak Books')}/tasks`
    const { task: { id } } = (await owner.call(tasks, { kind: 'bill', requestId: 'request-1', input: BILL })).body as { task: { id: string } }
    const path = `${tasks}/${encodeURIComponent(id)}`
    const [shown] = (await owner.call(path)).body.task.waiting
    await owner.call(path, { action: 'change', input: { ...BILL, version: 1, total: '1,250.00', lines: [...BILL.lines, { what: 'Pallet', amount: '10' }] } })
    expect(await owner.call(path, { action: 'approve', runId: shown.runId, payloadHash: shown.payloadHash })).toMatchObject({ status: 404, body: { error: 'This action is no longer waiting.' } })
    expect(h.sqlite.prepare('SELECT approved_at, total_cents FROM bill').get()).toEqual({ approved_at: null, total_cents: 125_000 })
  })

  it('shows another company nothing: not its work, its files, its people or its chat answers', async () => {
    const h = open()
    const owner = await h.person('owner')
    const stranger = await h.person('stranger')
    const id = await h.company(owner, 'Oak Books')
    const other = await h.company(stranger, 'Pine Books')
    const kept = await h.send(`/api/companies/${id}/files?filename=bill.pdf`, {
      method: 'PUT', headers: { cookie: owner.cookie, 'content-type': 'application/pdf', 'x-upload-length': '4' }, body: 'data',
    })
    const { file } = await kept.json() as Json
    const { task } = (await owner.call(`/api/companies/${id}/tasks`, { kind: 'bill', requestId: 'request-1', input: { ...BILL, fileId: file.id } })).body
    const read = (path: string, who: { cookie: string }) => h.send(path, { headers: { cookie: who.cookie } })
    expect(await (await read(`/api/companies/${id}/files/${file.id}`, owner)).text()).toBe('data')

    for (const path of [`${id}/tasks`, `${id}/files/${file.id}`, `${other}/files/${file.id}`, `${other}/tasks/${encodeURIComponent(task.id)}`]) {
      expect((await read(`/api/companies/${path}`, stranger)).status, path).toBe(404)
    }
    expect((await stranger.call(`/api/members?workspaceId=${id}`)).status).toBe(404)
    expect((await stranger.call(`/api/companies/${other}/tasks`, { kind: 'bill', requestId: 'request-1', input: { ...BILL, fileId: file.id } })).status).toBe(422)
    expect((await stranger.call('/api/companies')).body.companies.map((company: Json) => company.name)).toEqual(['Pine Books'])

    const tool = (who: string, name: string) => productTools(h.env, who, 'turn-1').find((item) => item.name === name)!
    expect(await tool(stranger.id, 'list_work').run({}, CALL)).toMatchObject([{ company: 'Pine Books', work: [] }])
    expect(await tool(stranger.id, 'read_work').run({ companyId: id, id: task.id }, CALL)).toHaveProperty('error')
    expect(await tool(owner.id, 'list_work').run({}, CALL)).toMatchObject([{ company: 'Oak Books', needsYou: 1 }])
  })

  it('lets chat put a bill on file and gives it no way to approve', async () => {
    const h = open()
    const owner = await h.person('owner')
    await h.company(owner, 'Oak Books')
    const tools = productTools(h.env, owner.id, 'turn-1')
    expect(tools.map((tool) => tool.name)).toEqual(['list_work', 'read_work', 'add_bill'])
    const add = (input: object, callId: string) => tools[2]!.run({ ...input }, { ...CALL, callId })
    expect(await add(BILL, 'call-1')).toMatchObject({ state: 'Ready to approve', needsAPersonTo: 'Approve: Payment of this bill' })
    // The same call answered twice is one bill. The same paper in a second call is caught by the rule.
    await add(BILL, 'call-1')
    expect(h.sqlite.prepare('SELECT count(*) AS n FROM bill').get()).toEqual({ n: 1 })
    expect(await add(BILL, 'call-2')).toMatchObject({ details: { problems: [expect.stringContaining('Northside Paper NP-104 is already on file.')] } })
    expect(await add({ ...BILL, total: 'about a thousand' }, 'call-3')).toEqual({ error: 'Write the total as an amount, such as 120.50.' })
    // A model may call its first tool `call-1` again in the next turn. That is another bill.
    const later = productTools(h.env, owner.id, 'turn-2')[2]!
    expect(await later.run({ ...BILL, reference: 'NP-107' }, { ...CALL, callId: 'call-1' })).toMatchObject({ details: { bill: { reference: 'NP-107' } } })
  })

  it('refuses a write another site sends with the person’s cookie', async () => {
    const h = open()
    const owner = await h.person('owner')
    const response = await h.send('/api/companies', {
      method: 'POST', headers: { cookie: owner.cookie, origin: 'https://elsewhere.test', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Mine' }),
    })
    expect(response.status).toBe(403)
  })

  it('adds up in cents', () => {
    const bill: Bill = { id: '1', supplier: 'A', reference: '1', dueOn: '2027-01-01', currency: 'USD', totalCents: 30, fileId: null, version: 1, approvedAt: null,
      lines: [{ what: 'a', cents: 10 }, { what: 'b', cents: 20 }] }
    expect(billProblems(bill, null)).toEqual([])
    expect(billProblems({ ...bill, totalCents: 31 }, bill)).toHaveLength(2)
  })

  it('migrates the tables the installed task engine expects', () => {
    const h = open()
    const saved = h.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name LIKE 'agent_task%' AND sql IS NOT NULL ORDER BY name").all() as { sql: string }[]
    const flat = (sql: string) => sql.replace(/\s+/g, ' ')
    expect(saved.length).toBeGreaterThan(4)
    for (const { sql } of saved) expect(flat(TASKS_D1_SCHEMA_SQL)).toContain(flat(sql))
  })
})
