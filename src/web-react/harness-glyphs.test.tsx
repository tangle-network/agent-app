// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { Harness } from '../harness'
import { HarnessPicker } from './agent-session-controls'
import { HarnessGlyph } from './harness-glyphs'

it('shows the same shared artwork in the harness menu and the selected control', () => {
  const marks: [Harness, string][] = [
    ['claude-code', 'claude-code'], ['codex', 'codex'], ['factory-droids', 'factory-droids'],
    ['pi', 'pi'], ['prime', 'prime-agent'],
  ]
  const ids: Harness[] = [...marks.map(([id]) => id), 'nanoclaw']
  const selected = 'nanoclaw'
  render(<HarnessPicker value={selected} available={ids} onChange={() => {}} />)
  const trigger = screen.getByTitle('Harness')
  fireEvent.keyDown(trigger, { key: 'Enter' })
  for (const [id, mark] of marks) {
    const row = screen.getAllByRole('menuitemradio').find(el => within(el).queryByRole('img', { name: id }))
    expect(row?.querySelector(`[data-product-mark="${mark}"]`)).toBeTruthy()
  }
  const selectedRow = screen.getAllByRole('menuitemradio').find(el => within(el).queryByRole('img', { name: selected }))
  for (const container of [trigger, selectedRow]) {
    expect(container?.querySelector('img[src]')).toBeTruthy()
    expect(container?.querySelector('[data-product-mark="fallback"]')).toBeNull()
  }
})

it('retains an accessible name and fallback mark for an unknown harness', () => {
  render(<HarnessGlyph harness={'unknown-engine' as Harness} />)
  // The glyph names itself for every supported library version; newer shared marks carry the name too.
  const glyph = screen.getAllByRole('img', { name: 'unknown-engine' })[0]
  expect(glyph?.querySelector('[data-product-mark="fallback"]')).toBeTruthy()
})
