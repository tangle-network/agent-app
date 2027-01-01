import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, SettingsNote, SettingsSection } from '@tangle-network/ui/primitives'
import { providerSource } from './connection-editor'
import { useAsyncResource } from '../web-react/async/use-async-resource'
import { confirmSettingResponse } from './setting-outcome'
import { InferenceConnectionPicker } from './inference-connection-picker'
import { PlanSignInError, type PlanSignIn, type PlanSignInClient } from './plan-sign-in'
import { PlanRows, PlanRowsLoading, type PlanApps, type PlanErrand } from './plan-rows'

/** Public account metadata only. A key or a login is sent once and never read back. */
export interface ModelPlan {
  id: string
  provider: string
  displayName: string
  kind?: 'subscription' | 'api-key'
  scope: 'personal' | 'workspace'
  createdAt: string
  lastUsedAt: string | null
  canRevoke: boolean
  /** Why it stopped, in one sentence. Unset while it works. */
  unavailableReason?: string
  /** True when its login can be renewed here, or the address of the page that can renew it. Its row offers that once it stopped. */
  reconnect?: true | string
  model?: string
  models?: string[]
  /** What the vendor calls the plan on this account: "Max", "Plus". */
  plan?: string
  /** What is used of the plan's own limits, only when the vendor says so. `label` ends the sentence "62% left …": "this week". */
  limits?: { label: string; usedPercent: number; resetsAt?: string }[]
  usage?: { label: string; value: string }[]
}
export interface ModelPlanProvider {
  id: string
  label: string
  kind?: 'subscription' | 'api-key'
  /** How the person connects it: the vendor's own sign-in, or a key they copy from the vendor. Unset reads as a key. */
  how?: 'sign-in' | 'key'
  /** Which account it takes, under the name: "Pro or Max". */
  account?: string
  /** The vendor's page where the person makes the key. */
  keyPage?: string
  /** What to copy, in the vendor's words, where a key is not what it is called: "The token that claude setup-token prints". */
  keyHint?: string
  /** One sentence to read before it is connected, such as the vendor's own condition. It never blocks. */
  note?: string
  /** What it runs here, where that is not everything: "Runs your plays. Not chats yet." It stands on the row, before the press. */
  runs?: string
  /** Why it can't be connected here at all: "Not in Disco yet". It is listed last and can't be pressed, so nobody looks for it in vain. */
  off?: string
  /** What the person has to do before it can be connected. The link takes the place of the button. */
  first?: { said: string; label: string; href: string }
}
export interface ModelPlansDocument {
  plans: ModelPlan[]
  warning?: string
  inheritedPlanId?: string | null
  inheritedModel?: string | null
  selectedModel?: string | null
  selectedPlanId: string | null
  /** The person's Sandbox account holds their plans. When it is not linked, a press on Connect opens `connectHref` first,
   *  or posts `connectFields` there when the server names them. */
  personalSandbox?: { connected: boolean; connectHref?: string; connectFields?: Record<string, string> }
  providers: ModelPlanProvider[]
}
type ModelPlanMutation = 'connect' | 'select' | 'revoke'
type PlanRequest = (path: string, init: RequestInit) => Promise<Response>
const SAME_ORIGIN = { credentials: 'same-origin', mode: 'same-origin' } as const

