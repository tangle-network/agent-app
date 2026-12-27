/**
 * The one piece of work this app starts with: a supplier's bill goes on file,
 * code checks it, a person approves the exact figures, and the work closes when
 * the approval is on file. Replace it with your own; everything around it stays.
 */

import {
  defineTaskKind, TaskActionNotStarted, TaskInputError, type StartTask, type TaskActionHandlers, type TaskRecord, type TaskService,
} from '@tangle-network/agent-app/tasks'
import { billProblems, money, type Bill, type BillDetails, type BillLine } from './bill-rules'
import type { Member } from './companies'
import { findFile } from './files'

export const billKind = defineTaskKind({
  kind: 'bill',
  label: 'Supplier bill',
  initial: 'checking',
  states: {
    checking: { label: 'Checking the figures', enter: ['check'], on: { passed: 'approving', problems: 'fixing' } },
    fixing: { label: 'Needs a correction', needsPerson: 'Correct this bill, or ask the supplier for a new one', on: { corrected: 'checking' } },
    approving: { label: 'Ready to approve', enter: ['approve'], on: { 'approve:done': 'approved', 'approve:rejected': 'fixing', corrected: 'checking' } },
    approved: { label: 'Approved for payment', terminal: 'succeeded' },
  },
  actions: {
    check: { label: 'Check the figures' },
    // A repeat writes the same approval again, so an unanswered attempt is safe to retry.
    approve: { label: 'Payment of this bill', external: true, onUnknown: 'retry' },
    prove: { label: 'Check the approval is on file' },
  },
  verify: { action: 'prove', unmet: 'fixing' },
})

/** What a person approves: every figure, as it is on file now. */
const approvalOf = (bill: Bill) => ({
  supplier: bill.supplier, reference: bill.reference, dueOn: bill.dueOn, total: money(bill.totalCents, bill.currency),
  lines: bill.lines.map((line) => `${line.what}: ${money(line.cents, bill.currency)}`).join('\n'),
})
const sameApproval = (payload: unknown, bill: Bill) => JSON.stringify(payload) === JSON.stringify(approvalOf(bill))

/** Reads cents from "1,234.50". Money never passes through a float. */
function cents(value: unknown, field: string): number {
  const match = /^(-?)(\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim())
  if (!match) throw new TaskInputError(`Write ${field} as an amount, such as 120.50.`)
  const amount = Number(match[2]!.replaceAll(',', '')) * 100 + Number((match[3] ?? '').padEnd(2, '0'))
  return match[1] ? -amount : amount
}

/** A person and the chat agent both come through here, so both get the same refusals. */
async function readBill(DB: D1Database, companyId: string, id: string, input: Record<string, unknown>): Promise<Bill> {
  const text = (key: string, label: string, max = 200) => {
    const value = typeof input[key] === 'string' ? input[key].trim() : ''
    if (!value || value.length > max) throw new TaskInputError(`Add ${label}.`)
    return value
  }
  const dueOn = text('dueOn', 'the due date')
  if (!/^\d{4}-\d\d-\d\d$/.test(dueOn) || new Date(`${dueOn}T00:00:00Z`).toJSON()?.slice(0, 10) !== dueOn) throw new TaskInputError('Write the due date as a day, such as 2027-03-31.')
  const currency = text('currency', 'the currency').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new TaskInputError('Write the currency as three letters, such as USD.')
  const lines = Array.isArray(input.lines) ? input.lines.slice(0, 200) : []
  if (!lines.length) throw new TaskInputError('Add at least one line of the bill.')
  const fileId = typeof input.fileId === 'string' && input.fileId ? input.fileId : null
  if (fileId && !await findFile(DB, companyId, fileId)) throw new TaskInputError('That file is not in this company.')
  return {
    id, supplier: text('supplier', 'the supplier'), reference: text('reference', 'the bill’s number'), dueOn, currency,
    lines: lines.map((line: { what?: unknown; amount?: unknown }, index) => {
      const what = typeof line?.what === 'string' ? line.what.trim().slice(0, 300) : ''
      if (!what) throw new TaskInputError(`Say what line ${index + 1} is for.`)
      return { what, cents: cents(line.amount, `line ${index + 1}`) }
    }),
    totalCents: cents(input.total, 'the total'), fileId, approvedAt: null,
  }
}

interface BillRow {
  id: string; supplier: string; reference: string; due_on: string; currency: string; lines: string; total_cents: number; file_id: string | null; approved_at: number | null
}
const fromRow = (row: BillRow | null): Bill | null => row && {
  id: row.id, supplier: row.supplier, reference: row.reference, dueOn: row.due_on, currency: row.currency,
  lines: JSON.parse(row.lines) as BillLine[], totalCents: row.total_cents, fileId: row.file_id, approvedAt: row.approved_at,
}

