/**
 * A turn's steps as one timeline: thinking and actions in the order they happened, joined by a thin line through the
 * icon column, with the answer text between them where the agent wrote it. While the turn runs every step shows as it
 * happens. Once it settles, each run of three or more steps folds into one line ("Worked for 5m 18s · 12 steps") with
 * a sentence of what happened and a strip of icons; effects and unrecovered failures stay in view below it.
 *
 * Order and data flow belong to the producer (the segments); this module only decides how each part looks.
 */
import { useMemo, useState, type ReactNode } from 'react'
import type { ChatMessageSegment, ChatToolCallInfo } from '../chat-message-types'
import { staggerStyle } from '../motion'
import { ActivityRow, callSpan, ROW, SLOT, ThinkingRow } from './activity-row'
import { ChevronGlyph, SparkGlyph } from './glyphs'
import { formatDuration, plural } from './parts'
import { staysInView, type ResolvedCall, type ResolvedTurn, type ToolContext, type ToolRegistry, type ToolRenderer } from './registry'

/** A settled run of at least this many steps folds; shorter runs stay inline. */
export const FOLD_AT = 3

type NoticeSegment = Extract<ChatMessageSegment, { kind: 'notice' }>

type Item =
  | { kind: 'row'; key: string; calls: ResolvedCall[]; renderer: ToolRenderer }
  | { kind: 'thinking'; key: string; index: number; text: string; startedAt?: number; endedAt?: number }
  | { kind: 'text'; key: string; index: number; content: string }
  | { kind: 'notice'; key: string; index: number; segment: NoticeSegment }
  | { kind: 'custom'; key: string; node: ReactNode }

type Step = Extract<Item, { kind: 'row' | 'thinking' }>

function itemsOf(segments: readonly ChatMessageSegment[], turn: ResolvedTurn, registry: ToolRegistry,
  renderCall?: (call: ChatToolCallInfo) => ReactNode | null): Item[] {
  const items: Item[] = []
  segments.forEach((s, i) => {
    if (s.kind === 'text') items.push({ kind: 'text', key: `text-${i}`, index: i, content: s.content })
    else if (s.kind === 'notice') items.push({ kind: 'notice', key: `notice-${i}`, index: i, segment: s })
    else if (s.kind === 'reasoning') {
      if (s.content.trim()) items.push({ kind: 'thinking', key: `thinking-${i}`, index: i, text: s.content, startedAt: s.startedAt, endedAt: s.endedAt })
    }
    else if (!turn.hidden.has(s.call.id)) {
      const custom = renderCall?.(s.call)
      if (custom) { items.push({ kind: 'custom', key: `custom-${s.call.id}`, node: custom }); return }
      for (const calls of turn.rows.get(s.call.id) ?? []) {
        items.push({ kind: 'row', key: `row-${calls[0]!.id}`, calls, renderer: registry.renderer(calls[0]!.key) })
      }
    }
  })
  return items
}

/** "Renamed the chat", or the renderer's own phrase for `n` calls of its kind. */
function phraseOf(renderer: ToolRenderer, calls: ResolvedCall[], ctx: ToolContext): string {
  const failed = calls.filter((c) => c.status === 'error').length
  if (renderer.summarize) return renderer.summarize(calls.length, calls, failed)
  const said = renderer.summary(calls.slice(0, 1), ctx).verb.replace(/\s+(?:to|for|of|in|on|at|from|with|matching)$/i, '')
  const verb = said.charAt(0).toLowerCase() + said.slice(1)
  return calls.length > 1 ? `${verb} ${calls.length}×` : verb
}

function spanOf(steps: readonly Step[]): number | undefined {
  let start: number | undefined
  let end: number | undefined
  for (const s of steps) {
    const span = s.kind === 'row' ? callSpan(s.calls) : { start: s.startedAt, end: s.endedAt }
    if (span.start !== undefined && (start === undefined || span.start < start)) start = span.start
    if (span.end !== undefined && (end === undefined || span.end > end)) end = span.end
  }
  return start !== undefined && end !== undefined && end > start ? end - start : undefined
}

