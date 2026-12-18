/**
 * The `/invite/:token` route body: `InviteAcceptPage` wired to the members
 * API's accept route and the product's sign-in and app paths. The host passes
 * the loader's `details`, the token from the route params, and its router's
 * `navigate`.
 */

import type { InviteAcceptDetails } from '../contracts'
import { InviteAcceptPage } from './InviteAcceptPage'

/** Props for the invite-token route page. */
export interface InviteTokenPageProps {
  details: InviteAcceptDetails
  token: string
  navigate: (path: string) => void
  /** POST `{ token }` here; responds `{ workspaceId }` or `{ error }`. Defaults to `/api/invites/accept`. */
  acceptUrl?: string
  /** Sign-in route; the page appends `?redirect=/invite/<token>`. Defaults to `/login`. */
  signInPath?: string
  /** Sign-up route; defaults to `signInPath`. */
  signUpPath?: string
  /** Sign-out endpoint for switching accounts. Defaults to `/api/auth/sign-out`. */
  signOutUrl?: string
  /** Optional product account chooser. When provided, changing accounts skips the sign-out POST. */
  switchAccountPath?: (returnTo: string) => string
  /** Where an accepted member lands. Defaults to `/app/<workspaceId>`, or `/app` without one. */
  appPath?: (workspaceId: string | undefined) => string
}

/** Accept a route invitation through the members API and open the confirmed workspace. */
export function InviteTokenPage(props: InviteTokenPageProps) {
  const {
    details,
    token,
    navigate,
    acceptUrl = '/api/invites/accept',
    signInPath = '/login',
    signUpPath = signInPath,
    signOutUrl = '/api/auth/sign-out',
    switchAccountPath,
    appPath = (workspaceId) => (workspaceId ? `/app/${workspaceId}` : '/app'),
  } = props
  const back = `/invite/${encodeURIComponent(token)}`
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md">
        <InviteAcceptPage
          key={token}
          details={details}
          onAccept={async () => {
            const res = await fetch(acceptUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token }),
            })
            const data = (await res.json().catch(() => null)) as { success?: boolean; workspaceId?: unknown; error?: unknown } | null
            if (!res.ok || data?.success === false || data?.error || typeof data?.workspaceId !== 'string' || !data.workspaceId.trim()) {
              throw new Error(typeof data?.error === 'string' && data.error ? data.error : 'We couldn’t confirm this invitation. Check your workspace before trying again.')
            }
            return { workspaceId: data.workspaceId }
          }}
          onNavigate={async (target, signal) => {
            if (target.kind === 'sign-in') return navigate(`${signInPath}?redirect=${back}`)
            if (target.kind === 'sign-up') return navigate(`${signUpPath}?redirect=${back}`)
            if (target.kind === 'switch-account') {
              if (switchAccountPath) return navigate(switchAccountPath(back))
              const res = await fetch(signOutUrl, { method: 'POST', credentials: 'same-origin', signal })
              if (!res.ok) throw new Error('Could not switch accounts')
              if (signal?.aborted) return
              return navigate(`${signInPath}?redirect=${encodeURIComponent(back)}`)
            }
            return navigate(appPath(target.workspaceId))
          }}
        />
      </div>
    </div>
  )
}
