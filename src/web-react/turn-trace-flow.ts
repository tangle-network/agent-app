/**
 * The OTLP JSON `routes.trace` answers, projected onto the trace inspector (charts `FlowTrace`) on the turn's own
 * clock, and the trace URL of a turn in history. No React: the drawer renders it, and a test reads the route's answer
 * through it.
 */
import type { FlowSpan, FlowTrace } from '@tangle-network/charts'
import { decodeOtlpTraceExport, type OtlpDecodedValue } from '@tangle-network/agent-trace-contract/otlp'
import { executionIdOfAssistantRow, turnTraceUrl } from '../turn-trace/url'

/** The trace URL of the turn an assistant row answered, from the path the client posts turns to; null for a row the
 *  chat route did not key by its execution id. */
export function turnTraceUrlForMessage(turnPath: string, messageId: string): string | null {
  const executionId = executionIdOfAssistantRow(messageId)
  return executionId ? turnTraceUrl(turnPath, executionId) : null
}

const num = (value: OtlpDecodedValue | undefined): number | undefined => {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}
const nanosToMs = (nanos: string | undefined): number => (nanos ? Number(BigInt(nanos) / 1000n) / 1000 : 0)

/** What the inspector shows for each kind of turn span: the turn is the agent row, model and tool calls are theirs, and
 *  every other step (admission, network, the Router, the box, persistence) is a wait the member sat through. */
function flowKind(name: string, spanKind: OtlpDecodedValue | undefined, isRoot: boolean): FlowSpan['kind'] {
  if (isRoot) return 'pipeline'
  if (spanKind === 'model' || name === 'model.call') return 'model'
  if (spanKind === 'tool' || name === 'tool.call') return 'tool'
  return 'waiting'
}

export interface TurnTraceFlow {
  flow: FlowTrace
  traceId: string
  /** The turn root's attributes as served: the host's labels (checks, scores, costs, tiers) for a product's facts. */
  attributes: Readonly<Record<string, OtlpDecodedValue>>
  /** The host's own wall time for the turn. A host that adds lanes before or after it (a browser click, a Workflow
   *  tail) draws a root longer than this, and `flow.totalMs` is then the longer whole. */
  wallMs?: number
  coveragePct?: number
  firstVisibleMs?: number
  firstTextMs?: number
}

/** The OTLP JSON `routes.trace` answers, projected onto the inspector's trace on the turn's own clock. A re-entered
 *  execution holds one root per attempt; this draws the latest attempt. Null when it holds no turn root. */
