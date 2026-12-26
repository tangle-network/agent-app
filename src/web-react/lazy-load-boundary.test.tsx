// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import { startTransition, Suspense, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { hasUnsentText, lazyRoute, RouteChunkBoundary, RouteLoading } from './lazy-load-boundary'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

it('counts a message as unsent even when the address holds the same words', () => {
  window.history.replaceState(null, '', '/?q=hello')
  const page = (message: string) => <><input type="search" defaultValue="hello" /><textarea key={message} defaultValue={message} /></>
  const { rerender } = render(page('hello'))
  expect(hasUnsentText()).toBe(true)
  rerender(page(''))
  expect(hasUnsentText()).toBe(false)
})

it('says over the open page that the next one is asked for again', async () => {
  let refusals = 2
  const Next = lazyRoute(async () => {
    if (refusals-- > 0) throw new TypeError('Importing a module script failed.')
    return () => <p>Next page</p>
  })
  let go = () => {}
  function App() {
    const [next, setNext] = useState(false)
    go = () => startTransition(() => setNext(true))
    return <RouteChunkBoundary><Suspense fallback={<RouteLoading />}>{next ? <Next /> : <p>Open page</p>}</Suspense></RouteChunkBoundary>
  }
  render(<App />)
  expect(screen.queryByRole('status')).toBeNull()
  await act(async () => go())
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Still loading…'))
  expect(screen.getByText('Open page')).toBeTruthy()
  await waitFor(() => expect(screen.getByText('Next page')).toBeTruthy(), { timeout: 12_000 })
  expect(screen.queryByRole('status')).toBeNull()
}, 15_000)

it.each([
  ['refused', 429, ['Try again', 'Reload page'], 0],
  ['gone', 404, ['Reload page'], 1],
])('loads the page again by itself only for a file that is gone: %s', async (_, status, buttons, loads) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // A reload first asks whether the page is there. It is not, so this one page stays to be looked at.
  const asked = vi.fn(async (address: URL) => address.pathname === '/next.js' ? new Response(null, { status }) : new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', asked)
  const Next = lazyRoute<object>(async () => {
    throw new TypeError(`Failed to fetch dynamically imported module: ${window.location.origin}/next.js`)
  })
  render(<RouteChunkBoundary autoReloadOnChunkError><Suspense fallback={<RouteLoading />}><Next /></Suspense></RouteChunkBoundary>)
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(buttons)
  expect(asked.mock.calls.filter(([address]) => address.searchParams.has('__agent_app_route_reload'))).toHaveLength(loads)
})
