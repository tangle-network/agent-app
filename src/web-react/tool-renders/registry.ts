/**
 * The tool renderer registry: one renderer per kind of action, keyed by tool name, with a route matcher for shell
 * commands that call the app's own HTTP API. A typed tool (`disco_title`) and the `curl` that does the same thing
 * through `bash` resolve to the same key, so one renderer serves both while a product migrates between them.
 *
 * Resolution happens per turn, so a call can see what the turn did around it: a `-d @/tmp/x.json` body shows the file
 * a `write` produced earlier (and that `write` row folds into the call), and a search can mark the results a later
 * read opened.
 */
import type { ReactNode } from 'react'
import type { ChatToolCallInfo } from '../chat-message-types'
import { DEFAULT_MASK_LABELS, type MaskLabels } from './mask'
import { heredocFiles, parseJson, shellHttpCalls, type ShellHttpCall, type TurnFile } from './shell'

/**
 * Where a settled step sits. `read` steps fold under the turn's "Worked for …" line; `effect` steps stay in view
 * beside the answer. An effect spends, publishes, or changes something the person will approve or act on (a saved
 * plan, a started run, a post, a steer). Everything else reads, including a chat rename, which the header already shows.
 */
export type FoldClass = 'read' | 'effect'

/** The object a collapsed row names, drawn as a chip. */
export type ObjectRef =
  | { kind: 'text'; text: string }
  | { kind: 'title'; text: string }
  | { kind: 'query'; text: string }
  | { kind: 'file'; path: string }
  | { kind: 'command'; text: string }
  | { kind: 'id'; text: string }
  | { kind: 'url'; url: string }

/** The collapsed row's sentence: verb, object, meta. A renderer writes the verb in the present tense while the call
 *  runs and in the past once it settles. `meta` never truncates; objects do. */
export interface ToolSummary {
  verb: string
  object?: ObjectRef | ObjectRef[]
  meta?: string | Array<string | undefined | false>
  /** `refused`: the app said no (HTTP 4xx). `failed`: the call broke. */
  tone?: 'refused' | 'failed'
  /** One line under the collapsed row, for a failure. */
  error?: string
}

/** How a call reached the app: a typed tool, a `curl` in a shell, or a native harness tool. Shown on Details. */
export type CallSource =
  | { kind: 'typed'; name: string }
  | { kind: 'shell'; tool: string; method: string; path: string }
  | { kind: 'native'; name: string }

/** One action as a renderer sees it. A shell command that made three API calls yields three. */
export interface ResolvedCall {
  id: string
  key: string
  call: ChatToolCallInfo
  status: 'running' | 'done' | 'error'
  /** Arguments in the typed tool's shape: a typed call's own args, or what the route matcher read from the URL and body. */
  args: Record<string, unknown>
  /** The result, parsed as JSON when it is JSON. */
  result: unknown
  /** The raw output text for this call. */
  output?: string
  error?: string
  httpStatus?: number
  http?: ShellHttpCall
  source: CallSource
  /** Position in the turn's resolved calls. */
  index: number
  startedAt?: number
  endedAt?: number
}

/** What a renderer can read about the rest of the turn. */
export interface ToolContext {
  turn: readonly ResolvedCall[]
  labels: MaskLabels
}

/** One kind of action: its icon, collapsed sentence, expanded card and fold class. */
export interface ToolRenderer {
  icon: ReactNode
  summary(calls: ResolvedCall[], ctx: ToolContext): ToolSummary
  /** The expanded card. Without one, the row opens straight to Details. */
  card?(calls: ResolvedCall[], ctx: ToolContext): ReactNode
  fold?: FoldClass | ((calls: ResolvedCall[]) => FoldClass)
  /** Several calls of this kind in one command become one row ("Read 3 plays"). */
  merge?: boolean
  /** The phrase this kind adds to the fold's summary line, for `n` calls of it, `failed` of them failed. */
  summarize?(n: number, calls: ResolvedCall[], failed: number): string
}

/** A route of the app's API, as a shell command calls it. */
export interface ToolRoute {
  method: string | readonly string[]
  path: RegExp
  key: string
  /** The typed tool's arguments, from the URL match, query and body. */
  args?(http: ShellHttpCall, match: RegExpExecArray): Record<string, unknown>
}

export interface ToolRegistryOptions {
  /** The app's API base path as it appears in commands, such as `/api/disco`. */
  base?: string
  routes?: readonly ToolRoute[]
  /** Key for a URL under `base` that no route matches. Default `http`. */
  routeFallback?: string
  /** Other names for a kind: `{ Bash: 'bash', read_file: 'read' }`. */
  aliases?: Record<string, string>
  fallback?: ToolRenderer
  maskLabels?: Partial<MaskLabels>
  /** The agent's mark, at the head of the settled turn's fold. */
  mark?: ReactNode
  /** Tool names that run shell commands. Default: bash, Bash, shell, sandbox_run_command. */
  shellTools?: readonly string[]
  /** Tool names that write a file (`{filePath|path, content}`), so a later `-d @file` can show it. */
  writeTools?: readonly string[]
}