/** A model plan selection belongs to the signed-in account. Reads after every write confirm its persisted value. */
export function useModelPlans({ endpoint = '/api/model-plans', connectionsPath = '', enabled = true, refreshOnFocus = false, request, windowRequest = request ? undefined : SAME_ORIGIN, creditHref, load }: {
  endpoint?: string; enabled?: boolean; refreshOnFocus?: boolean
  /** Where connections live under the endpoint, for a server that keeps them apart from its sign-ins: "/connections". */
  connectionsPath?: string
  /** A stable, same-origin app transport can enforce the open workspace on reads and writes. It passes the signal on, which ends a read that hangs. */
  request?: PlanRequest
  /**
   * How the small window of a sign-in asks these routes by itself, when a phone has stopped the page behind it. An app with
   * a `request` of its own says so here, where plain credentials are enough for them. Without it the window waits for the page.
   */
  windowRequest?: { credentials?: RequestCredentials; mode?: RequestMode; headers?: Record<string, string> }
  /** Where a person adds credit, for a sign-in that needs some. */
  creditHref?: string
  /** Reads the document for a server that answers it in parts. Keep it stable. */
  load?: (signal: AbortSignal) => Promise<ModelPlansDocument>
} = {}) {
  const send = request ?? fetch
  const [pending, setPending] = useState<ModelPlanMutation | null>(null)
  const [error, setError] = useState('')
  const read = useMemo(() => async (signal: AbortSignal) => {
    if (load) return load(signal)
    const response = await send(endpoint, {
      signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    })
    if (!response.ok) throw new Error('Your plans didn’t load.')
    const data = await response.json() as ModelPlansDocument
    if (!Array.isArray(data.plans) || !Array.isArray(data.providers)) throw new Error('Your plans couldn’t be read.')
    return data
  }, [endpoint, send, load])
  const state = useAsyncResource<ModelPlansDocument>({ enabled, deps: [read], isEmpty: () => false, load: ({ signal }) => read(signal) })
  useEffect(() => {
    if (!enabled || !refreshOnFocus) return
    window.addEventListener('focus', state.retry)
    return () => window.removeEventListener('focus', state.retry)
  }, [enabled, refreshOnFocus, state.retry])
  const mutate = async (action: ModelPlanMutation, method: string, path: string, body?: Record<string, unknown>) => {
    setPending(action)
    setError('')
    try {
      // A credential must never follow a redirect or leave the application's origin.
      const result = await confirmSettingResponse(send(endpoint + path, {
        method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
        ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }))
      if (result.succeeded) state.retry()
      // The plan's own row says why it was not connected.
      else if (action !== 'connect') setError(result.message)
      return result
    } finally { setPending(null) }
  }
  const signIn = useMemo(() => signInClient(endpoint, send), [endpoint, send])
  // A read after a write keeps the last list on screen instead of blanking it. Another account's list never stays.
  const kept = useRef<{ read: typeof read; value: ModelPlansDocument } | null>(null)
  if (state.status === 'ready') kept.current = { read, value: state.value }
  else if (state.status !== 'loading') kept.current = null
  const data = state.status === 'ready' ? state.value : kept.current?.read === read ? kept.current.value : null
  return {
    state, data, selected: data?.plans.find(plan => plan.id === data.selectedPlanId), pending, error, read, signIn, creditHref,
    windowAsk: windowRequest && typeof window !== 'undefined' ? { url: new URL(endpoint + '/sign-ins', window.location.href).href, init: windowRequest } : undefined,
    /** With `connection` the key takes the place of that saved plan's, which keeps its id. */
    connect: (provider: string, displayName: string, key: string, model?: string, connection?: string) =>
      mutate('connect', 'POST', connectionsPath, { provider, displayName, key, ...(model ? { model } : {}), ...(connection ? { connection } : {}) }),
    select: (planId: string | null, model?: string) => mutate('select', 'PUT', '/selection', { planId, ...(model ? { model } : {}) }),
    revoke: (id: string) => mutate('revoke', 'DELETE', connectionsPath + '/' + encodeURIComponent(id)),
  }
}

