import { parseChatAttachmentInputs } from '../chat-routes/attachment-validation.js'
import { createApiKeyRequestAuth, type RequestApiKey } from '../platform/api-key-auth.js'
import { runOnTurnHost, type TurnHost } from '../turn-stream/adapters.js'
import {
  OPERATOR_ACCESS,
  OPERATOR_API_BASE_PATH,
  OPERATOR_API_VERSION,
  OPERATOR_ROUTES,
  OPERATOR_SETTLED_STATES,
  matchOperatorRoute,
  operatorKeyWorkspaces,
  type OperatorAction,
  type OperatorActionDefinition,
  type OperatorActionNeeds,
  type OperatorApproval,
  type OperatorCapability,
  type OperatorDescription,
  type OperatorFile,
  type OperatorFileEntry,
  type OperatorJournalEntry,
  type OperatorRouteId,
  type OperatorScorecard,
  type OperatorThread,
  type OperatorTurn,
  type OperatorWorkspace,
  type StartTurnInput,
} from './contract.js'

/** What the platform gives one request: a Worker's `ctx`, or the context `TurnStreamDO` passes to its `turnRoutes`. */
export interface OperatorRequestContext {
  /** Keeps work alive after the response. Cloudflare ends it about 30 seconds later in a Worker, and only when it is done in a hosted turn. */
  waitUntil?(work: Promise<unknown>): void
  /** Set by `TurnStreamDO` on a request it runs for `turnHost`. Pass the context through unchanged. */
  hosted?: boolean
}

/** The verified caller of one operator request. */
export interface OperatorContext<Identity> {
  identity: Identity
  key: { keyId: string; scopes: readonly string[] }
  request: Request
  /** The second argument of `handle`, when the app passed one. */
  execution?: OperatorRequestContext
}

/**
 * The app's side of the operator API: storage and execution only. Scope,
 * workspace restriction, input validation, and response shapes belong to the
 * shared handler, so every app answers the same way.
 */
export interface OperatorAdapter<Identity> {
  /**
   * Apply the app's workspace roles: `read` needs viewer access, `run` needs
   * the role that may start agent work. Null answers 404, so a key cannot
   * probe workspaces it cannot reach.
   */
  authorizeWorkspace(ctx: OperatorContext<Identity>, workspaceId: string, access: 'read' | 'run'): Promise<OperatorWorkspace | null>
  listWorkspaces(ctx: OperatorContext<Identity>): Promise<OperatorWorkspace[]>
  createWorkspace?(ctx: OperatorContext<Identity>, input: { name: string }): Promise<OperatorWorkspace>
  /**
   * True when `startTurn` delivers `input.attachments` to the agent, through
   * a chat route whose attachment resolver reads them from the workspace's
   * store. Otherwise the handler refuses turns that carry attachments rather
   * than letting them be dropped.
   */
  acceptsAttachments?: boolean
  /**
   * Most attachments one turn may carry. Default `ATTACHMENT_MAX_COUNT`, the
   * chat route's own default; an app whose chat route admits more per message
   * sets the same number here.
   */
  maxAttachments?: number
  /** Admit the turn durably and return without waiting for it; the same turnId never starts twice. */
  startTurn(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, input: StartTurnInput): Promise<OperatorTurn>
  /** Resolve an existing admission for this caller. The normal thread read still decides access. */
  resolveTurnThread?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, turnId: string): Promise<string | null>
  getTurn(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, target: { threadId: string; turnId: string }): Promise<OperatorTurn | null>
  /**
   * Stop an unsettled turn through the app's own interrupt path and return the
   * turn as read afterwards. It may still read `working` until the app's turn
   * owner records the stop; once recorded, the turn settles `failed` with
   * `OPERATOR_TURN_CANCELLED_CODE`. Null when the turn is not in this
   * workspace. Throw a retryable `OperatorError` when the stop could not be
   * delivered. The handler never calls it for a settled turn.
   */
  cancelTurn?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, target: { threadId: string; turnId: string }): Promise<OperatorTurn | null>
  listThreads?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, query: { cursor?: string; limit: number }): Promise<{ threads: OperatorThread[]; nextCursor: string | null }>
  getThread?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, threadId: string): Promise<{ thread: OperatorThread; latestTurn: OperatorTurn | null } | null>
  listApprovals(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace): Promise<OperatorApproval[]>
  listJournal?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, query: { days: number }): Promise<OperatorJournalEntry[]>
  listFiles?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, query: { prefix: string }): Promise<OperatorFileEntry[]>
  readFile?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, path: string): Promise<OperatorFile | null>
  /** The stored bytes, or null when the asset is not in this workspace. */
  readAsset?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, assetId: string): Promise<Response | null>
  getScorecard?(ctx: OperatorContext<Identity>, workspace: OperatorWorkspace, query: { days: number }): Promise<OperatorScorecard>
}

