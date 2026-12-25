// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import { AgentSessionControls, HarnessPicker } from './agent-session-controls'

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

it('names the one agent of a chat, and offers another only where the host takes one', () => {
  const controls = (onNew?: () => void) => <AgentSessionControls models={[{ id: 'openai/gpt-5.2', name: 'GPT-5.2', provider: 'openai', supportsTools: true, supportsReasoning: true, featured: true }]} model="openai/gpt-5.2"
    onModelChange={() => {}} harness="codex" onHarnessChange={() => {}} effort="auto" onEffortChange={() => {}}
    agents={{ options: [{ value: 'keeper', label: 'Keeper of notes' }], value: 'keeper', onChange: () => {}, onNew }} />
  const { rerender } = render(controls())
  fireEvent.click(screen.getByRole('button', { name: /^Agent Keeper of notes, model GPT-5.2/ }))
  expect(screen.getByRole('button', { name: 'Model GPT-5.2' })).toBeTruthy()
  expect(screen.queryByRole('radio', { name: 'Keeper of notes' })).toBeNull()
  rerender(controls(() => {}))
  expect(screen.getByRole('radio', { name: 'Keeper of notes' })).toBeTruthy()
})
