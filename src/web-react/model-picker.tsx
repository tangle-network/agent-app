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
  /** Labeled sections shown when the picker opens, in order, after `priorityGroup`: a product's own grouping of
   *  its models, such as one section per connected account. A model shows in the first group it matches and nowhere
   *  below it. They take the place of the Recommended section: a model that matches none follows under "Other models". */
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

/** The price a row shows: both numbers of a model paid by the token, or a media model's price in its own unit. None
 *  when the person's own plan pays. */
function rowPrice(row: CatalogModel): string | ChoicePrice | undefined {
  if (row.paidBy) return undefined
  const read = Number(row.pricing?.prompt), write = Number(row.pricing?.completion)
  if (row.outputPrice || !(read > 0)) return formatModelPrice(row)
  return { in: read * 1_000_000, out: write > 0 ? write * 1_000_000 : undefined }
}

type Badge = ModelPickerProps['renderProviderBadge']

/** One catalogue model as a row: its maker's logo, its name, one line on its use, and its price. */
function modelChoice(row: CatalogModel, badge?: Badge): ComposerChoice {
  const maker = row.maker ?? row.provider
  const disabled = !isModelAvailable(row)
  return { value: row.id, label: row.name, provider: maker, makerLabel: maker, icon: badge?.(maker), price: rowPrice(row), paidBy: row.paidBy,
    // One line under the name: why a model cannot run, else what it is.
    description: row.statusReason ?? (disabled ? 'Unavailable right now' : row.capability), disabled,
    keywords: [row.provider, row.servedBy, row.capability, row.description].filter(Boolean).join(' ') }
}

/** A saved model the catalogue does not have keeps its place, so the control never shows another one. */
const savedChoice = (value: string, listed: boolean): ComposerChoice =>
  ({ value, label: value, disabled: true, description: listed ? 'Not offered here' : undefined })

const reading = (choice: ComposerChoice) => typeof choice.price === 'object' ? choice.price.in : 0

/** The host's catalogue as the groups of the one list: a saved model the catalogue lacks, the host's own sections in its
 *  order, the recommended models by price, highest first, where the host has no groups, then every other one. A model is
 *  in the first section it matches, and the one in use is never below the recommended ones. The list says once, over the
 *  first prices, what they are for. */
export function modelChoiceGroups({ models, value, priorityGroup, groups = [], recommendedLabel, renderProviderBadge }:
  Pick<ModelPickerProps, 'models' | 'value' | 'priorityGroup' | 'groups' | 'recommendedLabel' | 'renderProviderBadge'>): ComposerChoiceGroup[] {
  const sections = [...priorityGroup ? [{ key: 'priority', ...priorityGroup }] : [], ...groups]
  const placed = new Map<string, CatalogModel[]>(sections.map(section => [section.key, []]))
  const rest: CatalogModel[] = []
  for (const row of models) (placed.get(sections.find(section => section.match(row))?.key ?? '') ?? rest).push(row)
  // Models that can run come first; the rest follow with their reasons.
  const sorted = sortModelsByFreshness(rest).sort((a, b) => Number(isModelAvailable(b)) - Number(isModelAvailable(a)))
  const featured = sorted.filter(row => row.featured)
  // A host that groups its models itself has said which come first.
  const recommended = new Set(groups.length && !recommendedLabel ? [] : [...sorted.filter(row => row.id === value), ...(featured.length ? featured : sorted).slice(0, MAX_RECOMMENDED_MODELS)])
  const others = sorted.filter(row => !recommended.has(row))
  const choices = (rows: Iterable<CatalogModel>) => [...rows].map(row => modelChoice(row, renderProviderBadge))
  const listed = [
    ...sections.map(({ key, label }) => ({ key, label, options: choices(placed.get(key)!) })),
    { key: 'recommended', label: recommendedLabel ?? (sections.length || others.length ? 'Recommended' : 'Models'),
      options: choices(recommended).sort((a, b) => Number(a.disabled) - Number(b.disabled) || reading(b) - reading(a)) },
    { key: 'others', label: 'Other models', options: choices(others) },
  ].filter(group => group.options.length)
  const priced = listed.find(group => group.options.some(choice => typeof choice.price === 'object'))
  return [...value && !models.some(row => row.id === value) ? [{ key: 'saved', options: [savedChoice(value, models.length > 0)] }] : [],
    ...listed.map(group => group === priced ? { ...group, unit: 'per million tokens' } : group)]
}

/** The shared model list over a host's catalogue: a settings row, a form field or a small button opens it. */
export function ModelPicker(props: ModelPickerProps) {
  const { models, value, defaultOption, variant, triggerContent, priorityGroup, groups, recommendedLabel, renderProviderBadge } = props
  const listed = useMemo(() => modelChoiceGroups({ models, value, priorityGroup, groups, recommendedLabel, renderProviderBadge }),
    [models, value, priorityGroup, groups, recommendedLabel, renderProviderBadge])
  const current = models.find(row => row.id === value)?.name ?? (value || defaultOption?.label || 'Choose a model')
  const own = triggerContent != null || variant === 'chip' || variant === 'quiet'
  return <ComposerModelPicker value={value} onChange={props.onChange} options={defaultOption && [{ value: '', label: defaultOption.label }]} groups={listed}
    loading={props.loading} error={props.error} onRetry={props.onRetry} disabled={props.disabled} noMatches={props.noMatches}
    footer={props.footer} note={props.note} onOpenChange={props.onOpenChange} appearance={variant === 'field' ? 'field' : 'row'}
    id={props.id} aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']} aria-describedby={props['aria-describedby']}
    trigger={own ? <PickerTrigger variant={variant} id={props.id} disabled={props.disabled} title={current}
      className={variant === 'quiet' ? quietPickerTriggerClass({ interactive: !props.disabled }) : undefined}
      aria-label={props['aria-label']} aria-labelledby={props['aria-labelledby']} aria-describedby={props['aria-describedby']}>
      {triggerContent ?? <span className="min-w-0 truncate">{current}</span>}
    </PickerTrigger> : undefined} />
}
