/**
 * Model catalogue from the Tangle Router.
 *
 * Chat-capable routeable rows are deduped, ranked, and marked when they are a
 * current family. The router owns routeability. Known launch dates fill gaps
 * in its response. Every other routeable model stays searchable. A routeable
 * model the router cannot serve right now stays listed with the reason.
 */
import { sha256Hex } from '../crypto/digest'

export interface RouterModel {
  id: string
  name?: string
  description?: string
  release_date?: string
  released_at?: string
  _provider?: string
  provider?: string
  pricing?: { prompt?: string | null; completion?: string | null }
  context_length?: number
  architecture?: {
    modality?: string
    input_modalities?: string[]
    output_modalities?: string[]
  }
  supported_parameters?: string[]
  /** `reasoning_effort` values the model accepts, low to high. */
  reasoning_effort_values?: string[]
  /** Whether a request can be served now, and the router's stable code for why not. */
  availability?: { status?: string; reason?: string }
  routeability?: {
    status?: string
    routeable?: boolean
    provider?: string
    endpoints?: {
      chat_completions?: {
        status?: string
        routeable?: boolean
      }
    }
  }
}

/** Define the structure and capabilities of a catalog item with optional pricing and feature flags */
export interface CatalogModel {
  id: string
  name: string
  provider: string
  /** The brand that made the model when it differs from the host in
   *  `provider` (fal serves Seedance, Kling and Veo). The picker draws this
   *  brand's logo when present; `provider` still groups and searches. */
  maker?: string
  /** API host when the Router serves the model through someone other than
   *  `provider`. GLM 5.3 stays `zai`; Together is `servedBy`. */
  servedBy?: string
  description?: string
  /** Router-supplied or vendor-verified release date; never inferred from an id. */
  releaseDate?: string
  contextLength?: number
  pricing?: { prompt?: string; completion?: string }
  /** What one generation produces. Text when absent. */
  output?: 'text' | 'image' | 'video' | 'audio' | 'speech'
  /** USD for one unit of output, for media models: one image, one second of
   *  video, one minute of audio, or 1,000 characters of speech. */
  outputPrice?: { usd: number; unit: 'image' | 'second' | 'minute' | '1k_chars' }
  /** Whose plan or key pays for it, when the person's balance doesn't, such as "Your plan" or the
   *  name the person gave it. A list says it where the price stands and shows no price. */
  paidBy?: string
  /** An example of the model's output (an image, or a video poster frame). */
  previewUrl?: string
  /** One line on what the model is for, shown under its name. */
  capability?: string
  /** Whether the model can be sent now. Absent means available. The composer
   *  menu shows an unavailable model with its reason and does not let it be
   *  chosen; a form may save one, because it can be available when it runs. */
  status?: 'available' | 'limited' | 'unavailable'
  /** Why a limited or unavailable model is so, in words a person can act on. */
  statusReason?: string
  supportsTools: boolean
  supportsReasoning: boolean
  /** Effort values the model accepts, low to high. Absent when the Router does not state them. */
  reasoningEfforts?: string[]
  featured: boolean
}

/** Define a catalog containing models with a default ID and fetch timestamp */
export interface ModelCatalog {
  defaultModelId: string | null
  fetchedAt: string
  models: CatalogModel[]
}

/** Display order. Unlisted providers sort after these, alphabetically. */
const PROVIDER_TIER: string[] = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'deepseek',
  'moonshot',
  'zai',
  'mistral',
  'groq',
  'nvidia',
  'cohere',
  'cerebras',
]

/** Router aliases that are one provider in a user-facing catalogue. */
function normalizeProvider(provider: string): string {
  const normalized = provider.toLowerCase()
  if (normalized === 'moonshotai') return 'moonshot'
  if (normalized === 'z-ai') return 'zai'
  if (normalized === 'x-ai') return 'xai'
  if (normalized === 'mistralai') return 'mistral'
  return normalized
}

