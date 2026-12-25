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
  expect(screen.getByRole('dialog', { name: 'Choose a program' }).id).toBe(trigger.getAttribute('aria-controls'))
  expect(screen.getByRole('option', { name: /^OpenCode/ }).textContent).toContain('No seat left')
  expect(screen.getByRole('option', { name: /^OpenCode/ }).getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('option', { name: 'Each play’s own' }))
  expect(onChange).toHaveBeenCalledWith('')
})

it('names the one agent of a chat, and offers a list of them only where the host takes one more', () => {
  const controls = (onNew?: () => void) => <AgentSessionControls models={[{ id: 'openai/gpt-5.2', name: 'GPT-5.2', provider: 'openai', supportsTools: true, supportsReasoning: true, featured: true }]} model="openai/gpt-5.2"
    onModelChange={() => {}} harness="codex" onHarnessChange={() => {}} effort="auto" onEffortChange={() => {}}
    agents={{ options: [{ value: 'keeper', label: 'Keeper of notes' }], value: 'keeper', onChange: () => {}, onNew }} />
  const { rerender } = render(controls())
  fireEvent.click(screen.getByRole('button', { name: /^Agent Keeper of notes, model GPT-5.2/ }))
  expect(document.querySelector('[data-opens="model"]')?.textContent).toContain('GPT-5.2')
  expect(document.querySelector('[data-opens="agent"]')).toBeNull()
  rerender(controls(() => {}))
  fireEvent.click(document.querySelector('[data-opens="agent"]')!)
  expect(screen.getByRole('option', { name: /^Keeper of notes/ }).getAttribute('aria-checked')).toBe('true')
})

it('chooses the harness and the model in one panel, and locks the harness with its reason', () => {
  const onModelChange = vi.fn(), onHarnessChange = vi.fn()
  const row = (id: string, name: string, provider: string, read: string) => ({ id, name, provider, supportsTools: true, supportsReasoning: true, featured: true, pricing: { prompt: read, completion: read } })
  const controls = (harnessLockReason?: string) => <AgentSessionControls models={[row('zai/glm-5.3', 'GLM 5.3', 'zai', '0.0000006'), row('anthropic/claude-opus-5-5', 'Claude Opus 5.5', 'anthropic', '0.000005')]}
    model="zai/glm-5.3" onModelChange={onModelChange} harness="opencode" onHarnessChange={onHarnessChange} availableHarnesses={['opencode', 'claude-code']} harnessLockReason={harnessLockReason}
    effort="medium" onEffortChange={() => {}} />
  const { container, rerender } = render(controls('This chat stays on OpenCode'))
  fireEvent.click(container.querySelector('.tc-control')!)
  fireEvent.click(document.querySelector('[data-opens="model"]')!)
  // The one in use leads. The rest go by price, highest first.
  expect(screen.getAllByRole('option').map(option => option.querySelector('.tc-choice-name')?.textContent)).toEqual(['GLM 5.3', 'Claude Opus 5.5'])
  fireEvent.click(screen.getByRole('button', { name: /OpenCode/ }))
  expect(screen.getByText('This chat stays on OpenCode')).toBeTruthy()
  fireEvent.click(screen.getByRole('option', { name: /Claude Code/ }))
  expect(onHarnessChange).not.toHaveBeenCalled()
  rerender(controls())
  fireEvent.click(screen.getByRole('option', { name: /Claude Code/ }))
  expect(onHarnessChange).toHaveBeenCalledWith('claude-code')
  fireEvent.click(container.querySelector('.tc-control')!)
  fireEvent.click(document.querySelector('[data-opens="model"]')!)
  fireEvent.click(screen.getByRole('option', { name: /Claude Opus 5.5/ }))
  expect(onModelChange).toHaveBeenCalledWith('anthropic/claude-opus-5-5')
})