/** A turn's calls, resolved: the rows each original call draws, and which calls draw none. */
export interface ResolvedTurn {
  calls: ResolvedCall[]
  /** Original call id → its rows; each row is one or more merged calls. */
  rows: Map<string, ResolvedCall[][]>
  /** Original call ids whose row folds into a later call (a body file it wrote). */
  hidden: Set<string>
}

export interface ToolRegistry {
  renderer(key: string): ToolRenderer
  resolveTurn(calls: readonly ChatToolCallInfo[]): ResolvedTurn
  labels: MaskLabels
  mark?: ReactNode
}

const DEFAULT_SHELLS = ['bash', 'Bash', 'shell', 'sandbox_run_command']
const DEFAULT_WRITERS = ['write', 'Write', 'write_file']

/** A call's output, whether the producer sent an `{ok, result, message}` envelope, a bare string, or a
 *  `{stdout, stderr, exitCode}` record. */
export function toolOutput(call: ChatToolCallInfo): { text?: string; value: unknown; ok: boolean; error?: string; exitCode?: number } {
  const raw = call.result
  const failedStatus = call.status === 'error'
  // The `{ok, result?, message?}` envelope a producer wraps a result in; a result that merely has a `message` field is data.
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && typeof (raw as { ok?: unknown }).ok === 'boolean') {
    const env = raw as { ok?: boolean; result?: unknown; message?: string }
    const inner = fromValue(env.result)
    const ok = env.ok !== false && !failedStatus
    return { ...inner, ok, error: ok ? undefined : (env.message ?? firstLine(inner.text) ?? 'The tool failed') }
  }
  const inner = fromValue(raw)
  return { ...inner, ok: !failedStatus, error: failedStatus ? (firstLine(inner.text) ?? 'The tool failed') : undefined }
}

function fromValue(value: unknown): { text?: string; value: unknown; exitCode?: number } {
  if (value === undefined || value === null) return { value }
  if (typeof value === 'string') return { text: value, value }
  if (typeof value === 'object' && !Array.isArray(value)) {
    const r = value as { stdout?: unknown; stderr?: unknown; exitCode?: unknown; output?: unknown }
    if (typeof r.stdout === 'string' || typeof r.stderr === 'string') {
      const text = [r.stdout, r.stderr].filter((s): s is string => typeof s === 'string' && s.length > 0).join('\n')
      return { text, value, exitCode: typeof r.exitCode === 'number' ? r.exitCode : undefined }
    }
    if (typeof r.output === 'string') return { text: r.output, value }
  }
  return { text: JSON.stringify(value, null, 2), value }
}

function firstLine(text: string | undefined): string | undefined {
  const line = text?.split('\n').map((l) => l.trim()).find(Boolean)
  return line ? (line.length > 200 ? `${line.slice(0, 199)}…` : line) : undefined
}

/** The error a refusal body carries: `{error}`, `{message}`, or `{error:{message}}`. */
export function refusalText(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return typeof result === 'string' ? firstLine(result) : undefined
  const r = result as { error?: unknown; message?: unknown; reason?: unknown }
  if (typeof r.error === 'string') return r.error
  if (r.error && typeof r.error === 'object' && typeof (r.error as { message?: unknown }).message === 'string') {
    return (r.error as { message: string }).message
  }
  if (typeof r.message === 'string') return r.message
  return typeof r.reason === 'string' ? r.reason : undefined
}

function fold(renderer: ToolRenderer, calls: ResolvedCall[]): FoldClass {
  return typeof renderer.fold === 'function' ? renderer.fold(calls) : (renderer.fold ?? 'read')
}

/** Whether a settled row stays in view: an effect, or a failure no later call of its kind recovered. */
export function staysInView(renderer: ToolRenderer, calls: ResolvedCall[], turn: readonly ResolvedCall[]): boolean {
  if (fold(renderer, calls) === 'effect') return true
  const failed = calls.filter((c) => c.status === 'error')
  if (!failed.length) return false
  const last = calls[calls.length - 1]!
  return !turn.some((c) => c.index > last.index && c.key === last.key && c.status === 'done')
}

