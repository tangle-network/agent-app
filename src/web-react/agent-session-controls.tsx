import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  isHarness,
  isModelCompatibleWithHarness,
  snapHarnessToModel,
  snapModelToHarness,
  type Harness,
} from '../harness'
import { isModelAvailable, type CatalogModel } from '../runtime/model-catalog'
import { ModelPicker, CheckGlyph, fieldPickerTriggerClass, OVERLAY_SHADOW, pickerRootClass, PopoverSurface, quietPickerTriggerClass, useBrowserLayoutEffect, usePopover } from './controls'
import type { EffortLevel, ModelPickerProps, PickerVariant } from './controls'
import { PickerTrigger, PICKER_OPTION_LABEL, PICKER_OPTION_DETAIL } from './picker-presentation'
import { HarnessGlyph } from './harness-glyphs'
import { HARNESS_BRAND } from '@tangle-network/sandbox-ui/dashboard'
import { ComposerAgentTiles, ComposerControls, ComposerModelPicker, thinkingStops, type ComposerChoice, type ComposerThinking, type ThinkingModel } from '@tangle-network/ui/chat'
import { REASONING_EFFORTS } from '@tangle-network/agent-interface/profile'
import { withAgentPicture } from './agent-profile-choices'
import { composerModelOptions } from './model-picker'
import { Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@tangle-network/ui/primitives'
import { Lock, Search } from 'lucide-react'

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

/** `description` is one muted line under the label, truncated with an ellipsis; the row's title carries the full text. */
export interface ChoiceOption { value: string; label: string; description?: string; icon?: ReactNode; /** A row that cannot be chosen; its description says why. */ disabled?: boolean }

export interface ChoicePickerProps {
  value: string
  onChange: (value: string) => void
  options: readonly ChoiceOption[]
  /** The trigger's text when `value` matches no option. */
  placeholder?: string
  fullWidth?: boolean
  /** Pin the control and say why; see the component notes. */
  lockReason?: string
  variant?: PickerVariant
  /** Disable the trigger; unlike `lockReason` it explains nothing. */
  disabled?: boolean
  id?: string
  title?: string
  'aria-label'?: string
  'aria-describedby'?: string
  /** Start in the menu after a navigation remount. This does not emit an open event. */
  defaultOpen?: boolean
  /** Restore focus to the trigger on mount. An open menu takes precedence. */
  autoFocus?: boolean
  /** User opens or dismisses the menu. The picker owns its open state. */
  onOpenChange?: (open: boolean) => void
}

// A separate trigger beside an existing label. Only this variant requires an explicit name.
type CaretChoicePickerProps = Omit<ChoicePickerProps, 'variant'> & { variant: 'caret'; 'aria-label': string }

export function ChoicePicker({ value, onChange, options, placeholder = '', fullWidth = false, lockReason, variant = 'chip', disabled = false,
  id, title, 'aria-label': ariaLabel, 'aria-describedby': ariaDescribedBy, defaultOpen, autoFocus, onOpenChange }: ChoicePickerProps | CaretChoicePickerProps) {
  const [requestedOpen, setRequestedOpen] = useState(false)
  const pendingFocus = useRef<'menu' | 'trigger' | null>(defaultOpen ? 'menu' : autoFocus ? 'trigger' : null)
  const [filter, setFilter] = useState('')
  const find = useRef<HTMLInputElement>(null)
  const searchable = options.length > 6
  // The first screen can end on a whole row. Count every option, including those below the fold.
  const available = searchable && !filter ? options.filter(option => !option.disabled).length : null
  const needle = searchable ? filter.trim().toLowerCase() : ''
  const visible = needle ? options.filter(o => [o.label, o.description].join(' ').toLowerCase().includes(needle)) : options
  const setOpen = useCallback((next: boolean) => {
    setRequestedOpen(next)
    if (!next) setFilter('')
    onOpenChange?.(next)
  }, [onOpenChange])
  const open = requestedOpen && !disabled
  const [hintOpen, setHintOpen] = useState(false)
  const { containerRef, triggerRef, panelRef, triggerProps } = usePopover(open, setOpen)
  const hintPanelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const reasonId = useId()
  const locked = lockReason !== undefined
  const field = variant === 'field'
  const caret = variant === 'caret'
  const showHint = () => setHintOpen(true)
  const hideHint = () => setHintOpen(false)
  const selected = options.find((o) => o.value === value)
  const choices = useCallback(() => Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]:enabled') ?? []), [panelRef])
  const focusChoice = useCallback((direction: number) => {
    const rows = choices()
    const current = rows.find(row => row.getAttribute('aria-checked') === 'true')
    const target = current ?? rows.at(direction < 0 ? -1 : 0) ?? find.current ?? triggerRef.current
    target?.focus()
  }, [choices, triggerRef])
  // Open after the trigger mounts so PopoverSurface can find its modal owner and place the portal.
  // A destination restoring the menu must not ask its host to navigate again.
  useBrowserLayoutEffect(() => {
    if (!pendingFocus.current) return
    if (pendingFocus.current === 'menu' && !disabled && !locked) {
      if (!open) { setRequestedOpen(true); return }
      focusChoice(1)
    } else if (pendingFocus.current === 'trigger') triggerRef.current?.focus({ preventScroll: true })
    pendingFocus.current = null
  }, [disabled, locked, open, focusChoice, triggerRef])
  const choose = (next: string) => {
    triggerRef.current?.focus({ preventScroll: true })
    onChange(next)
    setOpen(false)
  }
  // A portaled menu is outside the form's tab order. Enter it after placement
  // and put Tab back on the trigger so the browser advances to the next field.
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked || disabled || event.altKey || event.metaKey || event.ctrlKey) return
    const { key } = event
    // usePopover reserves Escape during capture in a dialog. Clear this filter before dismissing the popup.
    if (open && key === 'Escape' && filter && event.target === find.current) {
      event.preventDefault()
      event.stopPropagation()
      setFilter('')
      return
    }
    if (event.defaultPrevented) return
    if (open && key === 'Tab') {
      triggerRef.current?.focus({ preventScroll: true })
      setOpen(false)
      return
    }
    const direction = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
    if (!open) {
      if (!direction && key !== 'Enter' && key !== ' ') return
      event.preventDefault()
      setOpen(true)
      requestAnimationFrame(() => {
        if (document.activeElement !== triggerRef.current) return
        if (find.current && !direction) { find.current.focus(); return }
        focusChoice(direction)
      })
      return
    }
    if (event.target === find.current && !direction) {
      if (key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        const rows = choices()
        if (rows.length === 1) rows[0]?.click()
        else rows[0]?.focus()
      }
      return
    }
    if (!direction && key !== 'Home' && key !== 'End') return
    event.preventDefault()
    const rows = choices()
    const index = rows.findIndex(row => row === document.activeElement)
    if (index === 0 && direction < 0 && find.current) find.current.focus()
    else if (key === 'Home' || (direction > 0 && index < 0)) rows[0]?.focus()
    else if (key === 'End' || index < 0) rows.at(-1)?.focus()
    else rows[(index + direction + rows.length) % rows.length]?.focus()
  }
  return (
    <div ref={containerRef} className={pickerRootClass(fullWidth || field)} data-session-picker="choice" onKeyDown={navigate}>
      <PickerTrigger variant={caret ? 'quiet' : variant} icon={selected?.icon} trailing={locked ? <Lock aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : undefined}
        {...triggerProps}
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup={locked ? undefined : caret ? 'menu' : true}
        aria-expanded={locked ? undefined : open}
        aria-controls={!locked && open ? (caret ? panelId + '-options' : panelId) : undefined}
        aria-disabled={locked || undefined}
        aria-describedby={[caret ? panelId + '-value' : undefined, locked ? reasonId : undefined, ariaDescribedBy].filter(Boolean).join(' ') || undefined}
        onClick={locked ? undefined : () => {
          if (caret && !open) pendingFocus.current = 'menu'
          setOpen(!open)
        }}
        onMouseEnter={locked ? showHint : undefined}
        onMouseLeave={locked ? hideHint : undefined}
        onFocus={locked ? showHint : undefined}
        onBlur={locked ? hideHint : undefined}
        title={title ?? (caret ? ariaLabel : undefined)}
        data-state={!locked && open ? 'open' : 'closed'}
        className={
          caret
            ? `${quietPickerTriggerClass({ interactive: !locked && !disabled })} min-h-[44px] w-[44px] justify-center disabled:opacity-50`
            : field
            ? fieldPickerTriggerClass({ interactive: !locked && !disabled })
            : variant === 'quiet'
            ? `${quietPickerTriggerClass({ interactive: !locked })} w-full justify-between`
            : `w-full ${locked ? 'cursor-default hover:bg-transparent' : ''}`
        }
      >
        {!caret && <span className={`flex min-w-0 items-center ${field ? 'flex-1 gap-2' : 'gap-1.5'}`}>
          {variant !== 'chip' && selected?.icon && <span aria-hidden className="inline-flex shrink-0">{selected.icon}</span>}
          <span title={selected?.label} className={`choice-value truncate ${value ? '' : 'text-muted-foreground'}`}>{selected?.label ?? placeholder}</span>
        </span>}
      </PickerTrigger>
      {caret && <span id={panelId + '-value'} className="sr-only">{selected?.label ?? (value || placeholder)}</span>}
      {locked && (
        <>
          <span id={reasonId} className="sr-only">
            {lockReason}
          </span>
          <PopoverSurface
            open={hintOpen}
            role="tooltip"
            triggerRef={triggerRef}
            panelRef={hintPanelRef}
            matchTriggerWidth={fullWidth || field}
            className={`max-w-[248px] rounded-lg border border-card-edge bg-popover px-2.5 py-1.5 text-sm leading-snug text-muted-foreground ${OVERLAY_SHADOW}`}
          >
            <span aria-hidden>{lockReason}</span>
          </PopoverSurface>
        </>
      )}
      <PopoverSurface
        open={!locked && open}
        id={panelId}
        contentKey={needle}
        triggerRef={triggerRef}
        panelRef={panelRef}
        matchTriggerWidth={!caret}
        side={field || caret ? 'below' : undefined}
        className={`flex ${searchable ? 'max-h-96' : 'max-h-80'} ${caret && !searchable ? 'min-w-[min(11rem,calc(100vw-2rem))]' : 'min-w-[min(15.5rem,calc(100vw-2rem))]'} max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-card-edge bg-popover p-1 ${OVERLAY_SHADOW}`}
      >
        {searchable && <div className="relative shrink-0 p-1">
          <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
          <Input ref={find} type="text" autoComplete="off" value={filter} placeholder="Search" className="pl-9"
            aria-label={`Search ${ariaLabel ?? title ?? 'choices'}`} aria-controls={panelId + '-options'}
            aria-describedby={available === null ? undefined : panelId + '-availability'}
            onChange={event => setFilter(event.currentTarget.value)}/>
          {available !== null && <span id={panelId + '-availability'}
            className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
            {available === options.length ? `${available} options` : `${available} of ${options.length} available`}
          </span>}
        </div>}
        <div id={panelId + '-options'} role="menu" aria-label={ariaLabel ?? title} className="min-h-0 overflow-y-auto overscroll-contain">
          {visible.map((o, index) => (
            <button
              key={o.value}
              type="button" disabled={o.disabled}
              role="menuitemradio"
              aria-labelledby={panelId + '-label-' + index}
              aria-checked={o.value === value}
              title={o.description ? `${o.label}. ${o.description}` : o.label}
              onClick={() => choose(o.value)}
              className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition focus-visible:[outline-offset:-2px] disabled:cursor-not-allowed disabled:opacity-60 ${
                o.value === value ? 'bg-primary/10' : o.disabled ? '' : 'hover:bg-accent'
              }`}
            >
              {o.icon && <span className="grid size-6 shrink-0 place-items-center">{o.icon}</span>}
              <span id={panelId + '-label-' + index} className="min-w-0 flex-1">
                <span className={`block [overflow-wrap:anywhere] ${PICKER_OPTION_LABEL}`}>{o.label}</span>
                {o.description && <span className={`block [overflow-wrap:anywhere] ${PICKER_OPTION_DETAIL}`}>{o.description}</span>}
              </span>
              {o.value === value && <CheckGlyph className="h-3.5 w-3.5 shrink-0 text-primary" />}
            </button>
          ))}
        </div>
        {!visible.length && <p role="status" className="px-3 py-4 text-sm text-muted-foreground">No matches</p>}
      </PopoverSurface>
    </div>
  )
}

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
