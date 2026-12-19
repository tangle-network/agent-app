/** Small pieces every tool render shares: object chips, masked code, pills, copy, favicons and durations. */
import { useState, type ReactNode } from 'react'
import { CheckGlyph } from '../control-glyphs'
import { LockGlyph } from '../editor-glyphs'
import { CopyGlyph } from './glyphs'
import { DEFAULT_MASK_LABELS, maskedString, maskInline, maskSecrets, shortId, type MaskLabels, type MaskResult } from './mask'
import type { ObjectRef } from './registry'

/** "820 ms", "4.2s", "1m 33s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)
  return s ? `${m}m ${s}s` : `${m}m`
}

/** "3 plays", "1 play". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** A path's last segment. */
export function baseName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path
}

/** A URL's host without `www.`, or the text itself when it is not a URL. */
export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}

const CHIP = 'inline-block min-w-0 max-w-full truncate rounded-[var(--radius-sm)] border border-border bg-[var(--md3-surface-container)] px-1.5 align-middle leading-5'

/** The object a row names. Titles and queries read in quotes; files, commands and ids in mono; a URL with its
 *  favicon. Text is masked before it renders. The chip truncates; its title attribute carries the masked whole. */
export function ObjectChip({ object, labels = DEFAULT_MASK_LABELS }: { object: ObjectRef; labels?: MaskLabels }) {
  switch (object.kind) {
    case 'text':
      return <span className="min-w-0 truncate font-medium text-foreground">{maskInline(object.text, labels)}</span>
    case 'title':
    case 'query': {
      const text = maskInline(object.text, labels)
      return <span title={text} className={`${CHIP} text-[13px] text-foreground`}>“{text}”</span>
    }
    case 'file':
      return <span title={maskInline(object.path, labels)} className={`${CHIP} font-mono text-xs text-foreground`}>{maskInline(baseName(object.path), labels)}</span>
    case 'command':
    case 'id': {
      const text = maskInline(object.text.split('\n')[0] ?? '', labels)
      return <span title={text} className={`${CHIP} font-mono text-xs text-foreground`}>{text}</span>
    }
    case 'url': {
      const host = hostOf(object.url)
      let path = ''
      try { path = new URL(object.url).pathname.replace(/\/$/, '') } catch { /* not a URL: host is the text */ }
      return (
        <span title={maskInline(object.url, labels)} className={`${CHIP} inline-flex items-center gap-1 text-[13px] text-foreground`}>
          <Favicon host={host} />
          <span className="truncate">{host}<span className="text-muted-foreground">{maskInline(path, labels)}</span></span>
        </span>
      )
    }
  }
}

/** A letter tile for a site: no request leaves the page for a favicon. */
export function Favicon({ host, size = 'sm' }: { host: string; size?: 'sm' | 'md' }) {
  const letter = (host.replace(/^www\./, '')[0] ?? '?').toUpperCase()
  const box = size === 'md' ? 'size-5 text-[11px]' : 'size-3.5 text-[9px]'
  return (
    <span aria-hidden className={`inline-flex ${box} shrink-0 items-center justify-center rounded-[3px] bg-muted font-semibold leading-none text-muted-foreground`}>
      {letter}
    </span>
  )
}

export type PillTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent'

const PILL: Record<PillTone, string> = {
  neutral: 'border-border bg-muted text-muted-foreground',
  success: 'border-[var(--surface-success-border)] bg-[var(--surface-success-bg)] text-[var(--surface-success-text)]',
  warning: 'border-[var(--surface-warning-border)] bg-[var(--surface-warning-bg)] text-[var(--surface-warning-text)]',
  danger: 'border-[var(--surface-danger-border)] bg-[var(--surface-danger-bg)] text-[var(--surface-danger-text)]',
  info: 'border-[var(--surface-info-border)] bg-[var(--surface-info-bg)] text-[var(--surface-info-text)]',
  accent: 'border-transparent bg-[var(--accent-soft)] text-[var(--accent-text)]',
}

