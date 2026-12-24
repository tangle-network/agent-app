import { useMemo, type ReactNode } from 'react'
import {
  isHarness,
  isModelCompatibleWithHarness,
  snapHarnessToModel,
  snapModelToHarness,
  type Harness,
} from '../harness'
import { isModelAvailable, type CatalogModel } from '../runtime/model-catalog'
import { ModelPicker } from './controls'
import { ChoicePicker, type ChoiceOption, type ChoicePickerProps } from './choice-picker'
import type { EffortLevel, ModelPickerProps, PickerVariant } from './controls'
import { HarnessGlyph } from './harness-glyphs'
import { HARNESS_BRAND } from '@tangle-network/sandbox-ui/dashboard'
import { ComposerAgentTiles, ComposerControls, ComposerModelPicker, thinkingStops, type ComposerChoice, type ComposerThinking, type ThinkingModel } from '@tangle-network/ui/chat'
import { REASONING_EFFORTS } from '@tangle-network/agent-interface/profile'
import { withAgentPicture } from './agent-profile-choices'
import { composerModelOptions } from './model-picker'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@tangle-network/ui/primitives'

export { ChoicePicker, type ChoiceOption, type ChoicePickerProps } from './choice-picker'

/** Each harness's name, which the trigger shows, and the qualifier its menu row
 *  adds beneath it. Unknown ids fall back to the raw value so a new backend
 *  still renders a usable label. */
const HARNESS_LABELS: Partial<Record<Harness, readonly [name: string, description?: string]>> = {
  opencode: ['OpenCode', 'Any model'],
  'claude-code': ['Claude Code', 'Anthropic models'],
  codex: ['Codex', 'OpenAI models'],
  'kimi-code': ['Kimi', 'Moonshot models'],
  amp: ['Amp'],
  'factory-droids': ['Factory Droids'],
  cursor: ['Cursor'],
  hermes: ['Hermes'],
  pi: ['Pi'],
  openclaw: ['OpenClaw'],
  acp: ['ACP'],
  'cli-base': ['CLI'],
}

// Older supported versions of the artwork package predate these brands.
const legacyLabels: Partial<Record<Harness, string>> = {
  prime: 'Prime Agent', exo: 'Exo', nanoclaw: 'NanoClaw', grok: 'Grok', nanocode: 'NanoCode',
}
export const harnessLabel = (h: Harness): string => HARNESS_LABELS[h]?.[0] ?? HARNESS_BRAND[h]?.label ?? legacyLabels[h] ?? h

export type HarnessPickerProps = Omit<ChoicePickerProps, 'value' | 'onChange' | 'options' | 'placeholder' | 'title'> & {
  /** The selected harness, or `''` for none when {@link HarnessPickerProps.defaultOption} is offered. */
  value: Harness | ''
  onChange: (h: Harness | '') => void
  /** Harnesses to offer; defaults to the labeled set. */
  available?: ReadonlyArray<Harness>
  /** A harness's own label, description or disabled state, such as its seat's room or why it cannot run now. */
  optionsOverride?: Partial<Record<string, Partial<Pick<ChoiceOption, 'label' | 'description' | 'disabled'>>>>
  /** Offer "no selection" as the first row; choosing it calls `onChange('')`. */
  defaultOption?: { label: string }
}

/** @deprecated The composer supplies harnesses to ComposerControls. This field serves profile forms. */
export function HarnessPicker({ value, onChange, available, optionsOverride, defaultOption, variant, ...field }: HarnessPickerProps) {
  const ids = new Set(available ?? Object.keys(HARNESS_LABELS).filter(isHarness))
  if (value) ids.add(value)
  const options = [...ids].map(id => ({
    value: id, label: harnessLabel(id), description: HARNESS_LABELS[id]?.[1],
    icon: <HarnessGlyph harness={id} className="h-5 w-5" />, ...optionsOverride?.[id],
  }))
  const selected = options.find(row => row.value === value)
  if (field.lockReason !== undefined) {
    return <ChoicePicker {...field} variant={variant} value={value} onChange={() => {}} options={options}
      placeholder={defaultOption?.label ?? 'Choose a harness'} title="Harness" />
  }
  return <Select value={value || (defaultOption ? 'default' : '')} disabled={field.disabled}
    defaultOpen={field.defaultOpen} onOpenChange={field.onOpenChange}
    onValueChange={next => { if (next === 'default' || isHarness(next)) onChange(next === 'default' ? '' : next) }}>
    <SelectTrigger title="Harness" size="sm" id={field.id} autoFocus={field.autoFocus}
      aria-label={field['aria-label']} aria-describedby={field['aria-describedby']}
      className={field.fullWidth || variant === 'field' ? 'w-full' : 'w-auto'}>
      {selected?.icon}<SelectValue placeholder="Choose a harness">{selected?.label ?? defaultOption?.label}</SelectValue>
    </SelectTrigger>
    <SelectContent>
      {defaultOption && <SelectItem value="default">{defaultOption.label}</SelectItem>}
      {options.map(row => <SelectItem key={row.value} value={row.value} disabled={row.disabled}>
        {row.icon}{row.label}{row.description && <small>{row.description}</small>}
      </SelectItem>)}
    </SelectContent>
  </Select>
}