/** Build a registry from renderers keyed by tool name (or by the key a route resolves to). */
export function createToolRegistry(kinds: Record<string, ToolRenderer>, options: ToolRegistryOptions = {}): ToolRegistry {
  const labels: MaskLabels = { ...DEFAULT_MASK_LABELS, ...options.maskLabels }
  const shells = new Set(options.shellTools ?? DEFAULT_SHELLS)
  const writers = new Set(options.writeTools ?? DEFAULT_WRITERS)
  const routeFallback = options.routeFallback ?? 'http'
  const aliases = options.aliases ?? {}
  const fallback = options.fallback
  const keyOf = (name: string) => (Object.hasOwn(kinds, name) ? name : Object.hasOwn(aliases, name) ? aliases[name]! : name)

  function renderer(key: string): ToolRenderer {
    const found = Object.hasOwn(kinds, key) ? kinds[key] : Object.hasOwn(aliases, key) ? kinds[aliases[key]!] : undefined
    if (found) return found
    if (fallback) return fallback
    return { icon: null, summary: () => ({ verb: key }) }
  }

  function routeOf(http: ShellHttpCall): { key: string; args: Record<string, unknown> } {
    for (const route of options.routes ?? []) {
      const methods = typeof route.method === 'string' ? [route.method] : route.method
      if (!methods.includes('*') && !methods.includes(http.method)) continue
      const match = route.path.exec(http.path)
      if (match) return { key: route.key, args: route.args?.(http, match) ?? { ...http.query, ...(isRecord(http.body) ? http.body : {}) } }
    }
    return { key: routeFallback, args: { method: http.method, path: http.path, ...http.query } }
  }

  function resolveTurn(calls: readonly ChatToolCallInfo[]): ResolvedTurn {
    const files = new Map<string, TurnFile>()
    const resolved: ResolvedCall[] = []
    const rows = new Map<string, ResolvedCall[][]>()
    const hidden = new Set<string>()
    for (const call of calls) {
      const args = call.args ?? {}
      const out = toolOutput(call)
      const timing = { startedAt: call.startedAt, endedAt: call.endedAt }
      const base: Omit<ResolvedCall, 'id' | 'key' | 'source' | 'index'> = {
        call, args, status: call.status, result: parseJson(out.text) ?? out.value, output: out.text, error: out.error, ...timing,
      }
      const own: ResolvedCall[] = []
      const command = typeof args.command === 'string' ? args.command : undefined
      if (shells.has(call.name) && command !== undefined) {
        const https = options.base ? shellHttpCalls(command, options.base, out.text, files) : []
        https.forEach((http, i) => {
          const route = routeOf(http)
          const refused = http.status !== undefined && http.status >= 400
          const status = call.status === 'running' ? 'running' : refused || (http.status === undefined && !out.ok) ? 'error' : 'done'
          own.push({
            ...base, id: https.length > 1 ? `${call.id}#${i}` : call.id, key: route.key, args: route.args, http, httpStatus: http.status,
            status, result: http.output !== undefined ? parseJson(http.output) : https.length === 1 ? base.result : undefined,
            output: http.output ?? (https.length === 1 ? out.text : undefined),
            error: refused ? (refusalText(parseJson(http.output)) ?? `HTTP ${http.status}`) : status === 'error' ? out.error : undefined,
            source: { kind: 'shell', tool: call.name, method: http.method, path: http.path }, index: 0,
          })
          if (http.bodyKnown && http.bodyFile) {
            const writer = files.get(http.bodyFile)?.callId
            if (writer) hidden.add(writer)
          }
        })
        for (const [path, content] of heredocFiles(command)) if (path !== '-') files.set(path, { content })
        if (!own.length) own.push({ ...base, id: call.id, key: keyOf('bash'), source: { kind: 'native', name: call.name }, index: 0 })
      } else {
        const key = keyOf(call.name)
        const typed = Object.hasOwn(kinds, key) && !Object.hasOwn(aliases, call.name) && key === call.name && /[_-]/.test(key)
        own.push({ ...base, id: call.id, key, source: typed ? { kind: 'typed', name: call.name } : { kind: 'native', name: call.name }, index: 0 })
        const path = typeof args.filePath === 'string' ? args.filePath : typeof args.path === 'string' ? args.path : undefined
        if (writers.has(call.name) && path && typeof args.content === 'string') files.set(path, { content: args.content, callId: call.id })
      }
      const groups: ResolvedCall[][] = []
      for (const r of own) {
        r.index = resolved.length
        resolved.push(r)
        const last = groups[groups.length - 1]
        if (last && last[0]!.key === r.key && renderer(r.key).merge) last.push(r)
        else groups.push([r])
      }
      rows.set(call.id, groups)
    }
    return { calls: resolved, rows, hidden }
  }

  return { renderer, resolveTurn, labels, mark: options.mark }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** A row's state across merged calls: running while any runs, failed when any failed. */
export function groupStatus(calls: readonly ResolvedCall[]): 'running' | 'done' | 'error' {
  if (calls.some((c) => c.status === 'running')) return 'running'
  return calls.some((c) => c.status === 'error') ? 'error' : 'done'
}

/** Read a string argument by any of its names. */
export function str(args: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const v = args[name]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number') return String(v)
  }
  return undefined
}

/** A value's field, when the value is a record. */
export function field(value: unknown, ...path: string[]): unknown {
  let cur: unknown = value
  for (const key of path) {
    if (!isRecord(cur)) return undefined
    cur = cur[key]
  }
  return cur
}
