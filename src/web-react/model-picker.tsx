import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ComposerModelPicker, type ComposerChoice } from '@tangle-network/ui/chat'
import { Command, StatusPill } from '@tangle-network/ui/primitives'
import { MAX_RECOMMENDED_MODELS, sortModelsByFreshness, type CatalogModel } from '../runtime/model-catalog'
import { fieldPickerTriggerClass, OVERLAY_SHADOW, PickerTrigger, pickerRootClass, quietPickerTriggerClass, type PickerVariant } from './picker-presentation'
import { PopoverSurface, usePopover } from './popover-surface'

export interface ModelPickerProps {
  /** Controlled, opaque saved id. Never replaced merely because the catalogue omits it. */
  value: string
  onChange: (id: string) => void
  /** Catalogue models — from `GET`ing the app's catalogue route (see
   *  `runtime/model-catalog`), plus any product-specific entries appended. */
  models: CatalogModel[]
  /** Host-owned request state. Loading takes precedence over error and results. */
  loading?: boolean
  /** Host-safe failure message. null/undefined means no failure; even '' is an error. */
  error?: string | null
  /** Ask the host to retry. The host owns fetching, loading, errors and cancellation. */
  onRetry?: () => void
  /** Disable the trigger and close an open picker; does not change the saved value. */
  disabled?: boolean
  /** Associations belong to the trigger button, not its surrounding div. */
  id?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  /** Replaces the maker mark. A distinct route host still uses ProviderLogo. */
  renderProviderBadge?: (provider: string) => ReactNode
  /** Section label for `featured` models. */
  recommendedLabel?: string
  /** Pin a labeled section to the TOP of the list (above Recommended) for the
   *  models a product wants surfaced first — e.g. a tuner app's own fine-tuned
   *  models (`{ label: 'Your Fine-Tuned Models', match: (m) => m.provider === 'tuner' }`).
   *  Matching models are shown only in this section, not duplicated below. */
  priorityGroup?: {
    label: string
    match: (model: CatalogModel) => boolean
  }
  /** Labeled sections shown when the picker opens, in order, after `priorityGroup` and before Recommended: a
   *  product's own grouping of its models, such as one section per connected account. A model shows in the first
   *  group it matches and nowhere below it. A group lists its models in the order `models` gives them. */
  groups?: ReadonlyArray<{ key: string; label: string; match: (model: CatalogModel) => boolean }>
  /** The panel's last rows, below the list: the product's own actions and notices, such as "Add a model or key".
   *  Interactive elements here join the picker's arrow-key navigation when they are buttons. */
  footer?: ReactNode
  /** What the list says when a search matches nothing, such as a hint to add a key for that model. Receives the trimmed search. */
  noMatches?: (query: string) => ReactNode
  /** Called when the panel opens or closes, so a host can load what the list needs only when it is shown. */
  onOpenChange?: (open: boolean) => void
  /** Trigger treatment — see {@link PickerVariant}. Default `chip`. */
  variant?: PickerVariant
  /** Optional accessible trigger content for a picker docked beside an editable model field. */
  triggerContent?: ReactNode
  /**
   * Offer "no selection" as the first row, for a setting that may defer to a
   * default chosen elsewhere. Choosing it calls `onChange('')`, and the trigger
   * shows this label while `value` is empty.
   */
  defaultOption?: { label: string }
}

function formatPrice(p?: string): string | undefined {
  if (!p) return undefined
  const n = Number(p)
  if (isNaN(n) || n === 0) return undefined
  const perM = n * 1_000_000
  const amount = Number.isInteger(perM) ? perM.toFixed(0) : perM.toFixed(2)
  return `$${amount}/M`
}

const OUTPUT_UNIT_LABEL: Record<NonNullable<CatalogModel['outputPrice']>['unit'], string> = {
  image: 'image',
  second: 'sec',
  minute: 'min',
  '1k_chars': '1K chars',
}

/** Per-output price in the unit that output comes in. Undefined when the catalogue has no price. */
export function formatModelPrice(model: Pick<CatalogModel, 'pricing' | 'outputPrice'>): string | undefined {
  const media = model.outputPrice
  if (media && Number.isFinite(media.usd) && media.usd > 0) {
    const amount = media.usd >= 1 ? media.usd.toFixed(2) : media.usd >= 0.01 ? String(Number(media.usd.toFixed(3))) : media.usd.toPrecision(2)
    return `$${amount}/${OUTPUT_UNIT_LABEL[media.unit]}`
  }
  return formatPrice(model.pricing?.prompt)
}

