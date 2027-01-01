// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import { Rulers } from '../../src/design-canvas-react/components/Rulers'

// jsdom has no pointer capture.
beforeAll(() => {
  const held = new Set<number>()
  Object.assign(Element.prototype, {
    setPointerCapture: (id: number) => held.add(id),
    hasPointerCapture: (id: number) => held.has(id),
    releasePointerCapture: (id: number) => held.delete(id),
  })
})

const guides = { vertical: [100], horizontal: [50] }

// At zoom 2 the vertical guide sits at x 180 (scrolled by 10), the horizontal one at y 60 (scrolled by 20).
it.each([
  ['moves a vertical guide', 'vertical', { clientX: 181, clientY: 5 }, { clientX: 220, clientY: 80 }, { vertical: [120], horizontal: [50] }],
  ['adds a vertical guide', 'vertical', { clientX: 40, clientY: 5 }, { clientX: 40, clientY: 80 }, { vertical: [100, 30], horizontal: [50] }],
  ['deletes a vertical guide', 'vertical', { clientX: 180, clientY: 5 }, { clientX: 220, clientY: 5 }, { vertical: [], horizontal: [50] }],
  ['moves a horizontal guide', 'horizontal', { clientX: 5, clientY: 61 }, { clientX: 80, clientY: 100 }, { vertical: [100], horizontal: [70] }],
  ['adds a horizontal guide', 'horizontal', { clientX: 5, clientY: 10 }, { clientX: 80, clientY: 10 }, { vertical: [100], horizontal: [50, 25] }],
  ['deletes a horizontal guide', 'horizontal', { clientX: 5, clientY: 60 }, { clientX: 5, clientY: 100 }, { vertical: [100], horizontal: [] }],
])('%s', (_, direction, from, to, expected) => {
  const onGuidesChange = vi.fn()
  const { container } = render(
    <Rulers pageWidth={800} pageHeight={600} zoom={2} scrollLeft={10} scrollTop={20} showRulers guides={guides} onGuidesChange={onGuidesChange} />,
  )
  const at = (mark: string) => container.querySelector<HTMLElement>(`[data-guide-${mark}="${direction}"]`)!
  for (const mark of ['marker', 'line']) {
    const { left, top } = at(mark).style
    expect({ left, top }).toEqual(direction === 'vertical' ? { left: '180px', top: '' } : { left: '', top: '60px' })
  }

  const ruler = at('marker').parentElement!
  fireEvent.pointerDown(ruler, { pointerId: 1, ...from })
  fireEvent.pointerMove(ruler, { pointerId: 1, ...to })
  fireEvent.pointerUp(ruler, { pointerId: 1, ...to })
  expect(onGuidesChange.mock.calls).toEqual([[expected]])
})
