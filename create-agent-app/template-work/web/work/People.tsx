import { useCallback, useEffect, useState } from 'react'
import { MembersSection } from '@tangle-network/agent-app/settings-react'
import { InviteAcceptPage, type InviteAcceptDetails, type MemberView } from '@tangle-network/agent-app/teams-react'
import type { WorkspaceRole } from '@tangle-network/agent-app/teams'
import { confirmJson, confirmResponse, useAsyncResource, type MutationOutcome } from '@tangle-network/agent-app/web-react/async'
import { json, post, type Session } from '../api'
import { CompanyPage, viewHref, type Company } from './company'

function Members({ company, session }: { company: Company; session: Session }) {
  const [people, setPeople] = useState<{ members: MemberView[]; currentRole: WorkspaceRole }>()
  const [error, setError] = useState('')
  // The list stays up while it is read again, so a new invitation link stays open to copy.
  const reload = useCallback(() => json<{ members: MemberView[]; currentRole: WorkspaceRole }>(`/api/members?workspaceId=${encodeURIComponent(company.id)}`)
    .then(setPeople, (cause: unknown) => setError(String(cause))), [company.id])
  useEffect(() => { void reload() }, [reload])
  if (error) return <p role="alert" className="p-4 sm:p-5">{error}</p>
  if (!people) return <p role="status" className="p-4 text-sm text-muted-foreground sm:p-5">Loading…</p>
  const send = (method: string, body: object) => fetch('/api/members', { ...post({ workspaceId: company.id, ...body }), method, credentials: 'same-origin' })
  const saved = async (response: Promise<Response>): Promise<MutationOutcome<unknown>> => {
    const outcome = await confirmResponse(await response)
    if (outcome.succeeded) void reload()
    return outcome
  }
  return (
    <div className="p-4 sm:p-5">
      <MembersSection members={people.members} currentRole={people.currentRole} currentUserId={session.user.id} noun="company" delivery="link"
        description="Owners and admins approve. Editors prepare. Viewers read."
        onChangeRole={(input) => saved(send('PATCH', input))} onRemove={(input) => saved(send('DELETE', input))}
        onInvite={async (input) => confirmJson(await send('POST', input), (body) => {
          void reload()
          return { inviteUrl: location.origin + viewHref('invite', { token: (body as { inviteToken: string }).inviteToken }) }
        })} />
    </div>
  )
}

export function People({ session }: { session: Session }) {
  return <CompanyPage title="People" view="people">{(company) => <Members company={company} session={session} />}</CompanyPage>
}

/** The page an invitation link opens. Signing in or up first keeps the address, so it comes back here. */
export function Invite() {
  const token = new URL(location.href).searchParams.get('token') ?? ''
  const details = useAsyncResource({ load: ({ signal }) => json<InviteAcceptDetails>(`/api/invites?token=${encodeURIComponent(token)}`, { signal }) })
  if (details.status === 'error') return <p role="alert" className="p-6">{details.message}</p>
  if (details.status !== 'ready') return <p role="status" className="p-6">Loading the invitation…</p>
  return (
    <div className="mx-auto max-w-md p-6">
      <InviteAcceptPage key={token} details={details.value}
        onAccept={() => json<{ workspaceId: string }>('/api/invites/accept', post({ token }))}
        onNavigate={async (target) => {
          if (target.kind === 'open-app') return location.assign(viewHref('work', target.workspaceId ? { company: target.workspaceId } : {}))
          await json('/api/auth/sign-out', post({}))
          location.reload()
        }} />
    </div>
  )
}
