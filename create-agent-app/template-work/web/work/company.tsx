import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Input, Label, PageHeader } from '@tangle-network/ui/primitives'
import { useAsyncResource } from '@tangle-network/agent-app/web-react/async'
import type { AgentWorkspaceIdentity } from '@tangle-network/agent-app/workspace-react'
import type { WorkspaceRole } from '@tangle-network/agent-app/teams'
import { json, post } from '../api'

export interface Company { id: string; name: string; role: WorkspaceRole }

const LAST = 'last-company'
const params = new URL(location.href).searchParams
export const viewHref = (view: string, query: Record<string, string> = {}) => `/?${new URLSearchParams({ view, ...query })}`

// The navigation and the page read the same list, once for each time the app is opened.
let reading: Promise<{ companies: Company[] }> | undefined
const readCompanies = () => reading ??= json<{ companies: Company[] }>('/api/companies').catch((cause: unknown) => { reading = undefined; throw cause })

/** The company the address names, then the last one opened, then the first. */
function openCompany(list: Company[]): Company | undefined {
  const asked = params.get('company')
  const last = localStorage.getItem(LAST)
  return asked ? list.find((company) => company.id === asked) : list.find((company) => company.id === last) ?? list[0]
}

/** What the shared navigation needs to show the open company, switch to another and make a new one. */
export function useCompanySwitcher(): AgentWorkspaceIdentity | null {
  const companies = useAsyncResource({ load: readCompanies })
  if (companies.status !== 'ready') return null
  const open = openCompany(companies.value.companies)
  const view = params.get('view') === 'people' ? 'people' : 'work'
  return open ? {
    id: open.id, name: open.name, noun: { singular: 'company', plural: 'companies' }, options: companies.value.companies,
    hrefForWorkspace: (company) => viewHref(view, { company }), createHref: viewHref('new-company'),
  } : null
}

function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-3xl pb-10">
      <div className="px-4 pt-6 sm:px-5"><PageHeader level={2} titleAs="h1" title={title} actions={actions} /></div>
      {children}
    </div>
  )
}

/** The first company, or one more. */
export function NewCompany() {
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name') ?? '')
    setBusy(true); setError('')
    try {
      const { company } = await json<{ company: Company }>('/api/companies', post({ name }))
      location.assign(viewHref('work', { company: company.id }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); setBusy(false) }
  }
  return (
    <Page title="Make a company">
      <form onSubmit={(event) => void submit(event)} className="grid max-w-md gap-3 p-4 sm:p-5">
        <p>Bills, files and people belong to a company, and only the people you invite see them. If a colleague already made yours, open the invitation link they sent you.</p>
        <Label htmlFor={id}>Company name</Label>
        <Input id={id} name="name" required maxLength={120} autoComplete="organization" disabled={busy} />
        {error && <p role="alert" className="text-sm text-[var(--surface-danger-text)]">{error}</p>}
        <Button type="submit" className="justify-self-start" disabled={busy}>{busy ? 'Making it…' : 'Make company'}</Button>
      </form>
    </Page>
  )
}

/** A page about the open company. Without one it asks for the first. */
export function CompanyPage({ title, action, children }: {
  title: string; action?(company: Company): ReactNode; children(company: Company): ReactNode
}) {
  const companies = useAsyncResource({ load: readCompanies })
  if (companies.status === 'error') return <p role="alert" className="p-4 text-sm sm:p-5">{companies.message} <Button type="button" variant="outline" size="sm" onClick={companies.retry}>Try again</Button></p>
  if (companies.status !== 'ready') return <p role="status" className="p-4 text-sm text-muted-foreground sm:p-5">Loading…</p>
  const open = openCompany(companies.value.companies)
  if (open) localStorage.setItem(LAST, open.id)
  else if (!params.has('company')) return <NewCompany />
  return (
    <Page title={title} actions={open && action?.(open)}>
      {open ? children(open) : <p role="alert" className="p-4 sm:p-5">
        You are not in this company. Ask the person who sent the link to invite you, or <a href={viewHref('work')} className="underline">open your own work</a>.
      </p>}
    </Page>
  )
}
