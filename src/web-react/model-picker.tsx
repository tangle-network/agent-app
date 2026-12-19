import { bindSearchPickerNavigation } from './focus-navigation'
/** Searchable catalog selection and truthful model price presentation. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ProviderLogo } from './provider-logo'
import { StatusPill } from '@tangle-network/ui/primitives'
import { MAX_RECOMMENDED_MODELS, sortModelsByFreshness, type CatalogModel } from '../runtime/model-catalog'
import { CheckGlyph, SearchGlyph, SparkleGlyph } from './control-glyphs'
import { usePopover, PopoverSurface } from './popover-surface'
import { PickerTrigger, PICKER_OPTION_LABEL, PICKER_OPTION_DETAIL, OVERLAY_SHADOW, POPOVER_OPTION_FOCUS, fieldPickerTriggerClass, quietPickerTriggerClass, type PickerVariant } from './picker-presentation'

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

function formatContext(len?: number): string | undefined {
  if (!len) return undefined
  if (len >= 1_000_000) return `${(len / 1_000_000).toFixed(1)}M ctx`
  if (len >= 1_000) return `${Math.round(len / 1_000)}K ctx`
  return `${len} ctx`
}

function ModelMarks({ model, size, renderProviderBadge }: {
  model: Pick<CatalogModel, 'provider' | 'maker' | 'servedBy'>
  size: number
  renderProviderBadge?: (provider: string) => ReactNode
}) {
  // Maker wins over the family. A fal-hosted Veo row shows Google, not fal.
  // A different route host is a second mark, so Together stays visible on GLM.
  const brand = model.maker?.trim() || model.provider
  const host = model.servedBy?.trim()
  const primary = renderProviderBadge ? renderProviderBadge(brand) : <ProviderLogo provider={brand} size={size} />
  if (!host || host.toLowerCase() === brand.toLowerCase()) return primary
  return <span className="inline-flex items-center gap-0.5">{primary}<ProviderLogo provider={host} size={size} /></span>
}

function SectionHeader({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </div>
  )
}

function ModelRow({
  model,
  selected,
  someTextModelsHaveTools,
  onSelect,
  renderProviderBadge,
}: {
  model: CatalogModel
  selected: boolean
  someTextModelsHaveTools: boolean
  onSelect: () => void
  renderProviderBadge?: (provider: string) => ReactNode
}) {
  const price = formatModelPrice(model)
  const media = model.output && model.output !== 'text'
  const ctx = !media && formatContext(model.contextLength)
  const showNoTools = !media && !model.supportsTools && someTextModelsHaveTools
  const thumb = media && (model.output === 'image' || model.output === 'video') ? model.previewUrl : undefined
  const unavailable = model.status === 'unavailable'
  const flagged = unavailable || model.status === 'limited'
  // A flagged model keeps its row and stays selectable; the warning tone, not a
  // grey sentence, says it cannot run as asked.
  const capability = model.capability ?? (flagged ? model.statusReason : undefined)
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      title={`${model.name} (${model.id})${model.servedBy ? ` · served by ${model.servedBy}` : ''}`}
      className={`flex min-h-10 w-full items-center gap-2 rounded-md px-3 py-1 text-left transition pointer-coarse:min-h-11 ${POPOVER_OPTION_FOCUS} ${
        selected ? 'bg-primary/10' : 'hover:bg-accent'
      }`}
    >
      {thumb ? (
        // A media model shows what it makes: a 40px example beside its name.
        <img src={thumb} alt="" loading="lazy" decoding="async" data-model-preview
          className={`size-10 shrink-0 rounded-md border border-border object-cover${unavailable ? ' opacity-50' : ''}`} />
      ) : (
        <span className="shrink-0" aria-hidden>
          <ModelMarks model={model} size={22} renderProviderBadge={renderProviderBadge} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {thumb && (
            <span className="shrink-0" aria-hidden>
              <ModelMarks model={model} size={18} renderProviderBadge={renderProviderBadge} />
            </span>
          )}
          <span className={`min-w-0 break-words ${PICKER_OPTION_LABEL} [overflow-wrap:anywhere]${unavailable ? ' text-muted-foreground' : ''}`}>{model.name}</span>
          {selected && <CheckGlyph className="size-3.5 shrink-0 text-primary" />}
        </span>
        {(flagged || showNoTools) && <span className={`flex flex-wrap items-center gap-x-2 ${PICKER_OPTION_DETAIL}`}>
          {flagged && (
            <StatusPill tone="warning" size="sm" className="shrink-0" title={model.statusReason} data-model-status={model.status}>
              {unavailable ? 'Unavailable' : 'Limited'}
            </StatusPill>
          )}
          {showNoTools && <span>no tools</span>}
        </span>}
        {/* The capability line wraps like the name: a phone has no hover to show a cut-off line in a tooltip
            (Disco's 390 px release check cut "Runs on OpenCode, Claude Code, Codex" short). */}
        {capability && (
          <span className={`mt-0.5 block break-words [overflow-wrap:anywhere] ${PICKER_OPTION_DETAIL}`} data-model-capability>{capability}</span>
        )}
      </span>
      {(price || ctx) && (
        <span className="flex shrink-0 flex-col items-end text-right leading-4 tabular-nums">
          {price && <span className="text-sm font-medium leading-4" data-model-price>{price}</span>}
          {ctx && <span className={PICKER_OPTION_DETAIL}>{ctx}</span>}
        </span>
      )}
    </button>
  )
}

