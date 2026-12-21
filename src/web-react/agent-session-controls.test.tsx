// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AgentSessionControls, type AgentSessionControlsProps } from './agent-session-controls'

const models = ['Large', 'Small'].map(name => ({
  id: name.toLowerCase(), name, provider: 'example', supportsTools: true, supportsReasoning: true, featured: true,
}))
const levels = (ids: string[]) => ids.map(id => ({ id, label: id }))
function session(): AgentSessionControlsProps {
  return { models, model: 'large', onModelChange: vi.fn(), harness: 'opencode', onHarnessChange: vi.fn(),
    effort: 'high', effortLevels: levels(['low', 'medium', 'high']), onEffortChange: vi.fn() }
}

describe('composer session wiring', () => {
  it('uses the allowed level for the turn and restores the preferred level when it becomes available', async () => {
    const props = session()
    const { rerender } = render(<AgentSessionControls {...props} />)
    rerender(<AgentSessionControls {...props} model="small" effortLevels={levels(['low', 'medium'])} />)
    await waitFor(() => expect(props.onEffortChange).toHaveBeenLastCalledWith('medium'))
    fireEvent.click(screen.getByRole('button', { name: /model Small, thinking Standard/ }))
    expect(screen.getByRole('status').textContent).toContain('Extended is not available on Small. Using Standard.')
    rerender(<AgentSessionControls {...props} effort="medium" />)
    await waitFor(() => expect(props.onEffortChange).toHaveBeenLastCalledWith('high'))
    expect(props.onModelChange).not.toHaveBeenCalled()
  })

  it('keeps a locked engine and sends the exact model ID selected', async () => {
    const props = session()
    render(<AgentSessionControls {...props} harnessLockReason="This chat uses OpenCode" />)
    fireEvent.click(screen.getByRole('button', { name: /model Large/ }))
    fireEvent.keyDown(screen.getByRole('button', { name: 'Model Large' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Small/ }))
    expect(props.onModelChange).toHaveBeenCalledExactlyOnceWith('small')
    expect(props.onHarnessChange).not.toHaveBeenCalled()
  })

  it('counts and filters offered harnesses without rewriting the account model ID', async () => {
    const props = session()
    const model = 'account:example:large'
    render(<AgentSessionControls {...props} model={model} models={[{ ...models[0]!, id: model }]}
      harnessOffer={{ opencode: {}, codex: {}, 'kimi-code': {}, pi: {}, prime: {}, exo: {},
        'claude-code': { unavailableReason: 'Connect an account first' } }} />)
    fireEvent.click(screen.getByRole('button', { name: /model Large/ }))
    fireEvent.keyDown(screen.getByRole('button', { name: 'Runs on OpenCode' }), { key: 'Enter' })
    const search = await screen.findByRole('textbox', { description: '6 of 7 available' })
    fireEvent.change(search, { target: { value: 'Claude' } })
    expect(screen.queryByText('6 of 7 available')).toBeNull()
    const unavailable = screen.getByRole('menuitemradio', { name: /Connect an account first/ })
    expect(unavailable.hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(props.onHarnessChange).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.getByText('6 of 7 available')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'Codex' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(props.onHarnessChange).toHaveBeenCalledExactlyOnceWith('codex')
    expect(props.onModelChange).not.toHaveBeenCalled()
  })

  it('reports an empty thinking choice for a turn without reasoning and leaves the saved preference alone', async () => {
    const props = session()
    const thinking = { wish: 'persistent', onChange: vi.fn(), onWishChange: vi.fn() }
    render(<AgentSessionControls {...props} thinking={thinking}
      models={models.map(row => ({ ...row, supportsReasoning: false }))} />)
    await waitFor(() => expect(thinking.onChange).toHaveBeenCalledExactlyOnceWith(undefined))
    expect(thinking.onWishChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /model Large/ }))
    expect(screen.queryByRole('slider')).toBeNull()
  })

})
