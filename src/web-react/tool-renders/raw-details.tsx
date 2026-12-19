/**
 * The raw call behind "Details": where it came from (a typed tool or a `curl` in a shell), the input, a body file the
 * turn wrote earlier, and the output, each pretty-printed and masked. The bar says how many secrets were masked
 * before anything rendered.
 */
import { useState } from 'react'
import { LockGlyph } from '../editor-glyphs'
import { ChevronGlyph } from './glyphs'
import { maskSecrets, type MaskLabels } from './mask'
import { CodePane, formatDuration, plural, pretty } from './parts'
import type { ResolvedCall } from './registry'
import { prettyShell } from './shell'

interface Pane { title: string; text: string; language: 'json' | 'shell' | 'text' }

function panesOf(calls: readonly ResolvedCall[]): Pane[] {
  const panes: Pane[] = []
  const first = calls[0]
  if (!first) return panes
  const command = typeof first.call.args?.command === 'string' ? first.call.args.command : undefined
  if (command !== undefined) panes.push({ title: `Input · ${first.call.name}`, text: prettyShell(command), language: 'shell' })
  else if (first.call.args && Object.keys(first.call.args).length) {
    panes.push({ title: `Input · ${first.call.name}`, text: JSON.stringify(first.call.args, null, 2), language: 'json' })
  }
  for (const call of calls) {
    const http = call.http
    if (http?.bodyFile) {
      const known = http.bodyText !== undefined
      const shown = known ? pretty(http.bodyText) : { text: '(not written in this turn)', language: 'text' as const }
      const title = http.bodyFile === '-' ? 'Body · the heredoc it read' : `Body · ${http.bodyFile}${known ? ', written earlier this turn' : ''}`
      panes.push({ title, ...shown })
    }
  }
  calls.forEach((call, i) => {
    if (call.output === undefined || call.output === '') return
    const label = call.httpStatus !== undefined ? `Output · HTTP ${call.httpStatus}` : 'Output'
    panes.push({ title: calls.length > 1 ? `${label} · call ${i + 1}` : label, ...pretty(call.output) })
  })
  if (calls.length === 1 && first.output === undefined && first.error) panes.push({ title: 'Error', text: first.error, language: 'text' })
  return panes
}

/** "curl in bash", "typed tool disco_page", "bash". */
export function sourceLabel(call: ResolvedCall): string {
  if (call.source.kind === 'shell') return `curl in ${call.source.tool}`
  if (call.source.kind === 'typed') return `typed tool ${call.source.name}`
  return call.source.name
}

function metaOf(calls: readonly ResolvedCall[], durationMs?: number): string {
  const first = calls[0]
  const parts: string[] = []
  if (calls.length > 1) parts.push(plural(calls.length, 'call'))
  else if (first?.http) parts.push(first.http.method, ...(first.httpStatus !== undefined ? [String(first.httpStatus)] : []))
  if (durationMs !== undefined && durationMs >= 1) parts.push(formatDuration(durationMs))
  return parts.join(' · ')
}

/** The Details bar and its panes. Closed by default; every pane is masked as it renders. */
export function RawDetails({ calls, labels, durationMs }: { calls: readonly ResolvedCall[]; labels: MaskLabels; durationMs?: number }) {
  const [open, setOpen] = useState(false)
  const panes = panesOf(calls)
  const first = calls[0]
  if (!first || !panes.length) return null
  const masked = panes.reduce((n, p) => n + maskSecrets(p.text).count, 0)
  const meta = metaOf(calls, durationMs)
  return (
    <div className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-2 px-4 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronGlyph className={`size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="shrink-0 font-medium">Details</span>
        <span data-source={first.source.kind} className="min-w-0 truncate rounded-[4px] bg-muted px-1.5 font-mono text-[11px] leading-5">{sourceLabel(first)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 tabular-nums">
          {masked > 0 && (
            <span data-masked-count={masked} className="inline-flex items-center gap-1">
              <LockGlyph className="size-3" />{plural(masked, 'secret')} masked
            </span>
          )}
          {meta && <span className="hidden sm:inline">{masked > 0 ? '· ' : ''}{meta}</span>}
        </span>
      </button>
      {open && (
        <div className="space-y-2 px-4 pb-3">
          {panes.map((p, i) => <CodePane key={i} title={p.title} text={p.text} language={p.language} labels={labels} />)}
        </div>
      )}
    </div>
  )
}
