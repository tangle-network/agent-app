import { Component, createElement, lazy, useEffect, useState, useSyncExternalStore, type ComponentType, type ReactElement, type ReactNode } from 'react'

interface LazyLoadBoundaryProps {
  children: ReactNode
  /** `again` renders the children again. */
  renderFailure: (error: unknown, again: () => void) => ReactNode
  /** A new value, such as the address of the next page, clears a failure. */
  resetKey?: unknown
}

/** Keep a failed lazy import inside the surface that requested it. */
export class LazyLoadBoundary extends Component<LazyLoadBoundaryProps, { failed: boolean; error: unknown }> {
  state = { failed: false, error: null as unknown }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error }
  }

  again = () => this.setState({ failed: false, error: null })

  componentDidUpdate(before: LazyLoadBoundaryProps, was: { failed: boolean }) {
    // A page that failed as it was opened came with its own key; only a later one clears it.
    if (was.failed && this.state.failed && before.resetKey !== this.props.resetKey) this.again()
  }

  render() {
    if (this.state.failed) return this.props.renderFailure(this.state.error, this.again)
    return this.props.children
  }
}

const ROUTE_RELOAD_KEY = 'agent-app:route-chunk-reload-at'
const ROUTE_RELOAD_WINDOW_MS = 60_000
const ROUTE_RELOAD_PARAM = '__agent_app_route_reload'
// Taken out as this file loads, before a router reads the address and writes it back later.
if (typeof window !== 'undefined') {
  const url = new URL(window.location.href)
  if (url.searchParams.has(ROUTE_RELOAD_PARAM)) {
    url.searchParams.delete(ROUTE_RELOAD_PARAM)
    window.history.replaceState(window.history.state, '', url)
  }
}
const CHUNK_LOAD_FAILURE =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk .* failed|failed to load module script|is not a valid javascript mime type/i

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

/** `gone`: the site no longer has it. `refused`: the site or the connection would not hand it over. */
type LostFile = 'gone' | 'refused' | 'unknown'

/** What `lazyRoute` knows about a load it gave up on. */
const givenUp = new WeakMap<object, { file: LostFile; renew: () => void }>()

/** Growing, so a site that refuses requests for ten seconds has answered again by the last of them. */
const GAPS_MS = [1_000, 4_000, 12_000]

/** Up to half as long again, so a whole office behind one address does not ask at the same moment. Back online ends the wait. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      window.removeEventListener('online', done)
      resolve()
    }
    const timer = setTimeout(done, ms * (1 + Math.random() / 2))
    window.addEventListener('online', done)
  })
}

/** Ask the site about the file, for an import says only that it failed. After a release the site answers 404, or sends its page
 * in the file's place. Safari does not name the file, and then nobody can tell. */
async function askAbout(error: unknown): Promise<LostFile> {
  const message = String((error as Error).message)
  // Safari's words for a page in a script's place.
  if (/mime type/i.test(message)) return 'gone'
  const file = /(?:https?:\/)?\/\S+$/.exec(message)?.[0]
  if (!file) return 'unknown'
  const answer = await fetch(new URL(file, window.location.href), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5_000) })
    .catch(() => null)
  return answer && (answer.status === 404 || answer.status === 410 || (answer.ok && /text\/html/.test(answer.headers.get('content-type') ?? '')))
    ? 'gone' : 'refused'
}

/** The pages being asked for again, and the places that can say so. */
const waits = new Set<{ path: string }>()
const signs = new Set<object>()
const fallbacks = new Set<object>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
/** Put `item` in `set` until the returned call. */
function hold<T>(set: Set<T>, item: T): () => void {
  const told = () => { for (const listener of listeners) listener() }
  set.add(item)
  told()
  return () => {
    set.delete(item)
    told()
  }
}

/** A router keeps the open page while the next one loads, and React then shows no fallback. So a page that is asked for again
 * says so over the open one, once, and only until the reader goes elsewhere. */
function OpeningSign() {
  const [me] = useState(() => ({}))
  useEffect(() => hold(signs, me), [me])
  const shown = useSyncExternalStore(subscribe, () => !fallbacks.size && signs.values().next().value === me &&
    Array.from(waits).some(({ path }) => path === window.location.pathname), () => false)
  return shown
    ? <p role="status" className="pointer-events-none fixed left-1/2 top-3 z-50 -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-sm">Still loading…</p>
    : null
}