export interface OperatorKeyStore<Key extends RequestApiKey, Identity> {
  /** Verify against the app's existing key store, including revocation. */
  verify(authorization: string): Promise<Key | null>
  /** Load the key owner; throw a Response to refuse a key class, such as spending-capped keys. */
  resolveIdentity(key: Key): Promise<Identity | null>
  /** Atomically count the request against the key's limits. */
  claimRequest(key: Key, requestId: string): Promise<{ allowed: boolean; retryAfterSeconds?: number }>
}

export interface OperatorApiOptions<Key extends RequestApiKey, Identity> {
  app: { id: string; name: string }
  keys: OperatorKeyStore<Key, Identity>
  adapter: OperatorAdapter<Identity>
  basePath?: string
  /** The app's own routes an operator key may call, such as submitting a draft. `GET /api/operator/v1` lists them after the standard ones. */
  actions?: readonly OperatorActionDefinition[]
  /**
   * What this caller is missing for an action its scopes allow, such as a paid seat or a feature the owner turned off;
   * null when the app would let it run. Return the same verdict the route gives, so a key never learns of a refusal
   * only after doing the work.
   */
  actionNeeds?(ctx: OperatorContext<Identity>, action: OperatorActionDefinition): OperatorActionNeeds | null | Promise<OperatorActionNeeds | null>
  /** The page where the owner creates and changes keys. An agent that lacks access is given this link. */
  keysUrl?: string
  /** Longest hold for a turn read with `?wait=`, in seconds. */
  maxWaitSeconds?: number
  /** Interval between state reads during a held turn read. */
  pollIntervalMs?: number
  /**
   * Run each turn start in a new object of the app's turn-stream binding, so the caller gets its answer as soon as the
   * turn is admitted and the turn finishes without the request. The binding's `TurnStreamDO` subclass routes the
   * request back here: `turnRoutes: env => ({ turn: (request, ctx) => operatorApi(env).handle(request, ctx) })`.
   * `createChatTurnRoutes`' `turnHost` says how to deploy the class. A start whose object cannot be reached runs in
   * the request, as without this, and the failure goes to `onError`.
   */
  turnHost?: TurnHost
  /** Unexpected adapter failures; responses never carry their detail. */
  onError?(error: unknown, route: OperatorRouteId): void
}

export interface OperatorApi {
  /** True when the request addresses this API's base path. */
  matches(request: Request): boolean
  /** Pass the platform's `ctx`, or the context `TurnStreamDO` gives `turnRoutes`: a hosted start answers only with it. */
  handle(request: Request, execution?: OperatorRequestContext): Promise<Response>
}

/** A refusal with a stable code; adapters throw it for expected failures. */
export class OperatorError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
    readonly retryable = false,
  ) {
    super(message ?? code)
    this.name = 'OperatorError'
  }
}

const TURN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const THREAD_ID = /^[A-Za-z0-9_-]{1,256}$/
const MAX_BODY_BYTES = 128 * 1024
const MAX_CONTENT_BYTES = 64 * 1024
const START_FIELDS = new Set(['turnId', 'content', 'threadId', 'title', 'model', 'attachments'])

const RESTRICTED_CREATE = 'A workspace-restricted key cannot create workspaces'

const NO_STORE = { 'cache-control': 'private, no-store' }

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE })
}

function refusal(status: number, code: string, error: string, retryable = false): Response {
  return json({ error, code, ...(retryable ? { retryable } : {}) }, status)
}

function boundedInteger(value: string | null, fallback: number, min: number, max: number, name: string): number {
  if (value === null || value === '') return fallback
  if (!/^\d{1,6}$/.test(value)) throw new OperatorError('operator.invalid_input', 400, `${name} must be a whole number`)
  const parsed = Number(value)
  if (parsed < min || parsed > max) throw new OperatorError('operator.invalid_input', 400, `${name} must be between ${min} and ${max}`)
  return parsed
}

