// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import { HarnessPicker } from './agent-session-controls'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
})

it('offers coding agents in the same list as models, with why one cannot run', () => {
  const onChange = vi.fn()
  render(<HarnessPicker aria-label="Coding agent" value="codex" onChange={onChange} available={['opencode', 'codex']}
    defaultOption={{ label: 'Each play’s own' }} optionsOverride={{ opencode: { disabled: true, description: 'No seat left' } }} />)
  const trigger = screen.getByRole('button', { name: 'Coding agent' })
  fireEvent.click(trigger)
  expect(screen.getByRole('dialog', { name: 'Choose an agent' }).id).toBe(trigger.getAttribute('aria-controls'))
  expect(screen.getByRole('option', { name: /^OpenCode/ }).textContent).toContain('No seat left')
  expect(screen.getByRole('option', { name: /^OpenCode/ }).getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('option', { name: 'Each play’s own' }))
  expect(onChange).toHaveBeenCalledWith('')
})