/** Try a load that failed on the way again, a few times. A file that is gone, or code that throws, fails at once. */
async function patiently<T>(attempt: () => Promise<T>, renew: () => void): Promise<T> {
  const wait = { path: window.location.pathname }
  let over: (() => void) | undefined
  try {
    for (let tries = 0; ; tries++) {
      try {
        return await attempt()
      } catch (error) {
        if (!isChunkLoadFailure(error)) throw error
        over ??= hold(waits, wait)
        const gap = GAPS_MS[tries]
        // Asked again at the end: a release may have come meanwhile.
        const file = tries === 0 || gap === undefined ? await askAbout(error) : 'refused'
        if (file === 'gone' || gap === undefined) {
          givenUp.set(error as object, { file, renew })
          throw error
        }
        await pause(gap)
      }
    }
  } finally {
    over?.()
  }
}

const lostStyles = new Set<HTMLLinkElement>()
let watching = false
/** Vite names one stylesheet that failed, so remember each as the browser reports it. */
function watchStyles(): void {
  if (watching || typeof window === 'undefined') return
  watching = true
  window.addEventListener('error', ({ target }) => {
    if (target instanceof HTMLLinkElement && target.rel === 'stylesheet') lostStyles.add(target)
  }, true)
}

/** Load the lost stylesheets again. Vite asks for each only once, so the next import would succeed without them. */
async function restyle(): Promise<void> {
  const links = Array.from(lostStyles).filter((link) => link.isConnected)
  lostStyles.clear()
  await Promise.all(links.map((link) => new Promise<void>((resolve, reject) => {
    const next = link.cloneNode() as HTMLLinkElement
    next.onload = () => resolve()
    next.onerror = () => reject(new Error(`Unable to preload CSS for ${next.href}`))
    link.replaceWith(next)
  })))
}

const FIELDS = 'textarea, [contenteditable], input:not([type=hidden], [type=button], [type=submit], [type=reset], [type=checkbox], [type=radio], [type=range], [type=color])'

/** Whether a reload would lose words a person put on this page and has not sent. A field that came filled in counts: nothing
 * here can say who filled it. A search that the address repeats comes back with the page. A page inside this one counts
 * while somebody uses it, for only that page knows what they did there. */
export function hasUnsentText(): boolean {
  const kept = new Set(new URLSearchParams(window.location.search).values())
  return document.activeElement instanceof HTMLIFrameElement || Array.from(document.querySelectorAll(FIELDS)).some((field) => {
    const text = (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? field.readOnly || field.disabled ? '' : field.value
      : (field as HTMLElement).isContentEditable ? field.textContent ?? '' : '').trim()
    return !!text && !(field.matches('[type=search], [role=searchbox]') && kept.has(text))
  })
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
  // With no connection, or a site that refuses, an error would take the place of a page that works.
  if (allows && !(answer?.ok && allows())) return
  window.history.replaceState(window.history.state, '', answer?.redirected ? answer.url : url)
  window.location.reload()
}

