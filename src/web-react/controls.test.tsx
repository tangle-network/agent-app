// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

import {
  ModelPicker,
  POPOVER_SURFACE_ATTR,
  effortMeterFill,
  effortLevelLabel,
  effortLevelsFromIds,
  reconcileEffortLevels,
  DEFAULT_EFFORT_LEVELS,
  EFFORT_METER_SEGMENTS,
} from './controls'
import type { CatalogModel } from '../runtime/model-catalog'

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return { id, name: id, provider: 'openai', supportsTools: true, supportsReasoning: false, featured: false, ...overrides }
}

function openPicker(): void {
  fireEvent.click(screen.getByRole('button', { expanded: false }))
}

describe('model catalogue fields', () => {
  it('keeps an unlisted saved ID while the host retries, then passes the selected account ID back', async () => {
    const onChange = vi.fn()
    const onRetry = vi.fn()
    const props = { value: 'account:offline', models: [], onChange, onRetry,
      groups: [{ key: 'team', label: 'Team account', match: () => true }] }
    const { rerender } = render(<ModelPicker {...props} error="Try loading the models again" />)
    openPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledOnce()
    expect(screen.getByText('Saved model: account:offline')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()
    rerender(<ModelPicker {...props} models={[model('account:live', { name: 'Team model' })]} />)
    expect(screen.getByText('Team account')).toBeTruthy()
    fireEvent.click(await screen.findByRole('option', { name: /Team model/ }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith('account:live')
  })
})

describe('model catalogue field surface', () => {
  it('opens its list on the shared popover surface, so an owning popover or dialog keeps it', () => {
    render(<ModelPicker value="" models={[model('openai/a')]} onChange={() => {}} aria-label="Model" />)
    openPicker()
    expect(screen.getByRole('dialog', { name: 'Choose a model' }).hasAttribute(POPOVER_SURFACE_ATTR)).toBe(true)
  })

  it('draws the field variant as a form field', () => {
    render(<ModelPicker value="" models={[model('openai/a')]} onChange={() => {}} variant="field" aria-label="Model" />)
    const trigger = screen.getByRole('button', { name: 'Model' })
    expect(trigger.className).toContain('border')
    expect(trigger.getAttribute('data-state')).toBe('closed')
  })

  it('offers the product default while the catalogue is loading or has failed', () => {
    const onChange = vi.fn()
    const props = { value: 'account:stale', models: [], onChange, defaultOption: { label: 'Use the product default' } }
    const { rerender } = render(<ModelPicker {...props} loading />)
    openPicker()
    expect(screen.getByText('Loading models…')).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Use the product default' })).toBeTruthy()
    rerender(<ModelPicker {...props} error="Could not reach the catalogue" />)
    fireEvent.click(screen.getByRole('option', { name: 'Use the product default' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith('')
  })
})

describe('effortMeterFill', () => {
  it('ramps the canonical ladder 0/1/2/4 with the top level filling the scale', () => {
    expect(effortMeterFill('off')).toBe(0)
    expect(effortMeterFill('low')).toBe(1)
    expect(effortMeterFill('medium')).toBe(2)
    expect(effortMeterFill('high')).toBe(EFFORT_METER_SEGMENTS)
  })

  it('treats none and unknown ids as all-ghost', () => {
    expect(effortMeterFill('none')).toBe(0)
    expect(effortMeterFill('banana')).toBe(0)
  })

  it('generalizes to custom level lists — the last non-off level always fills', () => {
    const levels = [
      { id: 'fast', label: 'Fast' },
      { id: 'careful', label: 'Careful' },
    ]
    expect(effortMeterFill('fast', levels)).toBeGreaterThanOrEqual(1)
    expect(effortMeterFill('careful', levels)).toBe(EFFORT_METER_SEGMENTS)
  })
})

describe('effortLevelLabel', () => {
  it('keeps the canonical vocabulary for ids this package names', () => {
    expect(effortLevelLabel('low')).toBe('Quick')
    expect(effortLevelLabel('high')).toBe('Extended')
  })

  it('makes an unnamed id readable as ITSELF, never as another level', () => {
    expect(effortLevelLabel('auto')).toBe('Auto')
    expect(effortLevelLabel('ultra-code')).toBe('Ultra code')
    expect(effortLevelLabel('x_high')).toBe('X high')
  })

  it('names the rungs above `high` that a harness actually applies', () => {
    expect(effortLevelLabel('xhigh')).toBe('Extra')
    expect(effortLevelLabel('ultracode')).toBe('Ultra')
  })

  it('does not OFFER those rungs by default — most backends do not apply them', () => {
    expect(DEFAULT_EFFORT_LEVELS.map((l) => l.id)).toEqual(['off', 'low', 'medium', 'high'])
  })
})

describe('effortLevelsFromIds', () => {
  it('maps a backend id list onto the canonical labels in order', () => {
    expect(effortLevelsFromIds(['auto', 'low', 'high'])).toEqual([
      { id: 'auto', label: 'Auto' },
      { id: 'low', label: 'Quick' },
      { id: 'high', label: 'Extended' },
    ])
  })
})

describe('reconcileEffortLevels', () => {
  const declared = [
    { id: 'low', label: 'Quick' },
    { id: 'medium', label: 'Standard' },
    { id: 'high', label: 'Extended' },
  ]

  it('returns the declared list untouched when it carries the value', () => {
    expect(reconcileEffortLevels('medium', declared)).toBe(declared)
  })

  it('admits a selected value the declaration omits, under its own name', () => {
    expect(reconcileEffortLevels('auto', declared)).toEqual([{ id: 'auto', label: 'Auto' }, ...declared])
  })

  it('admits nothing for a blank value — there is no honest label for it', () => {
    expect(reconcileEffortLevels('', declared)).toBe(declared)
  })
})

describe('effortMeterFill — a sentinel has no rung', () => {
  const withAuto = [
    { id: 'auto', label: 'Auto' },
    { id: 'none', label: 'None' },
    { id: 'high', label: 'Extended' },
  ]

  it('draws nothing for `auto`, which names a policy and not a depth', () => {
    // Measured defect: with `auto` declared first, every harness read "Auto" at
    // a FULL meter — including one with no agent to think at all.
    expect(effortMeterFill('auto', withAuto)).toBe(0)
  })

  it('does not let `auto` shift where the real rungs sit', () => {
    expect(effortMeterFill('high', withAuto)).toBe(EFFORT_METER_SEGMENTS)
    expect(effortMeterFill('none', withAuto)).toBe(0)
  })
})

/**
 * `EffortPicker` is a PUBLISHED export, so the width switch has to be opt-in:
 * a product mounting it bare on a composer row keeps the shrink-wrapped pill it
 * has today, and only a caller that asks for `fullWidth` — the compact
 * `AgentSessionControls` gear popover does — gets an expanding one.
 *
 * The panel is portaled, so a full-width TRIGGER does not widen its menu on its
 * own: `matchTriggerWidth` is what carries the width across the portal, and
 * that is asserted here because jsdom reports every rect as zero and cannot see
 * the resulting pixels.
 */