/** Project the host catalogue into the shared menu without rewriting its saved ID. */
export function composerModelOptions(models: readonly CatalogModel[], value: string, badge?: ModelPickerProps['renderProviderBadge']) {
  const sorted = sortModelsByFreshness(models)
  const featured = sorted.filter(row => row.featured).slice(0, MAX_RECOMMENDED_MODELS)
  const current = new Set((featured.length ? featured : sorted.slice(0, MAX_RECOMMENDED_MODELS)).map(row => row.id))
  current.add(value)
  const choice = (row: CatalogModel) => ({ value: row.id, label: row.name, provider: row.maker ?? row.provider,
    makerLabel: row.maker ?? row.provider, icon: badge?.(row.provider), price: formatModelPrice(row), description: row.description })
  const options: ComposerChoice[] = sorted.filter(row => current.has(row.id)).map(choice)
  if (value && !options.some(row => row.value === value)) {
    options.unshift({ value, label: value, disabled: true })
  }
  return { options, olderModels: sorted.filter(row => !current.has(row.id)).map(choice) }
}

/** Words in any order, ignoring case and punctuation: "sonnet claude" finds Claude Sonnet 4.5. */
export function matchesModelSearch(text: string, search: string): boolean {
  const fold = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const haystack = fold(text)
  return fold(search).split(' ').filter(Boolean).every(term => haystack.includes(term))
}

