/**
 * `AgentSessionControls` — the CANONICAL model + harness + reasoning-effort
 * cluster a chat composer docks (see "UI chrome ownership (picker canon)" in
 * AGENTS.md). One component so every product's two composers (and every
 * product) share the same control surface and harness↔model coherence policy.
 *
 * PICKER CANON. The model menu below IS `/web-react`'s `ModelPicker` and the
 * thinking-budget pill IS `EffortPicker` — the canonical ecosystem pickers.
 * sandbox-ui's `dashboard/ModelPicker` and the model menu inside sandbox-ui's
 * `chat/AgentSessionControls` are legacy (deprecated, frozen, removed at
 * sandbox-ui's next major), and the `/chat-react` `ComposerAgentControls`
 * adapter that rendered sandbox-ui's strip is REMOVED — a surface that still
 * renders the sandbox-ui strip is showing the old design; migrate it
 * (props mapping in `docs/ui-picker-canon.md`).
 *
 * Two layouts, additive — the default preserves the prior hand-rolled behavior:
 *  - `layout="inline"` (default): model, harness, and effort sit side by side as
 *    pills. This is the original arrangement; existing call sites that mounted
 *    `ModelPicker` + a harness picker + `EffortPicker` in a row get the same UI.
 *  - `layout="compact"`: the model picker stays inline and visible; the
 *    harness and reasoning-effort controls — settings a user rarely needs —
 *    tuck behind a single gear popover with plain-English copy.
 *
 * Two trigger treatments, also additive (`variant`, see `PickerVariant` in
 * `./controls`): `chip` (default) is the bordered pill every child draws
 * today; `quiet` is the borderless text button, for a composer whose card
 * already draws the border. The variant reaches every child in both layouts.
 *
 * Harness ↔ model coherence is identical in both layouts, via the substrate's
 * snap helpers (`@tangle-network/agent-app/harness`): changing the harness snaps
 * an incompatible model to that harness's best catalog option; changing the
 * model switches to the model's native harness. Catalog model ids are canonical
 * ("provider/model"), which is exactly what the snap helpers expect — no id
 * translation is needed here.
 */

import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  isHarness,
  isModelCompatibleWithHarness,
  snapHarnessToModel,
  snapModelToHarness,
  type Harness,
} from '../harness'
import type { CatalogModel } from '../runtime/model-catalog'
import { ModelPicker, EffortPicker, CheckGlyph, fieldPickerTriggerClass, OVERLAY_SHADOW, pickerRootClass, PopoverSurface, quietPickerTriggerClass, useBrowserLayoutEffect, usePopover } from './controls'
import type { EffortLevel, ModelPickerProps, PickerVariant } from './controls'
import { PickerTrigger, PICKER_OPTION_LABEL, PICKER_OPTION_DETAIL } from './picker-presentation'
import { HarnessGlyph } from './harness-glyphs'
import { HARNESS_BRAND } from '@tangle-network/sandbox-ui/dashboard'
import { ComposerControls } from '@tangle-network/ui/chat'
import { effortLevelLabel } from './effort-picker'
import { Input } from '@tangle-network/ui/primitives'
import { Search } from 'lucide-react'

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
const harnessLabel = (h: Harness): string => HARNESS_LABELS[h]?.[0] ?? HARNESS_BRAND[h]?.label ?? legacyLabels[h] ?? h

/** lucide `lock` — the closed padlock on a pinned harness trigger. */
function LockGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  )
}

function GearGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  )
}