/** Resolve provider metadata across router response versions. */
function providerForModel(model: RouterModel): string {
  const declared = model._provider ?? model.provider ?? model.routeability?.provider
  if (declared) return normalizeProvider(declared)

  const id = normalizeModelId(model.id).toLowerCase()
  if (/^claude-/.test(id)) return 'anthropic'
  if (/^(?:gpt-|o\d)/.test(id)) return 'openai'
  if (/^gemini-/.test(id)) return 'google'
  if (/^grok-/.test(id)) return 'xai'
  if (/^deepseek-/.test(id)) return 'deepseek'
  if (/^kimi-/.test(id)) return 'moonshot'
  if (/^glm-/.test(id)) return 'zai'
  if (/^mistral/.test(id)) return 'mistral'
  return 'unknown'
}

/** Canonical router-facing id: "provider/model". Pickers display, products
 *  persist, and turns send this form. The prefix is the RAW router provider
 *  ('moonshotai/kimi-k2'), never the normalized display alias, so the id is a
 *  live router entry that validation admits. */
export function canonicalRouterModelId(model: Pick<RouterModel, 'id' | '_provider' | 'provider' | 'routeability'>): string {
  if (model.id.includes('/')) return model.id
  const raw = model._provider ?? model.provider ?? model.routeability?.provider
  return raw ? `${raw}/${model.id}` : model.id
}

/** Whether a turn can use the model now. A default, a fallback or a harness switch picks only among these. */
export function isModelAvailable(model: Pick<CatalogModel, 'status'>): boolean {
  return model.status !== 'unavailable'
}

/** What a customer reads beside a model the router cannot serve now or that keeps refusing, from the router's stable reason codes. One menu line each. */
function unavailableReason(model: RouterModel): string | undefined {
  if (model.availability?.status === 'degraded' && model.availability.reason === 'provider_rate_limit') return 'Busy right now, may refuse'
  if (!isHeld(model)) return undefined
  switch (model.availability?.reason) {
    case 'provider_quota_exhausted':
    case 'accounts_refused':
      return 'Out of capacity right now'
    case 'daily_budget_used':
      return 'Used up for today, back at 00:00 UTC'
    case 'provider_key_invalid':
    case 'provider_account_suspended':
      return 'Provider connection down right now'
    default:
      return 'Not answering right now'
  }
}

/**
 * Routeable by configuration, and refused at present. The Router marks these two reasons `degraded`, and still refuses
 * every request. `internal_share_used` is not one: only Tangle's own keys are refused, and an app may read the list
 * for its customers with such a key.
 */
function isHeld({ availability }: RouterModel): boolean {
  return availability?.status === 'unavailable' ||
    availability?.reason === 'accounts_refused' || availability?.reason === 'daily_budget_used'
}

/** A short, varied first screen. All other routeable entries remain searchable. */
export const MAX_RECOMMENDED_MODELS = 8

/** Non-chat endpoints that pollute the router list (matched on normalized id). */
const EXCLUDED_ID = /(embedding|tts|transcribe|whisper|audio|realtime|image|lyria|sora|dall-e|moderation|content-safety|search-preview|search-api|deep-research|:batch$)/

/**
 * Default families, in preference order. Each rule finds the highest-version
 * routeable model whose normalized id matches. Patterns anchor on the family
 * name and stop before specialty suffixes (codex, nano, lite, …) so the
 * mainline model wins.
 */
const DEFAULT_CANDIDATE_RULES: Array<{ providers: string[]; match: RegExp }> = [
  { providers: ['zai', 'z-ai'], match: /^glm-5\.3$/ },
  { providers: ['openai'], match: /^gpt-\d+(?:\.\d+)?-sol$/ },
  { providers: ['openai'], match: /^gpt-\d+(?:\.\d+)?-astra$/ },
  { providers: ['anthropic'], match: /^claude-sonnet-[\d-]+$/ },
  { providers: ['anthropic'], match: /^claude-opus-[\d-]+$/ },
  { providers: ['anthropic'], match: /^claude-haiku-[\d-]+$/ },
  { providers: ['openai'], match: /^gpt-\d+(\.\d+)?$/ },
  { providers: ['openai'], match: /^gpt-\d+(\.\d+)?-mini$/ },
  { providers: ['google'], match: /^gemini-[\d.]+-pro(-preview)?$/ },
  { providers: ['google'], match: /^gemini-[\d.]+-flash(-preview)?$/ },
  { providers: ['xai'], match: /^grok-[\d.]+$/ },
  { providers: ['deepseek'], match: /^deepseek-(chat|v[\d.]+(-\w+)?)$/ },
  { providers: ['moonshotai', 'moonshot'], match: /^kimi-k[\d.]+$/ },
  { providers: ['zai', 'z-ai'], match: /^glm-[\d.]+$/ },
  { providers: ['mistral'], match: /^mistral-(large|medium)-?[\d.-]*$/ },
]

