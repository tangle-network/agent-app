import { Component, createElement, lazy, useEffect, useState, type ComponentType, type ReactElement, type ReactNode } from 'react'

interface LazyLoadBoundaryProps {
  children: ReactNode
  renderFailure: (error: unknown) => ReactNode
}

/** Keep a failed lazy import inside the surface that requested it. */
export class LazyLoadBoundary extends Component<LazyLoadBoundaryProps, { failed: boolean; error: unknown }> {
  state = { failed: false, error: null as unknown }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error }
  }

  render() {
    if (this.state.failed) return this.props.renderFailure(this.state.error)
    return this.props.children
  }
}

const ROUTE_RELOAD_KEY = 'agent-app:route-chunk-reload-at'
const ROUTE_RELOAD_WINDOW_MS = 60_000
const ROUTE_RELOAD_PARAM = '__agent_app_route_reload'
const CHUNK_LOAD_FAILURE =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk .* failed|failed to load module script/i

function failedStylesheet(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Unable to preload CSS for ')
}

/** A stale deployed HTML page can reference a chunk removed by the next deploy. */
function isChunkLoadFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { name?: unknown; message?: unknown }
  return failedStylesheet(error) || candidate.name === 'ChunkLoadError' ||
    (typeof candidate.message === 'string' && CHUNK_LOAD_FAILURE.test(candidate.message))
}

/** Load this history entry again in place, under an address no cache holds, and where the site sends that address. A replaced
 * entry and a redirected reload both drop the entry's state, which is where an app keeps what an address does not say, such as
 * the open part of a document or the place in a list. A reload nobody asked for names who `allows` it: asked once the site has
 * answered, for a reader may have started to write meanwhile. */
async function loadFreshDocument(allows?: () => boolean): Promise<void> {
  const url = new URL(window.location.href)
  url.searchParams.set(ROUTE_RELOAD_PARAM, Date.now().toString(36))
  // A stalled connection counts as none after five seconds, so the Reload button never waits for longer than that.
  const answer = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5_000) }).catch(() => null)
  // With no connection the browser's own error would take the place of a page that works.
  if (allows && !(answer && allows())) return
  window.history.replaceState(window.history.state, '', answer?.redirected ? answer.url : url)
  window.location.reload()
}

function RouteLoadFailure({ error, autoReloadOnChunkError }: { error: unknown; autoReloadOnChunkError: boolean | (() => boolean) }) {
  const allows = typeof autoReloadOnChunkError === 'function' ? autoReloadOnChunkError : () => autoReloadOnChunkError
  // Asked on the first render, while the failed route is still in the document with whatever was typed there.
  const [reload] = useState(allows)
  useEffect(() => {
    if (!reload || !isChunkLoadFailure(error)) return
    try {
      const lastReload = Number(window.sessionStorage.getItem(ROUTE_RELOAD_KEY) ?? 0)
      const elapsed = Date.now() - lastReload
      if (lastReload > 0 && elapsed >= 0 && elapsed < ROUTE_RELOAD_WINDOW_MS) return
      window.sessionStorage.setItem(ROUTE_RELOAD_KEY, String(Date.now()))
    } catch {
      return // Storage may be disabled. The visible reload action remains available.
    }
    void loadFreshDocument(allows)
  }, [error, reload])

  return (
    <div role="alert" className="rounded-xl border border-border bg-card p-5 text-foreground">
      <p className="font-medium">This page couldn’t load.</p>
      <p className="mt-1 text-sm text-muted-foreground">Reload to try again.</p>
      <button
        type="button"
        className="mt-4 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => void loadFreshDocument()}
      >
        Reload page
      </button>
    </div>
  )
}

export interface RouteChunkBoundaryProps {
  children: ReactNode
  /** Enable only where a reload cannot discard unsaved work. A function is asked when the route fails, before it leaves
   * the document, and again just before the reload, so it can look for unsent words. Default: false. */
  autoReloadOnChunkError?: boolean | (() => boolean)
}

/** Wrap a lazy route and its Suspense fallback; recovery requests a fresh document URL. */
export function RouteChunkBoundary({ children, autoReloadOnChunkError = false }: RouteChunkBoundaryProps) {
  useEffect(() => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has(ROUTE_RELOAD_PARAM)) return
    url.searchParams.delete(ROUTE_RELOAD_PARAM)
    window.history.replaceState(window.history.state, '', url)
  }, [])
  return (
    <LazyLoadBoundary renderFailure={(error) => <RouteLoadFailure error={error} autoReloadOnChunkError={autoReloadOnChunkError} />}>
      {children}
    </LazyLoadBoundary>
  )
}

/**
 * A lazily loaded route that renders synchronously once its module has loaded.
 *
 * `React.lazy` calls its loader only on first render, so even an already
 * downloaded chunk suspends once, and React holds that Suspense retry for its
 * ~300 ms fallback throttle. Hospitality measured 305 ms before the first data
 * read on every first visit to a lazy route, with the chunk already cached.
 * Each mount decides once which component it renders, so a route mounted
 * before its module arrived keeps its state when it re-renders later.
 */
export type LazyRoute<P extends object> = ((props: P) => ReactElement) & { preload: () => Promise<void> }

export function lazyRoute<P extends object>(load: () => Promise<ComponentType<P>>): LazyRoute<P> {
  let loaded: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  const start = () => (pending ??= load().then(
    (component) => (loaded = component),
    (error: unknown) => {
      // Vite marks a stylesheet as seen even when its request fails. A second
      // import can resolve without styles. Let the route boundary handle the
      // original error on mount, keeping other preload failures retryable.
      if (!failedStylesheet(error)) pending = null
      throw error
    },
  ))
  const Lazy = lazy(() => start().then((component) => ({ default: component })))
  function Route(props: P) {
    const [Ready] = useState(() => loaded)
    return Ready ? createElement(Ready, props) : createElement(Lazy as unknown as ComponentType<P>, props)
  }
  return Object.assign(Route, { preload: () => start().then(() => undefined) })
}

/** Load routes while the browser is idle (at most `timeoutMs` later), so a first visit waits only on its data. */
export function preloadWhenIdle(routes: ReadonlyArray<{ preload: () => Promise<void> }>, timeoutMs = 3000): () => void {
  const run = () => { for (const route of routes) void route.preload().catch(() => { /* The route's boundary reports a failed load when it renders. */ }) }
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(run, { timeout: timeoutMs })
    return () => cancelIdleCallback(handle)
  }
  const handle = setTimeout(run, Math.min(timeoutMs, 1000))
  return () => clearTimeout(handle)
}
