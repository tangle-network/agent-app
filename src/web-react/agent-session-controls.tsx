import { useMemo, useState, type ReactNode } from 'react'
import {
  isHarness,
  isModelCompatibleWithHarness,
  snapHarnessToModel,
  snapModelToHarness,
  type Harness,
} from '../harness'
import { isModelAvailable, type CatalogModel } from '../runtime/model-catalog'
import { ModelPicker } from './controls'
import { panelModelGroups } from './model-picker'
import type { ChoiceOption, ChoicePickerProps } from './choice-picker'
import type { EffortLevel, ModelPickerProps, PickerVariant } from './controls'
import { HARNESS_BRAND } from '@tangle-network/sandbox-ui/dashboard'
import { ChoicePanel, ComposerAgentTiles, ComposerChoicePicker, ComposerControls, thinkingStops, type ComposerChoice, type ComposerMode, type ComposerThinking, type ThinkingModel } from '@tangle-network/ui/chat'
import { REASONING_EFFORTS } from '@tangle-network/agent-interface/profile'
import { withAgentPicture } from './agent-profile-choices'

export { ChoicePicker, type ChoiceOption, type ChoicePickerProps } from './choice-picker'

/** Each harness's name. Every harness runs every model through the router, so a name needs no note on models.
 *  Unknown ids fall back to the raw value so a new backend still renders a usable label. */
const HARNESS_LABELS: Partial<Record<Harness, string>> = {
  opencode: 'OpenCode',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'kimi-code': 'Kimi Code',
  amp: 'Amp',
  'factory-droids': 'Factory Droids',
  cursor: 'Cursor',
  hermes: 'Hermes',
  pi: 'Pi',
  openclaw: 'OpenClaw',
  acp: 'ACP',
  'cli-base': 'CLI',
}

// Older supported versions of the artwork package predate these brands.
const legacyLabels: Partial<Record<Harness, string>> = {
  prime: 'Prime Agent', exo: 'Exo', nanoclaw: 'NanoClaw', grok: 'Grok', nanocode: 'NanoCode',
}
export const harnessLabel = (h: Harness): string => HARNESS_LABELS[h] ?? HARNESS_BRAND[h]?.label ?? legacyLabels[h] ?? h

