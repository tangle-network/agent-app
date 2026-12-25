import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ComposerModelPicker, type ComposerChoice } from '@tangle-network/ui/chat'
import { Command } from '@tangle-network/ui/primitives'
import { isModelAvailable, MAX_RECOMMENDED_MODELS, sortModelsByFreshness, type CatalogModel } from '../runtime/model-catalog'
import { fieldPickerTriggerClass, OVERLAY_SHADOW, PickerTrigger, pickerRootClass, quietPickerTriggerClass, type PickerVariant } from './picker-presentation'
import { PopoverSurface, usePopover } from './popover-surface'

export interface ModelPickerProps {
  /** Controlled, opaque saved id. Never replaced merely because the catalogue omits it. */
  value: string
  onChange: (id: string) => void
  /** Catalogue models — from `GET`ing the app's catalogue route (see
   *  `runtime/model-catalog`), plus any product-specific entries appended.
   *  `capabilityMarks` are drawn before a row's second line, such as the marks of the agents it names. */
  models: Array<CatalogModel & { capabilityMarks?: ReactNode }>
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
  /** Replaces "No models match your search", to say what was searched. */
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
  // Models that can run come first; the rest follow with their reasons.
  const sorted = sortModelsByFreshness(models).sort((a, b) => Number(isModelAvailable(b)) - Number(isModelAvailable(a)))
  const featured = sorted.filter(row => row.featured).slice(0, MAX_RECOMMENDED_MODELS)
  const current = new Set((featured.length ? featured : sorted.slice(0, MAX_RECOMMENDED_MODELS)).map(row => row.id))
  current.add(value)
  const choice = (row: CatalogModel) => ({ value: row.id, label: row.name, provider: row.maker ?? row.provider,
    makerLabel: row.maker ?? row.provider, icon: badge?.(row.maker ?? row.provider), price: formatModelPrice(row),
    // A row is a name and a price. Its only note is why a model cannot run: the catalogue's paragraph filled the menu.
    description: row.statusReason, disabled: !isModelAvailable(row) })
  const options: ComposerChoice[] = sorted.filter(row => current.has(row.id)).map(choice)
  if (value && !options.some(row => row.value === value)) {
    options.unshift({ value, label: value, disabled: true })
  }
  return { options, olderModels: sorted.filter(row => !current.has(row.id)).map(choice) }
}

/** Punctuation is not part of a name here: "gpt 5" finds "GPT-5". */
const searchText = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Every word typed must appear. A match keeps the list's own order, where a ranked search would reorder it. */
function matchModel(item: string, search: string, keywords?: string[]) {
  const text = searchText([item, ...keywords ?? []].join(' '))
  return searchText(search).split(' ').every(term => text.includes(term)) ? 1 : 0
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
  if (!props.id && !props.variant && !props.triggerContent && !props.groups && !props.footer &&
      !props.priorityGroup && !props.recommendedLabel && !props.onOpenChange && !props.noMatches && !defaultOption &&
      !disabled && !loading && error == null && !props['aria-label'] && !props['aria-labelledby'] && !props['aria-describedby'] &&
      (!value || selected)) {
    return <ComposerModelPicker value={value} onChange={onChange} {...options} />
  }

  const groups = new Map<string, ModelPickerProps['models']>()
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
      <Command label="Choose a model" filter={matchModel}>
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
            {groups.get(label)!.map(row => {
              // One line under the name: why a model cannot run, else what it is.
              const detail = row.statusReason ?? row.capability
              return <Command.Item key={row.id} value={'model:' + row.id}
                keywords={[row.name, row.provider, row.description ?? '', row.maker ?? '', row.servedBy ?? '', row.capability ?? '', row.statusReason ?? '']}
                onSelect={() => choose(row.id)} title={`${row.name} (${row.id})`}
                className="flex items-center gap-2 rounded-md p-2 data-[selected=true]:bg-accent">
                {renderProviderBadge?.(row.maker ?? row.provider)}<span className="min-w-0">{row.name}
                  {detail && <small className="block text-muted-foreground">
                    {row.capabilityMarks && <>{row.capabilityMarks} </>}{detail}</small>}</span>
                <small className="ml-auto shrink-0">{formatModelPrice(row)}</small>
              </Command.Item>
            })}
          </Command.Group>)}
        </Command.List>}
      </Command>
      {props.footer}
    </PopoverSurface>
  </div>
}
