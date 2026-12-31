/**
 * Two people and one bill, on real SQLite, with the second person's step placed
 * at the exact moment it could do harm. Keep these when you replace the bill:
 * an approval holds only for what was shown, and no state is a dead end.
 */

import type { TaskPageData } from '@tangle-network/agent-app/tasks'
import { describe, expect, it } from 'vitest'
import type { BillDetails } from '../src/work/bill-rules'
import type { Member } from '../src/work/companies'
import { work } from '../src/work/index'
import { localD1 } from './d1'

const bill = (total: string, more: object = {}) => ({
  supplier: 'Northside Paper', reference: 'NP-104', dueOn: '2027-03-31', currency: 'USD', total, lines: [{ what: 'Paper', amount: total }], ...more,
})
const REPEAT = /Northside Paper NP-104 is already on file/
const APPROVES = /^UPDATE bill SET approved_at/
type Page = Omit<TaskPageData, 'details'> & { details: BillDetails; error?: string }

function open() {
  const { d1, sqlite, before } = localD1()
  sqlite.exec(`INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ('ana', 'ana', 'ana@example.test', 1, 0, 0);
    INSERT INTO organization (id, name, slug, created_by) VALUES ('org', 'Oak', 'oak', 'ana'); INSERT INTO company (id, organization_id, name) VALUES ('oak', 'org', 'Oak Books');
    INSERT INTO company_file (id, company_id, object_key, name, type, size, added_by, added_at) VALUES ('scan', 'oak', 'scan', 'scan.pdf', 'application/pdf', 1, 'ana', 0);`)
  const { routes } = work(d1)
  const member = (id: string, role: Member['role']): Member => ({ workspaceId: 'oak', companyName: 'Oak Books', role, user: { id, email: '' }, actor: { type: 'person', id } })
  const owner = member('ana', 'decide')
  const editor = member('bo', 'work')
  const call = async (who: Member, path: string, body?: object) => {
    const response = await routes.handle(new Request(`https://app.test/tasks${path}`, body && {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), who, { path })
    return { status: response.status, body: await response.json() as Page }
  }
  const read = async (id: string) => (await call(owner, `/${id}`)).body
  return {
    before, read,
    list: () => routes.inbox(owner),
    add: async (input: object, requestId: string) => call(editor, '', { kind: 'bill', requestId, input }),
    /** Press Approve on the figures this page shows. */
    approve: ({ task: { id, waiting: [run] } }: Page) => call(owner, `/${id}`, { action: 'approve', runId: run!.runId, payloadHash: run!.payloadHash }),
    /** Write other content into the approval that waits, without touching the bill. */
    revise: ({ task: { id, waiting: [run] } }: Page, payload: unknown) => call(owner, `/${id}`, { action: 'revise', runId: run!.runId, payloadHash: run!.payloadHash, payload }),
    /** Save a correction of the bill as this page shows it. */
    correct: (page: Page, input: object, who = editor) => call(who, `/${page.task.id}`, { action: 'change', input: { ...input, version: page.details.bill.version } }),
    decide: (id: string, action: string) => call(owner, `/${id}`, { action, note: 'Added twice' }),
    row: (id: string) => sqlite.prepare('SELECT total_cents AS cents, approved_at IS NOT NULL AS approved FROM bill WHERE id = ?').get(id),
  }
}
async function ready(h: ReturnType<typeof open>, requestId = 'request-a') {
  const { task } = (await h.add(bill('10.00'), requestId)).body
  return h.read(task.id)
}

describe('two people and one bill', () => {
  it('never approves 99.00 for someone who saw 10.00', async () => {
    const h = open()
    const shown = await ready(h)
    h.before(APPROVES, () => h.correct(shown, bill('99.00')))
    const { body } = await h.approve(shown)
    expect(h.row(shown.task.id)).toEqual({ cents: 9_900, approved: 0 })
    // The page asks again, with the figures as they are now, and says why.
    expect(body.task).toMatchObject({ state: 'approving', waiting: [{ payload: { totalCents: 9_900, version: 2 } }] })
    expect(body.history.map((line) => line.message).join()).toContain('This bill was corrected after these figures were shown.')
    expect((await h.approve(body)).body.task.state).toBe('approved')
    expect(h.row(shown.task.id)).toEqual({ cents: 9_900, approved: 1 })
  })

  it('never approves figures that were written into the approval and not into the bill', async () => {
    const h = open()
    const shown = await ready(h)
    const edited = { ...shown.task.waiting[0]!.payload as object, lines: [{ what: 'Paper', cents: 9_900 }], totalCents: 9_900 }
    expect((await h.revise(shown, edited)).status).toBe(200)
    const now = await h.read(shown.task.id)
    expect(now.task.waiting).toMatchObject([{ payload: { totalCents: 9_900, version: 1 }, blocked: expect.stringContaining('not the figures on file') }])
    expect(await h.approve(now)).toMatchObject({ status: 422, body: { error: expect.stringContaining('not the figures on file') } })
    expect(h.row(shown.task.id)).toEqual({ cents: 1_000, approved: 0 })
    // Correcting the bill itself is the way out.
    const { body } = await h.correct(now, bill('99.00'))
    expect((await h.approve(body)).body.task.state).toBe('approved')
    expect(h.row(shown.task.id)).toEqual({ cents: 9_900, approved: 1 })
  })

  it('never approves the same figures with another file behind them', async () => {
    const h = open()
    const shown = await ready(h)
    h.before(APPROVES, () => h.correct(shown, bill('10.00', { fileId: 'scan' })))
    const { body } = await h.approve(shown)
    expect(h.row(shown.task.id)).toEqual({ cents: 1_000, approved: 0 })
    expect(body.task.waiting).toMatchObject([{ payload: { fileId: 'scan' } }])
  })

  it('refuses a bill whose double was added since, and frees it when the double is stopped', async () => {
    const h = open()
    const a = await ready(h)
    const { task: b } = (await h.add(bill('10.00'), 'request-b')).body
    expect(await h.approve(a)).toMatchObject({ status: 422, body: { error: expect.stringMatching(REPEAT) } })
    expect(await h.read(a.task.id)).toMatchObject({ details: { twinId: b.id }, task: { waiting: [{ blocked: expect.stringMatching(REPEAT) }] } })
    await h.decide(b.id, 'cancel')
    expect((await h.approve(await h.read(a.task.id))).body.task.state).toBe('approved')
  })

  it('finds a double that lands in the moment before the approval is written, and lets the bill be corrected', async () => {
    const h = open()
    const a = await ready(h)
    h.before(APPROVES, () => h.add(bill('10.00'), 'request-b'))
    const { body } = await h.approve(a)
    expect(h.row(a.task.id)).toEqual({ cents: 1_000, approved: 0 })
    expect(body).toMatchObject({ task: { state: 'fixing' }, details: { problems: [expect.stringMatching(REPEAT)] } })
    expect((await h.correct(body, bill('10.00', { reference: 'NP-105' }))).body.task).toMatchObject({ state: 'approving', title: 'Northside Paper NP-105' })
  })

  it('keeps an approval when the double comes after it, and stops the double instead', async () => {
    const h = open()
    const a = await ready(h)
    let b: Page | undefined
    // The check that closes the work reads the row again. The double arrives before that read.
    h.before(APPROVES, () => { h.before(/^SELECT \* FROM bill/, async () => { b = (await h.add(bill('10.00'), 'request-b')).body }) })
    expect((await h.approve(a)).body.task.state).toBe('approved')
    expect((await h.read(b!.task.id)).task.state).toBe('fixing')
  })

  it('checks figures that were changed while it was checking', async () => {
    const h = open()
    h.before(/found\.\* FROM bill/, async () => {
      const [task] = (await h.list()).tasks
      await h.correct(await h.read(task!.id), bill('99.00', { total: '98.00' }))
    })
    const { task } = (await h.add(bill('10.00'), 'request-a')).body
    expect(await h.read(task.id)).toMatchObject({ task: { state: 'fixing' }, details: { problems: ['The lines add up to 99.00 USD, but the bill says 98.00 USD.'] } })
  })

  it('refuses the second of two corrections made from the same page', async () => {
    const h = open()
    const shown = await ready(h)
    expect((await h.correct(shown, bill('20.00'))).status).toBe(200)
    expect(await h.correct(shown, bill('30.00'))).toMatchObject({ status: 422, body: { error: expect.stringContaining('This bill was corrected since you opened it.') } })
    expect(h.row(shown.task.id)).toEqual({ cents: 2_000, approved: 0 })
  })

  it('goes on after the app stopped halfway through a correction', async () => {
    const h = open()
    const shown = await ready(h)
    h.before(/^UPDATE agent_task/, () => { throw new Error('The Worker stopped') })
    await expect(h.correct(shown, bill('99.00'))).rejects.toThrow('The Worker stopped')
    const now = await h.read(shown.task.id)
    expect(now.task.waiting[0]!.blocked).toContain('Check it again')
    expect((await h.correct(now, bill('99.00'))).body.task.waiting[0]!.payload).toMatchObject({ totalCents: 9_900 })
  })

  it('writes nothing on work that was stopped', async () => {
    const h = open()
    const shown = await ready(h)
    h.before(APPROVES, () => h.decide(shown.task.id, 'cancel'))
    await h.approve(shown)
    expect((await h.correct(shown, bill('99.00'))).status).toBe(422)
    expect(h.row(shown.task.id)).toEqual({ cents: 1_000, approved: 0 })
  })

  it('does not take a row for a repeat when its work was stopped or never started', async () => {
    const h = open()
    h.before(/^INSERT INTO agent_task/, () => { throw new Error('The Worker stopped') })
    await expect(h.add(bill('10.00'), 'request-a')).rejects.toThrow('The Worker stopped')
    const b = await ready(h, 'request-b')
    expect(b.task.state).toBe('approving')
    await h.decide(b.task.id, 'cancel')
    expect((await ready(h, 'request-c')).task.state).toBe('approving')
  })

  it('refuses a bill it could not keep whole, and keeps one that just fits', async () => {
    const h = open()
    const lines = (count: number, what = 'Paper') => bill(`${count}.00`, { lines: Array.from({ length: count }, () => ({ what, amount: '1.00' })) })
    expect(await h.add(lines(201), 'request-a')).toMatchObject({ status: 422, body: { error: expect.stringContaining('201 lines and 200 fit') } })
    expect(await h.add(lines(1, 'x'.repeat(301)), 'request-a')).toMatchObject({ status: 422, body: { error: expect.stringContaining('300 characters') } })
    const { task } = (await h.add(lines(200), 'request-a')).body
    expect(await h.read(task.id)).toMatchObject({ task: { state: 'approving' }, details: { bill: { totalCents: 20_000 } } })
  })

  it('says so when a repeated press carries other figures', async () => {
    const h = open()
    const { task } = (await h.add(bill('10.00'), 'request-a')).body
    expect((await h.add(bill('10.00'), 'request-a')).body.task.id).toBe(task.id)
    expect(await h.add(bill('99.00'), 'request-a')).toMatchObject({ status: 422, body: { error: expect.stringContaining('already on file with other figures') } })
  })
})
