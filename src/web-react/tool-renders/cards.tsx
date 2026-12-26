/**
 * Expanded cards, one per kind of thing an action produces: a change from one value to another, a result list, score
 * bars, gauges, a team, a file grid, a refusal, a terminal, a file preview, a diff, sources, a checklist, a helper
 * agent and a skill. Products compose them in their renderers; every card styles only with Brand tokens.
 */
import type { ReactNode } from 'react'
import { formatBytes } from '../../chat-routes/wire'
import { FileTextGlyph } from './glyphs'
import { DEFAULT_MASK_LABELS, maskInline, maskSecrets, type MaskLabels } from './mask'
import { baseName, Favicon, hostOf, MaskedCode, Pill, plural, type PillTone } from './parts'

const LABEL = 'text-xs text-muted-foreground'

/** A link an agent supplied, kept only when it is a path on this site or an http(s) address. */
export function safeHref(href: string | undefined): string | undefined {
  if (!href) return undefined
  if (/^\/(?!\/)/.test(href)) return href
  try { return /^https?:$/.test(new URL(href).protocol) ? href : undefined } catch { return undefined }
}

/** Card text comes from the agent and the app's answers: masked like the raw view, so a key never shows in a card. */
const m = (text: string) => maskInline(text)

/** The padded body every card shares. */
export function CardBody({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`min-w-0 space-y-3 px-4 py-3 text-sm ${className}`}>{children}</div>
}

/** A value before and after: a chat title, a setting. */
export function ChangeCard({ was, now, wasLabel = 'Was', nowLabel = 'Now' }: { was?: string; now: string; wasLabel?: string; nowLabel?: string }) {
  return (
    <CardBody>
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1.5">
        <dt className={LABEL}>{wasLabel}</dt>
        <dd className="min-w-0 break-words text-muted-foreground">
          {was ? <span className="line-through decoration-muted-foreground/60">{m(was)}</span> : <span className="italic">Untitled</span>}
        </dd>
        <dt className={LABEL}>{nowLabel}</dt>
        <dd className="min-w-0 break-words text-[15px] font-medium text-foreground">{m(now)}</dd>
      </dl>
    </CardBody>
  )
}

export interface ResultItem {
  title: string
  snippet?: string
  badge?: string
  /** A quiet mark at the row's end, such as "read next". */
  note?: string
  href?: string
}

