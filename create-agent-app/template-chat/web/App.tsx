import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAsyncResource } from '@tangle-network/agent-app/web-react/async'
import { CopyReviewQueue } from './CopyReviewQueue'
import task from '../task.json'
import { CirclePlus, History, Inbox, KeyRound } from 'lucide-react'
import { DropdownMenuItem } from '@tangle-network/ui/primitives'
import { product } from './product'
import { AgentWorkspaceCompanion, AgentWorkspaceLayout } from '@tangle-network/agent-app/workspace-react'
import { LocalSessionHistoryPanel } from '@tangle-network/agent-app/web-react'
import { ApiAccess } from './ApiAccess'
import { Conversation } from './Conversation'
import { workspaceTools } from './workspace-tools'
import { pages, signInNote, useWorkspace } from './pages'
import { historyHref, json, listThreads, post, threadHref, type Session, type Thread } from './api'

const locationParams = new URL(location.href).searchParams
const initialThreadId = locationParams.get('threadId')
const view = locationParams.get('view')
const showApiAccess = !initialThreadId && view === 'api-access'
const showHistory = !initialThreadId && view === 'history'
const ownPage = initialThreadId ? undefined : pages.find((page) => page.view === view)

function Auth({ onAuthenticated }: { onAuthenticated: () => Promise<void> }) {
  const [signUp, setSignUp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const email = String(data.get('email') ?? '')
    setBusy(true); setError(null)
    try {
      await json(`/api/auth/sign-${signUp ? 'up' : 'in'}/email`, post({
        email, password: String(data.get('password') ?? ''), ...(signUp ? { name: email.split('@')[0] } : {}),
      }))
      await onAuthenticated()
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  return <main className="flex min-h-dvh items-center justify-center bg-background p-6">
    <form onSubmit={(event) => void submit(event)} className="w-full max-w-sm space-y-5 rounded-xl border border-border bg-card p-6">
      <p className="text-sm text-muted-foreground">{product.name}</p>
      <h1 className="text-2xl font-medium">{signUp ? 'Create your account' : 'Sign in'}</h1>
      {signInNote && <p className="text-sm">{signInNote}</p>}
      <label className="block text-sm">Email<input className="mt-2 w-full rounded-lg border border-input bg-background px-3 py-2" name="email" type="email" autoComplete="email" required disabled={busy} /></label>
      <label className="block text-sm">Password<input className="mt-2 w-full rounded-lg border border-input bg-background px-3 py-2" name="password" type="password" minLength={8} autoComplete={signUp ? 'new-password' : 'current-password'} required disabled={busy} /></label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <button className="w-full rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" disabled={busy}>{busy ? 'Signing in…' : 'Continue'}</button>
      <button type="button" className="text-sm text-muted-foreground underline" disabled={busy} onClick={() => { setSignUp(!signUp); setError(null) }}>{signUp ? 'Have an account? Sign in' : 'No account? Sign up'}</button>
    </form>
  </main>
}

function Workspace({ session }: { session: Session }) {
  const access = useAsyncResource({
    enabled: task.review, deps: [session.user.id],
    load: ({ signal }) => json<{ inbox: boolean; canShare: boolean }>('/api/reviews/access', { signal }),
  })
  const canReview = access.status === 'ready' && access.value.inbox
  const showInbox = task.review && !initialThreadId &&
    (view === 'reviews' || (!view && (canReview || access.status === 'loading')))
  const newHref = canReview ? '/?view=new' : '/'
  const workspace = useWorkspace()
  const [threads, setThreads] = useState<Thread[]>([])
  const [loaded, setLoaded] = useState(false)
  const [activeId, setActiveId] = useState(initialThreadId)
  const [error, setError] = useState<string | null>(null)
  const refreshThreads = useCallback(async () => {
    setThreads(await listThreads()); setLoaded(true)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void listThreads(controller.signal).then((rows) => { setThreads(rows); setLoaded(true) }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => controller.abort()
  }, [])
  async function logout() {
    try { await json('/api/auth/sign-out', post({})); location.reload() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }
  return <AgentWorkspaceLayout
    product={product}
    workspace={workspace}
    navItems={[
      ...(canReview ? [{ id: 'reviews', label: 'Review inbox', icon: Inbox, href: '/?view=reviews' }] : []),
      ...pages.filter((page) => page.icon).map((page) => ({ id: page.view, label: page.label, icon: page.icon!, href: `/?view=${page.view}` })),
      { id: 'new', label: 'New thread', icon: CirclePlus, href: newHref },
    ]}
    profileMenuItems={<DropdownMenuItem onSelect={() => location.assign('/?view=api-access')}>
      <KeyRound aria-hidden />API access
    </DropdownMenuItem>}
    sessions={{ icon: History, href: historyHref, hrefForSession: threadHref, sessions: threads,
      totalCount: threads.length, activeSessionId: activeId }}
    activeId={ownPage ? ownPage.view : showInbox ? 'reviews' : showApiAccess ? 'api-access' : showHistory ? 'history' : activeId ? undefined : 'new'}
    user={session.user} settingsHref={null} onLogout={() => void logout()}
    contentClassName="flex h-full min-h-0 flex-col overflow-hidden" defaultRailCollapsed={false}
    prewarm={{ url: '/api/chat/prewarm' }}>
    {error && <div role="alert" className="p-4 text-sm text-destructive">{error} <button className="underline" onClick={() => location.reload()}>Reload</button></div>}
    {access.status === 'error' && <p role="alert" className="p-3 text-sm">Couldn’t check review access. <button className="underline" onClick={access.retry}>Retry</button></p>}
    <div className="min-h-0 min-w-0 flex-1">
    {ownPage ? <div className="h-full min-h-0 overflow-y-auto"><ownPage.Page session={session} /></div>
      : showInbox ? canReview ? <CopyReviewQueue /> : <p role="status" className="p-6">{access.status === 'loading' ? 'Checking access…' : 'Review inbox unavailable.'}</p>
      : showApiAccess ? <ApiAccess /> : showHistory ? loaded ? (
        <div className="h-full min-h-0">
          <LocalSessionHistoryPanel sessions={threads} hrefForSession={threadHref} newSessionHref={newHref} emptyTitle="No conversations yet" />
        </div>
      ) : <p role="status" className="p-6">Loading History…</p>
      : <AgentWorkspaceCompanion tabs={workspaceTools} persistenceKey={`workspace:${session.user.id}:tools`}><Conversation canShare={access.status === 'ready' ? access.value.canShare : null} initialThreadId={initialThreadId} onThread={setActiveId} onChanged={refreshThreads} /></AgentWorkspaceCompanion>}
    </div>
  </AgentWorkspaceLayout>
}

export function App() {
  const [session, setSession] = useState<Session | null>()
  const [error, setError] = useState<string | null>(null)
  const loadSession = useCallback(async () => {
    const next = await json<Session | null>('/api/auth/get-session')
    setSession(next?.user ? next : null); setError(null)
  }, [])
  useEffect(() => { void loadSession().catch((cause) => setError(String(cause))) }, [loadSession])
  if (session === undefined) return <main className="p-6">{error
    ? <p role="alert">{error} <button className="underline" onClick={() => void loadSession().catch((cause) => setError(String(cause)))}>Retry session</button></p>
    : <p role="status">Loading your workspace…</p>}</main>
  return session ? <Workspace session={session} /> : <Auth onAuthenticated={loadSession} />
}
