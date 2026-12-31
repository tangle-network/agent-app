import { useId, useRef, useState, type FormEvent } from 'react'
import { Button, Input, Label } from '@tangle-network/ui/primitives'
import type { TaskPageData } from '@tangle-network/agent-app/tasks'
import { FileText } from 'lucide-react'
import { amount, billInput, type Approval, type Bill, type BillDetails } from '../../src/work/bill-rules'
import { json } from '../api'

/** Everything a person can type about a bill. The server reads it again; this form decides nothing. */
export function BillForm({ bill, filesUrl, action, onSave, onCancel }: {
  bill?: Bill; filesUrl: string; action: string
  /** Rejects with the server's sentence. The same press repeated carries the same `requestId`. */
  onSave(input: Record<string, unknown>, requestId: string): Promise<void>
  onCancel?(): void
}) {
  const id = useId()
  // The bill as it was when the form opened. A newer one arriving meanwhile must not be saved over unread.
  const [start] = useState(() => bill && billInput(bill))
  const request = useRef(crypto.randomUUID())
  const stored = useRef<{ file: File; id: string } | null>(null)
  const [lines, setLines] = useState(() => (start?.lines ?? [{ what: '', amount: '' }]).map((line, key) => ({ key, ...line })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const change = (key: number, field: 'what' | 'amount', value: string) => setLines((now) => now.map((line) => line.key === key ? { ...line, [field]: value } : line))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = (name: string) => String(data.get(name) ?? '')
    const picked = data.get('file')
    const file = picked instanceof File && picked.size ? picked : null
    setBusy(true); setError('')
    try {
      if (file && stored.current?.file !== file) {
        const { file: kept } = await json<{ file: { id: string } }>(`${filesUrl}?filename=${encodeURIComponent(file.name)}`, {
          method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Upload-Length': String(file.size) },
        })
        stored.current = { file, id: kept.id }
      }
      await onSave({
        supplier: text('supplier'), reference: text('reference'), dueOn: text('dueOn'), currency: text('currency'), total: text('total'),
        lines: lines.map(({ what, amount: value }) => ({ what, amount: value })), fileId: (file && stored.current?.id) ?? start?.fileId ?? null,
        ...(start ? { version: start.version } : {}),
      }, request.current)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const field = (name: string, label: string, value: string | undefined, props: Record<string, unknown> = {}) => (
    <div className="grid gap-1.5"><Label htmlFor={id + name}>{label}</Label><Input id={id + name} name={name} defaultValue={value} required disabled={busy} {...props} /></div>
  )
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4 p-4 sm:p-5">
      <p className="text-sm text-muted-foreground">Copy every figure as the bill has it, even if it does not add up. The app says what is wrong.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('supplier', 'Supplier', start?.supplier)}
        {field('reference', 'Bill number', start?.reference)}
        {field('dueOn', 'Due', start?.dueOn, { type: 'date' })}
        {field('currency', 'Currency', start?.currency ?? 'USD', { maxLength: 3 })}
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Lines</legend>
        {lines.map((line, index) => (
          <div key={line.key} className="grid grid-cols-[minmax(0,1fr)_7rem_auto] items-center gap-2">
            <Input aria-label={`Line ${index + 1}, what it is for`} value={line.what} required disabled={busy} onChange={(event) => change(line.key, 'what', event.target.value)} />
            <Input aria-label={`Line ${index + 1}, amount`} value={line.amount} required inputMode="decimal" disabled={busy} onChange={(event) => change(line.key, 'amount', event.target.value)} />
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove line ${index + 1}`} disabled={busy || lines.length === 1} onClick={() => setLines((now) => now.filter((item) => item.key !== line.key))}>Remove</Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={busy} onClick={() => setLines((now) => [...now, { key: Math.max(...now.map((line) => line.key)) + 1, what: '', amount: '' }])}>Add a line</Button>
      </fieldset>
      {field('total', 'Total on the bill', start?.total, { inputMode: 'decimal' })}
      {field('file', start?.fileId ? 'Replace the file (optional)' : 'The bill itself, as a PDF or a photo (optional)', undefined, { type: 'file', required: false, accept: 'application/pdf,image/*' })}
      {error && <p role="alert" className="text-sm font-medium text-[var(--surface-danger-text)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : action}</Button>
        {onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  )
}

/** The figures with the file they came from, so both are read before anyone approves. */
export function BillFigures({ bill, file, filesUrl }: { bill: Approval; file: BillDetails['file']; filesUrl: string }) {
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <p>{bill.supplier}, bill {bill.reference}, due {bill.dueOn}</p>
        {file && file.id === bill.fileId
          ? <a href={`${filesUrl}/${file.id}`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 underline [overflow-wrap:anywhere]"><FileText aria-hidden className="size-4 shrink-0" />Open {file.name}</a>
          : <p className="py-2 text-sm text-muted-foreground">No file was added. Compare this with the supplier’s own copy.</p>}
      </div>
      <table aria-label={`Bill ${bill.reference}`} className="w-full tabular-nums">
        <tbody>
          {bill.lines.map((line, index) => <tr key={index} className="border-b border-border"><td className="py-2 pr-4 [overflow-wrap:anywhere]">{line.what}</td><td className="py-2 text-right">{amount(line.cents)}</td></tr>)}
          <tr className="font-semibold"><td className="py-2 pr-4">Total on the bill</td><td className="py-2 text-right">{amount(bill.totalCents)} {bill.currency}</td></tr>
        </tbody>
      </table>
    </div>
  )
}

/** Under the decision: what is wrong and what the person can do about it. The figures show here only when no approval above shows them. */
export function BillActions({ page: { task, role, details }, filesUrl, hrefFor, onSave }: {
  page: TaskPageData; filesUrl: string; hrefFor(taskId: string): string; onSave(input: Record<string, unknown>): Promise<void>
}) {
  const { bill, problems, twinId, file } = details as BillDetails
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [run] = task.waiting
  const canChange = role !== 'view' && task.open && !(bill.approvedAt && task.state !== 'fixing')
  // The other bill was stopped, the approval was declined, or a correction was saved and never checked.
  const canCheck = canChange && (run ? (run.payload as Approval).version !== bill.version : task.state === 'fixing' && !problems.length)
  if (run && !canChange && !twinId) return null

  async function check() {
    setBusy(true); setError('')
    try { await onSave(billInput(bill)) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  if (editing) return (
    <section aria-label="Correct the bill" className="border-t border-border">
      <BillForm bill={bill} filesUrl={filesUrl} action="Save the correction" onCancel={() => setEditing(false)} onSave={async (input) => { await onSave(input); setEditing(false) }} />
    </section>
  )
  return (
    <section aria-label="The bill" className="border-t border-border px-4 py-5 sm:px-5">
      {!run && problems.length > 0 && <ul className="grid gap-1 font-medium text-[var(--surface-warning-text)]">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
      {!run && <BillFigures bill={bill} file={file} filesUrl={filesUrl} />}
      {canCheck && !run && <p className="mt-4">The app finds nothing wrong with these figures. If they match the bill, check it again to ask for approval.</p>}
      {error && <p role="alert" className="mt-4 text-sm font-medium text-[var(--surface-danger-text)]">{error}</p>}
      <div className={`flex flex-wrap items-center gap-3 ${run ? '' : 'mt-4'}`}>
        {canCheck && <Button type="button" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check it again'}</Button>}
        {canChange && <Button type="button" variant="outline" disabled={busy} onClick={() => setEditing(true)}>Correct it</Button>}
        {twinId && <a href={hrefFor(twinId)} className="inline-flex min-h-11 items-center underline">Open the other bill</a>}
      </div>
    </section>
  )
}
