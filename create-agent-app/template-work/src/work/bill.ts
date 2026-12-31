/**
 * The one piece of work this app starts with: a supplier's bill goes on file,
 * code checks it, a person approves the exact figures, and the work closes when
 * the approval is on file. Replace it with your own; everything around it stays.
 */

import {
  defineTaskKind, TaskActionNotStarted, TaskInputError, type StartTask, type TaskActionHandlers, type TaskRecord, type TaskService,
} from '@tangle-network/agent-app/tasks'
import { billProblems, money, type Approval, type Bill, type BillDetails, type BillLine, type Figures } from './bill-rules'
import type { Member } from './companies'
import { findFile } from './files'

export const billKind = defineTaskKind({
  kind: 'bill',
  label: 'Supplier bill',
  initial: 'checking',
  states: {
    checking: { label: 'Checking the figures', enter: ['check'], on: { passed: 'approving', problems: 'fixing', corrected: 'checking' } },
    fixing: { label: 'Needs a correction', needsPerson: 'Correct this bill, or ask the supplier for a new one', on: { corrected: 'checking' } },
    // An approval that no longer holds goes back to the check, which asks for a correction or for a new approval.
    approving: { label: 'Ready to approve', enter: ['approve'], on: { 'approve:done': 'approved', 'approve:rejected': 'fixing', 'approve:failed': 'checking', corrected: 'checking' } },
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

/** What a person approves: every figure and the file, as they are on file now. */
const approvalOf = ({ supplier, reference, dueOn, currency, lines, totalCents, fileId, version }: Bill): Approval =>
  ({ supplier, reference, dueOn, currency, lines, totalCents, fileId, version })
const nameOf = (bill: Figures) => `${bill.supplier} ${bill.reference}`

/** Reads cents from "1,234.50". Money never passes through a float. */
function cents(value: unknown, field: string): number {
  const match = /^(-?)(\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim())
  if (!match) throw new TaskInputError(`Write ${field} as an amount, such as 120.50.`)
  const amount = Number(match[2]!.replaceAll(',', '')) * 100 + Number((match[3] ?? '').padEnd(2, '0'))
  return match[1] ? -amount : amount
}

/** A person and the chat agent both come through here, so both get the same refusals. */
async function readBill(DB: D1Database, companyId: string, input: Record<string, unknown>): Promise<Figures> {
  const text = (key: string, label: string, max = 200) => {
    const value = typeof input[key] === 'string' ? input[key].trim() : ''
    if (!value) throw new TaskInputError(`Add ${label}.`)
    if (value.length > max) throw new TaskInputError(`Shorten ${label} to ${max} characters.`)
    return value
  }
  const dueOn = text('dueOn', 'the due date')
  if (!/^\d{4}-\d\d-\d\d$/.test(dueOn) || new Date(`${dueOn}T00:00:00Z`).toJSON()?.slice(0, 10) !== dueOn) throw new TaskInputError('Write the due date as a day, such as 2027-03-31.')
  const currency = text('currency', 'the currency').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new TaskInputError('Write the currency as three letters, such as USD.')
  const lines = Array.isArray(input.lines) ? input.lines : []
  if (!lines.length) throw new TaskInputError('Add at least one line of the bill.')
  // Nothing is cut: figures that go missing without a word would make a right bill wrong.
  if (lines.length > 200) throw new TaskInputError(`This bill has ${lines.length} lines and 200 fit. Join some that belong together, so that the total stays the same.`)
  const fileId = typeof input.fileId === 'string' && input.fileId ? input.fileId : null
  if (fileId && !await findFile(DB, companyId, fileId)) throw new TaskInputError('That file is not in this company.')
  return {
    supplier: text('supplier', 'the supplier'), reference: text('reference', 'the bill’s number'), dueOn, currency,
    lines: lines.map((line: { what?: unknown; amount?: unknown }, index) => {
      const what = typeof line?.what === 'string' ? line.what.trim() : ''
      if (!what) throw new TaskInputError(`Say what line ${index + 1} is for.`)
      if (what.length > 300) throw new TaskInputError(`Shorten what line ${index + 1} is for to 300 characters.`)
      return { what, cents: cents(line.amount, `line ${index + 1}`) }
    }),
    totalCents: cents(input.total, 'the total'), fileId,
  }
}

interface BillRow {
  id: string; supplier: string; reference: string; due_on: string; currency: string; lines: string; total_cents: number; file_id: string | null; version: number; approved_at: number | null
}
const fromRow = (row: BillRow | null): Bill | null => row && {
  id: row.id, supplier: row.supplier, reference: row.reference, dueOn: row.due_on, currency: row.currency,
  lines: JSON.parse(row.lines) as BillLine[], totalCents: row.total_cents, fileId: row.file_id, version: row.version, approvedAt: row.approved_at,
}

const COLUMNS = ['supplier', 'reference', 'due_on', 'currency', 'lines', 'total_cents', 'file_id']
const valuesOf = (bill: Figures) => [bill.supplier, bill.reference, bill.dueOn, bill.currency, JSON.stringify(bill.lines), bill.totalCents, bill.fileId]

/** Whether these are the figures, the file and the version on file. An approval can be edited while it waits, so its version alone does not say so. */
function asFiled(bill: Bill, seen: unknown): boolean {
  const { version, ...figures } = (seen ?? {}) as Approval
  return bill.version === version && JSON.stringify(valuesOf(bill)) === JSON.stringify(valuesOf(figures))
}

/**
 * `other` is a second bill with the supplier and number of `bill`. One whose work was stopped does not count, unless it
 * was already approved. Nor does a row whose work never started.
 */
const TWIN = `bill other JOIN agent_task twin ON twin.id = other.id
  WHERE other.company_id = bill.company_id AND other.id <> bill.id
    AND other.supplier = bill.supplier COLLATE NOCASE AND other.reference = bill.reference COLLATE NOCASE
    AND (twin.state <> '${billKind.cancelledState}' OR other.approved_at IS NOT NULL)`

/**
 * The work's parts for one database, handed to the task service and its routes in `index.ts`.
 *
 * Between reading a bill and writing it, someone else can write. So each `UPDATE` below carries what it relies on in
 * its own `WHERE`, and no changed row means that no longer held. A check before the write only finds the words to say.
 */
export function billWork(DB: D1Database) {
  const get = async (task: TaskRecord) => {
    const bill = fromRow(await DB.prepare('SELECT * FROM bill WHERE id = ? AND company_id = ?').bind(task.id, task.workspaceId).first<BillRow>())
    if (!bill) throw new Error('The bill is missing')
    return bill
  }
  const findTwin = async (id: string) => fromRow(await DB.prepare(
    `SELECT found.* FROM bill JOIN bill found ON found.id = (SELECT other.id FROM ${TWIN} LIMIT 1) WHERE bill.id = ?`,
  ).bind(id).first<BillRow>())
  /** Why these figures cannot be approved now, or null. */
  const refusal = async (task: TaskRecord, seen: unknown): Promise<string | null> => {
    const bill = await get(task)
    if (bill.version !== (seen as Approval | null)?.version) return 'This bill was corrected after these figures were shown. Check it again, then approve what it says now.'
    if (!asFiled(bill, seen)) return 'These are not the figures on file. Correct the bill itself, then approve what it says.'
    return billProblems(bill, await findTwin(bill.id)).join(' ') || null
  }

  const actions: TaskActionHandlers = {
    check: async ({ task }) => {
      const found = billProblems(await get(task), await findTwin(task.id))
      return { summary: found.join(' ') || 'The figures add up and it is not a repeat.', event: found.length ? 'problems' : 'passed' }
    },
    approve: {
      prepare: async ({ task }) => approvalOf(await get(task)),
      run: async ({ task, payload, runId }) => {
        const bill = await get(task)
        const by = task.runs.find((run) => run.id === runId)?.approval?.by.id
        // One version is always the same figures, so they are compared here. What others can change is checked in the write.
        const saved = asFiled(bill, payload) && !billProblems(bill, null).length && (await DB.prepare(`UPDATE bill SET approved_at = ?, approved_by = ?
          WHERE id = ? AND version = ? AND approved_at IS NULL AND NOT EXISTS (SELECT 1 FROM ${TWIN})
            AND EXISTS (SELECT 1 FROM agent_task work WHERE work.id = bill.id AND work.state = 'approving')`)
          .bind(Date.now(), by ?? null, task.id, bill.version).run()).meta.changes
        if (!saved) {
          const now = await get(task)
          // An earlier attempt may have written it and lost its answer.
          const written = now.approvedAt !== null && asFiled(now, payload)
          if (!written) throw new TaskActionNotStarted(await refusal(task, payload) ?? 'This bill is no longer waiting for approval.', { retry: false })
        }
        return { summary: `${nameOf(bill)} is approved for payment.` }
      },
    },
    // Whether it was a repeat was settled in the write that approved it. A repeat added since is the one to stop.
    prove: async ({ task }) => {
      const bill = await get(task)
      const wrong = billProblems(bill, null)
      return { verdict: { met: true, gaps: bill.approvedAt ? wrong : [...wrong, 'Nobody has approved it.'], evidence: bill.approvedAt ? [
        ...(wrong.length ? [] : [{ criterion: 0, text: `${bill.lines.length} ${bill.lines.length === 1 ? 'line adds' : 'lines add'} up to ${money(bill.totalCents, bill.currency)}. No other bill had its number when it was approved.`, ref: bill.id }]),
        { criterion: 1, text: `Approved ${new Date(bill.approvedAt).toISOString().slice(0, 10)}.`, ref: bill.id },
      ] : [] } }
    },
  }

  return {
    actions,
    async start(input: Record<string, unknown>, member: Member, taskId: string): Promise<StartTask> {
      const bill = await readBill(DB, member.workspaceId, input)
      // A press that is repeated finds its own row. Until the work exists nobody has seen it, so the last figures count.
      await DB.prepare(`INSERT INTO bill (id, company_id, ${COLUMNS.join(', ')}) VALUES (?, ?, ${COLUMNS.map(() => '?').join(', ')})
        ON CONFLICT (id) DO UPDATE SET ${COLUMNS.map((column) => `${column} = excluded.${column}`).join(', ')}
        WHERE NOT EXISTS (SELECT 1 FROM agent_task work WHERE work.id = bill.id)`).bind(taskId, member.workspaceId, ...valuesOf(bill)).run()
      const kept = fromRow(await DB.prepare('SELECT * FROM bill WHERE id = ?').bind(taskId).first<BillRow>())!
      if (JSON.stringify(valuesOf(kept)) !== JSON.stringify(valuesOf(bill))) {
        throw new TaskInputError('This bill is already on file with other figures. Open it from the work list and correct it there.')
      }
      return {
        title: nameOf(bill), goal: 'This bill is right and approved for payment.',
        acceptance: ['The lines add up to the total and it is not a repeat', 'A person approved these figures'],
      }
    },
    /** Saves a correction of the version the person had open. In `fixing` it also takes an approval back, so that state always has a way out. */
    async change(task: TaskRecord, input: Record<string, unknown>, member: Member, service: TaskService): Promise<void> {
      const bill = await readBill(DB, member.workspaceId, input)
      const version = Number.isInteger(input.version) ? input.version as number : 0
      const saved = await DB.prepare(`UPDATE bill SET ${COLUMNS.map((column) => `${column} = ?`).join(', ')}, version = version + 1, approved_at = NULL, approved_by = NULL
        WHERE id = ? AND company_id = ? AND version = ? AND EXISTS (SELECT 1 FROM agent_task work
          WHERE work.id = bill.id AND work.completed_at IS NULL AND (bill.approved_at IS NULL OR work.state = 'fixing'))`)
        .bind(...valuesOf(bill), task.id, member.workspaceId, version).run()
      if (!saved.meta.changes) {
        const now = await get(task)
        throw new TaskInputError(now.approvedAt ? 'This bill is already approved, so its figures stay as they are.'
          : now.version !== version ? 'This bill was corrected since you opened it. Cancel, read what it says now, then make your change.'
            : 'This work was stopped, so its figures stay as they are.')
      }
      const moved = await service.dispatch(task.id, 'corrected', { idempotencyKey: `corrected.${version}`, title: nameOf(bill), actor: member.actor })
      if (!moved.succeeded) throw new TaskInputError(moved.error)
    },
    /** Asked when the approval is shown and again when it is pressed. `approve` asks once more in its write. */
    async blocked(task: TaskRecord, payload: unknown): Promise<string | null> {
      return payload === null ? null : refusal(task, payload)
    },
    async details(task: TaskRecord): Promise<BillDetails> {
      const bill = await get(task)
      const twin = bill.approvedAt || task.completedAt ? null : await findTwin(bill.id)
      const file = bill.fileId ? await findFile(DB, task.workspaceId, bill.fileId) : null
      return { bill, problems: bill.approvedAt ? [] : billProblems(bill, twin), twinId: twin?.id ?? null, file: file && { id: file.id, name: file.name } }
    },
  }
}