/**
 * A single-choice picker: the shared `PickerTrigger` and a menu of rows, each a
 * label over an optional one-line muted description that ends in an ellipsis
 * when it does not fit (the row's `title` carries the full text). `HarnessPicker`
 * is this picker over the harness set.
 *
 * The chip is the shared `PickerTrigger` (a `Chip`), not `rounded-lg` at whatever
 * height the padding gives: this pill sits beside `ModelPicker` and
 * `EffortPicker` in both layouts, all three the same Chip. A single odd-shaped control
 * is what made the compact popover read as a pile of unrelated widgets rather
 * than one selector stack. The `quiet` variant holds the same rule the other
 * way: its 28px text-button geometry comes from the one
 * `quietPickerTriggerClass` the other two triggers use.
 *
 * `fullWidth` is opt-in and means what it means on `EffortPicker` — see
 * {@link pickerRootClass}.
 *
 * `lockReason` PINS the control: it keeps its selector shape and keeps
 * reporting the harness the thread is on, opens nothing, and explains itself
 * on hover AND on keyboard focus. Three deliberate choices there:
 *
 *  - `aria-disabled`, never the native `disabled` attribute. A disabled button
 *    is removed from the tab order and fires no pointer events in most
 *    browsers, so the one control that has something to explain would become
 *    the one control that can never be asked.
 *  - the reason rides a permanent visually-hidden node that `aria-describedby`
 *    points at, so assistive tech has it whether or not the floating hint is
 *    up; the floating copy is `aria-hidden` so nothing is announced twice.
 *  - the hint is a {@link PopoverSurface}, not an absolutely-positioned div —
 *    the compact panel is an `overflow-y-auto` box, which clips a positioned
 *    descendant, and that surface is this package's answer to exactly that.
 */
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
    if (locked || disabled || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
    const { key } = event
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
      if (key === 'Escape' && filter) { event.preventDefault(); event.stopPropagation(); setFilter(''); return }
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
      <PickerTrigger variant={caret ? 'quiet' : variant} icon={selected?.icon} trailing={locked ? <LockGlyph className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : undefined}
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

/** {@link ChoicePicker} over the harness set, each row its brand mark (from `./harness-glyphs`), name and qualifier. */
export function HarnessPicker({ value, onChange, available, optionsOverride, defaultOption, variant = 'chip', ...rest }: HarnessPickerProps) {
  const glyph = (h: Harness) => <HarnessGlyph harness={h} className="h-5 w-5" />
  const ids = (available ?? (Object.keys(HARNESS_LABELS) as Harness[])).filter(isHarness)
  const options = [
    ...(defaultOption ? [{ value: '', label: defaultOption.label, icon: <GearGlyph className="h-4 w-4 shrink-0 text-muted-foreground" /> }] : []),
    ...(isHarness(value) && !ids.includes(value) ? [value, ...ids] : ids).map((h) => ({ value: h, label: harnessLabel(h), description: HARNESS_LABELS[h]?.[1], icon: glyph(h), ...optionsOverride?.[h] })),
  ]
  return <ChoicePicker {...rest} variant={variant} value={value} onChange={(v) => onChange(v as Harness | '')} options={options} placeholder={rest.lockReason !== undefined && value ? harnessLabel(value) : 'Select harness'} title="Harness" />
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
   *  `supportsReasoning`, matching `EffortPicker`'s guidance. */
  effort: string
  onEffortChange(effort: string): void
  /**
   * Levels to offer, forwarded verbatim to {@link EffortPicker}. Omit for the
   * default vocabulary.
   *
   * A product whose backend applies only a SUBSET of the levels for the
   * selected harness/model passes that subset here. Without it the strip
   * offers every level and the backend silently ignores the ones it does not
   * apply — a control that reports a choice the system never made.
   *
   * This is the COMPLETE renderable set, not an allow-list layered over a
   * default one — the removed `ComposerAgentControls`' `available` list was the
   * latter, and its picker injected the `auto` sentinel itself. A list that
   * omits the current {@link effort} is still safe: `EffortPicker` reconciles
   * the selected value into the rendered list under its own name rather than
   * resolving it to a different entry (`reconcileEffortLevels`). Build the list
   * from engine ids with `effortLevelsFromIds`; the migration is in
   * `docs/ui-picker-canon.md`.
   */
  effortLevels?: readonly EffortLevel[]
  /**
   * `inline` (default): model, harness, effort side by side — the prior
   * behavior. `compact`: model inline, harness + effort behind a gear popover.
   * `grouped`: one named settings dialog containing the same controlled pickers.
   */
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
  /**
   * Trigger treatment for every child — `chip` (default) is the bordered pill,
   * `quiet` the borderless text button. See `PickerVariant` in `./controls`.
   */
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
 * Returned from a hook-free helper so both layouts share one implementation.
 *
 * A LOCKED harness ({@link AgentSessionControlsProps.harnessLockReason}) is
 * authoritative over the snap: picking a model whose native backend differs
 * still changes the model, and leaves the harness alone. The alternative —
 * snapping a harness the UI has just told the user cannot change — is the one
 * behaviour a lock must not have.
 */
function useCoherentHandlers(props: AgentSessionControlsProps) {
  const { model, models, harness, onModelChange, onHarnessChange, harnessLockReason } = props
  const canonicalIds = useMemo(() => models.map((m) => m.id), [models])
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

export function AgentSessionControls(props: AgentSessionControlsProps) {
  const {
    models,
    modelsLoading,
    model,
    harness,
    availableHarnesses,
    harnessOffer,
    effort,
    onEffortChange,
    effortLevels,
    layout = 'inline',
    showHarness = true,
    harnessLockReason,
    variant = 'chip',
    renderProviderBadge,
    className,
    profileControl,
    settingsSummary,
    modelGroups,
    modelFooter,
    onModelPickerOpenChange,
  } = props
  const { onModel, onHarness } = useCoherentHandlers(props)
  const [open, setOpen] = useState(false)
  const { containerRef: popoverRef, triggerRef, panelRef, triggerProps } = usePopover(open, setOpen)
  const panelId = useId()

  // Apply local model compatibility only to canonical ids. A source-aware host
  // has already resolved its opaque catalog keys and owns the compatible pairs.
  const offeredHarnesses = harnessOffer
    ? Object.keys(harnessOffer).filter(isHarness)
    : (availableHarnesses ?? (Object.keys(HARNESS_LABELS) as Harness[]))
        .filter((h) => isHarness(h) && (h === harness || isModelCompatibleWithHarness(h, model)))
  const harnessRows = harnessOffer && Object.fromEntries(offeredHarnesses.map(h => {
    const reason = harnessOffer[h]?.unavailableReason
    return [h, { disabled: !!reason, description: reason }]
  }))

  const harnessPicker = (fullWidth = false) => (
    <HarnessPicker value={harness} onChange={next => { if (next) onHarness(next) }}
      available={offeredHarnesses} optionsOverride={harnessRows}
      lockReason={harnessLockReason} fullWidth={fullWidth} variant={variant} />
  )

  const selectedModel = models.find((m) => m.id === model)
  const showEffort = selectedModel?.supportsReasoning ?? true

  const modelPicker = (
    <ModelPicker
      value={model}
      onChange={onModel}
      models={models}
      loading={modelsLoading}
      renderProviderBadge={renderProviderBadge}
      variant={variant}
      groups={modelGroups}
      footer={modelFooter}
      onOpenChange={onModelPickerOpenChange}
    />
  )

  if (layout === 'grouped') {
    const effortLabel = effortLevels?.find(level => level.id === effort)?.label ?? effortLevelLabel(effort)
    return <div className={className}>
      <ComposerControls
        settingsSummary={settingsSummary}
        modelLabel={selectedModel?.name ?? model}
        agentPicker={profileControl}
        modelPicker={modelPicker}
        runsOnPicker={showHarness ? harnessPicker(true) : undefined}
        effortLabel={showEffort ? effortLabel : undefined}
        effortPicker={showEffort
          ? <EffortPicker value={effort} onChange={onEffortChange} levels={effortLevels} fullWidth variant={variant} />
          : null}
      />
    </div>
  }

  if (layout === 'inline') {
    // The composer keeps this strip on one line and sizes its labels to the available space.
    return (
      <div className={`inline-session-pickers flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 ${className ?? ''}`}>
        {modelPicker}
        {showHarness && harnessPicker()}
        {showEffort && <EffortPicker value={effort} onChange={onEffortChange} levels={effortLevels} variant={variant} />}
      </div>
    )
  }

  // compact: model inline; harness + effort behind a gear popover.
  const hasAdvanced = showHarness || showEffort
  return (
    <div className={`flex items-center gap-1.5 ${className ?? ''}`}>
      {modelPicker}
      {hasAdvanced && (
        <div ref={popoverRef} className="relative inline-flex">
          <button
            type="button"
            {...triggerProps}
            aria-controls={open ? panelId : undefined}
            onClick={() => setOpen(!open)}
            title="Model settings"
            className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted"
            data-state={open ? 'open' : 'closed'}
          >
            <GearGlyph className="h-4 w-4" />
          </button>
          <PopoverSurface
            open={open}
            id={panelId}
            triggerRef={triggerRef}
            panelRef={panelRef}
            className={`w-72 space-y-3 overflow-y-auto rounded-xl border border-card-edge bg-popover p-3 ${OVERLAY_SHADOW}`}
          >
              {showHarness && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">Harness</p>
                  {harnessPicker(true)}
                  <p className="text-xs leading-snug text-muted-foreground">
                    The engine that runs the agent. Switching it keeps your model choice compatible.
                  </p>
                </div>
              )}
              {showEffort && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">Reasoning effort</p>
                  <EffortPicker value={effort} onChange={onEffortChange} levels={effortLevels} label="" fullWidth variant={variant} />
                  <p className="text-xs leading-snug text-muted-foreground">
                    How hard the agent thinks before answering. Higher is slower but more thorough.
                  </p>
                </div>
              )}
          </PopoverSurface>
        </div>
      )}
    </div>
  )
}
