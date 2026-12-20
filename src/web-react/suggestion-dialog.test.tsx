// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SuggestInput } from './agent-profile-suggest-input'

it('reserves the first Escape for repository choices before the enclosing dialog can dismiss', () => {
  render(<div role="dialog" aria-modal="true">
    <SuggestInput id="repository" aria-label="Repository" value="" onChange={() => {}} onCommit={() => {}}
      suggestions={[{ value: 'plans', label: 'Plans' }]} />
  </div>)
  const field = screen.getByRole('combobox')
  fireEvent.focus(field)
  expect(screen.getByRole('option').textContent).toBe('Plans')
  let dismissals = 0
  function dismiss(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) dismissals++
  }
  document.addEventListener('keydown', dismiss, true)
  try {
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('option')).toBeNull()
    expect(dismissals).toBe(0)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(dismissals).toBe(1)
  } finally {
    document.removeEventListener('keydown', dismiss, true)
  }
})