/** Workspace-relative paths only: no absolute, parent, empty, or backslash segments. */
function relativePath(value: string | null, name: string, { allowEmpty }: { allowEmpty: boolean }): string {
  const path = value ?? ''
  if (path === '' && allowEmpty) return ''
  if (!path || path.length > 1024 || path.startsWith('/') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) {
    throw new OperatorError('operator.invalid_path', 400, `${name} must be a workspace-relative path`)
  }
  const segments = path.replace(/\/$/, '').split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new OperatorError('operator.invalid_path', 400, `${name} must be a workspace-relative path`)
  }
  return path
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY_BYTES) throw new OperatorError('operator.body_too_large', 413, 'Request body is too large')
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw new OperatorError('operator.body_too_large', 413, 'Request body is too large')
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new OperatorError('operator.invalid_json', 400, 'Body must be a JSON object') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OperatorError('operator.invalid_json', 400, 'Body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function optionalString(body: Record<string, unknown>, name: string, max: number): string | undefined {
  const value = body[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new OperatorError('operator.invalid_input', 400, `${name} must be a nonempty string of at most ${max} characters`)
  }
  return value.trim()
}

/** Identity and destination come from the key and the path; the body can only describe the work. */
function parseStartTurn(body: Record<string, unknown>, maxAttachments: number | undefined): StartTurnInput {
  const unknown = Object.keys(body).filter((field) => !START_FIELDS.has(field))
  if (unknown.length) throw new OperatorError('operator.invalid_input', 400, `Unknown fields: ${unknown.join(', ')}`)
  if (typeof body.turnId !== 'string' || !TURN_ID.test(body.turnId)) {
    throw new OperatorError('operator.invalid_input', 400, 'turnId must be a client-generated UUID')
  }
  if (typeof body.content !== 'string' || !body.content.trim()) {
    throw new OperatorError('operator.invalid_input', 400, 'content must be a nonempty string')
  }
  if (new TextEncoder().encode(body.content).byteLength > MAX_CONTENT_BYTES) {
    throw new OperatorError('operator.invalid_input', 400, `content must be at most ${MAX_CONTENT_BYTES} bytes`)
  }
  const threadId = optionalString(body, 'threadId', 256)
  if (threadId !== undefined && !THREAD_ID.test(threadId)) {
    throw new OperatorError('operator.invalid_input', 400, 'threadId contains only letters, digits, - and _')
  }
  const title = optionalString(body, 'title', 200)
  const model = optionalString(body, 'model', 200)
  // The chat route's own structural rules; the app's store read re-checks
  // every path against this workspace and re-derives every size.
  const attachments = parseChatAttachmentInputs(body.attachments, maxAttachments === undefined ? {} : { maxCount: maxAttachments })
  if (!attachments.succeeded) throw new OperatorError('operator.invalid_input', 400, attachments.error)
  return {
    turnId: body.turnId.toLowerCase(),
    content: body.content,
    ...(threadId === undefined ? {} : { threadId }),
    ...(title === undefined ? {} : { title }),
    ...(model === undefined ? {} : { model }),
    ...(attachments.value.length === 0 ? {} : { attachments: attachments.value }),
  }
}

/** The routes an app may leave out: the adapter method that serves each one, and the capability it shows as. */
const OPTIONAL_ROUTES = {
  'turns.lookup': ['resolveTurnThread', 'turns.lookup'],
  'turns.cancel': ['cancelTurn', 'turns.cancel'],
  'workspaces.create': ['createWorkspace', 'workspaces.create'],
  'threads.list': ['listThreads', 'threads.read'],
  'threads.get': ['getThread', 'threads.read'],
  'files.list': ['listFiles', 'files.read'],
  'files.read': ['readFile', 'files.read'],
  'journal.list': ['listJournal', 'journal.read'],
  'assets.read': ['readAsset', 'assets.read'],
  'scorecard.get': ['getScorecard', 'scorecard.read'],
} as const satisfies Partial<Record<OperatorRouteId, readonly [keyof OperatorAdapter<unknown>, OperatorCapability]>>

function implemented<Identity>(adapter: OperatorAdapter<Identity>, id: OperatorRouteId): boolean {
  const optional = (OPTIONAL_ROUTES as Partial<Record<OperatorRouteId, readonly [keyof OperatorAdapter<Identity>, OperatorCapability]>>)[id]
  return !optional || typeof adapter[optional[0]] === 'function'
}

