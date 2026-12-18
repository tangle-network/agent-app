/**
 * Invite-accept surface for `/invite/:token`. Renders the invite state (valid /
 * invalid / already-accepted), handles the signed-out path (sign in or create
 * an account with the invited email), the email-mismatch path (switch account),
 * and the accept action. Callback-driven: the host supplies the resolved
 * `details` and `onAccept` / `onNavigate`, so this imports no app router or
 * fetch client. Styled with the shipped Tangle Quiet tokens (`var(--*)`).
 */

import { useLayoutEffect, useRef, useState } from 'react'
import type { InviteAcceptPageProps } from '../contracts'
import { BrandMark } from '../../web-react/brand-mark'

type Action = Parameters<InviteAcceptPageProps['onNavigate']>[0]['kind'] | 'accept' | 'verify'

/** Show an invitation and retry workspace navigation independently. Key this page by the route token. */
export function InviteAcceptPage(props: InviteAcceptPageProps) {
  const { currentUserEmail, inviteEmail, status, needsEmailVerification } = props.details
  return <Invitation key={JSON.stringify([currentUserEmail, inviteEmail, status, needsEmailVerification])} {...props} />
}

function Invitation({ details, onAccept, onNavigate, onResendVerification }: InviteAcceptPageProps) {
  const [accepted, setAccepted] = useState<{ workspaceId?: string } | null>(null)
  const [pending, setPending] = useState<Action | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [verificationSent, setVerificationSent] = useState(false)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [])

  // An unmounted route can still receive a membership receipt. Do not undo the
  // write or use the old receipt to move a different account into a workspace.
  async function run(action: Action) {
    if (active.current) return
    active.current = new AbortController()
    const { signal } = active.current
    setPending(action)
    setError(null)
    try {
      if (action === 'verify') {
        await onResendVerification?.()
        if (!signal.aborted) setVerificationSent(true)
        return
      }
      let workspaceId = accepted?.workspaceId
      if (action === 'accept') {
        const result = await onAccept()
        if (signal.aborted) return
        const id = result?.workspaceId
        workspaceId = typeof id === 'string' && id.trim() ? id : undefined
        setAccepted({ workspaceId })
        if (!workspaceId) return
        action = 'open-app'
        setPending(action)
      }
      await onNavigate(workspaceId ? { kind: 'open-app', workspaceId } : { kind: action }, signal)
    } catch (err) {
      if (signal.aborted) return
      if (action === 'accept') setError(err instanceof Error ? err.message : 'Couldn’t accept this invitation.')
      else if (action === 'open-app') setError('We couldn’t open the workspace. Try again.')
      else if (action === 'switch-account') setError('We couldn’t switch accounts. Try again.')
      else if (action === 'verify') setError('The verification email couldn’t be sent. Try again.')
      else setError('Couldn’t continue to sign in. Try again.')
    } finally {
      active.current = null
      if (!signal.aborted) setPending(null)
    }
  }

  const alert = error && <p role="alert" className="mb-4 text-sm text-[var(--text-danger)]">{error}</p>
  const primary = (action: Action, label: string) => (
    <PrimaryButton onClick={() => void run(action)} disabled={pending !== null}>{label}</PrimaryButton>
  )
  const open = primary('open-app', pending === 'open-app' ? 'Opening…' : 'Open workspace')

  if (details.status === 'invalid') {
    return (
      <Shell title="Invalid invitation" body="This link is invalid or already used. Ask the workspace admin to send a new one.">
        {alert}
        {primary('sign-in', 'Go to sign in')}
      </Shell>
    )
  }

  if (details.status === 'already-accepted') {
    return (
      <Shell title="Already accepted" body="This invitation has already been accepted.">
        {alert}
        {open}
      </Shell>
    )
  }

  if (details.status === 'expired') {
    return (
      <Shell title="Invitation expired" body="This invitation has expired. Ask the workspace admin to send a new one.">
        {alert}
        {primary('sign-in', 'Go to sign in')}
      </Shell>
    )
  }

  if (details.status === 'revoked') {
    return (
      <Shell title="Invitation revoked" body="This invitation has been revoked. Ask the workspace admin to send a new one.">
        {alert}
        {primary('sign-in', 'Go to sign in')}
      </Shell>
    )
  }

  const workspaceName = details.workspaceName ?? 'a workspace'
  const inviterPrefix = details.inviterName ? `${details.inviterName} invited you` : "You've been invited"
  const roleSuffix = details.role ? ` as ${details.role}` : ''

  if (!details.currentUserEmail) {
    return (
      <Shell title="You've been invited">
        <p className="mb-4 text-sm text-[var(--text-secondary)]">
          {inviterPrefix} to join <span className="font-medium text-[var(--text-primary)]">{workspaceName}</span>{roleSuffix}.
        </p>
        {details.inviteEmail && (
          <p className="mb-6 text-sm text-[var(--text-secondary)]">
            Sign in or create an account with{' '}
            <span className="font-medium text-[var(--text-primary)]">{details.inviteEmail}</span> to accept.
          </p>
        )}
        {alert}
        <div className="flex gap-2">
          {primary('sign-in', 'Sign in')}
          <SecondaryButton disabled={!!pending} onClick={() => void run('sign-up')}>Create account</SecondaryButton>
        </div>
      </Shell>
    )
  }

  if (accepted) {
    return (
      <Shell title="Invitation accepted">
        <p className="mb-4 text-sm text-[var(--text-secondary)]">
          You've joined <span className="font-medium text-[var(--text-primary)]">{workspaceName}</span>.
        </p>
        {alert}
        {open}
      </Shell>
    )
  }

  const emailMismatch = Boolean(
    details.inviteEmail &&
    details.inviteEmail.toLowerCase() !== details.currentUserEmail.toLowerCase(),
  )
  const needsVerification = Boolean(details.needsEmailVerification) && !emailMismatch
  const expiryLabel = details.expiresAt != null
    ? new Date(details.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : null

  return (
    <Shell title="Join workspace">
      <p className="mb-4 text-sm text-[var(--text-secondary)]">
        {inviterPrefix} to join <span className="font-medium text-[var(--text-primary)]">{workspaceName}</span>{roleSuffix}.
      </p>
      <p className="mb-4 text-sm text-[var(--text-secondary)]">
        Signed in as <span className="font-medium text-[var(--text-primary)]">{details.currentUserEmail}</span>
      </p>
      {expiryLabel && (
        <p className="mb-4 text-xs text-[var(--text-muted)]">This invitation expires on {expiryLabel}.</p>
      )}
      {emailMismatch && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-[var(--border-default)] px-4 py-2 text-sm text-[var(--text-warning)]"
        >
          This invitation was sent to <span className="font-medium">{details.inviteEmail}</span>. Switch to that account to accept it.
        </div>
      )}
      {needsVerification && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-[var(--border-default)] px-4 py-2 text-sm text-[var(--text-warning)]"
        >
          {verificationSent
            ? 'Verification email sent — check your inbox, then refresh this page to accept.'
            : 'Verify your email address before you can accept this invitation.'}
        </div>
      )}
      {alert}
      <div className="flex gap-2">
        {emailMismatch ? (
          primary('switch-account', 'Switch account')
        ) : needsVerification ? (
          onResendVerification ? (
            <PrimaryButton
              onClick={() => void run('verify')}
              disabled={!!pending || verificationSent}
            >
              {verificationSent ? 'Verification sent' : pending === 'verify' ? 'Sending…' : 'Resend verification email'}
            </PrimaryButton>
          ) : (
            primary('open-app', 'Open app')
          )
        ) : (
          primary('accept', pending === 'accept' ? 'Accepting…' : 'Accept invitation')
        )}
        <SecondaryButton disabled={!!pending} onClick={() => void run('open-app')}>Not now</SecondaryButton>
      </div>
    </Shell>
  )
}

function Shell({ title, body, children }: { title: string; body?: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-sm flex-col [overflow-wrap:anywhere]">
      <span className="mb-4 flex items-center gap-2 text-[var(--text-muted)]">
        <BrandMark size={22} className="shrink-0" />
        <span className="text-xs font-semibold uppercase tracking-[0.05em]">Tangle Teams</span>
      </span>
      <h1 className="mb-1 text-xl font-semibold tracking-tight text-[var(--text-primary)]">{title}</h1>
      {body && <p className="mb-6 text-sm text-[var(--text-secondary)]">{body}</p>}
      {children}
    </div>
  )
}

function PrimaryButton({ children, onClick, disabled }: { children: React.ReactNode; onClick(): void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="min-h-11 flex-1 rounded bg-[var(--brand-primary)] px-4 py-2 text-sm text-[hsl(var(--primary-foreground))] disabled:opacity-50"
    >
      {children}
    </button>
  )
}

function SecondaryButton({ children, onClick, disabled }: { children: React.ReactNode; onClick(): void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="min-h-11 shrink-0 rounded border border-[var(--border-default)] px-4 py-2 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
    >
      {children}
    </button>
  )
}
