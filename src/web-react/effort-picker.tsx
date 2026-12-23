import { Progress, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@tangle-network/ui/primitives'
import { thinkingStopLabel } from '@tangle-network/ui/chat'
import type { PickerVariant } from './picker-presentation'

/** An engine level id and the name shown for it. */
export interface EffortLevel {
  id: string
  label: string
}

/** @deprecated Use thinkingStopLabel from `@tangle-network/ui/chat`, which knows each agent's own names. Remove in 5.0.0. */
export const effortLevelLabel = (id: string): string => thinkingStopLabel(id)

/** @deprecated ThinkingPicker from `@tangle-network/ui/chat` names the levels itself. Remove in 5.0.0. */
export const effortLevelsFromIds = (ids: readonly string[]): readonly EffortLevel[] =>
  ids.map(id => ({ id, label: thinkingStopLabel(id) }))

/** @deprecated The agent and model decide the levels; see ThinkingPicker from `@tangle-network/ui/chat`. Remove in 5.0.0. */
export const DEFAULT_EFFORT_LEVELS: readonly EffortLevel[] = effortLevelsFromIds(['off', 'low', 'medium', 'high'])

/** The declared levels, plus `value` under its own name when they omit it, so a session's real depth never reads as another level.
 *  @deprecated Used by EffortPicker. Remove in 5.0.0. */
export function reconcileEffortLevels(
  value: string,
  levels: readonly EffortLevel[] = DEFAULT_EFFORT_LEVELS,
): readonly EffortLevel[] {
  if (!value || levels.some((l) => l.id === value)) return levels
  return [{ id: value, label: thinkingStopLabel(value) }, ...levels]
}

// ── effort strength meter ─────────────────────────────────────────────────

/** Segments the meter draws — fixed geometry so the ladder stays tabular
 *  across levels (and across the trigger and its menu rows). */
export const EFFORT_METER_SEGMENTS = 4

/** Level ids that mean "no reasoning" — the meter renders all-ghost. */
const OFF_LEVEL_IDS: ReadonlySet<string> = new Set(['off', 'none'])

/**
 * Ids that name a POLICY rather than a depth: `auto` means "let the harness and
 * model decide", so it has no position on a strength ladder.
 *
 * Without this it lands wherever the declaration puts it and draws a filled
 * meter — measured on a product that offers `auto` first: every harness read
 * `Auto` at a FULL four bars, including `cli-base`, which has no agent to think
 * at all. A meter is a claim about how hard the run will think, and a sentinel
 * cannot make that claim.
 */
const UNPLACEABLE_LEVEL_IDS: ReadonlySet<string> = new Set(['auto'])

/**
 * Filled-segment count for a level: 0 for off/none (or an id the levels list
 * does not carry); otherwise the level's position among the non-off choices
 * scaled onto the meter, so the ladder reads low < medium < high and the top
 * level fills the whole scale. The canonical four levels land 0 / 1 / 2 / 4.
 */
export function effortMeterFill(
  levelId: string,
  levels: readonly EffortLevel[] = DEFAULT_EFFORT_LEVELS,
): number {
  if (OFF_LEVEL_IDS.has(levelId) || UNPLACEABLE_LEVEL_IDS.has(levelId)) return 0
  const active = levels.filter((l) => !OFF_LEVEL_IDS.has(l.id) && !UNPLACEABLE_LEVEL_IDS.has(l.id))
  const index = active.findIndex((l) => l.id === levelId)
  if (index < 0 || active.length === 0) return 0
  return Math.max(1, Math.floor(((index + 1) * EFFORT_METER_SEGMENTS) / active.length))
}

/** @deprecated The shared composer displays thinking strength. Kept for standalone forms until 5.0.0. */
export function EffortMeter({ fill, className }: { fill: number; className?: string }) {
  return <Progress aria-hidden="true" value={fill} max={EFFORT_METER_SEGMENTS} className={className ?? 'h-1 w-5'} />
}

export interface EffortPickerProps {
  value: string
  onChange: (id: string) => void
  /** Selectable levels (engine id + user-facing label). Defaults to the plain
   *  reasoning-effort vocabulary; override to relabel without changing the ids
   *  the runtime receives.
   *
   *  A list that omits the current `value` is not a rendering error the picker
   *  papers over: `value` is reconciled INTO the rendered list under its own
   *  name (see {@link reconcileEffortLevels}), because a control must report
   *  the depth the session is running at and never some other list entry. */
  levels?: readonly EffortLevel[]
  /** Prefix shown before the active level on the pill — the "what is this"
   *  context the bare value lacked. Default "Reasoning effort". Pass '' to
   *  hide it. */
  label?: string
  /** Fill the container instead of shrink-wrapping — opt-in, default `false`;
   *  see {@link pickerRootClass} for when and why. */
  fullWidth?: boolean
  /** Trigger treatment — see {@link PickerVariant}. Default `chip`. */
  variant?: PickerVariant
  /** Disable the trigger and close an open menu; does not change the value. */
  disabled?: boolean
  /** Associations belong to the trigger button, for a picker labelled by a form field. */
  id?: string
  'aria-describedby'?: string
}

/** @deprecated Use ThinkingPicker from `@tangle-network/ui/chat` with the harness and model. Remove in 5.0.0. */
export function EffortPicker({ value, onChange, levels, label = 'Reasoning effort', id, disabled, fullWidth, variant,
  'aria-describedby': describedBy }: EffortPickerProps) {
  return <Select value={value} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger id={id} aria-label={id ? undefined : label || 'Thinking'} aria-describedby={describedBy}
      size="sm" className={fullWidth || variant === 'field' ? 'w-full' : 'w-auto'}>
      <SelectValue placeholder="Choose a level" />
    </SelectTrigger>
    <SelectContent>{reconcileEffortLevels(value, levels).filter(level => level.id).map(level =>
      <SelectItem value={level.id} key={level.id}>{level.label}</SelectItem>)}</SelectContent>
  </Select>
}