export type HarnessPickerProps = Pick<ChoicePickerProps, 'id' | 'disabled' | 'lockReason' | 'variant' | 'defaultOpen' | 'onOpenChange' | 'aria-label' | 'aria-describedby'> & {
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

/** A coding agent, chosen from the same list as a model. The composer passes its harnesses to ComposerControls instead. */
export function HarnessPicker({ value, onChange, available, optionsOverride, defaultOption, variant, ...field }: HarnessPickerProps) {
  const ids = new Set(available ?? Object.keys(HARNESS_LABELS).filter(isHarness))
  if (value) ids.add(value)
  const options: ComposerChoice[] = [...ids].map(id => ({ value: id, label: harnessLabel(id), ...optionsOverride?.[id] }))
  return <ComposerChoicePicker {...field} kind="program" appearance={variant === 'field' ? 'field' : 'row'} value={value}
    onChange={next => { if (next === '' || isHarness(next)) onChange(next) }}
    options={defaultOption ? [{ value: '', label: defaultOption.label }, ...options] : options} />
}

export interface AgentSessionControlsProps {
  /**
   * Open the one small panel in place of the older settings: the agent, the model with the coding agent it works in, and
   * the thinking on one line. Each list opens in the panel's own place, and typing finds any of them. It takes no
   * `profileControl`, `settingsSummary` or `modelFooter`. The next major version always opens it.
   */
  panel?: boolean
  /** Catalog models — canonical provider-prefixed ids. */
  models: CatalogModel[]
  modelsLoading?: boolean
  /** The catalogue could not be read. null/undefined means no failure; even '' is one. */
  modelsError?: string | null
  onModelsRetry?: () => void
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
  /** Who answers. One agent without `onNew` is named and shown, with no list to choose from. */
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
  /** Heads the model list, such as how to use a model that is out of capacity here. */
  modelNote?: string
  /** What another harness does beyond the change itself, such as "Another agent starts a new chat". The harness list
   *  opens with it, and a mode of another harness repeats {@link AgentSessionControlsProps.modeMoveNote}. */
  harnessNote?: string
  /**
   * The ways of working a model can run in beside its thinking levels: `harnessModesFor` from
   * `@tangle-network/agent-interface`, narrowed to the ones the host can turn on. A mode of another harness is offered
   * with that harness's name, and choosing it moves there through `onHarnessChange`. Omit it to offer none.
   */
  modesFor?(modelId: string): readonly SessionMode[]
  /** The mode that is on, and its setter. A mode that is a thinking level is set through the effort instead. */
  mode?: string
  onModeChange?(mode: string | undefined): void
  /** Said beside a mode that moves to another harness, such as "Starts a new chat". */
  modeMoveNote?: string
  /** @deprecated The shared composer owns its trigger style. */
  variant?: PickerVariant
  renderProviderBadge?: (provider: string) => ReactNode
  /** Named sections of the model list, such as one per connection; forwarded to {@link ModelPicker}. */
  modelGroups?: ModelPickerProps['groups']
  /** Below the model list, such as "Add a model or key"; forwarded to {@link ModelPicker}. */
  modelFooter?: ReactNode
  /** What the model list says when a search finds nothing; forwarded to {@link ModelPicker}. */
  modelNoMatches?: ModelPickerProps['noMatches']
  /** Called when the model list opens or closes, so a host can load its catalog on first open. */
  onModelPickerOpenChange?: (open: boolean) => void
  className?: string
}

/** One way of working that a single harness has: a row of `harnessModes` in `@tangle-network/agent-interface`. */
export interface SessionMode {
  readonly id: string
  readonly harness: string
  readonly label: string
  readonly description: string
  /** The mode is this thinking level of its harness. */
  readonly level?: string
  /** The harness sets its own thinking while the mode is on. */
  readonly setsThinking: boolean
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
  // A mode stays on only while its harness and a model it takes are chosen.
  const settleMode = (nextHarness: Harness, nextModel: string) => {
    if (props.mode && !props.modesFor?.(nextModel).some(row => row.id === props.mode && row.harness === nextHarness)) {
      props.onModeChange?.(undefined)
    }
  }

  const onModel = (next: string) => {
    onModelChange(next)
    const nextHarness = harnessLocked || props.harnessOffer ? harness : snapHarnessToModel(harness, next)
    if (nextHarness !== harness) onHarnessChange(nextHarness)
    settleMode(nextHarness, next)
  }

  const onHarness = (next: Harness) => {
    if (harnessLocked) return
    if (props.harnessOffer) {
      const option = props.harnessOffer[next]
      if (option && !option.unavailableReason) {
        onHarnessChange(next)
        settleMode(next, model)
      }
      return
    }
    onHarnessChange(next)
    const snapped = snapModelToHarness(next, model, canonicalIds)
    if (snapped !== model) onModelChange(snapped)
    settleMode(next, snapped)
  }

  // The shared control keeps the wish of a host that keeps none, and would not see a level chosen as a mode.
  const [ownWish, setOwnWish] = useState<string>()
  const onWish = (wish: string) => {
    setOwnWish(wish)
    props.thinking?.onWishChange?.(wish)
  }

  const onMode = (row: SessionMode, on: boolean) => {
    if (on && row.harness !== harness && isHarness(row.harness)) onHarnessChange(row.harness)
    if (row.level === undefined) props.onModeChange?.(on ? row.id : undefined)
    else if (on) {
      onWish(row.level)
      props.onEffortChange(row.level)
    }
  }

  const wish = props.thinking?.wish ?? (props.thinking?.value === undefined ? ownWish : undefined)
  return { onModel, onHarness, onMode, onWish, wish }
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
  const { onModel, onHarness, onMode, onWish, wish } = useCoherentHandlers(props)
  const selected = models.find(row => row.id === model)
  const available = harnessOffer ? Object.keys(harnessOffer).filter(isHarness)
    : (props.availableHarnesses ?? Object.keys(HARNESS_LABELS).filter(isHarness))
      .filter(id => id === harness || isModelCompatibleWithHarness(id, model))
  const harnesses = Array.from(new Set([harness, ...available])).map(value => ({
    value, label: harnessLabel(value),
    description: harnessOffer?.[value]?.unavailableReason,
    disabled: (harnessOffer && !harnessOffer[value]) || !!harnessOffer?.[value]?.unavailableReason,
  }))
  const modes = (props.modesFor?.(model) ?? []).flatMap((row): ComposerMode[] => {
    const own = row.harness === harness
    // Its harness draws a mode that is a thinking level on the scale.
    if (own ? row.level !== undefined : harnessLockReason !== undefined) return []
    const target = harnesses.find(option => option.value === row.harness)
    if (!own && (!target || target.disabled || props.showHarness === false)) return []
    return [{ id: row.id, label: row.label, on: own && props.mode === row.id, setsThinking: row.setsThinking,
      description: !own && props.modeMoveNote ? `${row.description}. ${props.modeMoveNote}.` : row.description,
      agent: own ? undefined : { value: row.harness, label: harnessLabel(row.harness as Harness) },
      onChange: on => onMode(row, on) }]
  })
  // An offer resolves account-specific model IDs itself, so the ID says nothing about the harness.
  const thinkingModel = { ...(harnessOffer ? {} : { id: model }), supportsReasoning: selected?.supportsReasoning ?? true, efforts: selected?.reasoningEfforts }
  const agentOptions = useMemo(() => agents?.options.map(withAgentPicture), [agents?.options])
  const maker = selected && (selected.maker ?? selected.provider)
  const scale: ComposerThinking = { defaultWish: props.effort, harness, harnessLabel: harnessLabel(harness),
    model: thinkingModel, ...thinking, wish, onWishChange: onWish, stops: admittedStops(props, thinkingModel),
    onChange: effective => {
      thinking?.onChange?.(effective)
      if (effective !== undefined && effective !== props.effort) props.onEffortChange(effective)
    } }
  const { modelGroups, renderProviderBadge } = props
  const panelModels = useMemo(() => props.panel ? panelModelGroups({ models, value: model, onChange: () => {}, groups: modelGroups, renderProviderBadge }) : undefined,
    [props.panel, models, model, modelGroups, renderProviderBadge])
  if (panelModels) return <div className={['ml-auto min-w-0', props.className].filter(Boolean).join(' ')}>
    <ChoicePanel agent={agents && { value: agents.value, options: agentOptions, onChange: agents.onChange }} onNewAgent={agents?.onNew}
      model={{ value: model, groups: panelModels, onChange: onModel, note: props.modelNote, noMatches: props.modelNoMatches,
        loading: props.modelsLoading, error: props.modelsError, onRetry: props.onModelsRetry }}
      program={props.showHarness === false ? undefined : { value: harness, note: harnessLockReason ?? props.harnessNote,
        options: harnessLockReason === undefined ? harnesses : harnesses.map(option => ({ ...option, disabled: option.value !== harness })),
        onChange: value => { if (isHarness(value)) onHarness(value) } }}
      modes={modes} thinking={scale} onOpenChange={props.onModelPickerOpenChange} />
  </div>
  return <div className={['ml-auto min-w-0', props.className].filter(Boolean).join(' ')}>
    <ComposerControls agent={agentOptions?.find(option => option.value === agents?.value)}
      settingsSummary={props.settingsSummary} modelLabel={selected?.name ?? model} modelProvider={maker} modelIcon={maker && props.renderProviderBadge?.(maker)}
      agentPicker={agents ? (agents.options.length > 1 || agents.onNew) && <ComposerAgentTiles agents={agentOptions!.filter(option => !option.disabled)}
        value={agents.value} onChange={agents.onChange} onNew={agents.onNew} /> : props.profileControl}
      modelPicker={<ModelPicker models={models} value={model} onChange={onModel} groups={props.modelGroups} footer={props.modelFooter}
        noMatches={props.modelNoMatches} note={props.modelNote} loading={props.modelsLoading} error={props.modelsError} onRetry={props.onModelsRetry}
        onOpenChange={props.onModelPickerOpenChange} renderProviderBadge={props.renderProviderBadge} />}
      harness={props.showHarness === false ? undefined : { value: harness, options: harnesses,
        note: props.harnessNote, lockReason: harnessLockReason, onChange: value => { if (isHarness(value)) onHarness(value) } }}
      modes={modes}
      thinking={scale}
    />
  </div>
}