function capabilities<Identity>(adapter: OperatorAdapter<Identity>): OperatorCapability[] {
  const shown = new Set<OperatorCapability>(adapter.acceptsAttachments === true ? ['turns.attachments'] : [])
  for (const id of Object.keys(OPTIONAL_ROUTES) as Array<keyof typeof OPTIONAL_ROUTES>) {
    if (implemented(adapter, id)) shown.add(OPTIONAL_ROUTES[id][1])
  }
  return [...shown]
}

/** The scopes a key lacks, named as the app's API access page names them. */
function scopeNeeds(lacking: string[]): OperatorActionNeeds {
  const named = lacking.map((scope) => {
    const label = OPERATOR_ACCESS.find((access) => access.scope === scope)?.label
    return label ? `"${label}" (${scope})` : scope
  })
  return { message: `This key does not have ${named.join(' and ')}. Its owner can issue one that does.`, scopes: lacking }
}

function unsupported(): never {
  throw new OperatorError('operator.unsupported', 501, 'This app does not implement this operation')
}

function settled(turn: OperatorTurn): boolean {
  return OPERATOR_SETTLED_STATES.includes(turn.state)
}

/** A held turn read returns as soon as the turn settles or waits on a decision. */
function needsAttention(turn: OperatorTurn): boolean {
  return settled(turn) || turn.state === 'input-required' || turn.approvals.length > 0
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve()
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})

/**
 * Mount the standard operator API. Requests must carry a Bearer key: there is
 * no browser-cookie fallback, so a page session never reaches these routes.
 */
