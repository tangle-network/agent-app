// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Chip, Field } from '@tangle-network/ui/primitives'

import { AgentSessionControls, HarnessPicker } from './agent-session-controls'
import { PickerTrigger } from './picker-presentation'
import type { CatalogModel } from '../runtime/model-catalog'

/**
 * The harness↔model coherence WIRING. The snap policy itself is unit-tested
 * in `src/harness/index.test.ts`; what this pins is that the component
 * applies it to a pinned thread: a dropped lock check there compiles clean and
 * only surfaces as a product persisting an incoherent harness+model pair.
 */

const MODELS: CatalogModel[] = [
  {
    id: 'anthropic/claude-opus-4-8',
    name: 'Claude Opus 4.8',
    provider: 'anthropic',
    contextLength: 200_000,
    supportsTools: true,
    supportsReasoning: true,
    featured: true,
  },
  {
    id: 'openai/gpt-5.2',
    name: 'GPT-5.2',
    provider: 'openai',
    contextLength: 400_000,
    supportsTools: true,
    supportsReasoning: true,
    featured: false,
  },
]

const LOCK_REASON = 'This thread already has messages — start a new chat to switch backend.'

describe('ChoicePicker in a labeled field', () => {
  it('keeps the field label on the trigger when the search input opens', () => {
    render(<Field label="Coding agent" htmlFor="team-agent">
      <HarnessPicker id="team-agent" variant="field" value="opencode" onChange={vi.fn()}
        available={['opencode', 'claude-code', 'codex', 'pi', 'prime', 'exo', 'kimi-code']} />
    </Field>)
    const trigger = screen.getByLabelText('Coding agent')
    fireEvent.click(trigger)
    const search = screen.getByPlaceholderText('Search')
    expect(search.id).not.toBe(trigger.id)
    expect(document.querySelectorAll('#team-agent')).toHaveLength(1)
    expect(screen.getByLabelText('Coding agent')).toBe(trigger)
    fireEvent.change(search, { target: { value: 'Prime Agent' } })
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
  })
})

describe('AgentSessionControls harness offer', () => {
  it('shows the reason for a disabled harness and keeps an opaque model key on a supported switch', () => {
    const model = 'account:plan:openai/gpt-5.2'
    const onHarnessChange = vi.fn(), onModelChange = vi.fn()
    render(<AgentSessionControls models={[{ ...MODELS[1]!, id: model }, ...MODELS]} model={model}
      onModelChange={onModelChange} harness="opencode" onHarnessChange={onHarnessChange}
      effort="auto" onEffortChange={vi.fn()}
      harnessOffer={{ opencode: {}, codex: {}, pi: {}, prime: {}, exo: { unavailableReason: 'No hosted runner' } }} />)
    fireEvent.click(screen.getByTitle('Harness'))
    const disabled = screen.getByRole('menuitemradio', { name: /No hosted runner/ })
    expect((disabled as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(disabled)
    expect(onHarnessChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([
      'OpenCode', 'Codex', 'Pi', 'Prime Agent', 'ExoNo hosted runner',
    ])
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Codex/ }))
    expect(onHarnessChange).toHaveBeenCalledWith('codex')
    expect(onModelChange).not.toHaveBeenCalled()
  })
})

describe('AgentSessionControls locked harness', () => {
  it('does not let the model→harness snap change a pinned harness', () => {
    const props = {
      models: MODELS,
      model: 'anthropic/claude-opus-4-8',
      onModelChange: vi.fn(),
      harness: 'claude-code' as const,
      onHarnessChange: vi.fn(),
      availableHarnesses: ['claude-code', 'opencode', 'codex'] as const,
      effort: 'medium',
      onEffortChange: vi.fn(),
      harnessLockReason: LOCK_REASON,
    }
    render(<AgentSessionControls {...props} />)
    const trigger = screen.getByText('Claude Opus 4.8').closest('button')
    if (!trigger) throw new Error('model trigger did not render')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: 'Browse all models' }))
    fireEvent.click(screen.getByText('GPT-5.2'))
    expect(props.onModelChange).toHaveBeenCalledWith('openai/gpt-5.2')
    expect(props.onHarnessChange).not.toHaveBeenCalled()
  })

  it('forwards connection groups, a footer and open notifications to its model list', () => {
    const onOpen = vi.fn()
    render(<AgentSessionControls models={MODELS} model="anthropic/claude-opus-4-8" onModelChange={vi.fn()}
      harness="claude-code" onHarnessChange={vi.fn()} effort="medium" onEffortChange={vi.fn()}
      modelGroups={[{ key: 'mine', label: 'My Anthropic key', match: (m) => m.provider === 'anthropic' }]}
      modelFooter={<a href="/keys">Add a model or key</a>} onModelPickerOpenChange={onOpen} />)
    const trigger = screen.getByText('Claude Opus 4.8').closest('button')
    if (!trigger) throw new Error('model trigger did not render')
    fireEvent.click(trigger)
    expect(onOpen).toHaveBeenLastCalledWith(true)
    expect(screen.getByText('My Anthropic key')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Add a model or key' })).toBeTruthy()
  })

  it('draws model, harness and effort as the md outline Chip', () => {
    render(<Chip size="md" emphasis="outline">Budget</Chip>)
    const chip = screen.getByRole('button', { name: 'Budget' }).className.split(/\s+/)
    render(<AgentSessionControls models={MODELS} model="anthropic/claude-opus-4-8" onModelChange={vi.fn()} harness="claude-code"
      onHarnessChange={vi.fn()} availableHarnesses={['claude-code', 'codex']} effort="medium" onEffortChange={vi.fn()} />)
    const triggers = screen.getAllByRole('button', { expanded: false })
    expect(triggers.map((t) => t.title)).toContain('Harness')
    for (const t of triggers) expect(t.className.split(/\s+/)).toEqual(expect.arrayContaining(chip))
  })

  it('a host trigger keeps its caret on the label line', () => {
    render(<PickerTrigger aria-expanded={false}>Budget</PickerTrigger>)
    const line = screen.getByRole('button', { name: 'Budget' }).lastElementChild as HTMLElement
    expect(line.className.split(/\s+/)).toEqual(expect.arrayContaining(['truncate']))
    expect([line.textContent, line.querySelector('svg') !== null]).toEqual(['Budget', true])
  })
})
