import { useMemo, type ReactNode } from 'react'
import { ComposerModelPicker, type ChoicePrice, type ComposerChoice, type ComposerChoiceGroup } from '@tangle-network/ui/chat'
import { isModelAvailable, MAX_RECOMMENDED_MODELS, sortModelsByFreshness, type CatalogModel } from '../runtime/model-catalog'
import { PickerTrigger, quietPickerTriggerClass, type PickerVariant } from './picker-presentation'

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
  /** Replaces the maker's logo. It fills the square it is drawn in. */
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
  /** One line below the list: how a model is paid, and the product's own link, such as "Add a key". */
  footer?: ReactNode
  /** Heads the list, such as how to use a model that is out of capacity here. */
  note?: string
  /** Replaces what the list says when a search finds nothing. */
  noMatches?: (query: string) => ReactNode
  /** Called when the panel opens or closes, so a host can load what the list needs only when it is shown. */
  onOpenChange?: (open: boolean) => void
  /** `field` stands among a form's inputs, `chip` and `quiet` are small buttons. Without one it is a settings row. */
  variant?: PickerVariant
  /** The button's own content, such as "Switch model". */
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

/** The price a row shows: both numbers of a model paid by the token, or a media model's price in its own unit. */
function rowPrice(row: CatalogModel): string | ChoicePrice | undefined {
  const read = Number(row.pricing?.prompt), write = Number(row.pricing?.completion)
  if (row.outputPrice || !(read > 0)) return formatModelPrice(row)
  return { in: read * 1_000_000, out: write > 0 ? write * 1_000_000 : undefined }
}

type Badge = ModelPickerProps['renderProviderBadge']

/** One catalogue model as a row: its maker's logo, its name, one line on its use, and its price. */
function modelChoice(row: CatalogModel, badge?: Badge): ComposerChoice {
  const maker = row.maker ?? row.provider
  const disabled = !isModelAvailable(row)
  return { value: row.id, label: row.name, provider: maker, makerLabel: maker, icon: badge?.(maker), price: rowPrice(row),
    // One line under the name: why a model cannot run, else what it is.
    description: row.statusReason ?? (disabled ? 'Unavailable right now' : row.capability), disabled,
    keywords: [row.provider, row.servedBy, row.capability, row.description].filter(Boolean).join(' ') }
}

/** A saved model the catalogue does not have keeps its place, so the control never shows another one. */
const savedChoice = (value: string, listed: boolean): ComposerChoice =>
  ({ value, label: value, disabled: true, description: listed ? 'Not offered here' : undefined })

/** Project the host catalogue into the shared list without rewriting its saved ID. */
export function composerModelOptions(models: readonly CatalogModel[], value: string, badge?: Badge) {
  // Models that can run come first; the rest follow with their reasons.
  const sorted = sortModelsByFreshness(models).sort((a, b) => Number(isModelAvailable(b)) - Number(isModelAvailable(a)))
  const featured = sorted.filter(row => row.featured).slice(0, MAX_RECOMMENDED_MODELS)
  const current = new Set((featured.length ? featured : sorted.slice(0, MAX_RECOMMENDED_MODELS)).map(row => row.id))
  current.add(value)
  const options = sorted.filter(row => current.has(row.id)).map(row => modelChoice(row, badge))
  if (value && !options.some(row => row.value === value)) options.unshift(savedChoice(value, models.length > 0))
  return { options, olderModels: sorted.filter(row => !current.has(row.id)).map(row => modelChoice(row, badge)) }
}

/** The host's own sections, in its order. A model is in the first one it matches; the rest keep the usual list. */
function groupedModelOptions({ models, value, priorityGroup, groups = [], recommendedLabel, renderProviderBadge }: ModelPickerProps) {
  const sections = [...priorityGroup ? [{ key: 'priority', ...priorityGroup }] : [], ...groups]
  const placed = new Map<string, ComposerChoice[]>()
  const rest: CatalogModel[] = []
  for (const row of models) {
    const section = sections.find(group => group.match(row))
    if (!section) { rest.push(row); continue }
    const rows = placed.get(section.key)
    if (rows) rows.push(modelChoice(row, renderProviderBadge))
    else placed.set(section.key, [modelChoice(row, renderProviderBadge)])
  }
  const listed = models.some(row => row.id === value)
  const { options, olderModels } = composerModelOptions(rest, listed ? '' : value, renderProviderBadge)
  const shown: ComposerChoiceGroup[] = sections.map(({ key, label }) => ({ key, label, options: placed.get(key) ?? [] }))
  // Without a section above it, the usual list needs no heading.
  if (!recommendedLabel && !placed.size) return { options, olderModels }
  const saved = listed ? [] : options.filter(row => row.value === value)
  return { options: saved, olderModels, groups: [...shown,
    { key: 'recommended', label: recommendedLabel ?? 'Recommended', options: options.filter(row => !saved.includes(row)) }] }
}

const reading = (choice: ComposerChoice) => typeof choice.price === 'object' ? choice.price.in : 0

/** The same models as the composer's panel lists them: the host's sections, then the recommended ones by price, highest
 *  first, then every other model. The panel says once, over the first prices, what they are for. */
export function panelModelGroups(props: ModelPickerProps): ComposerChoiceGroup[] {
  const { options, olderModels, groups = [] } = groupedModelOptions({ ...props, recommendedLabel: props.recommendedLabel ?? 'Recommended' })
  const shown = groups.filter(group => group.options.length)
    .map(group => group.key === 'recommended' ? { ...group, options: [...group.options].sort((a, b) => Number(a.disabled) - Number(b.disabled) || reading(b) - reading(a)) } : group)
  const listed = [...shown, ...olderModels.length ? [{ key: 'others', label: 'Other models', options: olderModels }] : []]
  const priced = listed.find(group => group.options.some(choice => typeof choice.price === 'object'))
  return [...options.length ? [{ key: 'saved', options }] : [], ...listed.map(group => group === priced ? { ...group, unit: 'per million tokens' } : group)]
}

/** The shared model list over a host's catalogue: a settings row, a form field or a small button opens it. */
export function ModelPicker(props: ModelPickerProps) {
  const { models, value, defaultOption, variant, triggerContent, priorityGroup, groups, recommendedLabel, renderProviderBadge } = props
  const { options, ...list } = useMemo(
    () => groupedModelOptions({ models, value, onChange: () => {}, priorityGroup, groups, recommendedLabel, renderProviderBadge }),
    [models, value, priorityGroup, groups, recommendedLabel, renderProviderBadge])
  const current = models.find(row => row.id === value)?.name ?? (value || defaultOption?.label || 'Choose a model')
  const own = triggerContent != null || variant === 'chip' || variant === 'quiet'
  return <ComposerModelPicker {...list} value={value} onChange={props.onChange}
    options={defaultOption ? [{ value: '', label: defaultOption.label }, ...options] : options}
    loading={props.loading} error={props.error} onRetry={props.onRetry} disabled={props.disabled} noMatches={props.noMatches}
    footer={props.footer} note={props.note} onOpenChange={props.onOpenChange} appearance={variant === 'field' ? 'field' : 'row'}
    id={props.id} aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']} aria-describedby={props['aria-describedby']}
    trigger={own ? <PickerTrigger variant={variant} id={props.id} disabled={props.disabled} title={current}
      className={variant === 'quiet' ? quietPickerTriggerClass({ interactive: !props.disabled }) : undefined}
      aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']} aria-describedby={props['aria-describedby']}>
      {triggerContent ?? <span className="min-w-0 truncate">{current}</span>}
    </PickerTrigger> : undefined} />
}