/**
 * Current families are checked against the Router catalogue and live
 * completions. The 2026-09-30 probes served GPT 6.1 Sol, Astra, Gemini 3.7
 * Flash, and GLM 5.3. Opus/Sonnet 5 returned quota 503, so only their 5.5
 * successors may be featured. A family is featured through its newest member
 * that can be served, or else its newest member with the reason it cannot:
 * hiding both left OpenAI and Claude out of the menu while their accounts were
 * empty (tangle-router#1294). `featured` alone does not mean usable; read `status`.
 * An undated future member uses its family floor, not an invented launch date.
 */
const RECOMMENDED_FAMILIES: Array<{
  provider: string
  match: RegExp
  minVersion: number[]
}> = [
  { provider: 'anthropic', match: /^claude-fable-\d+(?:[-.]\d+)*$/, minVersion: [5, 2] },
  { provider: 'anthropic', match: /^claude-opus-\d+(?:[-.]\d+)*$/, minVersion: [5, 5] },
  { provider: 'anthropic', match: /^claude-sonnet-\d+(?:[-.]\d+)*$/, minVersion: [5, 5] },
  { provider: 'openai', match: /^gpt-\d+(?:\.\d+)?-sol$/, minVersion: [6] },
  { provider: 'openai', match: /^gpt-\d+(?:\.\d+)?-astra$/, minVersion: [6] },
  { provider: 'google', match: /^gemini-\d+(?:\.\d+)?-flash(?:-preview)?$/, minVersion: [3, 5] },
  { provider: 'zai', match: /^glm-\d+(?:\.\d+)?$/, minVersion: [5, 3] },
  { provider: 'deepseek', match: /^deepseek-v\d+(?:\.\d+)?-flash$/, minVersion: [4, 1] },
]

const RECOMMENDATION_WINDOW_MS = 120 * 24 * 60 * 60 * 1000

/** Exact launch dates from vendor announcements, checked 2026-09-30. */
const VERIFIED_RELEASE_DATES: Record<string, string> = {
  // https://www.anthropic.com/claude-opus-5-5
  'claude-opus-5-5': '2026-09-22',
  // https://www.anthropic.com/claude-sonnet-5-5
  'claude-sonnet-5-5': '2026-09-28',
  // https://developers.openai.com/api/docs/changelog
  'gpt-6.1-sol': '2026-09-29',
  // https://openai.com/index/safety-overview-gpt-6-astra/
  'gpt-6-astra': '2026-09-03',
  // https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-3-7-flash/
  'gemini-3.7-flash': '2026-08-13',
  // https://z.ai/blog/glm-5.3
  'glm-5.3': '2026-08-14',
}

function releaseDateFromRouter(model: RouterModel): string | undefined {
  const value = model.release_date ?? model.released_at
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

/** Families known to support tool calls even when router metadata omits it
 *  (dated snapshots often lack the supported_parameters of their parent). */
const TOOL_CAPABLE_FAMILY = /^(claude|gpt-\d|gpt-oss|o[134]|gemini|grok|deepseek|glm|kimi|mistral|ministral|magistral|command|nemotron|llama)/

/** Strip provider prefix, :free suffix, and trailing date stamps. */
export function normalizeModelId(id: string): string {
  let tail = id.split('/').pop() ?? id
  tail = tail.replace(/:free$/, '')
  tail = tail.replace(/-\d{8}$/, '')
  tail = tail.replace(/-\d{4}-\d{2}-\d{2}$/, '')
  return tail
}

/** All numeric groups in a normalized id, for version comparison. */
function versionOf(normId: string): number[] {
  return (normId.match(/\d+/g) ?? []).map(Number)
}

function compareVersions(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1)
    if (d !== 0) return d
  }
  return 0
}

