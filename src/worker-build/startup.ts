import type { HtmlTagDescriptor, Plugin } from 'vite'

export interface StartupRecoveryOptions {
  /** DOM mount that the application takes over. Defaults to root. It may arrive with a page to read already in it. */
  rootId?: string
  /** Reuse the app's static status container and its retry slot, by DOM id.
   * Hide the slot with visibility:hidden under html[data-starting].
   * Set data-failed on the container if a later initial import fails. */
  openingId?: string
  retryId?: string
  /** Exact, read-only entry routes, including any base and hash route.
   * Only these routes permit one automatic reload once the entry script cannot be had, or once its files are back and the
   * browser does not ask for them again.
   * Normal query strings always require a manual recovery. Defaults to none. */
  retryRoutes?: readonly string[]
  /** Write the script and its styles into the page, so a first visit makes no extra request. Only for a site whose
   * content security policy allows inline scripts and styles. Defaults to two small same-origin files. */
  inline?: boolean
}

/** Install a small, independent same-origin loading screen in a Vite HTML build.
 * No changes to the Worker, app entry, CSP, or dependency graph are needed. */
export function startupRecovery(options: StartupRecoveryOptions = {}): Plugin {
  const { rootId = 'root', openingId, retryId, retryRoutes = [], inline = false } = options
  if (!!openingId !== !!retryId) throw new Error('Provide both openingId and retryId, or omit both.')
  const panel = openingId ?? 'agent-app-opening'
  const slot = retryId ?? 'agent-app-retry'
  if (new Set([rootId, panel, slot]).size !== 3 || [rootId, panel, slot].some(id => !/^[a-zA-Z][\w-]*$/.test(id)))
    throw new Error('Startup needs three distinct, simple DOM ids.')
  if (retryRoutes.some(path => !/^\/[\w/-]*(?:#\/[\w/-]*)?$/.test(path) || path.includes('//') ||
    /(?:^|\/)(?:auth|sign-in|login|invite|guest|pilot|callback|form|post|api|integrations|oauth|reset|verify)(?:[/#-]|$)/i.test(path)))
    throw new Error('Only list exact, read-only application routes for startup recovery.')

  let base = '/'
  return {
    name: 'agent-app:startup-recovery',
    apply: 'build',
    applyToEnvironment: env => env.name === 'client',
    configResolved(config) {
      base = config.base
      if (!base.startsWith('/') || base.startsWith('//')) throw new Error('Startup needs a same-origin absolute Vite base path.')
    },
    buildStart() {
      if (inline) return
      this.emitFile({ type: 'asset', fileName: 'agent-app-start.js', source: startup })
      if (!openingId) this.emitFile({ type: 'asset', fileName: 'agent-app-start.css', source: openingStyles(rootId) })
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        // A build may hold other pages that this app does not take over.
        if (!new RegExp(`\\sid=["']?${rootId}["'\\s>]`).test(html)) return []
        const entries = Object.values(ctx.bundle ?? {}).flatMap(chunk =>
          chunk.type === 'chunk' && chunk.isEntry ? [base + chunk.fileName] : [])
        // A browser looks for the character set in the first 1024 bytes only, which the script would fill.
        const tags: HtmlTagDescriptor[] = inline ? [{ tag: 'meta', injectTo: 'head-prepend', attrs: { charset: 'utf-8' } }] : []
        tags.push({
          tag: 'script', injectTo: 'head-prepend',
          attrs: {
            ...(inline ? {} : { src: base + 'agent-app-start.js' }), 'data-startup': rootId, 'data-panel': panel, 'data-slot': slot,
            'data-routes': retryRoutes.join(' '), 'data-entries': entries.join(' '),
          },
          ...(inline ? { children: startup } : {}),
        })
        if (!openingId) {
          tags.push(inline ? { tag: 'style', injectTo: 'head-prepend', children: openingStyles(rootId) }
            : { tag: 'link', injectTo: 'head-prepend', attrs: { rel: 'stylesheet', href: base + 'agent-app-start.css' } })
          tags.push({
            tag: 'div', injectTo: 'body', attrs: { id: panel },
            children: [
              { tag: 'p', attrs: { role: 'status' }, children: 'Opening…' },
              { tag: 'div', attrs: { id: slot }, children: 'If this page stays here, refresh it.' },
            ],
          })
        }
        return tags
      },
    },
  }
}

function openingStyles(rootId: string) {
  return `#${rootId}:not(:empty) ~ #agent-app-opening:not([data-shown]) { display:none }
#agent-app-opening { animation:agent-app-opening .6s step-end; position:fixed; inset:0; display:grid; place-content:center; justify-items:center;
  gap:1rem; padding:1rem; font:500 1rem/1.5 var(--font-sans,system-ui,sans-serif); text-align:center;
  color:hsl(var(--foreground,0 0% 15%)); background:hsl(var(--background,0 0% 100%)) }
/* A page that opens at once shows no notice on the way. */
@keyframes agent-app-opening { from { visibility:hidden } }
#agent-app-opening[data-shown=beside] { animation:none; inset:auto 0 0; grid-auto-flow:column; align-items:center;
  border-top:1px solid hsl(var(--border,0 0% 85%)) }
#agent-app-opening p { margin:0 }
#agent-app-retry { min-height:3rem; display:grid; place-items:center }
html[data-starting] #agent-app-retry { visibility:hidden }
#agent-app-opening button { cursor:pointer; min-height:44px; padding:.625rem 1.25rem;
  font:inherit; border:0; border-radius:var(--radius,.625rem);
  background:hsl(var(--primary,0 0% 15%)); color:hsl(var(--primary-foreground,0 0% 100%)) }
#agent-app-opening button:disabled { cursor:default; opacity:.65 }
#agent-app-opening button:focus-visible { outline:2px solid hsl(var(--foreground,0 0% 15%)); outline-offset:3px }
`
}

// A classic parser-blocking file, intentionally outside /assets. This has to
// run before the application graph and survive an unavailable graph or CSS.
const startup = String.raw`(function () {
  const data = document.currentScript.dataset
  const html = document.documentElement
  html.setAttribute('data-starting', '')
  const entries = new Set(data.entries.split(' '))
  const key = 'agent-app:startup-retried'
  const address = location.href
  const listeners = new AbortController()
  const signal = listeners.signal
  let failed = false
  let ran = false
  // Only opening the page again can help.
  let lost = false
  let opened = false
  let show = () => {}
  const tries = new Map()
  // The page's own stylesheets. The ones a later page brings are that page's to ask for again.
  let styles
  function giveUp(tag) {
    if (tag instanceof HTMLLinkElement) return
    failed = true
    show()
  }
  // Safari keeps the failure of a file that the entry imports for as long as the page is open, so the entry fails again without
  // a request. The build lists those files in the page.
  function held(tag) {
    const files = Array.from(document.querySelectorAll('link[rel=modulepreload]'), link => link.href)
    return Promise.all([tag.src, ...files].map(file => fetch(file, { method: 'HEAD', cache: 'no-store' })))
      .then(answers => answers.every(answer => answer.ok), () => false)
  }
  // A site that refuses for a few seconds, or a connection that drops, answers one of these. A browser fetches a file
  // that failed again for a new tag. A file that has left the site is not asked for again.
  async function again(tag) {
    const address = tag.src || tag.href
    const tried = tries.get(address) || 0
    tries.set(address, tried + 1)
    if (tried && tag instanceof HTMLScriptElement && await held(tag)) {
      lost = true
      return giveUp(tag)
    }
    const gap = [1000, 4000, 12000][tried]
    if (!gap) return giveUp(tag)
    if (!tried) {
      const answer = await fetch(address, { method: 'HEAD', cache: 'no-store' }).catch(() => null)
      if (answer && (answer.status === 404 || answer.status === 410 || (answer.ok && /text\/html/.test(answer.headers.get('content-type'))))) {
        lost = true
        return giveUp(tag)
      }
    }
    // The page has opened, so its script is here.
    if (signal.aborted && tag instanceof HTMLScriptElement) return
    const wait = new AbortController()
    const next = () => {
      wait.abort()
      clearTimeout(timer)
      const copy = document.createElement(tag.localName)
      for (const { name, value } of tag.attributes) copy.setAttribute(name, value)
      tag.replaceWith(copy)
    }
    const timer = setTimeout(next, gap * (1 + Math.random() / 2))
    window.addEventListener('online', next, { signal: wait.signal })
  }
  window.addEventListener('error', event => {
    const tag = event.target
    const style = tag instanceof HTMLLinkElement && tag.rel === 'stylesheet'
    if (!style && !(tag instanceof HTMLScriptElement && tag.type === 'module' && tag.src)) return
    const url = new URL(tag.src || tag.href)
    if (url.origin !== location.origin || (style ? styles && !styles.has(tag.href) : signal.aborted || !entries.has(url.pathname))) return
    again(tag)
  }, true)

  // A module's load event comes once it has run. It reaches the document, not the window.
  document.addEventListener('load', event => {
    const tag = event.target
    if (!(tag instanceof HTMLScriptElement && tag.src && entries.has(new URL(tag.src).pathname))) return
    ran = true
    show()
  }, { capture: true, signal })

  function ready() {
    styles = new Set(Array.from(document.querySelectorAll('link[rel=stylesheet]'), link => link.href))
    const root = document.getElementById(data.startup)
    const panel = document.getElementById(data.panel)
    const slot = document.getElementById(data.slot)
    if (!root || !panel || !slot || !panel.contains(slot)) {
      html.removeAttribute('data-starting')
      return listeners.abort()
    }
    const status = panel.querySelector('[role=status],p')
    // Words for search engines and for readers without scripts are not a page to read.
    const mounted = () => Array.from(root.childNodes).some(node => node.nodeType === 3 ? node.textContent.trim() :
      node.nodeType === 1 && !/^(noscript|script|style|template)$/.test(node.localName) && getComputedStyle(node).display !== 'none')
    // A page that came ready to read is open once its script has run. Until then nothing covers it.
    const made = !!mounted()
    const taken = () => opened || (made ? ran : mounted())
    let timer
    const observer = new MutationObserver(records => {
      if (taken() || !made && records.some(r => r.target === root && Array.from(r.addedNodes).some(n =>
        n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim())))) return stop()
      if (panel.hasAttribute('data-failed')) show()
    })
    function stop() {
      opened = true
      clearTimeout(timer)
      observer.disconnect()
      listeners.abort()
      html.removeAttribute('data-starting')
      panel.remove()
      try { sessionStorage.removeItem(key) } catch {}
    }
    if (taken()) return stop()
    if (made) {
      panel.remove()
      html.removeAttribute('data-starting')
    } else panel.dataset.shown = ''
    observer.observe(root, { childList: true })
    observer.observe(panel, { attributes: true, attributeFilter: ['data-failed'] })

    function connectivity() {
      const button = slot.querySelector('button')
      if (!button || slot.hidden) return
      if (status && !navigator.onLine) status.textContent = 'You’re offline. Reconnect to try again.'
      if (status && navigator.onLine && button.disabled) status.textContent = 'You’re back online.'
      button.disabled = !navigator.onLine
    }
    function navigate() {
      if (taken()) return
      const destination = location.href
      if (!navigator.onLine) return connectivity()
      // Force a new GET even for a hash route, without resubmitting a form,
      // changing the destination URL, or adding an extra history entry.
      try {
        history.replaceState(history.state, '', '?_reopening')
        location.replace(destination)
      } catch {
        try { history.replaceState(history.state, '', destination) } catch {}
        offer(false)
        if (status) status.textContent = 'Refresh this page to try again.'
      }
    }
    function offer(slow) {
      if (taken()) return
      clearTimeout(timer)
      if (made) {
        panel.dataset.shown = 'beside'
        document.body.append(panel)
      }
      if (status && !panel.hasAttribute('data-failed')) {
        status.textContent = slow ? 'Still opening…' : made ? 'Some of this page didn’t load.' : 'This page couldn’t open.'
      }
      const button = slot.querySelector('button') || document.createElement('button')
      button.type = 'button'
      button.textContent = slow ? 'Reload page' : 'Try again'
      button.addEventListener('click', navigate, { signal })
      slot.replaceChildren(button)
      slot.hidden = false
      html.removeAttribute('data-starting')
      connectivity()
    }
    function reserveRetry() {
      const [hash, query] = location.hash.split('?')
      const fields = Array.from(new URLSearchParams(query).keys())
      if (made || !lost || !navigator.onLine || address !== location.href || location.search ||
          !data.routes.split(' ').includes(location.pathname + hash) ||
          fields.some(name => /auth|token|code|state|invite|guest|pilot|callback|redirect|form|post/i.test(name)) ||
          document.querySelector('form,input,textarea,[contenteditable]')) return false
      try {
        if (sessionStorage.getItem(key)) return false
        sessionStorage.setItem(key, '1')
        return true
      } catch { return false }
    }
    show = () => {
      if (taken()) return stop()
      if (!failed && !panel.hasAttribute('data-failed')) return
      if (reserveRetry()) navigate()
      else offer(false)
    }
    window.addEventListener('online', connectivity, { signal })
    window.addEventListener('offline', connectivity, { signal })
    if (!made) timer = setTimeout(() => offer(true), 30000)
    show()
  }
  if (document.readyState === 'loading') document.addEventListener('readystatechange', ready, { once: true })
  else ready()
})()
`.replace(/^ *(\/\/.*\n)?/gm, '')