/** @deprecated Use ComposerModelPicker for chat. The form adapter also accepts host-owned groups and actions. */
export function ModelPicker(props: ModelPickerProps) {
  const { models, value, onChange, disabled, loading, error, onRetry, defaultOption, renderProviderBadge } = props
  const [open, setOpen] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const descriptionId = useId()
  const panelId = useId()
  const options = composerModelOptions(models, value, renderProviderBadge)
  const selected = models.find(row => row.id === value)
  const current = selected?.name ?? (value || defaultOption?.label || 'Choose a model')
  const changeOpen = (next: boolean) => { setOpen(next); if (!next) setQuery(''); props.onOpenChange?.(next) }
  useEffect(() => {
    if (disabled && open) { setOpen(false); props.onOpenChange?.(false) }
  }, [disabled, open, props.onOpenChange])
  const choose = (id: string) => { changeOpen(false); onChange(id) }
  // The form adapter opens on this package's own surface. It portals into an owning dialog, and an owning popover
  // still counts a click on a model row as inside itself.
  const shown = !disabled && open
  const { containerRef, triggerRef, panelRef, triggerProps } = usePopover(shown, changeOpen)
  useEffect(() => { if (shown) search.current?.focus({ preventScroll: true }) }, [shown])
  // Remeasure the surface when the catalogue arrives or fails; a fresh object every render would remeasure for ever.
  const contentKey = useMemo(() => ({ loading, error, models, value }), [loading, error, models, value])
  if (!props.id && !props.variant && !props.triggerContent && !props.groups && !props.footer && !props.noMatches &&
      !props.priorityGroup && !props.recommendedLabel && !props.onOpenChange && !defaultOption &&
      !disabled && !loading && error == null && !props['aria-label'] && !props['aria-labelledby'] && !props['aria-describedby'] &&
      (!value || selected)) {
    return <ComposerModelPicker value={value} onChange={onChange} {...options} />
  }

  const groups = new Map<string, CatalogModel[]>()
  const featured = new Set(options.options.map(option => option.value))
  for (const row of models) {
    const section = props.priorityGroup?.match(row) ? props.priorityGroup.label
      : props.groups?.find(group => group.match(row))?.label ??
        (featured.has(row.id) ? props.recommendedLabel ?? 'Recommended' : row.provider)
    const group = groups.get(section)
    if (group) group.push(row)
    else groups.set(section, [row])
  }
  const labels = [...new Set([props.priorityGroup?.label, ...(props.groups ?? []).map(group => group.label),
    props.recommendedLabel ?? 'Recommended', ...groups.keys()])]
  const field = props.variant === 'field'
  return <div ref={containerRef} className={pickerRootClass(field)} data-session-picker="model">
    <PickerTrigger variant={props.variant} {...triggerProps} aria-haspopup="dialog" aria-controls={shown ? panelId : undefined} id={props.id} disabled={disabled}
      data-state={shown ? 'open' : 'closed'}
      className={field ? fieldPickerTriggerClass({ interactive: !disabled })
        : props.variant === 'quiet' ? quietPickerTriggerClass({ interactive: !disabled }) : undefined}
      aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']}
      aria-describedby={[props['aria-describedby'], descriptionId].filter(Boolean).join(' ')}
      onClick={() => changeOpen(!open)} title={current}>{props.triggerContent ?? <span className="min-w-0 truncate">{current}</span>}</PickerTrigger>
    <span id={descriptionId} className="sr-only">{current}</span>
    <PopoverSurface open={shown} id={panelId} role="dialog" aria-label="Choose a model" triggerRef={triggerRef} panelRef={panelRef}
      contentKey={contentKey} matchTriggerWidth={field} side={field ? 'below' : undefined}
      className={`w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-card-edge bg-popover p-1 text-foreground ${OVERLAY_SHADOW}`}>
      <Command label="Choose a model" filter={(item, words, keywords) => matchesModelSearch([item, ...keywords ?? []].join(' '), words) ? 1 : 0}>
        <Command.Input ref={search} value={query} onValueChange={setQuery} aria-label="Search models" placeholder="Find a model" className="w-full rounded-md bg-muted px-3 py-2" />
        {value && !selected && <p className="py-2 text-sm">Saved model: {value}</p>}
        {/* Clearing a saved model needs no catalogue, so the default stays while it loads or has failed. */}
        {defaultOption && (loading || error != null) && <Command.List>
          <Command.Item value="default" onSelect={() => choose('')}>{defaultOption.label}</Command.Item>
        </Command.List>}
        {loading ? <p role="status">Loading models…</p> : error != null ? <div role="alert">
          {error || 'Could not load models.'} {onRetry && <button type="button" onClick={() => { search.current?.focus(); onRetry() }}>Retry</button>}
        </div> : <Command.List className="max-h-72 overflow-auto">
          <Command.Empty>{models.length ? props.noMatches?.(query.trim()) ?? 'No models match your search' : 'No models available'}</Command.Empty>
          {defaultOption && <Command.Item value="default" onSelect={() => choose('')}>{defaultOption.label}</Command.Item>}
          {labels.map(label => label && groups.has(label) && <Command.Group key={label} heading={label}>
            {groups.get(label)!.map(row => <Command.Item key={row.id} value={'model:' + row.id}
              keywords={[row.name, row.provider, row.description ?? '', row.maker ?? '', row.servedBy ?? '', row.capability ?? '', row.statusReason ?? '']}
              onSelect={() => choose(row.id)} title={`${row.name} (${row.id})`} className="flex items-center gap-2 rounded-md p-2 data-[selected=true]:bg-accent">
              {renderProviderBadge?.(row.provider)}<ModelRowText row={row} />
              <small className="ml-auto shrink-0" data-model-price>{formatModelPrice(row)}</small>
            </Command.Item>)}
          </Command.Group>)}
        </Command.List>}
      </Command>
      {props.footer}
    </PopoverSurface>
  </div>
}

/** A row's name, its status when it is limited or unavailable, and one line on what it is for or why it is flagged. */
function ModelRowText({ row }: { row: CatalogModel }) {
  const flagged = row.status === 'unavailable' || row.status === 'limited'
  const detail = row.capability ?? (flagged ? row.statusReason : undefined)
  return <span className="min-w-0 flex-1">
    <span className={`block break-words${row.status === 'unavailable' ? ' text-muted-foreground' : ''}`}>{row.name}</span>
    {flagged && <StatusPill tone="warning" size="sm" title={row.statusReason} data-model-status={row.status}>
      {row.status === 'unavailable' ? 'Unavailable' : 'Limited'}</StatusPill>}
    {detail && <span className="mt-0.5 block break-words text-sm text-muted-foreground" data-model-capability>{detail}</span>}
  </span>
}