/**
 * Read the generation attached to a known model family.
 *
 * This deliberately does not read every number in the id. A parameter count
 * such as `gpt-oss-120b` is not newer than GPT 5.6.
 */
function releaseVersion(id: string): number[] {
  const normalized = normalizeModelId(id).toLowerCase()
  const patterns = [
    /^claude-[a-z0-9]+-(\d+(?:[.-]\d+)*)/,
    /^gpt-(\d+(?:\.\d+)*)/,
    /^o(\d+(?:\.\d+)*)/,
    /^gemini-(\d+(?:\.\d+)*)/,
    /^deepseek-v(\d+(?:\.\d+)*)/,
    /^kimi-k(\d+(?:\.\d+)*)/,
    /^glm-(\d+(?:\.\d+)*)/,
    /^grok-(\d+(?:\.\d+)*)/,
    /^mistral-(?:large|medium)-?(\d+(?:[.-]\d+)*)/,
    /^qwen-?(\d+(?:\.\d+)*)/,
    /^llama-?(\d+(?:\.\d+)*)/,
  ]
  for (const pattern of patterns) {
    const match = normalized.match(pattern)
    if (match?.[1]) return match[1].split(/[.-]/).map(Number)
  }
  return []
}

/**
 * Return a copy sorted for a model menu.
 *
 * Providers keep the shared display order. Within each provider, current
 * generations come first across families. Stable ids win ties with previews.
 * Callers can sort separate sections without changing `featured` or defaults.
 */
export function sortModelsByFreshness(models: readonly CatalogModel[]): CatalogModel[] {
  return [...models].sort((a, b) => {
    const providerA = normalizeProvider(a.provider)
    const providerB = normalizeProvider(b.provider)
    const providerOrder = providerRank(providerA) - providerRank(providerB)
    if (providerOrder !== 0) return providerOrder
    if (providerA !== providerB) return providerA.localeCompare(providerB)

    const generationOrder = compareVersions(releaseVersion(b.id), releaseVersion(a.id))
    if (generationOrder !== 0) return generationOrder

    const previewOrder = Number(/preview/i.test(a.id)) - Number(/preview/i.test(b.id))
    if (previewOrder !== 0) return previewOrder
    return a.id.localeCompare(b.id)
  })
}

/** Lower = preferred representative for an alias group. */
function aliasPenalty(id: string): number {
  let p = 0
  if (id.includes('/')) p += 4
  if (/-\d{8}$|-\d{4}-\d{2}-\d{2}$/.test(id.replace(/:free$/, ''))) p += 2
  if (id.endsWith(':free')) p += 1
  return p
}

function providerRank(provider: string): number {
  const i = PROVIDER_TIER.indexOf(normalizeProvider(provider))
  return i === -1 ? PROVIDER_TIER.length : i
}

/**
 * Can this router entry serve a text chat turn?
 *
 * The router lists every routeable endpoint, which is not the same list a chat
 * picker should show: measured against the live catalogue (504 entries), this
 * rejects 35 — image generators, TTS voices, embedding models, and the
 * audio-IN transcription endpoints (`whisper-1`, `gpt-4o-transcribe`, …) that
 * emit text but cannot take a text prompt.
 *
 * A model whose metadata omits either modality list is KEPT. The router is the
 * source of that metadata and it is occasionally sparse; dropping a usable
 * model because a field is missing is the worse failure of the two.
 *
 * Exported because a picker needs the same answer `buildCatalog` uses — the
 * fleet had this predicate copied into a product component, where its narrower
 * spelling let the 10 transcription endpoints through.
 */
