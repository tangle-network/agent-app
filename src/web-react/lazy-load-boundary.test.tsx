// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import { startTransition, Suspense, useState } from 'react'
import { createBrowserRouter } from 'react-router'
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

it.each([
  ['a router that keeps the open page meanwhile', startTransition],
  ['a router that does not', (change: () => void) => change()],
])('holds a reload back for words outside the lost page, not for a search on the page before it: %s', async (_, navigate) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  window.history.replaceState(null, '', '/deals?q=checkout')
  const asked = vi.fn(async (address: URL) => new Response(null, { status: address.pathname === '/next.js' ? 404 : 503 }))
  vi.stubGlobal('fetch', asked)
  const reloads = () => asked.mock.calls.filter(([address]) => address.searchParams.has('__agent_app_route_reload')).length
  let go = (_: boolean) => {}
  function App({ message }: { message: string }) {
    const [Next] = useState(() => lazyRoute<object>(async () => {
      throw new TypeError(`Failed to fetch dynamically imported module: ${window.location.origin}/next.js`)
    }))
    const [next, setNext] = useState(false)
    go = setNext
    return <><textarea defaultValue={message} /><RouteChunkBoundary autoReloadOnChunkError={() => !hasUnsentText()}>
      <Suspense fallback={<RouteLoading />}>{next ? <Next /> : <input type="search" defaultValue="checkout" />}</Suspense>
    </RouteChunkBoundary></>
  }
  for (const [message, count] of [['', 1], ['Half a sentence', 0]] as const) {
    asked.mockClear()
    window.history.replaceState(null, '', '/deals?q=checkout')
    const { unmount } = render(<App message={message} />)
    await act(async () => {
      window.history.replaceState(null, '', '/next')
      navigate(() => go(true))
    })
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(reloads()).toBe(count)
    unmount()
  }
})

it('takes its mark out of the address before a router reads it', async () => {
  window.history.replaceState({ open: 'notes' }, '', '/deals?q=1&__agent_app_route_reload=x#top')
  vi.resetModules()
  await import('./lazy-load-boundary')
  const router = createBrowserRouter([{ path: '*', element: null }])
  expect(router.state.location).toMatchObject({ pathname: '/deals', search: '?q=1', hash: '#top' })
  expect(window.history.state).toMatchObject({ open: 'notes' })
  router.dispose()
})