/** The settled turn's fold: the agent's mark, how long it worked, how many steps, what happened, and an icon strip. */
export function WorkSummary({ steps, ctx, mark, children }: { steps: Step[]; ctx: ToolContext; mark?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const rows = steps.filter((s): s is Extract<Step, { kind: 'row' }> => s.kind === 'row')
  const byKey = new Map<string, { renderer: ToolRenderer; calls: ResolvedCall[] }>()
  for (const r of rows) {
    const key = r.calls[0]!.key
    const entry = byKey.get(key) ?? { renderer: r.renderer, calls: [] }
    entry.calls.push(...r.calls)
    byKey.set(key, entry)
  }
  const phrases = [...byKey.values()].map(({ renderer, calls }) => phraseOf(renderer, calls, ctx))
  const sentence = phrases.join(' · ')
  const refused = rows.reduce((n, r) => n + r.calls.filter((c) => c.status === 'error').length, 0)
  const ms = spanOf(steps)
  const head = ms !== undefined && ms >= 1000 ? `Worked for ${formatDuration(ms)}` : 'Worked'
  const strip = [...byKey.values()].slice(0, 8)
  const showSentence = sentence && !open
  return (
    <div data-work-summary="" data-state={open ? 'open' : 'closed'} className="@container relative">
      <button
        type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className={`${ROW} cursor-pointer hover:bg-[var(--md3-surface-container)]`}
      >
        <span className={`${SLOT} text-[var(--accent-text)] ${showSentence ? 'mt-[calc((1lh-1.375rem)/2)] self-start' : ''}`}>
          {mark ?? <SparkGlyph />}
        </span>
        <span className="min-w-0 flex-1 text-muted-foreground">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1">
              <span className="font-medium text-foreground">{head}</span>{' '}
              <span className="inline-block">· {plural(steps.length, 'step')}</span>
              {refused > 0 && <>{' '}<span className="inline-block">· {refused} refused, recovered</span></>}
            </span>
            <span aria-hidden className="hidden shrink-0 items-center gap-1.5 @xs:flex [&_svg]:size-[1.125em]">
              {strip.map(({ renderer }, i) => <span key={i} className={i < 4 ? 'flex' : 'hidden @xl:flex'}>{renderer.icon}</span>)}
            </span>
            <ChevronGlyph className={`size-[1.125em] shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          </span>
          {showSentence && (
            <span className="line-clamp-3 [overflow-wrap:anywhere]">
              {sentence.charAt(0).toUpperCase() + sentence.slice(1)}
            </span>
          )}
        </span>
      </button>
      {open && <div className="mt-0.5">{children}</div>}
    </div>
  )
}

/** Steps joined by a thin line through the icon column. */
export function ActivityList({ children, count }: { children: ReactNode; count: number }) {
  return (
    <div data-activity-list="" className="relative flex flex-col gap-0.5">
      {count > 1 && <span aria-hidden className="absolute bottom-4 left-[1.1875rem] top-4 w-px -translate-x-1/2 bg-border" />}
      {children}
    </div>
  )
}

/** Render a turn's segments through the registry. `renderText` and `renderNotice` draw the answer and notices;
 *  `renderCall` may claim a call for its own card (a proposal awaiting approval) by returning a node. */
export function ActivityTimeline({ segments, streaming, registry, renderText, renderNotice, renderThinking, renderCall }: {
  segments: readonly ChatMessageSegment[]
  streaming: boolean
  registry: ToolRegistry
  renderText: (content: string, index: number, live: boolean) => ReactNode
  renderNotice: (segment: NoticeSegment, index: number) => ReactNode
  renderThinking?: (text: string) => ReactNode
  renderCall?: (call: ChatToolCallInfo) => ReactNode | null
}) {
  const calls = useMemo(() => segments.flatMap((s) => (s.kind === 'tool' ? [s.call] : [])), [segments])
  const turn = useMemo(() => registry.resolveTurn(calls), [registry, calls])
  const ctx: ToolContext = { turn: turn.calls, labels: registry.labels }
  const items = itemsOf(segments, turn, registry, renderCall)
  const lastIndex = segments.length - 1

  const step = (s: Step, i: number) => s.kind === 'row'
    ? <ActivityRow key={s.key} calls={s.calls} renderer={s.renderer} ctx={ctx} className="agent-arrive" style={staggerStyle(streaming ? 0 : Math.min(i, 8))} />
    : <ThinkingRow key={s.key} text={s.text} startedAt={s.startedAt} endedAt={s.endedAt} renderText={renderThinking}
        live={streaming && s.index === lastIndex && s.endedAt === undefined} />

  const out: ReactNode[] = []
  let run: Step[] = []
  const flush = () => {
    if (!run.length) return
    const steps = run
    run = []
    const first = steps[0]!.key
    if (!streaming && steps.length >= FOLD_AT) {
      const inside = steps.filter((s) => s.kind === 'thinking' || !staysInView(s.renderer, s.calls, turn.calls))
      const outside = steps.filter((s) => !inside.includes(s))
      if (inside.length >= 2) {
        out.push(
          <ActivityList key={`fold-${first}`} count={1 + outside.length}>
            <WorkSummary steps={inside} ctx={ctx} mark={registry.mark}>
              <ActivityList count={inside.length}>{inside.map(step)}</ActivityList>
            </WorkSummary>
            {outside.map(step)}
          </ActivityList>,
        )
        return
      }
    }
    out.push(<ActivityList key={`list-${first}`} count={steps.length}>{steps.map(step)}</ActivityList>)
  }
  for (const item of items) {
    if (item.kind === 'row' || item.kind === 'thinking') { run.push(item); continue }
    flush()
    if (item.kind === 'text') {
      const node = renderText(item.content, item.index, streaming && item.index === lastIndex)
      if (node !== null && node !== undefined && node !== false) out.push(<div key={item.key}>{node}</div>)
    }
    else if (item.kind === 'notice') out.push(<div key={item.key}>{renderNotice(item.segment, item.index)}</div>)
    else out.push(<div key={item.key}>{item.node}</div>)
  }
  flush()
  return <>{out}</>
}
