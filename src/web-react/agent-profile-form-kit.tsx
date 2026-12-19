/**
 * Layout and text conventions for the profile editor, kept in one place so
 * every section uses one type size, one spacing scale, and one control height.
 *
 * Type: 14px (`text-sm`) for labels, values, help, status, and errors; section
 * titles are 16px semibold. Nothing in the form is smaller.
 * Spacing: 8px from a label to its control, 16px between fields, 16px between
 * sections. Controls: `--control-height` for inputs, selects, pickers, and
 * buttons (`size="compact"`).
 *
 * Two-column field rows respond to the editor's own width through a container
 * query, so the form stays single-column inside a narrow side panel on a wide
 * screen. Fields are Brand's `Field`, and list-row states Brand's `StatusPill`.
 */
import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, CircleAlert, CircleCheck, Dot, LoaderCircle, type LucideIcon } from 'lucide-react'
import { Card, CardContent, Collapsible, CollapsibleContent, CollapsibleTrigger } from '@tangle-network/ui/primitives'

export const formText = {
  body: 'text-sm leading-6 text-foreground',
  muted: 'text-sm leading-6 text-muted-foreground',
  error: 'text-sm leading-6 text-destructive',
  label: 'text-sm font-medium leading-6 text-foreground',
  /** Section titles are the one step up: 16px semibold. */
  title: 'text-base font-semibold leading-6 text-foreground',
} as const

/** Two fields side by side once the editor is at least 36rem wide. */
export const formRow = 'grid gap-4 @xl/profile-editor:grid-cols-2'

/** A list row: its text, then its actions beside it when the editor is wide enough, or below it when narrow. */
export const listRow = 'flex flex-col gap-1 @lg/profile-editor:flex-row @lg/profile-editor:items-start @lg/profile-editor:justify-between @lg/profile-editor:gap-3'

/** Row actions are ghost buttons; pulling them left by their padding lines their text up with the row's text when stacked. */
export const rowActions = 'flex shrink-0 flex-wrap gap-1 -ml-3 @lg/profile-editor:ml-0'

export interface SectionProps {
  title: string
  /** One sentence on what the section controls. */
  description?: ReactNode
  /** Short trailing summary, such as "3 skills". */
  summary?: ReactNode
  /** Collapsible sections start closed unless this is set. */
  defaultOpen?: boolean
  collapsible?: boolean
  children: ReactNode
}

/** Profile copy and spacing compose the shared card and disclosure. */
export function Section({ title, description, summary, defaultOpen = false, collapsible = false, children }: SectionProps) {
  const headingId = useId()
  const [open, setOpen] = useState(defaultOpen)
  const header = <span className="flex min-w-0 flex-1 items-start justify-between gap-3">
    <span className="min-w-0 space-y-0.5">
      <span id={headingId} className={`block ${formText.title}`}>{title}</span>
      {description && <span className={`block ${formText.muted}`}>{description}</span>}
    </span>
    {(summary || collapsible) && <span className={`flex shrink-0 items-center gap-2 ${formText.muted}`}>
      {summary}
      {collapsible && <ChevronDown aria-hidden="true" className="size-4 group-data-[state=open]:rotate-180" />}
    </span>}
  </span>
  if (!collapsible) {
    return <Card role="region" aria-labelledby={headingId} className="min-w-0">
      <header className="flex px-4 pt-4">{header}</header>
      <CardContent className="min-w-0 space-y-4 p-4">{children}</CardContent>
    </Card>
  }
  return <Collapsible open={open} onOpenChange={setOpen} asChild>
    <Card className="group min-w-0">
      <CollapsibleTrigger aria-labelledby={headingId} className="flex w-full cursor-pointer rounded-xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        {header}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount hidden={!open} asChild><CardContent className="min-w-0 space-y-4 border-t border-border p-4">{children}</CardContent></CollapsibleContent>
    </Card>
  </Collapsible>
}

/** The tone of a field's inline status line. */
export type StatusTone = 'neutral' | 'pending' | 'success' | 'warning' | 'error'

// Brand's status ink, and the same lucide marks Brand's Field draws beside an error.
const STATUS: Record<StatusTone, { ink: string; Icon: LucideIcon; spin?: boolean }> = {
  neutral: { ink: 'text-muted-foreground', Icon: Dot },
  pending: { ink: 'text-muted-foreground', Icon: LoaderCircle, spin: true },
  success: { ink: 'text-[var(--surface-success-text)]', Icon: CircleCheck },
  warning: { ink: 'text-[var(--surface-warning-text)]', Icon: CircleAlert },
  error: { ink: 'text-[var(--surface-danger-text)]', Icon: CircleAlert },
}

/** An inline status with an icon: a check in progress, a passed check, or a failure. */
export function StatusLine({ tone, children, id }: { tone: StatusTone; children: ReactNode; id?: string }) {
  const { ink, Icon, spin } = STATUS[tone]
  return <p id={id} role={tone === 'error' ? 'alert' : 'status'} className={`flex items-start gap-2 text-sm leading-6 ${ink}`}>
    <span className="flex h-6 items-center"><Icon aria-hidden="true" className={`size-4 shrink-0${spin ? ' animate-spin motion-reduce:animate-none' : ''}`} /></span>
    <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
  </p>
}

/** A banner for a form-wide state, such as an error the person must fix before saving. */
export function Notice({ tone, children }: { tone: 'error' | 'info'; children: ReactNode }) {
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-lg border p-3 text-sm leading-6 ${tone === 'error'
    ? 'border-destructive/40 bg-destructive/5 text-foreground'
    : 'border-border bg-muted/50 text-foreground'}`}>{children}</div>
}

/** Attributes that keep password managers and browser autofill off fields that are not credentials. */
export const noAutofill = {
  autoComplete: 'off',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
  spellCheck: false,
} as const