export function turnTraceFlow(exported: unknown): TurnTraceFlow | null {
  const all = decodeOtlpTraceExport(exported)
  const root = all.filter((span) => span.name === 'agent_app.turn' && !span.parent_span_id)
    .sort((a, b) => nanosToMs(b.start_time_unix_nano) - nanosToMs(a.start_time_unix_nano))[0]
  if (!root) return null
  // The chosen attempt's tree only, whatever order the spans come in.
  const kept = new Set([root.span_id])
  for (let size = 0; size !== kept.size;) {
    size = kept.size
    for (const span of all) if (span.parent_span_id && kept.has(span.parent_span_id)) kept.add(span.span_id)
  }
  const spans = all.filter((span) => kept.has(span.span_id))
  const origin = nanosToMs(root.start_time_unix_nano)
  const attr = root.span_attributes
  const flow: FlowSpan[] = spans.map((span) => {
    const a = span.span_attributes
    const isRoot = span === root
    const detail = a['gen_ai.request.model'] ?? a['gen_ai.tool.name']
    const promptTokens = num(a['gen_ai.usage.input_tokens'])
    const completionTokens = num(a['gen_ai.usage.output_tokens'])
    const cachedTokens = num(a['gen_ai.usage.cache_read.input_tokens'])
    return {
      id: span.span_id,
      ...(!isRoot && span.parent_span_id ? { parentId: span.parent_span_id } : {}),
      kind: flowKind(span.name, a['tangle.turn.span_kind'], isRoot),
      name: isRoot ? 'Turn' : span.name,
      startMs: nanosToMs(span.start_time_unix_nano) - origin,
      endMs: nanosToMs(span.end_time_unix_nano) - origin,
      status: span.status_code === 2 ? 'failed' : 'done',
      ...(typeof detail === 'string' && !isRoot ? { detail } : {}),
      ...(isRoot && typeof a['gen_ai.request.model'] === 'string' ? { detail: a['gen_ai.request.model'] } : {}),
      ...(promptTokens !== undefined ? { promptTokens } : {}),
      ...(completionTokens !== undefined ? { completionTokens } : {}),
      ...(cachedTokens !== undefined ? { cachedTokens } : {}),
      ...(a.approx === true ? { approx: true } : {}),
    }
  })
  // Token totals over the model calls only: their children (network, stream) carry none of their own.
  const calls = flow.filter((span) => span.kind === 'model' && span.promptTokens !== undefined)
  const total = (key: 'promptTokens' | 'completionTokens') =>
    calls.length === 0 ? undefined : calls.reduce((sum, span) => sum + (span[key] ?? 0), 0)
  const promptTokens = total('promptTokens')
  const completionTokens = total('completionTokens')
  const modelCalls = num(attr['tangle.turn.model_calls'])
  const toolCalls = num(attr['tangle.turn.tool_calls'])
  const wallMs = num(attr['tangle.turn.wall_ms'])
  const coveragePct = num(attr['tangle.turn.coverage_pct'])
  const firstVisibleMs = num(attr['tangle.turn.first_visible_ms'])
  const firstTextMs = num(attr['tangle.turn.first_text_ms'])
  return {
    traceId: root.trace_id,
    attributes: attr,
    flow: {
      spans: flow,
      totalMs: nanosToMs(root.end_time_unix_nano) - origin,
      ...(promptTokens !== undefined ? { promptTokens } : {}),
      ...(completionTokens !== undefined ? { completionTokens } : {}),
      ...(modelCalls !== undefined ? { modelCalls } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      // The turn's own failure is its status, not one more failed step.
      errors: flow.filter((span) => span.status === 'failed' && span.kind !== 'pipeline').length,
    },
    ...(wallMs !== undefined ? { wallMs } : {}),
    ...(coveragePct !== undefined ? { coveragePct } : {}),
    ...(firstVisibleMs !== undefined ? { firstVisibleMs } : {}),
    ...(firstTextMs !== undefined ? { firstTextMs } : {}),
  }
}

const seconds = (ms: number | undefined) => (ms === undefined ? 'unknown' : `${(ms / 1000).toFixed(1)} s`)

/** A host whose lanes run past its own wall time (a browser click before it, a Workflow tail after) draws a longer root. */
const LONGER_ROOT_MS = 100

/** The turn's headline numbers, each with its unit. "In all" is the drawn root, the same whole the waterfall shows; when
 *  the host's own wall time is shorter, it is named as the host's part, with the marks measured on its clock. */
export function turnTraceSummary(trace: TurnTraceFlow): string {
  const wall = trace.wallMs
  if (wall === undefined || trace.flow.totalMs - wall < LONGER_ROOT_MS) {
    return [
      `${seconds(wall ?? trace.flow.totalMs)} in all`,
      `first output after ${seconds(trace.firstVisibleMs)}`,
      `first answer text after ${seconds(trace.firstTextMs)}`,
      ...(trace.coveragePct === undefined ? [] : [`${trace.coveragePct}% of the time inside a named step`]),
    ].join(' · ')
  }
  return [
    `${seconds(trace.flow.totalMs)} in all`,
    `${seconds(wall)} of it on the server, which showed the first output after ${seconds(trace.firstVisibleMs)} and the first answer text after ${seconds(trace.firstTextMs)}`,
    ...(trace.coveragePct === undefined ? [] : [`${trace.coveragePct}% of the server's time inside a named step`]),
  ].join(' · ')
}