/** A small status label. */
export function Pill({ tone = 'neutral', children, className = '' }: { tone?: PillTone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-xs font-medium ${PILL[tone]} ${className}`}>
      {children}
    </span>
  )
}

/** A masked secret, shown as a labeled lock chip in place of its value. */
export function MaskChip({ label }: { label: string }) {
  return (
    <span
      data-masked=""
      className="mx-px inline-flex items-center gap-1 rounded-[4px] border border-[var(--surface-warning-border)] bg-[var(--surface-warning-bg)] px-1 align-baseline font-sans text-[11px] leading-4 text-[var(--surface-warning-text)]"
    >
      <LockGlyph className="size-2.5" />{label}
    </span>
  )
}

/** Copy masked text: secrets copy as `[label]`, never as their value. */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200) }, () => undefined)
      }}
      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {done ? <CheckGlyph className="size-3.5" /> : <CopyGlyph className="size-3.5" />}
    </button>
  )
}

export type CodeLanguage = 'json' | 'shell' | 'text'

const JSON_TOKENS = /("(?:[^"\\\n]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g
const SHELL_TOKENS =
  /(#[^\n]*)|('[^']*'|"(?:[^"\\]|\\.)*")|((?:^|(?<=[\s;|&(]))-{1,2}[A-Za-z][\w-]*)|(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$@)|((?:^|(?<=[;|&(\n]\s*))(?:curl|disco|jq|cat|ls|echo|grep|sed|head|tail|python3?|node|git|cd|mkdir|rm|cp|mv|tee|wc|find|sort|npm|pnpm|cargo)\b)/gm

const TOKEN_CLASS = {
  key: 'text-[var(--code-function)]',
  string: 'text-[var(--code-string)]',
  keyword: 'text-[var(--code-keyword)]',
  number: 'text-[var(--code-number)]',
  comment: 'text-[var(--code-comment)]',
  variable: 'text-[var(--code-number)]',
  command: 'text-[var(--code-function)] font-medium',
} as const

type Token = { text: string; cls?: string }

function tokenize(text: string, language: CodeLanguage): Token[] {
  if (language === 'text') return [{ text }]
  const re = language === 'json' ? JSON_TOKENS : SHELL_TOKENS
  const tokens: Token[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) tokens.push({ text: text.slice(last, at) })
    if (language === 'json') {
      if (m[1]) {
        tokens.push({ text: m[1], cls: m[2] ? TOKEN_CLASS.key : TOKEN_CLASS.string })
        if (m[2]) tokens.push({ text: m[2] })
      } else tokens.push({ text: m[0], cls: m[3] ? TOKEN_CLASS.keyword : TOKEN_CLASS.number })
    } else {
      const cls = m[1] ? TOKEN_CLASS.comment : m[2] ? TOKEN_CLASS.string : m[3] ? TOKEN_CLASS.keyword : m[4] ? TOKEN_CLASS.variable : TOKEN_CLASS.command
      tokens.push({ text: m[0], cls })
    }
    last = at + m[0].length
  }
  if (last < text.length) tokens.push({ text: text.slice(last) })
  return tokens
}

/** A masked piece as the highlighter sees it: private-use characters no token pattern matches, so a placeholder is
 *  never split by a number or keyword rule. The index rides in one character after U+E100. */
const PLACEHOLDER = /\uE000([\uE100-\uF8FF])\uE001/g
const placeholder = (i: number) => `\uE000${String.fromCharCode(0xe100 + Math.min(i, 0xf8ff - 0xe100))}\uE001`

/** Masked, highlighted code. The masker runs first; highlighting sees each secret as an opaque placeholder, so a
 *  string that held a token still reads as one string. */
export function MaskedCode({ masked, language, labels = DEFAULT_MASK_LABELS }: { masked: MaskResult; language: CodeLanguage; labels?: MaskLabels }) {
  const joined = masked.pieces.map((p, i) => (p.kind === 'text' ? p.text.replace(/[\uE000\uE001]/g, '') : placeholder(i))).join('')
  const out: ReactNode[] = []
  tokenize(joined, language).forEach((token, t) => {
    let last = 0
    const parts: ReactNode[] = []
    for (const m of token.text.matchAll(PLACEHOLDER)) {
      const at = m.index ?? 0
      if (at > last) parts.push(token.text.slice(last, at))
      const piece = masked.pieces[(m[1] ?? '').charCodeAt(0) - 0xe100]
      if (piece?.kind === 'mask') parts.push(<MaskChip key={`m${t}-${at}`} label={labels[piece.mask]} />)
      else if (piece?.kind === 'id') parts.push(<span key={`i${t}-${at}`} title={piece.id} className="underline decoration-dotted underline-offset-2">{shortId(piece.id)}</span>)
      last = at + m[0].length
    }
    if (last < token.text.length) parts.push(token.text.slice(last))
    out.push(token.cls ? <span key={t} className={token.cls}>{parts}</span> : <span key={t}>{parts}</span>)
  })
  return <>{out}</>
}

/** A titled code pane with a copy button. Text is masked inside; nothing raw reaches the DOM. */
export function CodePane({ title, text, language, labels = DEFAULT_MASK_LABELS, maxHeight = 'max-h-72' }: {
  title: ReactNode; text: string; language: CodeLanguage; labels?: MaskLabels; maxHeight?: string
}) {
  const masked = maskSecrets(text)
  return (
    <div className="min-w-0 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--code-edge)] bg-[var(--code-surface)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--code-edge)] py-0.5 pl-3 pr-1 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{title}</span>
        <CopyButton text={maskedString(masked, labels)} />
      </div>
      <pre className={`${maxHeight} overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-relaxed text-[var(--code-text)]`}>
        <MaskedCode masked={masked} language={language} labels={labels} />
      </pre>
    </div>
  )
}

/** JSON pretty-printed, or the text as it came. */
export function pretty(value: unknown): { text: string; language: CodeLanguage } {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed && typeof parsed === 'object') return { text: JSON.stringify(parsed, null, 2), language: 'json' }
    } catch { /* plain text */ }
    return { text: value, language: 'text' }
  }
  if (value === undefined) return { text: '', language: 'text' }
  return { text: JSON.stringify(value, null, 2), language: 'json' }
}
