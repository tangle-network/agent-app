// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { hasUnsentText } from './lazy-load-boundary'

afterEach(() => window.history.replaceState(null, '', '/'))

it('counts a message as unsent even when the address holds the same words', () => {
  window.history.replaceState(null, '', '/?q=hello')
  const page = (message: string) => <><input type="search" defaultValue="hello" /><textarea key={message} defaultValue={message} /></>
  const { rerender } = render(page('hello'))
  expect(hasUnsentText()).toBe(true)
  rerender(page(''))
  expect(hasUnsentText()).toBe(false)
})
