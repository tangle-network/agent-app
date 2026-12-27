import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Input, Label, PageHeader } from '@tangle-network/ui/primitives'
import { useAsyncResource } from '@tangle-network/agent-app/web-react/async'
import type { WorkspaceRole } from '@tangle-network/agent-app/teams'
import { json, post } from '../api'

export interface Company { id: string; name: string; role: WorkspaceRole }

const LAST = 'last-company'
const params = new URL(location.href).searchParams
export const viewHref = (view: string, query: Record<string, string>) => `/?${new URLSearchParams({ view, ...query })}`

function NewCompany({ onMade }: { onMade(company: Company): void }) {
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name') ?? '')
    setBusy(true); setError('')
    try { onMade((await json<{ company: Company }>('/api/companies', post({ name }))).company) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); setBusy(false) }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid max-w-sm gap-3 p-4 sm:p-5">
      <Label htmlFor={id}>Company name</Label>
      <Input id={id} name="name" required maxLength={120} autoComplete="organization" disabled={busy} />
      {error && <p role="alert" className="text-sm text-[var(--surface-danger-text)]">{error}</p>}
      <Button type="submit" className="justify-self-start" disabled={busy}>{busy ? 'Making it…' : 'Make company'}</Button>
    </form>
  )
}

/** Resolves which company a page is about: the address, then the last one opened, then the first. */
export function CompanyPage({ title, view, action, children }: {
  title: string; view: string; action?(company: Company): ReactNode; children(company: Company): ReactNode
}) {
  const companies = useAsyncResource({ load: ({ signal }) => json<{ companies: Company[] }>('/api/companies', { signal }) })
  if (companies.status === 'error') return <p role="alert" className="p-4 text-sm sm:p-5">{companies.message} <Button type="button" variant="outline" size="sm" onClick={companies.retry}>Try again</Button></p>
  if (companies.status !== 'ready') return <p role="status" className="p-4 text-sm text-muted-foreground sm:p-5">Loading…</p>
  const list = companies.value.companies
  const asked = params.get('company')
  const last = localStorage.getItem(LAST)
  const open = asked ? list.find((company) => company.id === asked) : list.find((company) => company.id === last) ?? list[0]
  const go = (company: Company) => { localStorage.setItem(LAST, company.id); location.assign(viewHref(view, { company: company.id })) }
  if (open) localStorage.setItem(LAST, open.id)
  return (
    <main className="mx-auto w-full max-w-3xl pb-10">
      <div className="px-4 pt-6 sm:px-5"><PageHeader level={2} titleAs="h1" title={title} actions={open && action?.(open)} /></div>
      {list.length > 1 && <nav aria-label="Companies" className="flex flex-wrap gap-2 px-4 py-2 sm:px-5">
        {list.map((company) => <Button key={company.id} type="button" size="sm" variant={company.id === open?.id ? 'outline' : 'ghost'} aria-current={company.id === open?.id ? 'true' : undefined} onClick={() => go(company)}>{company.name}</Button>)}
      </nav>}
      {list.length === 1 && open && <p className="px-4 text-sm text-muted-foreground sm:px-5">{open.name}</p>}
      {open ? children(open)
        : asked ? <p role="alert" className="p-4 sm:p-5">You are not in this company. Ask the person who sent the link to invite you.</p>
          : <NewCompany onMade={go} />}
    </main>
  )
}
