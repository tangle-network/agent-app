/**
 * The plan routes, answered from recorded replies: the sign-in interface of
 * `/v1/model-credentials` with each vendor's own shape. The story calls it in
 * the page, and `scripts/prove-plan-connect.mjs` serves it over HTTP beside a
 * vendor page on another origin. No vendor, account or credential is involved.
 */

import type { ModelPlan, ModelPlanProvider, ModelPlansDocument } from '../../settings-react/model-plans'
import type { PlanSignIn } from '../../settings-react/plan-sign-in'
import { confirmWrite } from '../../web-react/async'

/** How a vendor behaves: it works, or it ends in one of the ways the row must explain. `late` opens long after the page says so.
 *  `stuck` never opens: the server ends it after `givesUpMs`, and the next one works. */
type VendorCase = 'works' | 'no-plan' | 'no-credit' | 'no-credit-code' | 'signed-out' | 'expires' | 'refused' | 'lost' | 'late' | 'stuck'

export interface PlansBackendOptions {
  /** The vendor's page for a sign-in. Without one, the vendor approves by itself after a while. */
  vendorPage?: (id: string, provider: string) => string
  cases?: Record<string, VendorCase>
  connected?: string[]
  /** The app's own consent has to come first. */
  consent?: string
  keys?: boolean
  globalKimi?: boolean
  /** Why one more plan, "Mystery Plan", can't be connected here. */
  off?: string
  /** What some vendors say before they are connected, or need first. */
  says?: Record<string, Pick<ModelPlanProvider, 'note' | 'runs' | 'first' | 'keyHint' | 'keyPage'>>
  /** Milliseconds the server takes to start a vendor's command. */
  startMs?: number
  /** Milliseconds after which the server ends a sign-in that does not open. */
  givesUpMs?: number
}

/** `renews` is the saved plan whose login it replaces. */
interface Open { signIn: PlanSignIn; at: number; approvedAt?: number; answer: string; renews?: string; stuck?: boolean }

