import { useId, useRef, useState, type FormEvent } from 'react'
import { Button, Input, Label } from '@tangle-network/ui/primitives'
import type { Bill, BillDetails } from '../../src/work/bill-rules'
import { json } from '../api'

const amount = (cents: number) => (cents / 100).toFixed(2)

/** Everything a person can type about a bill. The server reads it again; this form decides nothing. */
export function BillForm({ bill, filesUrl, action, onSave, onCancel }: {
  bill?: Bill; filesUrl: string; action: string
  /** Rejects with the server's sentence. The same press repeated carries the same `requestId`. */
  onSave(input: Record<string, unknown>, requestId: string): Promise<void>
  onCancel?(): void
}) {
  const id = useId()
  const request = useRef(crypto.randomUUID())
  const stored = useRef<{ file: File; id: string } | null>(null)
  const [lines, setLines] = useState(() => (bill?.lines ?? [{ what: '', cents: null }]).map((line, key) => ({ key, what: line.what, amount: line.cents === null ? '' : amount(line.cents) })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const change = (key: number, field: 'what' | 'amount', value: string) => setLines((now) => now.map((line) => line.key === key ? { ...line, [field]: value } : line))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = (name: string) => String(data.get(name) ?? '')
    const file = data.get('file')
    setBusy(true); setError('')
    try {
      if (file instanceof File && file.size && stored.current?.file !== file) {
        const { file: kept } = await json<{ file: { id: string } }>(`${filesUrl}?filename=${encodeURIComponent(file.name)}`, {
          method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Upload-Length': String(file.size) },
        })
        stored.current = { file, id: kept.id }
      }
      await onSave({
        supplier: text('supplier'), reference: text('reference'), dueOn: text('dueOn'), currency: text('currency'), total: text('total'),
        lines: lines.map(({ what, amount: value }) => ({ what, amount: value })), fileId: stored.current?.id ?? bill?.fileId ?? null,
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
      <div className="grid gap-4 sm:grid-cols-2">
        {field('supplier', 'Supplier', bill?.supplier)}
        {field('reference', 'Bill number', bill?.reference)}
        {field('dueOn', 'Due', bill?.dueOn, { type: 'date' })}
        {field('currency', 'Currency', bill?.currency ?? 'USD', { maxLength: 3 })}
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
      {field('total', 'Total on the bill', bill && amount(bill.totalCents), { inputMode: 'decimal' })}
      {field('file', bill?.fileId ? 'Replace the file (optional)' : 'The bill itself, as a PDF or a photo (optional)', undefined, { type: 'file', required: false, accept: 'application/pdf,image/*' })}
      {error && <p role="alert" className="text-sm font-medium text-[var(--surface-danger-text)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : action}</Button>
        {onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  )
}

/** The bill on its page: what is wrong with it first, then the figures and the file they came from. */
export function BillView({ details: { bill, problems, file }, filesUrl, canChange, onSave }: {
  details: BillDetails; filesUrl: string; canChange: boolean; onSave(input: Record<string, unknown>): Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  return (
    <section aria-label="The bill" className="border-t border-border">
      {problems.length > 0 && <ul className="grid gap-1 px-4 pt-5 font-medium text-[var(--surface-warning-text)] sm:px-5">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
      {editing ? <BillForm bill={bill} filesUrl={filesUrl} action="Save the correction" onCancel={() => setEditing(false)} onSave={async (input) => { await onSave(input); setEditing(false) }} /> : (
        <div className="px-4 py-5 sm:px-5">
          <table className="w-full tabular-nums">
            <caption className="pb-2 text-left text-sm text-muted-foreground">{bill.supplier}, bill {bill.reference}, due {bill.dueOn}</caption>
            <tbody>
              {bill.lines.map((line, index) => <tr key={index} className="border-b border-border"><td className="py-2 pr-4 [overflow-wrap:anywhere]">{line.what}</td><td className="py-2 text-right">{amount(line.cents)}</td></tr>)}
              <tr className="font-semibold"><td className="py-2 pr-4">Total on the bill</td><td className="py-2 text-right">{amount(bill.totalCents)} {bill.currency}</td></tr>
            </tbody>
          </table>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {canChange && <Button type="button" variant="outline" onClick={() => setEditing(true)}>Correct it</Button>}
            {file && <a href={`${filesUrl}/${file.id}`} target="_blank" rel="noreferrer" className="text-sm underline [overflow-wrap:anywhere]">Open {file.name}</a>}
          </div>
        </div>
      )}
    </section>
  )
}
