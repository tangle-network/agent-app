// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { HarnessPicker } from './agent-session-controls'

it('offers coding agents in the choice menu, with why one cannot run', () => {
  const onChange = vi.fn()
  render(<HarnessPicker aria-label="Coding agent" value="codex" onChange={onChange} available={['opencode', 'codex']}
    defaultOption={{ label: 'Each play’s own' }} optionsOverride={{ opencode: { disabled: true, description: 'No seat left' } }} />)
  const trigger = screen.getByRole('button', { name: 'Coding agent' })
  fireEvent.click(trigger)
  expect(screen.getByRole('menu').parentElement?.id).toBe(trigger.getAttribute('aria-controls'))
  expect(screen.getByRole('menuitemradio', { name: /^OpenCode/ }).textContent).toContain('No seat left')
  expect(screen.getByRole('menuitemradio', { name: /^OpenCode/ })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Each play’s own' }))
  expect(onChange).toHaveBeenCalledWith('')
})
