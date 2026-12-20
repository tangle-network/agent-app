import type { Meta, StoryObj } from '@storybook/react'
import { useState } from 'react'

import { Button, Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@tangle-network/ui/primitives'
import { AgentSessionControls, ChoicePicker, HarnessGlyph, HarnessPicker, type AgentSessionControlsProps } from '../../web-react'
import type { Harness } from '../../harness'
import { AutoClick, catalogModels, DEFAULT_MODEL_ID, NON_REASONING_MODEL_ID, withPopoverHeadroom } from './fixtures'

/**
 * The model + harness + effort cluster a composer docks — the CANONICAL
 * session-controls surface: its model menu is the canonical `ModelPicker` and
 * its thinking pill is `EffortPicker` (see "UI chrome ownership (picker
 * canon)" in AGENTS.md). Both layouts are
 * interactive: switching the harness snaps an incompatible model to that
 * harness's catalog option, and switching the model snaps the harness — the
 * coherence policy runs in the component, so these stories exercise it live.
 */

const HARNESSES: Harness[] = ['opencode', 'claude-code', 'codex']

/** Harnesses displayed together in the menu and artwork stories. */
const GLYPH_HARNESSES: Harness[] = [
  'opencode',
  'claude-code',
  'codex',
  'kimi-code',
  'amp',
  'openclaw',
  'hermes',
  'factory-droids',
  'nanoclaw',
  'pi',
  'prime',
  'exo',
  'cli-base',
]

function useSessionControls(options: Partial<AgentSessionControlsProps> & { initialModel?: string } = {}) {
  const { initialModel, ...overrides } = options
  const [model, setModel] = useState(initialModel ?? DEFAULT_MODEL_ID)
  const [harness, setHarness] = useState<Harness>('opencode')
  const [effort, setEffort] = useState('medium')
  return (
    <AgentSessionControls
      models={catalogModels}
      model={model}
      onModelChange={setModel}
      harness={harness}
      onHarnessChange={setHarness}
      availableHarnesses={HARNESSES}
      effort={effort}
      onEffortChange={setEffort}
      {...overrides}
    />
  )
}

const meta: Meta<typeof AgentSessionControls> = {
  title: 'ChatControls/AgentSessionControls',
  component: AgentSessionControls,
  parameters: { layout: 'centered' },
}

export default meta
type Story = StoryObj<typeof AgentSessionControls>

/** Inline (default): model, harness, and effort pills side by side. */
export const Inline: Story = {
  decorators: [withPopoverHeadroom],
  render: () => useSessionControls(),
}

/** Compact: the model stays inline; harness + effort tuck behind the gear. */
export const Compact: Story = {
  decorators: [withPopoverHeadroom],
  render: () => useSessionControls({ layout: 'compact' }),
}

/**
 * Compact with the gear popover held open — the plain-English settings copy,
 * and the state to eyeball for #414: Harness and Reasoning effort must both
 * reach the panel's inner edge and carry the same pill radius as the model
 * selector, so the panel reads as one control stack.
 */
export const CompactOpen: Story = {
  name: 'Compact — gear open',
  decorators: [withPopoverHeadroom],
  render: () => (
    <AutoClick selector="button[title^='Model settings']">
      {useSessionControls({ layout: 'compact' })}
    </AutoClick>
  ),
}

/**
 * `variant="quiet"`: the same three controls as borderless 28px text buttons —
 * muted label, small glyph, a surface fill on hover and while a menu is open.
 * For a composer whose card already draws the border, where three pills under
 * the input read as three more cards. Chip on top for the comparison; both
 * sit in a composer-shaped card because that is where the difference shows.
 */
export const Quiet: Story = {
  decorators: [withPopoverHeadroom],
  render: () => (
    <div className="flex w-fit flex-col gap-4">
      <div className="rounded-2xl border border-card-edge bg-card px-3 py-2.5">
        <p className="mb-2 px-1.5 text-base text-muted-foreground">Chip (default)</p>
        {useSessionControls()}
      </div>
      <div className="rounded-2xl border border-card-edge bg-card px-3 py-2.5">
        <p className="mb-2 px-1.5 text-base text-muted-foreground">Quiet</p>
        {useSessionControls({ variant: 'quiet' })}
      </div>
    </div>
  ),
}

const collections = ['Drafts', 'Saved'] as const
const documents = {
  Drafts: ['Workshop notes', 'Budget proposal', 'Design review'],
  Saved: ['Release checklist', 'Accessibility guide', 'Interview questions'],
}
const orders = [{ value: 'recent', label: 'Newest first' }, { value: 'title', label: 'By title' }]

// The choice belongs to its section. Switching sections or sorting remounts the pickers as a route change would.
function CollectionOrder() {
  const [section, select] = useState<(typeof collections)[number]>('Drafts')
  const [sort, setSort] = useState({ Drafts: 'recent', Saved: 'recent' })
  const [focus, restore] = useState<'menu' | 'trigger' | null>(null)
  const rows = documents[section].slice()
  if (sort[section] === 'title') rows.sort()
  return (
    <div className="w-[min(26rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-card-edge bg-card">
      <div role="group" aria-label="Document collections" className="flex border-b border-card-edge py-1">
        {collections.map(name => (
          <div key={name} className="flex flex-1 items-center justify-center">
            <Button type="button" variant="ghost" aria-pressed={section === name} className="min-h-11 px-2 aria-pressed:text-primary"
              onClick={() => { restore(null); select(name) }}>{name}</Button>
            <ChoicePicker key={section + sort[section]} variant="caret" aria-label={name + ' order'}
              options={orders} value={sort[name]}
              defaultOpen={section === name && focus === 'menu'}
              autoFocus={section === name && focus === 'trigger'}
              onOpenChange={open => { if (open && section !== name) { restore('menu'); select(name) } }}
              onChange={value => { restore('trigger'); setSort(previous => ({ ...previous, [name]: value })) }} />
          </div>
        ))}
      </div>
      <ul aria-label={section} aria-live="polite" className="divide-y divide-card-edge px-4">
        {rows.map(row => <li className="py-3 text-base" key={row}>{row}</li>)}
      </ul>
    </div>
  )
}

/** Open Saved order from Drafts, change the order, then press the label to switch back without opening a menu. */
export const ChoiceCaret: Story = { render: () => <CollectionOrder /> }

/** The second caret switches the collection and keeps its menu open outside the clipped card. */
export const ChoiceCaretOpen: Story = {
  render: () => <AutoClick selector="button[aria-label='Saved order']"><CollectionOrder /></AutoClick>,
}

/** Single-harness product — the harness pill is hidden entirely. */
export const HarnessHidden: Story = {
  name: 'Harness hidden',
  decorators: [withPopoverHeadroom],
  render: () => useSessionControls({ showHarness: false }),
}

/**
 * A thread that already has messages: the backend is PINNED. The control keeps
 * its selector shape and keeps reporting the harness the thread is on — it
 * just wears a padlock instead of a chevron and opens nothing. Hover it, or
 * Tab to it, to see the reason; the keyboard half is the one a native
 * `disabled` button would lose, since it would not be focusable at all.
 *
 * Compare with `Compact — gear open`: same panel, same geometry, one locked
 * control. That is the whole point — a product should not need a second lock
 * label outside the panel.
 */
export const CompactHarnessLocked: Story = {
  name: 'Compact — harness locked',
  decorators: [withPopoverHeadroom],
  render: () => (
    <AutoClick selector="button[title^='Model settings']">
      {useSessionControls({
        layout: 'compact',
        harnessLockReason: 'This thread already has messages — start a new chat to switch backend.',
      })}
    </AutoClick>
  ),
}

/** The same lock on the inline row: a pinned thread is a domain state, so it
 *  reads the same wherever the controls are docked. */
export const InlineHarnessLocked: Story = {
  name: 'Inline — harness locked',
  decorators: [withPopoverHeadroom],
  render: (args) =>
    useSessionControls({
      ...args,
      // A recorded historical ID, deliberately absent from active choices.
      harness: 'forge' as Harness,
      harnessLockReason: 'This thread already has messages — start a new chat to switch backend.',
    }),
}

/** A non-reasoning model selected — the effort pill drops out. */
export const NonReasoningModel: Story = {
  name: 'Non-reasoning model',
  decorators: [withPopoverHeadroom],
  render: () => useSessionControls({ initialModel: NON_REASONING_MODEL_ID }),
}

/** Catalogue still loading — the model pill renders its loading state. */
export const ModelsLoading: Story = {
  name: 'Models loading',
  decorators: [withPopoverHeadroom],
  render: () => useSessionControls({ models: [], modelsLoading: true }),
}

/** Both layouts stacked so the pill rhythm can be compared at a glance. */
export const AllStates: Story = {
  name: 'All states',
  parameters: { layout: 'padded' },
  render: () => (
    <div className="flex flex-col gap-6 p-4">
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Inline</p>
        {useSessionControls()}
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Compact</p>
        {useSessionControls({ layout: 'compact' })}
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Harness hidden</p>
        {useSessionControls({ showHarness: false })}
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Non-reasoning model</p>
        {useSessionControls({ initialModel: NON_REASONING_MODEL_ID })}
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Harness locked</p>
        {useSessionControls({
          harnessLockReason: 'This thread already has messages — start a new chat to switch backend.',
        })}
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Quiet</p>
        {useSessionControls({ variant: 'quiet' })}
      </div>
    </div>
  ),
}

/** Harness menu held open across the branded set, selected one checked. The
 *  capability filter (#802) drops harnesses the selected model cannot run, so
 *  vendor-locked Kimi (Moonshot) is absent for the default Anthropic model —
 *  the Glyphs story below shows every mark unfiltered. */
export const HarnessMenuOpen: Story = {
  name: 'Harness menu open',
  parameters: { layout: 'padded' },
  render: () => (
    <div className="pt-[460px]">
      <AutoClick selector="button[title='Harness']">
        {useSessionControls({ availableHarnesses: GLYPH_HARNESSES })}
      </AutoClick>
    </div>
  ),
}

/** A model offered through a particular account. The host explains which runners can use it. */
export const SourceAwareHarnesses: Story = {
  parameters: { layout: 'padded' },
  render: () => (
    <div className="pt-[460px]">
      <AutoClick selector="button[title='Harness']">
        {useSessionControls({ harnessOffer: {
          'claude-code': {}, codex: {}, opencode: {}, 'kimi-code': {}, pi: {}, prime: {},
          exo: { unavailableReason: 'Choose a compatible model' },
          hermes: { unavailableReason: 'Unavailable on this connection' }, amp: { unavailableReason: 'Chooses its own model' },
        } })}
      </AutoClick>
    </div>
  ),
}

// The capped choice list opens above a full-width field in a scrolling
// sheet. Filter down to one option, clear the query and reach the last row.
function HarnessSheet() {
  const [harness, select] = useState<Harness | ''>('opencode')
  return (
    <Sheet defaultOpen>
      <SheetContent className="flex flex-col overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Session settings</SheetTitle>
          <SheetDescription>Choose the harness for this session.</SheetDescription>
        </SheetHeader>
        <div className="mt-auto">
          <AutoClick>
            <HarnessPicker variant="field" available={GLYPH_HARNESSES} value={harness} onChange={select} />
          </AutoClick>
        </div>
      </SheetContent>
    </Sheet>
  )
}

export const HarnessMenuInSheet: Story = { render: () => <HarnessSheet /> }

export const EffortMenuOpen: Story = {
  name: 'Effort menu open',
  decorators: [withPopoverHeadroom],
  render: () => (
    <AutoClick selector="button[aria-label^='Reasoning effort']">
      {useSessionControls()}
    </AutoClick>
  ),
}

/** Harness artwork in the menu and selected trigger. */
export const Glyphs: Story = {
  parameters: { layout: 'padded' },
  render: () => (
    <div className="flex flex-col gap-8 p-4">
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Brand marks</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {GLYPH_HARNESSES.map((h) => (
            <span key={h} className="inline-flex items-center gap-2 text-sm text-foreground">
              <HarnessGlyph harness={h} className="h-5 w-5 text-foreground" />
              {h}
            </span>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          Unknown harness
        </p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <span className="inline-flex items-center gap-2 text-sm text-foreground">
            <HarnessGlyph harness={'made-up-harness' as Harness} className="h-5 w-5 text-foreground" />
            made-up-harness (unknown)
          </span>
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">In the trigger pill</p>
        <div className="flex flex-wrap items-center gap-3">
          {(['opencode', 'claude-code', 'codex'] as Harness[]).map((h) => (
            <AgentSessionControls
              key={h}
              models={catalogModels}
              model={DEFAULT_MODEL_ID}
              onModelChange={() => {}}
              harness={h}
              onHarnessChange={() => {}}
              availableHarnesses={GLYPH_HARNESSES}
              effort="medium"
              onEffortChange={() => {}}
            />
          ))}
        </div>
      </div>
    </div>
  ),
}
