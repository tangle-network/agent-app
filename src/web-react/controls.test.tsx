// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

import {
  ModelPicker,
  POPOVER_SURFACE_ATTR,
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