export function isChatCapableModel(m: RouterModel): boolean {
  const arch = m.architecture
  if (!arch?.input_modalities || !arch?.output_modalities) return true
  return arch.input_modalities.includes('text') && arch.output_modalities.includes('text')
}

const isChatModel = isChatCapableModel

function isRouteable(m: RouterModel): boolean {
  // The provider confirmed it no longer serves this id: a retirement, not an outage.
  if (isHeld(m) && m.availability?.reason === 'model_not_available') return false
  const routeability = m.routeability
  if (!routeability) return true
  const chatEndpoint = routeability.endpoints?.chat_completions
  // The router names every endpoint a model has: a decision or image model lists its own and refuses a chat.
  if (!chatEndpoint && Object.keys(routeability.endpoints ?? {}).length > 0) return false
  if (chatEndpoint?.routeable === false) return false
  if (chatEndpoint?.status !== undefined && chatEndpoint.status !== 'routeable') return false
  if (routeability.routeable === true || routeability.status === 'routeable') return true
  if (routeability.routeable === false) return false
  return routeability.status === undefined
}

/** Find a catalogue row by direct or provider-prefixed model id. */
export function catalogModelForId(
  models: readonly CatalogModel[],
  requestedId: string | undefined,
): CatalogModel | undefined {
  const requested = requestedId?.trim()
  if (!requested) return undefined

  const exact = models.find((model) => model.id === requested)
  if (exact) return exact

  const slash = requested.indexOf('/')
  const requestedProvider = slash > 0 ? normalizeProvider(requested.slice(0, slash)) : undefined
  const normalized = normalizeModelId(requested)
  return models.find((model) => {
    if (normalizeModelId(model.id) !== normalized) return false
    return requestedProvider === undefined || normalizeProvider(model.provider) === requestedProvider
  })
}

/**
 * Reconcile a persisted selection against the live catalogue.
 *
 * The returned id is always a catalogue id once the catalogue has entries, and
 * one that can be served now while any can. This keeps a removed or unavailable
 * model from remaining selected while preserving the current value during the
 * brief empty/loading state.
 */
export function resolveCatalogModelId(
  models: readonly CatalogModel[],
  selectedId?: string,
  fallbackId?: string,
): string | undefined {
  if (models.length === 0) return selectedId?.trim() || fallbackId?.trim()
  const available = models.filter(isModelAvailable)
  return catalogModelForId(available, selectedId)?.id
    ?? catalogModelForId(available, fallbackId)?.id
    ?? available[0]?.id
    ?? catalogModelForId(models, selectedId)?.id
    ?? models[0]?.id
}

/**
 * Pure catalogue pipeline. `preferredDefault` (typically the MODEL_NAME env
 * var) wins when it survives filtering; otherwise the first featured model.
 */