export function createOperatorApi<Key extends RequestApiKey, Identity>(
  options: OperatorApiOptions<Key, Identity>,
): OperatorApi {
  const basePath = (options.basePath ?? OPERATOR_API_BASE_PATH).replace(/\/$/, '')
  const maxWaitSeconds = Math.max(0, Math.min(options.maxWaitSeconds ?? 25, 55))
  const pollIntervalMs = Math.max(250, options.pollIntervalMs ?? 2_000)
  const { adapter } = options

  function matches(request: Request): boolean {
    const { pathname } = new URL(request.url)
    return pathname === basePath || pathname.startsWith(`${basePath}/`)
  }

  /** Every action the app has, judged for this key in the order a request is: its scopes, its workspace limit, then the app. */
  function actionsFor(ctx: OperatorContext<Identity>, restricted: boolean): Promise<OperatorAction[]> {
    const standard = OPERATOR_ROUTES.filter((route) => implemented(adapter, route.id))
      .map((route): OperatorActionDefinition => ({ ...route, path: basePath + route.path }))
    return Promise.all([...standard, ...(options.actions ?? [])].map(async (definition): Promise<OperatorAction> => {
      const { id, title, method, path, scopes } = definition
      const lacking = scopes.filter((scope) => !ctx.key.scopes.includes(scope))
      const needs = lacking.length ? scopeNeeds(lacking)
        : id === 'workspaces.create' && restricted ? { message: RESTRICTED_CREATE }
        : await options.actionNeeds?.(ctx, definition) ?? null
      return { id, title, method, path, granted: !needs,
        ...(needs ? { needs: { ...(options.keysUrl ? { url: options.keysUrl } : {}), ...needs } } : {}) }
    }))
  }

  /** A start goes to the turn host unread; its object verifies the key and counts the request. One with no key is refused here. */
  async function handle(request: Request, execution?: OperatorRequestContext): Promise<Response> {
    const host = execution?.hosted ? undefined : options.turnHost
    const start = host && request.headers.has('Authorization')
      && matchOperatorRoute(request.method, new URL(request.url).pathname, basePath)?.route.id === 'turns.start'
    if (!start) return answer(request, execution)
    try {
      return await runOnTurnHost(host, request, (error) => {
        options.onError?.(error, 'turns.start')
        return answer(request, execution)
      })
    } catch (error) {
      // The object itself failed, so the turn may have started there: a retry with the same turn id finds out.
      options.onError?.(error, 'turns.start')
      return refusal(500, 'operator.internal', 'The operation failed', true)
    }
  }

  async function answer(request: Request, execution: OperatorRequestContext | undefined): Promise<Response> {
    const url = new URL(request.url)
    const match = matchOperatorRoute(request.method, url.pathname, basePath)
    if (!match) return refusal(404, 'operator.route_not_found', 'No operator route matches this method and path')
    const { route, params } = match
    if (request.headers.get('Authorization') === null) {
      return refusal(401, 'operator.unauthenticated', 'An operator API key is required')
    }

    let verified: { identity: Identity; key: Key }
    try {
      const authenticate = createApiKeyRequestAuth<Key, { identity: Identity; key: Key }>({
        verify: (authorization) => options.keys.verify(authorization),
        requiredScope: () => route.scopes,
        resolveIdentity: async (key) => {
          const identity = await options.keys.resolveIdentity(key)
          return identity === null || identity === undefined ? null : { identity, key }
        },
        claimRequest: (key, requestId) => options.keys.claimRequest(key, requestId),
      })
      const result = await authenticate(request)
      if (!result) return refusal(401, 'operator.unauthenticated', 'An operator API key is required')
      verified = result
    } catch (error) {
      if (error instanceof Response) return error
      options.onError?.(error, route.id)
      return refusal(503, 'operator.auth_unavailable', 'Key verification is unavailable', true)
    }

    const ctx: OperatorContext<Identity> = {
      identity: verified.identity,
      key: { keyId: verified.key.keyId, scopes: [...verified.key.scopes] },
      request,
      ...(execution ? { execution } : {}),
    }
    const restriction = operatorKeyWorkspaces(verified.key.scopes)

    try {
      if (route.id === 'describe') {
        const description: OperatorDescription = {
          app: {
            app: options.app.id, name: options.app.name, apiVersion: OPERATOR_API_VERSION,
            capabilities: capabilities(adapter),
          },
          principal: { keyId: ctx.key.keyId, scopes: [...ctx.key.scopes], workspaces: restriction ? [...restriction] : null },
          actions: await actionsFor(ctx, restriction !== null),
        }
        return json(description)
      }
      if (route.id === 'workspaces.list') {
        const listed = await adapter.listWorkspaces(ctx)
        return json({ workspaces: restriction ? listed.filter((workspace) => restriction.includes(workspace.id)) : listed })
      }
      if (route.id === 'workspaces.create') {
        if (restriction) {
          throw new OperatorError('operator.workspace_restricted', 403, RESTRICTED_CREATE)
        }
        if (!adapter.createWorkspace) unsupported()
        const body = await readJsonBody(request)
        const unknown = Object.keys(body).filter((field) => field !== 'name')
        if (unknown.length) throw new OperatorError('operator.invalid_input', 400, `Unknown fields: ${unknown.join(', ')}`)
        const name = optionalString(body, 'name', 120)
        if (!name) throw new OperatorError('operator.invalid_input', 400, 'name is required')
        return json({ workspace: await adapter.createWorkspace(ctx, { name }) }, 201)
      }

      const workspaceId = params.workspaceId!
      if (restriction && !restriction.includes(workspaceId)) {
        throw new OperatorError('operator.workspace_not_found', 404, 'Workspace not found')
      }
      const runs = route.id === 'turns.start' || route.id === 'turns.cancel'
      const workspace = await adapter.authorizeWorkspace(ctx, workspaceId, runs ? 'run' : 'read')
      if (!workspace) throw new OperatorError('operator.workspace_not_found', 404, 'Workspace not found')

      /** Re-read the turn every poll interval until `done`, `wait` seconds pass, or the caller leaves. */
      const hold = async (first: OperatorTurn | null, target: { threadId: string; turnId: string }, wait: number, done: (turn: OperatorTurn) => boolean) => {
        const deadline = Date.now() + wait * 1000
        let turn = first
        while (turn && !done(turn) && Date.now() + pollIntervalMs <= deadline && !request.signal.aborted) {
          await sleep(pollIntervalMs, request.signal)
          turn = await adapter.getTurn(ctx, workspace, target)
        }
        if (!turn) throw new OperatorError('operator.turn_not_found', 404, 'Turn not found')
        return turn
      }

      switch (route.id) {
        case 'workspaces.get':
          return json({ workspace })
        case 'turns.start': {
          const input = parseStartTurn(await readJsonBody(request), adapter.maxAttachments)
          if (input.attachments && adapter.acceptsAttachments !== true) {
            throw new OperatorError('operator.unsupported', 501, 'This app does not accept attachments on operator turns')
          }
          return json({ turn: await adapter.startTurn(ctx, workspace, input) }, 202)
        }
        case 'threads.list': {
          if (!adapter.listThreads) unsupported()
          const limit = boundedInteger(url.searchParams.get('limit'), 25, 1, 100, 'limit')
          const cursor = url.searchParams.get('cursor') ?? undefined
          if (cursor !== undefined && (cursor.length > 512 || !cursor)) {
            throw new OperatorError('operator.invalid_input', 400, 'cursor is invalid')
          }
          return json(await adapter.listThreads(ctx, workspace, { limit, ...(cursor ? { cursor } : {}) }))
        }
        case 'threads.get': {
          if (!adapter.getThread) unsupported()
          const found = await adapter.getThread(ctx, workspace, params.threadId!)
          if (!found) throw new OperatorError('operator.thread_not_found', 404, 'Thread not found')
          return json(found)
        }
        case 'turns.lookup':
        case 'turns.get': {
          const wait = boundedInteger(url.searchParams.get('wait'), 0, 0, maxWaitSeconds, 'wait')
          // Starts canonicalize the caller's UUID. Existing thread paths can
          // also address app-native message IDs, whose case must be preserved.
          const turnId = route.id === 'turns.lookup' ? params.turnId!.toLowerCase() : params.turnId!
          let threadId = params.threadId
          if (route.id === 'turns.lookup') {
            if (!adapter.resolveTurnThread) unsupported()
            threadId = await adapter.resolveTurnThread(ctx, workspace, turnId) ?? undefined
          }
          if (!threadId) throw new OperatorError('operator.turn_not_found', 404, 'Turn not found')
          const target = { threadId, turnId }
          return json({ turn: await hold(await adapter.getTurn(ctx, workspace, target), target, wait, needsAttention) })
        }
        case 'turns.cancel': {
          if (!adapter.cancelTurn) unsupported()
          const target = { threadId: params.threadId!, turnId: params.turnId! }
          const wait = boundedInteger(url.searchParams.get('wait'), 0, 0, maxWaitSeconds, 'wait')
          const current = await adapter.getTurn(ctx, workspace, target)
          if (!current) throw new OperatorError('operator.turn_not_found', 404, 'Turn not found')
          // Cancelling a settled turn reads it: a repeat or late cancel never fails and never reaches the app.
          if (settled(current)) return json({ turn: current })
          const turn = await hold(await adapter.cancelTurn(ctx, workspace, target), target, wait, settled)
          return json({ turn }, settled(turn) ? 200 : 202)
        }
        case 'approvals.list':
          return json({ approvals: await adapter.listApprovals(ctx, workspace) })
        case 'journal.list': {
          if (!adapter.listJournal) unsupported()
          const days = boundedInteger(url.searchParams.get('days'), 7, 1, 90, 'days')
          return json({ entries: await adapter.listJournal(ctx, workspace, { days }) })
        }
        case 'files.list': {
          if (!adapter.listFiles) unsupported()
          const prefix = relativePath(url.searchParams.get('prefix'), 'prefix', { allowEmpty: true })
          return json({ files: await adapter.listFiles(ctx, workspace, { prefix }) })
        }
        case 'files.read': {
          if (!adapter.readFile) unsupported()
          const path = relativePath(url.searchParams.get('path'), 'path', { allowEmpty: false })
          const file = await adapter.readFile(ctx, workspace, path)
          if (!file) throw new OperatorError('operator.file_not_found', 404, 'File not found')
          return json({ file })
        }
        case 'assets.read': {
          if (!adapter.readAsset) unsupported()
          const response = await adapter.readAsset(ctx, workspace, params.assetId!)
          if (!response) throw new OperatorError('operator.asset_not_found', 404, 'Asset not found')
          const headers = new Headers(response.headers)
          headers.set('cache-control', 'private, no-store')
          headers.delete('set-cookie')
          return new Response(response.body, { status: response.status, headers })
        }
        case 'scorecard.get': {
          if (!adapter.getScorecard) unsupported()
          const days = boundedInteger(url.searchParams.get('days'), 7, 1, 90, 'days')
          return json({ scorecard: await adapter.getScorecard(ctx, workspace, { days }) })
        }
      }
      return refusal(404, 'operator.route_not_found', 'No operator route matches this method and path')
    } catch (error) {
      if (error instanceof OperatorError) return refusal(error.status, error.code, error.message, error.retryable)
      if (error instanceof Response) return error
      options.onError?.(error, route.id)
      return refusal(500, 'operator.internal', 'The operation failed', true)
    }
  }

  return { matches, handle }
}