/** In the order a server might keep them. The list puts the ones most people have first. */
const standard: ModelPlanProvider[] = [
  { id: 'amp', label: 'Amp', how: 'key' },
  { id: 'claude-subscription', label: 'Claude', account: 'Pro or Max', how: 'sign-in' },
  { id: 'codex', label: 'ChatGPT', account: 'Plus, Pro or Team', how: 'sign-in' },
  { id: 'cursor', label: 'Cursor', how: 'key' },
  { id: 'deepseek', label: 'DeepSeek', how: 'key' },
  { id: 'factory', label: 'Factory Droid', how: 'key' },
  { id: 'gemini', label: 'Gemini', how: 'sign-in' },
  { id: 'github-copilot', label: 'GitHub Copilot', account: 'Pro or Business', how: 'sign-in' },
  { id: 'grok', label: 'Grok', account: 'SuperGrok', how: 'sign-in' },
  { id: 'kimi-code', label: 'Kimi Code', account: 'Any membership', how: 'sign-in' },
  { id: 'minimax-coding-plan', label: 'MiniMax', how: 'key' },
  { id: 'opencode-go', label: 'OpenCode Go', how: 'key' },
  { id: 'opencode-zen', label: 'OpenCode Zen', how: 'key' },
  // Its own sign-in, and a key as the second way.
  { id: 'openrouter', label: 'OpenRouter', how: 'sign-in', keyPage: 'https://example.com/keys' },
  { id: 'vercel-ai-gateway', label: 'Vercel AI Gateway', how: 'key' },
  { id: 'zai-coding-plan', label: 'GLM Coding Plan', account: 'Lite, Pro or Max', how: 'key' },
]
const runs: Record<string, Pick<ModelPlan, 'models' | 'plan' | 'limits'>> = {
  'claude-subscription': { plan: 'Max', models: ['opus', 'sonnet', 'haiku'], limits: [{ label: 'this week', usedPercent: 38, resetsAt: '2026-03-06T09:00:00Z' }, { label: 'this session', usedPercent: 81 }] },
  codex: { plan: 'Plus', models: ['gpt-5.6-codex', 'gpt-5.6', 'gpt-5.5', 'gpt-5.5-mini'] },
  'kimi-code': { models: ['k3.1-pro'] },
  grok: { models: ['grok-5'] },
  'github-copilot': { models: ['gpt-5.6', 'sonnet'] },
  'zai-coding-plan': { plan: 'Pro', models: ['glm-5.4', 'glm-5.3'] },
}
const NEEDS_CODE = new Set(['codex', 'gemini', 'kimi-code', 'kimi-code-global', 'github-copilot']), HANDS_CODE = new Set(['claude-subscription', 'openrouter'])
const apiKeys: ModelPlanProvider[] = ['OpenAI', 'Anthropic', 'DeepSeek'].map(label => ({ id: 'key/' + label.toLowerCase(), label, kind: 'api-key', how: 'key' }))

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export function createPlansBackend(options: PlansBackendOptions = {}) {
  const { cases = {}, startMs = 900, givesUpMs = 90_000 } = options
  const providers: ModelPlanProvider[] = options.globalKimi
    ? [...standard, { id: 'kimi-code-global', label: 'Kimi outside mainland China', how: 'sign-in' }] : standard
  const open = new Map<string, Open>()
  /** The vendors that had a sign-in here. */
  const started = new Set<string>()
  const grants = new Map<string, Map<string, boolean>>()
  /** Every request, without what it carried: the proof counts them and checks nothing private is in a path. */
  const requests: string[] = []
  let count = 0, consented = !options.consent, selected: string | null = null
  const plan = (provider: string): ModelPlan => {
    const vendor = [...providers, ...apiKeys].find(item => item.id === provider)!
    const id = `plan_${String(++count).padStart(4, '0')}`
    grants.set(id, new Map([['disco', true], ['gtm', false]]))
    return { id, provider, displayName: vendor.label, kind: vendor.kind ?? 'subscription', scope: 'personal', canRevoke: true,
      createdAt: '2026-03-01T09:40:00Z', lastUsedAt: null, model: runs[provider]?.models?.[0], ...runs[provider] }
  }
  let plans: ModelPlan[] = (options.connected ?? []).map(plan)
  /** Saves a login: over the plan it renews, which keeps its id and its apps, or as one more plan. */
  function save(provider: string, renews?: string): string {
    if (renews) {
      plans = plans.map(item => item.id === renews ? { ...item, unavailableReason: undefined, reconnect: undefined } : item)
      return renews
    }
    const joined = plan(provider)
    plans = [...plans, joined]
    return joined.id
  }
  /** Why a login may not take the place of this plan's, if it names one. */
  function refusal(provider: string, renews: unknown): Response | undefined {
    if (renews === undefined) return undefined
    const held = plans.find(item => item.id === renews)
    if (!held) return json({ error: 'That plan is gone.' }, 404)
    if (held.provider !== provider) return json({ error: 'That plan is from another vendor.' }, 400)
    return held.reconnect === true ? undefined : json({ error: 'Another app connected this plan.' }, 403)
  }

  /** Moves a sign-in to where its clock and its vendor have brought it. */
  function settle(item: Open): PlanSignIn {
    const { signIn } = item, { provider } = signIn, how = cases[provider] ?? 'works', now = Date.now(), opensMs = how === 'late' ? 24_000 : startMs
    if (signIn.state === 'opening' && (how === 'no-credit' || how === 'no-credit-code') && now - item.at >= startMs)
      Object.assign(signIn, { state: 'failed', problem: { ...(how === 'no-credit' ? { said: 'Connecting Claude needs credit, because it opens a small sandbox.' } : { said: 'Claude can’t be connected yet.', code: 'CREDIT_EXHAUSTED' }), next: 'plan', url: 'https://example.com/billing' } })
    if (signIn.state === 'opening' && item.stuck && now - item.at >= givesUpMs)
      Object.assign(signIn, { state: 'failed', problem: { said: 'The sign-in could not be opened.', next: 'again' } })
    if (signIn.state === 'opening' && !item.stuck && now - item.at >= opensMs) {
      signIn.state = 'waiting'
      const code = NEEDS_CODE.has(provider) ? 'WDJB-' + String(1000 + open.size) : undefined
      signIn.open = { url: options.vendorPage?.(signIn.id, provider) ?? 'https://example.com/', ...(code && { code }), ...(HANDS_CODE.has(provider) && { wantsAnswer: true }) }
    }
    if (signIn.state === 'waiting' && how === 'expires' && now - item.at >= startMs + 3_000)
      Object.assign(signIn, { state: 'expired', problem: { said: 'The code ran out before it was used.', next: 'again' } })
    if (signIn.state === 'waiting' && !options.vendorPage && !signIn.open?.wantsAnswer && now - item.at >= startMs + 5_000) item.approvedAt ??= now
    if (signIn.state === 'waiting' && item.approvedAt && !signIn.open?.wantsAnswer) signIn.state = 'checking'
    if (signIn.state === 'checking' && item.approvedAt && now - item.approvedAt >= 900) {
      if (how === 'no-plan') Object.assign(signIn, { state: 'failed', problem: { said: 'That account has no paid plan.', next: 'plan', url: 'https://example.com/plans' } })
      else if (how === 'signed-out') Object.assign(signIn, { state: 'failed', problem: { said: 'You were signed out there.', next: 'open' } })
      else Object.assign(signIn, { state: 'connected', connection: { id: save(provider, item.renews) } })
    }
    return signIn
  }

  const page = (): ModelPlansDocument => ({
    // Who may sign in to a vendor is known only once the account is linked. Until then the server lists a key.
    plans, providers: [...providers.map(item => ({ ...item, ...(!consented && { how: 'key' as const }), ...options.says?.[item.id] })), ...options.keys ? apiKeys.map(item => ({ ...item, ...options.says?.[item.id] })) : [], ...options.off ? [{ id: 'mystery', label: 'Mystery Plan', off: options.off }] : []], selectedPlanId: selected,
    ...(options.consent && { personalSandbox: { connected: consented, connectHref: options.consent, connectFields: { returnTo: 'plan' } } }),
  })

  async function handle(path: string, init: { method?: string; body?: BodyInit | null } = {}): Promise<Response> {
    const method = init.method ?? 'GET'
    requests.push(method + ' ' + path)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    const [, id, answering] = /^\/sign-ins\/([\w-]+)(\/answer)?$/.exec(path) ?? []
    if (path === '' && method === 'GET') return json(page())
    if (path === '/selection') { selected = body.planId as string | null; return json({ selectedPlanId: selected }) }
    if (path === '/sign-ins') {
      const provider = String(body.provider)
      if (!consented) return json({ error: 'Link your Tangle account first.' }, 403)
      if (cases[provider] === 'refused') return json({ error: 'This sign-in can’t start right now.' }, 503)
      const refused = refusal(provider, body.connection), renews = body.connection as string | undefined
      if (refused) return refused
      const held = [...open.values()].find(item => item.signIn.provider === provider && item.renews === renews && !['connected', 'failed', 'expired'].includes(item.signIn.state))
      if (held) return json(settle(held))
      const signIn: PlanSignIn = { id: 'signin_' + ++count, provider, state: 'opening' }
      open.set(signIn.id, { signIn, at: Date.now(), answer: 'claude-' + count + '#proof', renews, stuck: cases[provider] === 'stuck' && !started.has(provider) })
      started.add(provider)
      return json(signIn, 201)
    }
    if (id) {
      const item = open.get(id)
      if (!item) return json({ error: 'This sign-in is over.' }, 404)
      if (method === 'DELETE') { open.delete(id); return json({ cancelled: true }) }
      if (cases[item.signIn.provider] === 'lost' && settle(item).state === 'waiting') return json({ error: 'Unavailable' }, 503)
      if (!answering) return json(settle(item))
      // Part of the code is refused, and the sign-in goes on waiting for all of it.
      if (options.vendorPage && String(body.text) !== item.answer && item.answer.startsWith(String(body.text)))
        return json({ error: 'That’s only part of the code. Copy all of it.' }, 400)
      if (String(body.text) !== item.answer && options.vendorPage) {
        item.signIn.problem = { said: 'That isn’t the code. Copy it again.', next: 'answer' }
        return json(item.signIn)
      }
      delete item.signIn.problem
      item.signIn.state = 'checking'
      item.approvedAt = Date.now()
      return json(item.signIn)
    }
    if (path === '' && method === 'POST') {
      if (!consented) return json({ error: 'Link your Tangle account first.' }, 403)
      const refused = refusal(String(body.provider), body.connection)
      if (refused) return refused
      if (String(body.key).length < 12) return json({ error: 'That isn’t a key. Copy it again.' }, 400)
      save(String(body.provider), body.connection as string | undefined)
      return json({ connected: true }, body.connection ? 200 : 201)
    }
    if (method === 'DELETE') { plans = plans.filter(item => '/' + item.id !== path); return json({ revoked: true }) }
    return json({ error: 'Not found' }, 404)
  }

  return {
    handle, requests,
    request: (path: string, init: RequestInit) => handle(path.replace(/^\/api\/model-plans/, ''), init),
    /** What the vendor's own page does when the person approves. */
    approve(id: string) { const item = open.get(id); if (item) item.approvedAt = Date.now() },
    answerOf: (id: string) => open.get(id)?.answer,
    codeOf: (id: string) => open.get(id)?.signIn.open?.code,
    consent() { consented = true },
    /** A login the vendor ended, or a plan that stopped answering, and where it can be renewed. Without a reason it still works. */
    end(provider: string, reason: string, reconnect: ModelPlan['reconnect'] | null = true) {
      plans = plans.map(item => item.provider === provider ? { ...item, unavailableReason: reason || undefined, reconnect: reconnect ?? undefined } : item)
    },
    apps: {
      read: async (planId: string) => [...grants.get(planId) ?? []].map(([id, allowed]) => ({ id, name: id === 'disco' ? 'Disco' : 'GTM', allowed })),
      set: async (planId: string, appId: string, allowed: boolean) => { grants.get(planId)?.set(appId, allowed); return confirmWrite(null) },
    },
  }
}