export interface AgentSessionControlsProps {
  /** Catalog models — canonical provider-prefixed ids. */
  models: CatalogModel[]
  modelsLoading?: boolean
  /** Selected canonical model id. */
  model: string
  onModelChange(modelId: string): void
  /** Current harness; harness↔model coherence is enforced on every change. */
  harness: Harness
  onHarnessChange(harness: Harness): void
  /** Harnesses to offer; defaults to the labeled set. Intersected with the
   *  harnesses the capability table allows for the selected model — the
   *  current harness always stays listed. */
  availableHarnesses?: ReadonlyArray<Harness>
  /** A complete, source-aware offer for this model. The host resolves the pair on each
   *  change because the model id can be an opaque key for a particular account.
   *  Replaces availableHarnesses and local snapping. Unavailable rows remain searchable. */
  harnessOffer?: Partial<Record<Harness, { unavailableReason?: string }>>
  /** Reasoning-effort value + setter. Shown only when the selected model
   *  `supportsReasoning`, when the harness takes a level. */
  effort: string
  onEffortChange(effort: string): void
  /** Levels the product's server admits. The harness and model decide which of them exist; omit it when the server admits all. */
  effortLevels?: readonly EffortLevel[]
  /** A saved preference is separate from the effective value sent to the session. */
  thinking?: Omit<ComposerThinking, 'stops'>
  agents?: { options: readonly ComposerChoice[]; value: string; onChange(value: string): void; onNew?(): void }
  /** @deprecated All layouts use one settings control. */
  layout?: 'inline' | 'compact' | 'grouped'
  /** Optional host-owned profile selector inside the grouped settings surface. */
  profileControl?: ReactNode
  /** Profile name or other current identity shown on the grouped trigger. */
  settingsSummary?: ReactNode
  /** Hide the harness control entirely (single-harness products). */
  showHarness?: boolean
  /**
   * PIN the harness and say why, in the user's words ("This thread already has
   * messages — start a new chat to switch backend"). Presence IS the lock:
   * there is no separate boolean, because a lock a user cannot read is the
   * thing this prop exists to replace.
   *
   * The control stays VISIBLE and reports the harness the thread is on — the
   * shape a locked selector has to keep, since a thread whose backend is fixed
   * is exactly when a user wants to know what it is. Hiding it (`showHarness:
   * false`) is what pushed products into rendering their own lock label
   * outside the panel.
   *
   * While locked, `onHarnessChange` is never called — not from the picker, and
   * not from the model↔harness coherence policy either. See
   * {@link useCoherentHandlers}.
   */
  harnessLockReason?: string
  /** @deprecated The shared composer owns its trigger style. */
  variant?: PickerVariant
  renderProviderBadge?: (provider: string) => ReactNode
  /** Named sections of the model list, such as one per connection; forwarded to {@link ModelPicker}. */
  modelGroups?: ModelPickerProps['groups']
  /** Below the model list, such as "Add a model or key"; forwarded to {@link ModelPicker}. */
  modelFooter?: ReactNode
  /** Called when the model list opens or closes, so a host can load its catalog on first open. */
  onModelPickerOpenChange?: (open: boolean) => void
  className?: string
}

/**
 * Apply the harness↔model coherence policy and emit the resulting change(s).
 * The host owns the selected IDs and any account-specific restrictions.
 *
 * A LOCKED harness ({@link AgentSessionControlsProps.harnessLockReason}) is
 * authoritative over the snap: picking a model whose native backend differs
 * still changes the model, and leaves the harness alone. The alternative —
 * snapping a harness the UI has just told the user cannot change — is the one
 * behaviour a lock must not have.
 */