/** Canonical picker (docs/ui-picker-canon.md). The host owns fetch, retry, and the saved id. */
export function ModelPicker({
  value, onChange, models, loading = false, error, onRetry, disabled = false,
  id, 'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledBy, 'aria-describedby': ariaDescribedBy,
  renderProviderBadge, recommendedLabel = 'Recommended', priorityGroup, groups, footer, onOpenChange,
  variant = 'chip', triggerContent, defaultOption,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const changeOpen = useCallback((next: boolean) => {
    onOpenChange?.(next && !disabled)
    setOpen(next && !disabled)
    if (!next) {
      setQuery('')
      setShowAll(false)
    }
  }, [disabled, onOpenChange])
  const expanded = open && !disabled
  const { containerRef, triggerRef, panelRef, triggerProps } = usePopover(expanded, changeOpen)
  const inputRef = useRef<HTMLInputElement>(null)
  const panelId = useId()
  const valueId = useId()
  const unavailable = error != null
  const sortedModels = useMemo(() => sortModelsByFreshness(models), [models])
  const someTextModelsHaveTools = models.some(model => (!model.output || model.output === 'text') && model.supportsTools)
  const contentKey = useMemo(() => ({ query, showAll, loading, error, models, value, priorityGroup, groups }),
    [query, showAll, loading, error, models, value, priorityGroup, groups])

  useEffect(() => {
    if (disabled) changeOpen(false)
  }, [disabled, changeOpen])

  useEffect(() => {
    if (!expanded) return
    // The portal's placement may commit a second render. Focus after that too.
    const focus = () => inputRef.current?.focus()
    focus()
    if (typeof requestAnimationFrame !== 'function') return
    const frame = requestAnimationFrame(focus)
    return () => cancelAnimationFrame(frame)
  }, [expanded])

  useEffect(() => {
    const panel = panelRef.current
    if (!expanded || !panel) return
    return bindSearchPickerNavigation({
      panel, input: () => inputRef.current, trigger: () => triggerRef.current,
      onClose: () => changeOpen(false), buttonSelector: 'button:not(:disabled)',
      homeEnd: true,
    })
  }, [expanded, changeOpen, panelRef, triggerRef])

  const selected = sortedModels.find((m) => m.id === value)
  const selectedLabel = selected?.name ?? value
  const describeValue = triggerContent != null || Boolean(id || ariaLabel || ariaLabelledBy)
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return null
    return sortedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        (m.description?.toLowerCase() ?? '').includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        (m.maker?.toLowerCase() ?? '').includes(q) ||
        (m.servedBy?.toLowerCase() ?? '').includes(q),
    )
  }, [sortedModels, query])

  const sections = useMemo(() => {
    const isPriority = priorityGroup ? (m: CatalogModel) => priorityGroup.match(m) : () => false
    const priority = priorityGroup ? sortedModels.filter(isPriority) : []
    const grouped = new Set(priority.map((model) => model.id))
    const named = (groups ?? []).map((group) => {
      // A named group keeps the host's order: the host knows which of its models comes first (its default).
      const items = models.filter((model) => !grouped.has(model.id) && group.match(model))
      for (const model of items) grouped.add(model.id)
      return { key: group.key, label: group.label, items }
    }).filter((group) => group.items.length > 0)
    const featured = sortedModels.filter((model) => model.featured && !grouped.has(model.id))
    const recommended = featured.slice(0, MAX_RECOMMENDED_MODELS)
    const visibleIds = new Set([...grouped, ...recommended.map((model) => model.id)])
    const currentSelection = sortedModels.find((model) => model.id === value && !visibleIds.has(model.id))
    const byProvider: Array<{ provider: string; items: CatalogModel[] }> = []
    for (const model of sortedModels) {
      if (visibleIds.has(model.id)) continue
      const last = byProvider[byProvider.length - 1]
      if (last && last.provider === model.provider) last.items.push(model)
      else byProvider.push({ provider: model.provider, items: [model] })
    }
    return { priority, named, recommended, currentSelection, byProvider }
  }, [models, sortedModels, priorityGroup, groups, value])

  const select = (modelId: string) => {
    if (disabled || (modelId && (loading || unavailable))) return
    changeOpen(false)
    triggerRef.current?.focus()
    onChange(modelId)
  }
  const row = (model: CatalogModel) => (
    <ModelRow key={model.id} model={model} someTextModelsHaveTools={someTextModelsHaveTools} selected={model.id === value} onSelect={() => select(model.id)} renderProviderBadge={renderProviderBadge} />
  )

  const glyph = <span className="inline-flex shrink-0" aria-hidden>{selected ? <ModelMarks model={selected} size={16} renderProviderBadge={renderProviderBadge} /> : <SparkleGlyph className="h-3.5 w-3.5 text-muted-foreground" />}</span>
  return (
    <div ref={containerRef} className={variant === 'field' ? 'relative flex w-full min-w-0' : 'relative inline-flex min-w-0 max-w-full'}>
      <PickerTrigger variant={variant} icon={triggerContent ? undefined : glyph}
        {...triggerProps}
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={[ariaDescribedBy, describeValue && value ? valueId : undefined].filter(Boolean).join(' ') || undefined}
        aria-haspopup="dialog"
        aria-controls={expanded ? panelId : undefined}
        onClick={() => changeOpen(!expanded)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            changeOpen(true)
          }
        }}
        title={selected ? `${selectedLabel}${selected.servedBy ? ` · served by ${selected.servedBy}` : ''}` : (selectedLabel || defaultOption?.label || 'Select model')}
        data-state={expanded ? 'open' : 'closed'}
        className={`${
          variant === 'field'
            ? fieldPickerTriggerClass({ interactive: !disabled })
            : variant === 'quiet'
            ? quietPickerTriggerClass({ interactive: !disabled })
            : ''
        } max-w-full disabled:cursor-not-allowed disabled:opacity-50`}
      >
        {triggerContent ?? <span className={variant === 'field' ? 'flex min-w-0 flex-1 items-center gap-2' : 'contents'}>
          {variant !== 'chip' && glyph}
          <span className={variant === 'field' ? `min-w-0 flex-1 truncate ${value ? '' : 'text-muted-foreground'}` : 'max-w-[160px] truncate'}>
            {selectedLabel || defaultOption?.label || 'Select model'}</span>
        </span>}
      </PickerTrigger>
      {describeValue && value && <span id={valueId} className="sr-only">Selected model: {selectedLabel}</span>}

      <PopoverSurface
        open={expanded}
        id={panelId}
        role="dialog"
        aria-label="Choose a model"
        contentKey={contentKey}
        triggerRef={triggerRef}
        panelRef={panelRef}
        matchTriggerWidth={variant === 'field'}
        side={variant === 'field' ? 'below' : undefined}
        className={`flex w-[420px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-card-edge bg-popover text-foreground ${OVERLAY_SHADOW}`}
      >
        <div className="shrink-0 border-b border-border px-3 py-2">
          <div className="flex items-center gap-2 rounded-lg border border-strong bg-background px-3 py-2 focus-within:ring-2 focus-within:ring-ring">
            <SearchGlyph className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search models..."
              aria-label="Search all models"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>
        {/* min-h-0 lets results absorb the surface's viewport height limit. */}
        <div className="max-h-[520px] min-h-0 overflow-y-auto p-1 pb-2">
          {defaultOption && !query.trim() && (
            <button
              type="button"
              onClick={() => select('')}
              aria-pressed={!value}
              className={`flex min-h-10 w-full items-center gap-2 rounded-md px-3 py-1 text-left transition pointer-coarse:min-h-11 ${POPOVER_OPTION_FOCUS} ${
                value ? 'hover:bg-accent' : 'bg-primary/10'
              }`}
            >
              <SparkleGlyph className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className={`min-w-0 flex-1 ${PICKER_OPTION_LABEL}`}>{defaultOption.label}</span>
              {!value && <CheckGlyph className="h-3.5 w-3.5 shrink-0 text-primary" />}
            </button>
          )}
          {value && !selected && (
            <div className="mx-2 mb-1 mt-2 rounded-lg bg-secondary px-3 py-2 text-sm">
              <p className="text-xs font-medium text-muted-foreground">Saved model</p>
              <p className="break-words [overflow-wrap:anywhere]">{value}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {loading || unavailable ? 'Your saved selection is unchanged.' : 'Not in this catalogue. Your saved selection is unchanged.'}
              </p>
            </div>
          )}
          {loading ? (
            <div role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">Loading models...</div>
          ) : unavailable ? (
            <div className="px-3 py-4 text-sm">
              <div role="alert">
                <p className="font-medium">Model catalogue unavailable</p>
                <p className="mt-1 break-words text-muted-foreground [overflow-wrap:anywhere]">{error || 'The catalogue could not be loaded.'}</p>
              </div>
              {onRetry && <button type="button" className={`mt-3 rounded-md border border-border bg-card px-3 py-2 font-medium hover:bg-accent ${POPOVER_OPTION_FOCUS}`}
                onClick={() => {
                  // Retry may remove this button synchronously. Keep focus on
                  // the stable search input while the host updates its state.
                  inputRef.current?.focus()
                  onRetry()
                }}>Retry</button>}
            </div>
          ) : models.length === 0 ? (
            <div role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">No models available</div>
          ) : filtered ? (
            <>
              {filtered.length === 0 && <div role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">No models match your search</div>}
              {filtered.map(row)}
            </>
          ) : (
            <>
              {priorityGroup && sections.priority.length > 0 && <>
                <SectionHeader>{priorityGroup.label}</SectionHeader>
                {sections.priority.map(row)}
              </>}
              {sections.named.map((group) => <div key={group.key}>
                <SectionHeader>{group.label}</SectionHeader>
                {group.items.map(row)}
              </div>)}
              {sections.currentSelection && !showAll && <>
                <SectionHeader>Selected model</SectionHeader>
                {row(sections.currentSelection)}
              </>}
              {sections.recommended.length > 0 && <>
                <SectionHeader>{recommendedLabel}</SectionHeader>
                {sections.recommended.map(row)}
              </>}
              {sections.recommended.length === 0 && sections.priority.length === 0 && sections.named.length === 0 && !sections.currentSelection && (
                <div className="px-3 py-3 text-sm text-muted-foreground">Search or browse all models</div>
              )}
              {sections.byProvider.length > 0 && <button
                type="button"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
                className={`mt-2 w-full rounded-md px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground ${POPOVER_OPTION_FOCUS}`}
              >{showAll ? 'Hide older models' : 'Browse all models'}</button>}
              {showAll && sections.byProvider.map((group) => (
                <div key={group.provider}>
                  <SectionHeader>{group.provider}</SectionHeader>
                  {group.items.map(row)}
                </div>
              ))}
            </>
          )}
        </div>
        {footer && <div className="shrink-0 border-t border-border p-1">{footer}</div>}
      </PopoverSurface>
    </div>
  )
}