/** Search results or any list of records. */
export function ResultList({ items, header, empty = 'No results' }: { items: ResultItem[]; header?: ReactNode; empty?: string }) {
  return (
    <CardBody>
      {header}
      {items.length === 0 ? <p className="text-muted-foreground">{empty}</p> : (
        <ul className="divide-y divide-border overflow-hidden rounded-[var(--radius-sm)] border border-border">
          {items.map((item, i) => {
            const href = safeHref(item.href)
            const title = href
              ? <a href={href} className="font-medium text-foreground underline-offset-2 hover:underline">{m(item.title)}</a>
              : <span className="font-medium text-foreground">{m(item.title)}</span>
            return (
              <li key={i} className="flex min-w-0 items-start gap-2.5 px-3 py-2">
                {item.badge && <span className="mt-0.5 shrink-0 rounded-[4px] bg-muted px-1.5 font-mono text-[11px] leading-5 text-muted-foreground">{item.badge}</span>}
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 flex-1 break-words">{title}</span>
                    {item.note && <span className="shrink-0 text-xs text-[var(--accent-text)]">{item.note}</span>}
                  </div>
                  {item.snippet && <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-muted-foreground">{m(item.snippet)}</p>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </CardBody>
  )
}

export interface ScoreDimension {
  name: string
  score: number
  max: number
  /** The pass floor for this dimension, drawn as a tick. */
  floor?: number
  reason?: string
}

/** Score bars with floor ticks. On a narrow card each reason sits under its bar instead of beside it. */
export function ScoreBars({ dims, verdict, verdictTone = 'neutral', total, note, footer }: {
  dims: ScoreDimension[]; verdict?: string; verdictTone?: PillTone; total?: string; note?: string; footer?: ReactNode
}) {
  return (
    <div className="@container">
      <CardBody>
        {(verdict || total) && (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {verdict && <Pill tone={verdictTone}>{verdict}</Pill>}
            {note && <span className="text-[13px] text-muted-foreground">{note}</span>}
            {total && <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">{total}</span>}
          </div>
        )}
        <ul className="space-y-2.5">
          {dims.map((d) => {
            const pct = d.max > 0 ? Math.max(0, Math.min(1, d.score / d.max)) : 0
            const below = d.floor !== undefined && d.score < d.floor
            return (
              <li key={d.name} className="grid grid-cols-[6.5rem_1fr_2.5rem] items-center gap-x-3 gap-y-0.5 @xl:grid-cols-[7rem_9rem_2.5rem_1fr]">
                <span className="truncate text-[13px] text-foreground">{d.name}</span>
                <span className="relative h-1.5 rounded-full bg-muted" role="img" aria-label={`${d.name} ${d.score} of ${d.max}${d.floor !== undefined ? `, floor ${d.floor}` : ''}`}>
                  <span
                    className={`absolute inset-y-0 left-0 rounded-full ${below ? 'bg-[var(--surface-warning-text)]' : 'bg-[var(--accent-solid,var(--brand-primary))]'}`}
                    style={{ width: `${pct * 100}%` }}
                  />
                  {d.floor !== undefined && d.max > 0 && (
                    <span aria-hidden className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground/70" style={{ left: `calc(${(d.floor / d.max) * 100}% - 1px)` }} />
                  )}
                </span>
                <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">{d.score}/{d.max}</span>
                {d.reason && (
                  <span className={`col-span-3 text-[13px] leading-snug @xl:col-span-1 @xl:truncate ${below ? 'text-[var(--surface-warning-text)]' : 'text-muted-foreground'}`} title={m(d.reason)}>
                    {m(d.reason)}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        {footer && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">{footer}</div>}
      </CardBody>
    </div>
  )
}

/** A measured amount against its limit: time used of the cap, spend of the budget. */
export function Gauge({ label, value, max, text, tone = 'accent' }: { label: string; value: number; max: number; text: string; tone?: 'accent' | 'warning' | 'danger' }) {
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0
  const fill = tone === 'danger' ? 'bg-[var(--surface-danger-text)]' : tone === 'warning' ? 'bg-[var(--surface-warning-text)]' : 'bg-[var(--accent-solid,var(--brand-primary))]'
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono tabular-nums text-foreground">{text}</span>
      </div>
      <div className="mt-1 h-1.5 rounded-full bg-muted" role="img" aria-label={`${label} ${text}`}>
        <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct * 100}%` }} />
      </div>
    </div>
  )
}

/** Label/value rows. */
export function Facts({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode] | null | undefined | false> }) {
  const shown = rows.filter((r): r is readonly [string, ReactNode] => !!r && r[1] !== undefined && r[1] !== null && r[1] !== '')
  if (!shown.length) return null
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
      {shown.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className={LABEL}>{k}</dt>
          <dd className="min-w-0 break-words text-[13px] text-foreground">{typeof v === 'string' ? m(v) : v}</dd>
        </div>
      ))}
    </dl>
  )
}

function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean)
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?'
}

/** A team as chips, each with its `avatar`, a mark up to 20px, or else its initials. */
export function TeamChips({ members }: { members: Array<{ name: string; role?: string; avatar?: ReactNode }> }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {members.map((member, i) => (
        <li key={i} title={member.role ? `${m(member.name)} · ${member.role}` : m(member.name)}
          className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-border bg-background py-0.5 pl-0.5 pr-2.5 text-xs text-foreground">
          {member.avatar
            ? <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center">{member.avatar}</span>
            : <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft,var(--accent-surface-strong))] text-[9px] font-semibold text-[var(--accent-text)]">
                {initials(member.role ?? member.name)}
              </span>}
          <span className="truncate">{m(member.name)}</span>
        </li>
      ))}
    </ul>
  )
}


/** Files in a grid with their sizes. */
export function FileGrid({ files, more }: { files: Array<{ path: string; size?: number; href?: string }>; more?: ReactNode }) {
  return (
    <div className="space-y-2">
      <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {files.map((f, i) => {
          const name = (
            <span className="flex min-w-0 items-center gap-1.5">
              <FileTextGlyph className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-mono text-xs text-foreground" title={m(f.path)}>{m(f.path)}</span>
            </span>
          )
          const href = safeHref(f.href)
          return (
            <li key={i} className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border bg-background px-2 py-1.5">
              {href ? <a href={href} className="min-w-0 hover:underline">{name}</a> : name}
              {f.size !== undefined && <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{formatBytes(f.size)}</span>}
            </li>
          )
        })}
      </ul>
      {more}
    </div>
  )
}

/** A refusal in the app's own words, quoted. */
export function RefusalQuote({ who, text, note }: { who: string; text: string; note?: ReactNode }) {
  return (
    <CardBody>
      <blockquote className="rounded-[var(--radius-lg)] bg-[var(--surface-danger-bg)] px-3 py-2">
        <p className="text-xs text-muted-foreground">{who}</p>
        <p className="mt-0.5 break-words text-foreground">“{m(text)}”</p>
      </blockquote>
      {note && <p className="text-[13px] text-muted-foreground">{note}</p>}
    </CardBody>
  )
}

/** A command and its output, with the exit state. Both are masked. */
export function TerminalCard({ command, output, exitCode, running, labels = DEFAULT_MASK_LABELS }: {
  command: string; output?: string; exitCode?: number; running?: boolean; labels?: MaskLabels
}) {
  const failed = exitCode !== undefined && exitCode !== 0
  const lines = (output ?? '').replace(/\s+$/, '')
  return (
    <div className="m-3 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--code-edge,hsl(var(--border)))] bg-[var(--code-surface,hsl(var(--muted)))]">
      <div className="flex items-start gap-2 px-3 pt-2">
        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-[var(--code-text,hsl(var(--foreground)))]">
          <span className="select-none text-[var(--code-prompt,var(--accent-text))]">$ </span>
          <MaskedCode masked={maskSecrets(command)} language="shell" labels={labels} />
        </pre>
        {running ? <Pill tone="accent">running</Pill> : exitCode !== undefined ? <Pill tone={failed ? 'danger' : 'success'}>exit {exitCode}</Pill> : null}
      </div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words px-3 pb-2 pt-1 font-mono text-xs leading-relaxed text-[var(--code-output,hsl(var(--muted-foreground)))]">
        {lines ? <MaskedCode masked={maskSecrets(lines)} language="text" labels={labels} /> : <span className="italic text-[var(--code-dim,hsl(var(--muted-foreground)))]">{running ? 'Waiting for output…' : 'No output'}</span>}
      </pre>
    </div>
  )
}

/** A file's header line: icon, name, folder and a trailing note. */
function FileHeader({ path, note }: { path: string; note?: ReactNode }) {
  const dir = path.includes('/') ? path.slice(0, path.length - baseName(path).length) : ''
  return (
    <div className="flex min-w-0 items-center gap-2 border-b border-[var(--code-edge,hsl(var(--border)))] px-3 py-1.5 text-xs">
      <FileTextGlyph className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-mono" title={path}>
        <span className="text-muted-foreground">{dir}</span><span className="text-foreground">{baseName(path)}</span>
      </span>
      {note && <span className="ml-auto shrink-0 text-muted-foreground">{note}</span>}
    </div>
  )
}

/** A numbered preview of a file's lines. */
export function FilePreviewCard({ path, lines, note, labels = DEFAULT_MASK_LABELS }: {
  path: string; lines: Array<{ n: number; text: string }>; note?: ReactNode; labels?: MaskLabels
}) {
  return (
    <div className="m-3 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--code-edge,hsl(var(--border)))] bg-[var(--code-surface,hsl(var(--muted)))]">
      <FileHeader path={path} note={note} />
      <div className="max-h-72 overflow-auto py-1.5 font-mono text-xs leading-relaxed">
        {lines.map((l) => (
          <div key={l.n} className="flex min-w-0">
            <span className="w-10 shrink-0 select-none pr-3 text-right tabular-nums text-[var(--code-dim,hsl(var(--muted-foreground)))]">{l.n}</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pr-3 text-[var(--code-text,hsl(var(--foreground)))]">
              <MaskedCode masked={maskSecrets(l.text)} language="text" labels={labels} />
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Removed and added lines of a file. A new file shows only added lines. */
export function DiffCard({ path, removed, added, note, labels = DEFAULT_MASK_LABELS }: {
  path: string; removed: string[]; added: string[]; note?: ReactNode; labels?: MaskLabels
}) {
  const line = (text: string, sign: '-' | '+', i: number) => (
    <div key={`${sign}${i}`} className={`flex min-w-0 ${sign === '-' ? 'bg-[var(--surface-danger-bg)]' : 'bg-[var(--surface-success-bg)]'}`}>
      <span className={`w-6 shrink-0 select-none text-center ${sign === '-' ? 'text-[var(--surface-danger-text)]' : 'text-[var(--surface-success-text)]'}`}>{sign}</span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pr-3 text-[var(--code-text,hsl(var(--foreground)))]">
        <MaskedCode masked={maskSecrets(text)} language="text" labels={labels} />
      </span>
    </div>
  )
  return (
    <div className="m-3 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--code-edge,hsl(var(--border)))] bg-[var(--code-surface,hsl(var(--muted)))]">
      <FileHeader path={path} note={note ?? <><span className="text-[var(--surface-success-text)]">+{added.length}</span>{removed.length > 0 && <span className="ml-1.5 text-[var(--surface-danger-text)]">−{removed.length}</span>}</>} />
      <div className="max-h-72 overflow-auto py-1 font-mono text-xs leading-relaxed">
        {removed.map((t, i) => line(t, '-', i))}
        {added.map((t, i) => line(t, '+', i))}
      </div>
    </div>
  )
}

/** Web sources with a letter favicon, title, address and excerpt. */
export function SourceList({ sources, labels = DEFAULT_MASK_LABELS }: { sources: Array<{ url: string; title?: string; snippet?: string; note?: string }>; labels?: MaskLabels }) {
  return (
    <CardBody>
      <ol className="space-y-2.5">
        {sources.map((s, i) => {
          const host = hostOf(s.url)
          const href = safeHref(s.url)
          const title = s.title ? maskInline(s.title, labels) : host
          return (
            <li key={i} className="flex min-w-0 gap-2.5">
              <Favicon host={host} size="md" />
              <div className="min-w-0 flex-1">
                {href
                  ? <a href={href} target="_blank" rel="noreferrer" className="block truncate font-medium text-foreground underline-offset-2 hover:underline">{title}</a>
                  : <span className="block truncate font-medium text-foreground">{title}</span>}
                <p className="truncate text-xs text-muted-foreground">{maskInline(s.url.replace(/^https?:\/\/(www\.)?/, ''), labels)}</p>
                {s.snippet && <p className="mt-1 line-clamp-3 text-[13px] leading-snug text-muted-foreground">{maskInline(s.snippet, labels)}</p>}
                {s.note && <p className="mt-1 text-xs text-[var(--surface-danger-text)]">{s.note}</p>}
              </div>
            </li>
          )
        })}
      </ol>
    </CardBody>
  )
}

export type ChecklistStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

/** A to-do list with each item's state. */
export function ChecklistCard({ items }: { items: Array<{ text: string; status: ChecklistStatus }> }) {
  return (
    <CardBody>
      <ul className="space-y-1.5">
        {items.map((item, i) => (
          <li key={i} className="flex min-w-0 items-start gap-2.5">
            <span aria-hidden className={`mt-[3px] inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border ${
              item.status === 'completed' ? 'border-[var(--accent-solid,var(--brand-primary))] bg-[var(--accent-solid,var(--brand-primary))] text-[var(--btn-primary-text)]'
                : item.status === 'in_progress' ? 'border-[var(--accent-solid,var(--brand-primary))]' : 'border-border'}`}>
              {item.status === 'completed' && <svg viewBox="0 0 24 24" className="size-2.5" fill="none" stroke="currentColor" strokeWidth={3}><path d="M20 6 9 17l-5-5" /></svg>}
              {item.status === 'in_progress' && <span className="size-1.5 rounded-full bg-[var(--accent-solid,var(--brand-primary))]" />}
            </span>
            <span className={`min-w-0 break-words text-[13px] ${item.status === 'completed' || item.status === 'cancelled' ? 'text-muted-foreground' : 'text-foreground'} ${item.status === 'cancelled' ? 'line-through' : ''}`}>
              {m(item.text)}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{items.filter((i) => i.status === 'completed').length} of {plural(items.length, 'item')} done</p>
    </CardBody>
  )
}

/** A helper agent's brief and what it returned. */
export function SubagentCard({ agent, brief, result }: { agent?: string; brief?: string; result?: string }) {
  return (
    <CardBody>
      <Facts rows={[agent ? (['Agent', agent] as const) : null]} />
      {brief && <p className="line-clamp-4 whitespace-pre-wrap text-[13px] text-muted-foreground">{m(brief)}</p>}
      {result && (
        <div className="rounded-[var(--radius-sm)] border border-border bg-background px-3 py-2">
          <p className="mb-1 text-xs text-muted-foreground">Returned</p>
          <p className="line-clamp-6 whitespace-pre-wrap text-[13px] text-foreground">{m(result)}</p>
        </div>
      )}
    </CardBody>
  )
}

/** A loaded skill: what it is for and its sections, each with the line it starts on. */
export function SkillCard({ description, sections, lineCount }: { description?: string; sections: Array<{ title: string; line: number }>; lineCount?: number }) {
  return (
    <CardBody>
      {description && <p className="text-[13px] leading-snug text-foreground">{m(description)}</p>}
      {sections.length > 0 && (
        <ol className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
          {sections.map((s, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-2">
              <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{s.line}</span>
              <span className="truncate text-[13px] text-foreground">{s.title}</span>
            </li>
          ))}
        </ol>
      )}
      {lineCount !== undefined && <p className="text-xs text-muted-foreground">{plural(lineCount, 'line')}</p>}
    </CardBody>
  )
}

/** Any JSON result as readable fields: strings as text, numbers in mono, lists by count, records as compact JSON. */
export function KeyValueCard({ value, labels = DEFAULT_MASK_LABELS }: { value: unknown; labels?: MaskLabels }) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'object') {
    return <CardBody><p className="whitespace-pre-wrap break-words text-[13px] text-foreground">{maskInline(String(value).slice(0, 2000), labels)}</p></CardBody>
  }
  const entries: Array<readonly [string, unknown]> = Array.isArray(value)
    ? value.slice(0, 12).map((v: unknown, i: number) => [String(i + 1), v] as const)
    : Object.entries(value).slice(0, 14)
  return (
    <CardBody>
      <Facts rows={entries.map(([k, v]): readonly [string, ReactNode] => [k, <FieldValue key={k} value={v} labels={labels} />])} />
    </CardBody>
  )
}

function FieldValue({ value, labels }: { value: unknown; labels: MaskLabels }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">none</span>
  if (typeof value === 'string') return <span>{maskInline(value.length > 400 ? `${value.slice(0, 399)}…` : value, labels)}</span>
  if (typeof value === 'number' || typeof value === 'boolean') return <span className="font-mono text-xs">{String(value)}</span>
  if (Array.isArray(value)) return <span className="text-muted-foreground">{plural(value.length, 'item')}</span>
  const json = JSON.stringify(value)
  return <span className="font-mono text-xs text-muted-foreground">{maskInline(json.length > 240 ? `${json.slice(0, 239)}…` : json, labels)}</span>
}