export function buildCatalog(raw: RouterModel[], opts?: { preferredDefault?: string }): ModelCatalog {
  // Filter to chat-capable, routeable, non-specialty models
  const candidates = raw.filter(
    (m) =>
      m.id &&
      isRouteable(m) &&
      isChatModel(m) &&
      !EXCLUDED_ID.test(normalizeModelId(m.id)),
  )

  // Dedupe alias groups (dated snapshots, provider prefixes, :free variants).
  // Within a group, merge metadata so the representative keeps the richest
  // supported_parameters claim (snapshots often omit what the parent lists).
  const groups = new Map<string, RouterModel[]>()
  for (const m of candidates) {
    const key = `${providerForModel(m)}::${normalizeModelId(m.id)}`
    const g = groups.get(key)
    if (g) g.push(m)
    else groups.set(key, [m])
  }

  const reps: Array<{ model: RouterModel; normId: string; mergedParams: Set<string>; releaseDate?: string }> = []
  for (const group of groups.values()) {
    // A spelling that can be served stands for its group before one that cannot.
    group.sort((a, b) => Number(isHeld(a)) - Number(isHeld(b)) || aliasPenalty(a.id) - aliasPenalty(b.id) || a.id.length - b.id.length)
    const rep = group[0]!
    const mergedParams = new Set<string>(group.flatMap((m) => m.supported_parameters ?? []))
    const verifiedDate = VERIFIED_RELEASE_DATES[normalizeModelId(rep.id)]
    const releaseDate = group.map(releaseDateFromRouter).find((date) => date !== undefined) ??
      (verifiedDate ? new Date(verifiedDate).toISOString() : undefined)
    reps.push({ model: rep, normId: normalizeModelId(rep.id), mergedParams, releaseDate })
  }

  // Resolve the default independently from menu recommendations.
  const defaultCandidateIds: string[] = []
  for (const rule of DEFAULT_CANDIDATE_RULES) {
    const matches = reps.filter(
      (r) =>
        rule.providers.map(normalizeProvider).includes(providerForModel(r.model)) &&
        rule.match.test(r.normId) &&
        !isHeld(r.model) &&
        !defaultCandidateIds.includes(r.model.id),
    )
    if (!matches.length) continue
    matches.sort(
      (a, b) =>
        compareVersions(versionOf(b.normId), versionOf(a.normId)) ||
        Number(a.normId.includes('preview')) - Number(b.normId.includes('preview')) ||
        a.model.id.length - b.model.id.length,
    )
    defaultCandidateIds.push(matches[0]!.model.id)
  }

  const toCatalogModel = (r: (typeof reps)[number]): CatalogModel => {
    const m = r.model
    const provider = providerForModel(m)
    const routeHost = normalizeProvider(m.routeability?.provider ?? '')
    const statusReason = unavailableReason(m)
    const servedBy = routeHost && routeHost !== 'unknown' && routeHost !== provider ? routeHost : undefined
    return {
      id: canonicalRouterModelId(m),
      name: m.name ?? m.id,
      provider,
      ...(servedBy ? { servedBy } : {}),
      description: m.description ? m.description.slice(0, 160) : undefined,
      releaseDate: r.releaseDate,
      contextLength: m.context_length,
      pricing:
        m.pricing?.prompt || m.pricing?.completion
          ? { prompt: m.pricing.prompt ?? undefined, completion: m.pricing.completion ?? undefined }
          : undefined,
      supportsTools: r.mergedParams.has('tools') || TOOL_CAPABLE_FAMILY.test(r.normId),
      // A provider's list may name no parameters while the Router still states the levels it runs.
      supportsReasoning: r.mergedParams.has('reasoning') || r.mergedParams.has('include_reasoning')
        || (m.reasoning_effort_values ?? []).some((level) => level !== 'none'),
      ...(m.reasoning_effort_values?.length ? { reasoningEfforts: m.reasoning_effort_values } : {}),
      ...(statusReason ? { status: 'unavailable' as const, statusReason } : {}),
      featured: false,
    }
  }

  // Family rules retain the intentional default preference. Display order is
  // independent: every catalogue consumer gets provider-grouped freshness,
  // even when it does not render ModelPicker.
  const defaultCandidatesInRuleOrder = defaultCandidateIds
    .map((id) => reps.find((r) => r.model.id === id)!)
    .map(toCatalogModel)
  const sorted = sortModelsByFreshness(reps.map(toCatalogModel))
  const recommendedIds = new Set<string>()
  const recentSince = Date.now() - RECOMMENDATION_WINDOW_MS
  for (const family of RECOMMENDED_FAMILIES) {
    const members = sorted.filter((model) =>
      normalizeProvider(model.provider) === family.provider &&
      family.match.test(normalizeModelId(model.id)) &&
      compareVersions(releaseVersion(model.id), family.minVersion) >= 0 &&
      (model.releaseDate === undefined || Date.parse(model.releaseDate) >= recentSince),
    )
    const current = members.find(isModelAvailable) ?? members[0]
    if (current) recommendedIds.add(current.id)
    if (recommendedIds.size >= MAX_RECOMMENDED_MODELS) break
  }
  const models = sorted.map((model) =>
    recommendedIds.has(model.id) ? { ...model, featured: true } : model,
  )

  const servable = models.filter(isModelAvailable)
  const preferred = opts?.preferredDefault
  const defaultModelId =
    (preferred && servable.find((m) => m.id === preferred || normalizeModelId(m.id) === normalizeModelId(preferred))?.id) ||
    defaultCandidatesInRuleOrder.find((m) => m.supportsTools)?.id ||
    servable[0]?.id ||
    null

  return { defaultModelId, fetchedAt: new Date().toISOString(), models }
}