/** The sign-in routes beside the plans: POST /sign-ins, GET and DELETE /sign-ins/:id, POST /sign-ins/:id/answer. */
function signInClient(endpoint: string, request: PlanRequest): PlanSignInClient {
  async function call(method: string, path: string, body?: Record<string, unknown>, signal?: AbortSignal) {
    const response = await request(endpoint + '/sign-ins' + path, {
      method, signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const answer = await response.json().catch(() => null) as (PlanSignIn & { error?: string | { message?: string } }) | null
    if (response.ok) return answer
    const said = typeof answer?.error === 'string' ? answer.error : answer?.error?.message
    throw new PlanSignInError(said ?? '', response.status)
  }
  async function signIn(method: string, path: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<PlanSignIn> {
    const answer = await call(method, path, body, signal)
    if (!answer || typeof answer.id !== 'string' || typeof answer.state !== 'string') throw new PlanSignInError('', 502)
    return answer
  }
  return {
    start: (provider, signal, connection) => signIn('POST', '', { provider, ...(connection && { connection }) }, signal),
    read: (id, signal) => signIn('GET', '/' + encodeURIComponent(id), undefined, signal),
    answer: (id, text) => signIn('POST', '/' + encodeURIComponent(id) + '/answer', { text }),
    cancel: async id => { await call('DELETE', '/' + encodeURIComponent(id)) },
  }
}

type Plans = ReturnType<typeof useModelPlans>
const scopeLabel = (plan: ModelPlan) => plan.scope === 'workspace' ? 'Workspace' : 'Personal'
const providerLabel = (plan: ModelPlan, data: ModelPlansDocument) => data.providers.find(item => item.id === plan.provider)?.label ?? plan.provider

export function ModelPlanPicker({ plans, manageHref, computeNotice }: { plans: Plans; manageHref?: string; computeNotice?: string }) {
  const mixed = plans.data?.providers.some(provider => provider.kind === 'api-key')
  const labelText = manageHref ? (mixed ? 'Inference connection' : 'Model subscription') : 'Use for conversations'
  const { state, data } = plans
  if (!data) return state.status === 'error'
    ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">{state.message}<Button type="button" variant="ghost" size="sm" onClick={state.retry}>Try again</Button></div>
    : <p role="status" className="text-sm text-muted-foreground">Loading subscriptions…</p>
  const inherited = data.plans.find(plan => plan.id === data.inheritedPlanId)
  const defaultLabel = data.inheritedPlanId === undefined ? 'App default'
    : inherited ? 'Account default · ' + inherited.displayName + (data.inheritedModel ? ' · ' + data.inheritedModel : '') : 'Account default'
  if (!data.plans.length && !data.selectedPlanId && !manageHref && !data.warning && !computeNotice && !plans.error) return null
  return <div className="grid min-w-0 gap-2">
    {(data.plans.length > 0 || data.selectedPlanId || manageHref) && <InferenceConnectionPicker label={labelText} defaultLabel={defaultLabel} disabled={!!plans.pending}
      value={data.selectedPlanId ? { connectionId: data.selectedPlanId, model: data.selectedModel ?? undefined } : null}
      manage={manageHref && <a className="text-sm underline" href={manageHref} target="_blank" rel="noreferrer">{mixed ? 'Manage connections' : 'Manage subscriptions'}</a>}
      connections={data.plans.map(plan => ({ id: plan.id, label: plan.displayName,
        icon: providerSource({id: plan.provider, label: providerLabel(plan, data), kind: plan.kind}).icon, model: plan.model, models: plan.models, unavailableReason: plan.unavailableReason,
        description: [scopeLabel(plan), providerLabel(plan, data), plan.model].filter(Boolean).join(' · ') }))}
      onChange={choice => void plans.select(choice?.connectionId ?? null, choice?.model)}/>}
    {data.warning && <SettingsNote tone="warning" role="status">{data.warning}</SettingsNote>}
    {computeNotice && <p className="text-sm text-muted-foreground">{computeNotice}</p>}
    {plans.error && <p role="alert" className="text-sm text-destructive">{plans.error}</p>}
  </div>
}

/** The plans, without a card around them: for a dialog, or a page that draws its own. `adding` leaves out the ones already
 *  connected, where another list on the page shows those. `only` is the row of one saved plan, for such a list. `keepOrder` leaves
 *  the choices in the order the app lists them. Unset, the ones most people have come first. */
export function ConnectPlans({ plans, apps, errand, adding, only, keepOrder }: { plans: Plans; apps?: PlanApps; errand?: PlanErrand; adding?: boolean; only?: string; keepOrder?: boolean }) {
  const { state, data } = plans
  if (data) return <PlanRows plans={plans} data={data} apps={apps} errand={errand} adding={adding} only={only} keepOrder={keepOrder}/>
  if (state.status !== 'error') return <PlanRowsLoading/>
  return <div role="alert" className="flex flex-wrap items-center gap-2 py-3 text-sm">{state.message}
    <Button type="button" variant="outline" size="sm" onClick={state.retry}>Try again</Button></div>
}

/** The settings card: every plan, and below them which one conversations use, where the server keeps such a choice. */
export function ModelPlansSection({ plans, title = 'Plans', computeNotice, apps, errand, choose = true }: {
  plans: Plans; title?: string; computeNotice?: string; apps?: PlanApps; errand?: PlanErrand
  /** False where nothing chooses a plan for conversations. */
  choose?: boolean
}) {
  const { data } = plans
  return <SettingsSection id="subscriptions" title={title}>
    <div className="grid min-w-0 gap-4 px-5 pb-4 @max-[34rem]/settings-section:px-4">
      <ConnectPlans plans={plans} apps={apps} errand={errand}/>
      {data?.warning && !choose && <p role="status" className="text-sm text-muted-foreground">{data.warning}</p>}
      {data && choose && (data.plans.length > 0 || data.warning) && <ModelPlanPicker plans={plans} computeNotice={data.plans.length ? computeNotice : undefined}/>}
    </div>
  </SettingsSection>
}