/** The work's parts for one database, handed to the task service and its routes in `index.ts`. */
export function billWork(DB: D1Database) {
  const load = async (companyId: string, id: string) =>
    fromRow(await DB.prepare('SELECT * FROM bill WHERE id = ? AND company_id = ?').bind(id, companyId).first<BillRow>())
  const get = async (task: TaskRecord) => {
    const bill = await load(task.workspaceId, task.id)
    if (!bill) throw new Error('The bill is missing')
    return bill
  }
  const problems = async (task: TaskRecord, bill: Bill) => billProblems(bill, fromRow(await DB.prepare(
    'SELECT * FROM bill WHERE company_id = ? AND id <> ? AND supplier = ? COLLATE NOCASE AND reference = ? COLLATE NOCASE LIMIT 1',
  ).bind(task.workspaceId, bill.id, bill.supplier, bill.reference).first<BillRow>()))

  const actions: TaskActionHandlers = {
    check: async ({ task }) => {
      const found = await problems(task, await get(task))
      return { summary: found.join(' ') || 'The figures add up and it is not a repeat.', event: found.length ? 'problems' : 'passed' }
    },
    approve: {
      prepare: async ({ task }) => approvalOf(await get(task)),
      run: async ({ task, payload, runId }) => {
        const bill = await get(task)
        if (!sameApproval(payload, bill)) throw new TaskActionNotStarted('The bill changed after it was approved.')
        const by = task.runs.find((run) => run.id === runId)?.approval?.by.id
        await DB.prepare('UPDATE bill SET approved_at = ?, approved_by = ? WHERE id = ? AND approved_at IS NULL').bind(Date.now(), by ?? null, bill.id).run()
        return { summary: `${bill.supplier} ${bill.reference} is approved for payment.` }
      },
    },
    prove: async ({ task }) => {
      const bill = await get(task)
      const found = await problems(task, bill)
      return { verdict: { met: true, gaps: bill.approvedAt ? found : [...found, 'Nobody has approved it.'], evidence: [
        ...(found.length ? [] : [{ criterion: 0, text: `${bill.lines.length} lines add up to ${money(bill.totalCents, bill.currency)}.`, ref: bill.id }]),
        ...(bill.approvedAt ? [{ criterion: 1, text: `Approved ${new Date(bill.approvedAt).toISOString().slice(0, 10)}.`, ref: bill.id }] : []),
      ] } }
    },
  }

  return {
    actions,
    async start(input: Record<string, unknown>, member: Member, taskId: string): Promise<StartTask> {
      const bill = await readBill(DB, member.workspaceId, taskId, input)
      await DB.prepare('INSERT INTO bill (id, company_id, supplier, reference, due_on, currency, lines, total_cents, file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
        .bind(taskId, member.workspaceId, bill.supplier, bill.reference, bill.dueOn, bill.currency, JSON.stringify(bill.lines), bill.totalCents, bill.fileId).run()
      return {
        title: `${bill.supplier} ${bill.reference}`, goal: 'This bill is right and approved for payment.',
        acceptance: ['The lines add up to the total and it is not a repeat', 'A person approved these figures'],
      }
    },
    async change(task: TaskRecord, input: Record<string, unknown>, member: Member, service: TaskService): Promise<void> {
      const bill = await readBill(DB, member.workspaceId, task.id, input)
      const saved = await DB.prepare('UPDATE bill SET supplier = ?, reference = ?, due_on = ?, currency = ?, lines = ?, total_cents = ?, file_id = ? WHERE id = ? AND company_id = ? AND approved_at IS NULL')
        .bind(bill.supplier, bill.reference, bill.dueOn, bill.currency, JSON.stringify(bill.lines), bill.totalCents, bill.fileId, task.id, member.workspaceId).run()
      if (!saved.meta.changes) throw new TaskInputError('This bill is already approved, so its figures stay as they are.')
      const moved = await service.dispatch(task.id, 'corrected', { idempotencyKey: `corrected.${task.revision}`, actor: member.actor })
      if (!moved.succeeded) throw new TaskInputError(moved.error)
    },
    /** Asked when the approval is shown and again when it is pressed. */
    async blocked(task: TaskRecord, payload: unknown): Promise<string | null> {
      return payload === null || sameApproval(payload, await get(task)) ? null : 'The figures changed. Save the correction again to check them.'
    },
    async details(task: TaskRecord): Promise<BillDetails> {
      const bill = await get(task)
      const file = bill.fileId ? await findFile(DB, task.workspaceId, bill.fileId) : null
      return { bill, problems: bill.approvedAt ? [] : await problems(task, bill), file: file && { id: file.id, name: file.name } }
    },
  }
}