// ── Cached fetch ─────────────────────────────────────────────────────────

const CATALOG_TTL_MS = 5 * 60 * 1000
/** The oldest catalogue a caller is answered from while a refresh runs behind it. */
const CATALOG_STALE_MS = 60 * 60 * 1000
/** A catalogue is a few hundred kilobytes, and a server may ask with a key per person. */
const MAX_CACHED_CATALOGS = 32

/** Built catalogues by {@link catalogCacheKey}, least recently used first. */
const catalogs = new Map<string, { catalog: ModelCatalog; at: number }>()
const refreshes = new Map<string, Promise<ModelCatalog>>()

/** What a catalogue depends on. The API key is hashed: a credential is never kept in the cache. */
function catalogCacheKey(cfg: { baseUrl: string; apiKey: string; preferredDefault?: string }): Promise<string> {
  return sha256Hex(JSON.stringify([cfg.baseUrl, cfg.apiKey, cfg.preferredDefault ?? null]))
}

/**
 * Fetch the router model list and build the catalogue, with an in-isolate
 * cache (TTL 5 min). Each router address, key and preferred default has its own
 * entry. A host that passes `waitUntil` answers from the last completed
 * catalogue at once and refreshes it behind the response; without one a Worker
 * may end before the refresh does, so the caller waits for it. On router
 * failure the entry's stale catalogue is served rather than erroring the
 * picker, unless the router refused the key (401 or 403): the entry is dropped
 * and the call rejects.
 */
export async function fetchModelCatalog(cfg: {
  baseUrl: string
  apiKey: string
  preferredDefault?: string
  /** Keeps the background refresh alive after the response, e.g. a Worker's `ctx.waitUntil`. */
  waitUntil?: (task: Promise<unknown>) => void
}): Promise<ModelCatalog> {
  const key = await catalogCacheKey(cfg)
  const cached = catalogs.get(key)
  const age = cached ? Date.now() - cached.at : Infinity
  if (cached) {
    catalogs.delete(key)
    catalogs.set(key, cached)
    if (age < CATALOG_TTL_MS) return cached.catalog
  }
  let refresh = refreshes.get(key)
  if (!refresh) {
    refresh = readModelCatalog(cfg, key).finally(() => { refreshes.delete(key) })
    refreshes.set(key, refresh)
  }
  if (cached && cfg.waitUntil && age < CATALOG_STALE_MS) {
    cfg.waitUntil(refresh.catch(() => undefined))
    return cached.catalog
  }
  try {
    return await refresh
  } catch (err) {
    const stale = catalogs.get(key)
    if (stale) return stale.catalog
    throw err
  }
}

async function readModelCatalog(cfg: { baseUrl: string; apiKey: string; preferredDefault?: string }, key: string): Promise<ModelCatalog> {
  const res = await fetch(`${cfg.baseUrl}/models`, {
    headers: { Authorization: `Bearer ${cfg.apiKey}` },
  })
  if (res.status === 401 || res.status === 403) catalogs.delete(key)
  if (!res.ok) throw new Error(`Router /models returned ${res.status}`)
  const data = (await res.json()) as { data?: RouterModel[] }
  const catalog = buildCatalog(data.data ?? [], { preferredDefault: cfg.preferredDefault })
  catalogs.delete(key)
  catalogs.set(key, { catalog, at: Date.now() })
  if (catalogs.size > MAX_CACHED_CATALOGS) catalogs.delete(catalogs.keys().next().value!)
  return catalog
}

/** Test-only: clear the catalogue cache. */
export function __resetCatalogCache(): void {
  catalogs.clear()
  refreshes.clear()
}