function useCoherentHandlers(props: AgentSessionControlsProps) {
  const { model, models, harness, onModelChange, onHarnessChange, harnessLockReason } = props
  // A harness switch never lands on a model that cannot be served.
  const canonicalIds = useMemo(() => models.filter(isModelAvailable).map((m) => m.id), [models])
  const harnessLocked = harnessLockReason !== undefined

  const onModel = (next: string) => {
    onModelChange(next)
    if (harnessLocked || props.harnessOffer) return
    const nextHarness = snapHarnessToModel(harness, next)
    if (nextHarness !== harness) onHarnessChange(nextHarness)
  }

  const onHarness = (next: Harness) => {
    if (harnessLocked) return
    if (props.harnessOffer) {
      const option = props.harnessOffer[next]
      if (option && !option.unavailableReason) onHarnessChange(next)
      return
    }
    onHarnessChange(next)
    const snapped = snapModelToHarness(next, model, canonicalIds)
    if (snapped !== model) onModelChange(snapped)
  }

  return { onModel, onHarness }
}

/** The levels the harness and model take, narrowed to the host's own list when it names one. */
function admittedStops({ effort, effortLevels, harness, harnessOffer }: AgentSessionControlsProps, model: ThinkingModel) {
  if (model.supportsReasoning === false) return []
  const ids = effortLevels?.map(level => level.id)
  // A host that resolves the pair itself, or names levels in its own words, already chose them.
  if (ids && (harnessOffer || ids.some(id => id !== 'auto' && !REASONING_EFFORTS.some(level => level === id)))) return ids
  const taken = thinkingStops({ harness, model }, ids)
  return taken.length && (ids ? ids.includes('auto') : effort === 'auto') ? ['auto', ...taken] : taken
}

export function AgentSessionControls(props: AgentSessionControlsProps) {
  const { models, model, harness, harnessOffer, harnessLockReason, agents, thinking } = props
  const { onModel, onHarness } = useCoherentHandlers(props)
  const selected = models.find(row => row.id === model)
  const available = harnessOffer ? Object.keys(harnessOffer).filter(isHarness)
    : (props.availableHarnesses ?? Object.keys(HARNESS_LABELS).filter(isHarness))
      .filter(id => id === harness || isModelCompatibleWithHarness(id, model))
  const harnesses = Array.from(new Set([harness, ...available])).map(value => ({
    value, label: harnessLabel(value), icon: <HarnessGlyph harness={value} className="h-5 w-5" />,
    description: harnessLockReason ?? harnessOffer?.[value]?.unavailableReason ?? HARNESS_LABELS[value]?.[1],
    disabled: harnessLockReason !== undefined || (harnessOffer && !harnessOffer[value]) || !!harnessOffer?.[value]?.unavailableReason,
  }))
  const options = useMemo(() => composerModelOptions(models, model, props.renderProviderBadge), [models, model, props.renderProviderBadge])
  // An offer resolves account-specific model IDs itself, so the ID says nothing about the harness.
  const thinkingModel = { ...(harnessOffer ? {} : { id: model }), supportsReasoning: selected?.supportsReasoning ?? true, efforts: selected?.reasoningEfforts }
  // Some hosts load their catalogue on opening and supply account actions.
  const agentOptions = useMemo(() => agents?.options.map(withAgentPicture), [agents?.options])
  const hostMenu = props.modelFooter || props.modelGroups || props.onModelPickerOpenChange || props.modelsLoading
  return <div className={['ml-auto min-w-0', props.className].filter(Boolean).join(' ')}>
    <ComposerControls agent={agentOptions?.find(option => option.value === agents?.value)}
      settingsSummary={props.settingsSummary} modelLabel={selected?.name ?? model} modelProvider={selected?.provider}
      agentPicker={agents ? <ComposerAgentTiles agents={agentOptions!.filter(option => !option.disabled)}
        value={agents.value} onChange={agents.onChange} onNew={agents.onNew} /> : props.profileControl}
      modelPicker={hostMenu ? <ModelPicker models={models} value={model} onChange={onModel}
        groups={props.modelGroups} footer={props.modelFooter} loading={props.modelsLoading}
        onOpenChange={props.onModelPickerOpenChange} renderProviderBadge={props.renderProviderBadge} />
        : <ComposerModelPicker {...options} value={model} onChange={onModel} />}
      runsOnPicker={props.showHarness === false ? undefined : <ChoicePicker aria-label={`Runs on ${harnessLabel(harness)}`}
        variant={props.variant ?? 'quiet'} lockReason={harnessLockReason} value={harness} options={harnesses}
        onChange={value => { if (isHarness(value)) onHarness(value) }} />}
      thinking={{ defaultWish: props.effort, harness, harnessLabel: harnessLabel(harness),
        model: thinkingModel, ...thinking, stops: admittedStops(props, thinkingModel),
        onChange: effective => {
          thinking?.onChange?.(effective)
          if (effective !== undefined && effective !== props.effort) props.onEffortChange(effective)
        } }}
    />
  </div>
}
