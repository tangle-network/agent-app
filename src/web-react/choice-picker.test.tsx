// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { Field } from '@tangle-network/ui/primitives'
import { expect, it, vi } from 'vitest'
import { ChoicePicker } from './choice-picker'

it('keeps the field label on the button when its search field opens', () => {
  const options = ['OpenCode', 'Claude Code', 'Codex', 'Pi', 'Prime Agent', 'Exo', 'Kimi'].map(label => ({ value: label, label }))
  render(<Field label="Coding agent" htmlFor="team-agent">
    <ChoicePicker id="team-agent" variant="field" value="OpenCode" onChange={vi.fn()} options={options} />
  </Field>)
  const button = screen.getByLabelText('Coding agent')
  fireEvent.click(button)
  expect(screen.getByPlaceholderText('Search').id).not.toBe(button.id)
  expect(screen.getByLabelText('Coding agent')).toBe(button)
})