function RouteLoadFailure({ error, again, autoReloadOnChunkError }: { error: unknown; again: () => void; autoReloadOnChunkError: boolean | (() => boolean) }) {
  const allows = typeof autoReloadOnChunkError === 'function' ? autoReloadOnChunkError : () => autoReloadOnChunkError
  const load = typeof error === 'object' && error !== null ? givenUp.get(error) : undefined
  const mayReturn = !!load && load.file !== 'gone'
  useEffect(() => {
    // From here on, showing the route again asks for its file again.
    load?.renew()
    if (!isChunkLoadFailure(error)) return
    window.addEventListener('online', again)
    // A site that refuses one file would be asked for all of them, and a page that works would be gone.
    // Asked now that the failed route has left the document: what was typed there is gone either way.
    if (load?.file !== 'refused' && allows()) void loadFreshDocument(() => {
      if (!allows()) return false
      try {
        const elapsed = Date.now() - Number(window.sessionStorage.getItem(ROUTE_RELOAD_KEY) ?? 0)
        if (elapsed >= 0 && elapsed < ROUTE_RELOAD_WINDOW_MS) return false
        window.sessionStorage.setItem(ROUTE_RELOAD_KEY, String(Date.now()))
        return true
      } catch {
        return false // Storage may be disabled. The visible actions remain available.
      }
    })
    return () => window.removeEventListener('online', again)
  }, [error])

  const button = 'min-h-11 rounded-md px-3 py-2 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  const main = `${button} bg-primary text-primary-foreground`
  return (
    <div role="alert" className="rounded-xl border border-border bg-card p-5 text-foreground">
      <p className="font-medium">This page couldn’t load.</p>
      <p className="mt-1 text-sm text-muted-foreground">{mayReturn ? 'Check your connection, then try again.' : 'Reload to try again.'}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {mayReturn && <button type="button" className={main} onClick={again}>Try again</button>}
        <button type="button" className={mayReturn ? `${button} border border-border` : main} onClick={() => void loadFreshDocument()}>Reload page</button>
      </div>
    </div>
  )
}

export interface RouteChunkBoundaryProps {
  children: ReactNode
  /** Load the page again by itself when its file has left the site, or when nobody can tell. A file that was only refused never
   * does that. Enable only where a reload cannot discard unsaved work. A function is asked once the failed route has left the
   * document, and again just before the reload, so it can look for unsent words around it. Default: false. */
  autoReloadOnChunkError?: boolean | (() => boolean)
  /** Leave every other error to the boundary above, for an app that shows and reports its own crashes. Default: false. */
  loadFailuresOnly?: boolean
  /** A new value clears a failure. Pass the pathname where one boundary holds several routes. */
  resetKey?: unknown
}

/** Wrap a lazy route and its Suspense fallback. While a route made with `lazyRoute` asks again for its file, a line over the
 * open page says so. A file that has left the site then loads the page again where that loses nothing. One that was only refused
 * leaves the page alone, says what to do, and is asked for again once the browser is back online. */
export function RouteChunkBoundary({ children, autoReloadOnChunkError = false, loadFailuresOnly = false, resetKey }: RouteChunkBoundaryProps) {
  return (
    <>
      <OpeningSign />
      <LazyLoadBoundary resetKey={resetKey} renderFailure={(error, again) => {
        if (loadFailuresOnly && !isChunkLoadFailure(error)) throw error
        return <RouteLoadFailure error={error} again={again} autoReloadOnChunkError={autoReloadOnChunkError} />
      }}>
        {children}
      </LazyLoadBoundary>
    </>
  )
}

/** A `Suspense` fallback that stays empty for an ordinary load and says so when one takes long. */
export function RouteLoading() {
  const [late, setLate] = useState(false)
  useEffect(() => {
    const over = hold(fallbacks, {})
    const timer = setTimeout(() => setLate(true), 2_000)
    return () => {
      clearTimeout(timer)
      over()
    }
  }, [])
  return <p role="status" className="p-5 text-sm text-muted-foreground">{late ? 'Still loading…' : null}</p>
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
 *
 * A file that fails on the way is asked for a few more times while the
 * fallback shows. `preload` asks once: opening the route does the rest.
 */
export type LazyRoute<P extends object> = ((props: P) => ReactElement) & { preload: () => Promise<void> }

export function lazyRoute<P extends object>(load: () => Promise<ComponentType<P>>): LazyRoute<P> {
  let loaded: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  watchStyles()
  let unstyled = false
  const once = () => (pending ??= (unstyled ? restyle().then(load) : load()).then(
    (component) => (loaded = component),
    (error: unknown) => {
      unstyled = failedStylesheet(error)
      pending = null
      throw error
    },
  ))
  // React keeps a lazy component that failed, so each failure shown makes a new one.
  const fresh = (): ComponentType<P> => lazy(() => patiently(once, () => { Lazy = fresh() }).then((component) => ({ default: component }))) as unknown as ComponentType<P>
  let Lazy = fresh()
  function Route(props: P) {
    const [Shown] = useState(() => loaded ?? Lazy)
    return createElement(Shown, props)
  }
  return Object.assign(Route, { preload: () => once().then(() => undefined) })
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
