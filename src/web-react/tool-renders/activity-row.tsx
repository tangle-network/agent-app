/**
 * One step of an agent's turn as a row: its icon, a plain sentence with the object in a chip, and its state. The icon
 * stays when the row opens; the chevron sits at the trailing edge. A running step shimmers, counts up, and draws a
 * hairline under itself. Opened, it shows the renderer's card and the masked Details.
 *
 * The 22px slot stays centered on the timeline rail. Text and glyphs follow the transcript scale.
 */
import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { TRANSCRIPT_TEXT } from '@tangle-network/ui/chat'
import { Markdown } from '@tangle-network/ui/markdown'
import { BrainGlyph } from '../control-glyphs'
import { BanGlyph, ChevronGlyph } from './glyphs'
import { DEFAULT_MASK_LABELS, type MaskLabels } from './mask'
import { formatDuration, ObjectChip } from './parts'
import { RawDetails } from './raw-details'
import { groupStatus, type ResolvedCall, type ToolContext, type ToolRenderer, type ToolSummary } from './registry'

/** Re-render once a second while `active`, so a live counter advances between events. */
function useSecondTick(active: boolean): void {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [active])
}

const seen = new Map<string, { start?: number; end?: number }>()

/** When this page first saw a call running and when it saw it settle, for producers that send no timing. */
export function observeCall(id: string, running: boolean, now: number = Date.now()): { start?: number; end?: number } {
  let t = seen.get(id)
  if (!t) {
    t = {}
    seen.set(id, t)
    if (seen.size > 4000) {
      const oldest = seen.keys().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
  }
  if (running) { if (t.start === undefined) t.start = now } else if (t.start !== undefined && t.end === undefined) t.end = now
  return t
}

/** A row's start and end: the producer's times, else what this page observed. */
export function callSpan(calls: readonly ResolvedCall[]): { start?: number; end?: number } {
  let start: number | undefined
  let end: number | undefined
  for (const c of calls) {
    const o = observeCall(c.id, c.status === 'running')
    const s = c.startedAt ?? o.start
    const e = c.endedAt ?? o.end
    if (s !== undefined && (start === undefined || s < start)) start = s
    if (e !== undefined && (end === undefined || e > end)) end = e
  }
  return { start, end }
}

export const ROW = `group/row flex min-h-11 w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left ${TRANSCRIPT_TEXT}`
export const SLOT = 'relative z-[1] flex size-[1.375rem] shrink-0 items-center justify-center rounded-full bg-background [&_svg]:size-[1.125em]'
/** Cards and error lines start under the sentence, past the glyph slot. */
const ROW_INDENT = 'ml-[2.375rem]'

function objectsOf(summary: ToolSummary) {
  return summary.object ? (Array.isArray(summary.object) ? summary.object : [summary.object]) : []
}

/** A dot between two facts: a wide space with the dot painted behind it. Where the line breaks the browser drops the
 *  space, and the dot with it, so no line starts or ends with one. */
const DOT = 'bg-[radial-gradient(circle,currentColor_0.08em,transparent_0.12em)] [word-spacing:0.55em]'

/** The collapsed sentence: verb, objects ("A and B", "A and 3 more") and meta. Meta never truncates. */
export function Sentence({ summary, running, labels = DEFAULT_MASK_LABELS }: { summary: ToolSummary; running?: boolean; labels?: MaskLabels }) {
  const objects = objectsOf(summary)
  const metaList: Array<string | undefined | false> = Array.isArray(summary.meta) ? summary.meta : [summary.meta]
  const meta = metaList.filter((m): m is string => typeof m === 'string' && m.length > 0)
  const shown = objects.length > 2 ? objects.slice(0, 1) : objects
  return (
    // Runs as text rather than clipping: on a phone the object moves to a second line whole instead of losing its words.
    <span className="min-w-0 flex-1 py-0.5 text-muted-foreground [overflow-wrap:anywhere]">
      <span className={running ? 'agent-shimmer' : 'text-foreground'}>{summary.verb}</span>
      {shown.map((o, i) => (
        <Fragment key={i}>{i > 0 ? ' and ' : ' '}<ObjectChip object={o} labels={labels} /></Fragment>
      ))}
      {objects.length > 2 && ` and ${objects.length - 1} more`}
      {meta.map((fact, i) => (
        <Fragment key={i}><span className={DOT}>{' '}</span><span className="inline-block max-w-full">{fact}</span></Fragment>
      ))}
    </span>
  )
}

/** The 2px bar under a running row. */
export function LiveHairline() {
  return (
    <span aria-hidden className={`pointer-events-none absolute bottom-0 ${ROW_INDENT} right-2 left-0 h-0.5 overflow-hidden rounded-full bg-border`}>
      <span className="agent-progress absolute inset-y-0 w-1/3 rounded-full bg-[var(--accent-solid,var(--brand-primary))]" />
    </span>
  )
}

/** One step: icon, sentence, state; opened, its card and Details. */
export function ActivityRow({ calls, renderer, ctx, className = '', style, defaultOpen = false }: {
  calls: ResolvedCall[]; renderer: ToolRenderer; ctx: ToolContext; className?: string; style?: CSSProperties; defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const status = groupStatus(calls)
  const running = status === 'running'
  useSecondTick(running)
  const summary = renderer.summary(calls, ctx)
  const { start, end } = callSpan(calls)
  const elapsed = start !== undefined ? (running ? Date.now() - start : end !== undefined ? end - start : undefined) : undefined
  const card = open ? renderer.card?.(calls, ctx) : null
  const failed = status === 'error' || summary.tone !== undefined
  const errorText = summary.error ?? (status === 'error' ? calls.find((c) => c.error)?.error : undefined)
  const iconTone = running ? 'text-[var(--accent-text)]' : failed ? 'text-[var(--surface-danger-text)]' : 'text-muted-foreground'
  const icon: ReactNode = summary.tone === 'refused' && !renderer.icon ? <BanGlyph /> : renderer.icon
  return (
    <div data-activity-row={calls[0]?.key} data-status={status} data-state={open ? 'open' : 'closed'} className={`relative ${className}`} style={style}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`${ROW} cursor-pointer hover:bg-[var(--md3-surface-container)]`}>
        <span className={`${SLOT} ${iconTone}`}>{icon}</span>
        <Sentence summary={summary} running={running} labels={ctx.labels} />
        {elapsed !== undefined && elapsed >= 1000 && (
          <span className={`shrink-0 tabular-nums ${running ? 'text-[var(--accent-text)]' : 'text-muted-foreground'}`}>{formatDuration(elapsed)}</span>
        )}
        <ChevronGlyph className={`size-[1.125em] shrink-0 text-muted-foreground transition-[transform,opacity] ${open ? 'rotate-90 opacity-100' : 'opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100 [@media(hover:none)]:opacity-50'}`} />
      </button>
      {running && <LiveHairline />}
      {errorText && !open && <p className={`${ROW_INDENT} pb-1 pr-2 ${TRANSCRIPT_TEXT} [overflow-wrap:anywhere] text-[var(--surface-danger-text)]`}>{errorText}</p>}
      {open && (
        <div className={`${ROW_INDENT} mb-2 mt-1 overflow-hidden rounded-[var(--radius-lg)] border border-border bg-[var(--md3-surface-container)]`}>
          {card}
          <RawDetails calls={calls} labels={ctx.labels} durationMs={elapsed} />
        </div>
      )}
    </div>
  )
}

function preview(text: string): string {
  const flat = text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim()
  const first = flat.split(/(?<=[.!?])\s/)[0] ?? flat
  return first.length > 140 ? `${first.slice(0, 139)}…` : first
}

/** A run of the model's thinking. Live, its newest lines stream into a four-line window that fades at the top;
 *  settled, it is one row, "Thought for 29s · <first sentence>", that opens to the whole text. */
export function ThinkingRow({ text, startedAt, endedAt, live, renderText }: {
  text: string; startedAt?: number; endedAt?: number; live: boolean; renderText?: (text: string) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  useSecondTick(live)
  if (!text.trim()) return null
  const elapsed = startedAt !== undefined ? (live ? Date.now() - startedAt : endedAt !== undefined ? endedAt - startedAt : undefined) : undefined
  if (live) {
    return (
      <div data-thinking="live" className="relative">
        <div className={ROW}>
          <span className={`${SLOT} text-[var(--accent-text)]`}><BrainGlyph /></span>
          <span className="agent-shimmer flex-1">Thinking</span>
          {elapsed !== undefined && elapsed >= 1000 && <span className="shrink-0 tabular-nums text-[var(--accent-text)]">{formatDuration(elapsed)}</span>}
        </div>
        <div
          aria-live="off"
          className={`${ROW_INDENT} mr-2 flex max-h-[6.6em] flex-col justify-end overflow-hidden text-[15px] leading-[1.65] text-muted-foreground [mask-image:linear-gradient(to_bottom,transparent,#000_2em)]`}
        >
          <p className="whitespace-pre-wrap break-words">
            {text.length > 900 ? text.slice(-900) : text}
            <span aria-hidden data-motion="essential" className="ml-0.5 inline-block h-[1em] w-[3px] translate-y-[2px] animate-[agent-caret_1s_step-end_infinite] rounded-sm bg-[var(--accent-solid,var(--brand-primary))]" />
          </p>
        </div>
      </div>
    )
  }
  const label = elapsed !== undefined && elapsed >= 1000 ? `Thought for ${formatDuration(elapsed)}` : 'Thought'
  return (
    <div data-thinking="settled" data-state={open ? 'open' : 'closed'} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`${ROW} cursor-pointer hover:bg-[var(--md3-surface-container)]`}>
        <span className={`${SLOT} text-muted-foreground`}><BrainGlyph /></span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span className="shrink-0 text-muted-foreground group-hover/row:text-foreground">{label}</span>
          <span className="min-w-0 truncate text-muted-foreground/80">· {preview(text)}</span>
        </span>
        <ChevronGlyph className={`size-[1.125em] shrink-0 text-muted-foreground transition-[transform,opacity] ${open ? 'rotate-90' : 'opacity-0 group-hover/row:opacity-100 [@media(hover:none)]:opacity-50'}`} />
      </button>
      {open && (
        <div className={`${ROW_INDENT} mb-2 mt-1 max-h-[min(28rem,60dvh)] overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-[var(--md3-surface-container)] px-4 py-3 text-[15px] leading-relaxed text-foreground`}>
          {renderText ? renderText(text) : <Markdown className="text-[15px] leading-relaxed">{text}</Markdown>}
        </div>
      )}
    </div>
  )
}
