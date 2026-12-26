import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { build, type Rolldown } from 'vite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { startupRecovery } from '../../src/worker-build/index'

const { JSDOM } = createRequire(import.meta.url)('jsdom')
const roots: string[] = []
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }) })

async function app(custom = false, content = '', retryRoutes: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'agent-app-start-'))
  roots.push(root)
  const status = custom ? '<aside id="opening"><p role="status">Loading</p><div id="retry">Refresh</div></aside>' : ''
  writeFileSync(join(root, 'index.html'), `<!doctype html>
    <html><head><title>Test workspace</title></head>
    <body><div id="root">${content}</div>${status}<script type="module" src="/main.js"></script></body></html>`)
  writeFileSync(join(root, 'main.js'), "document.getElementById('root').textContent = 'Ready'")
  const plugin = startupRecovery({ retryRoutes, ...(custom && { openingId: 'opening', retryId: 'retry' }) })
  const result = await build({
    root, configFile: false, logLevel: 'silent', base: '/site/', plugins: [plugin], build: { write: false },
  }) as Rolldown.RolldownOutput
  const assets = result.output.flatMap(x => x.type === 'asset' ? [x] : [])
  const html = String(assets.find(f => f.fileName === 'index.html')?.source)
  const dom: { window: Window & typeof globalThis } = new JSDOM(html, { url: 'https://app.test/site/', runScripts: 'dangerously' })
  const { document } = dom.window
  /** What the site answers when asked whether the entry is still there. */
  const site = { status: 404, type: 'text/plain' }
  dom.window.fetch = (async () => ({ status: site.status, ok: site.status < 400, headers: new Headers({ 'content-type': site.type }) })) as unknown as typeof fetch
  const helper = document.querySelector<HTMLScriptElement>('script[data-startup]')
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"]')!
  expect(helper).toBeTruthy()
  expect(document.scripts[0]).toBe(helper)
  expect(helper!.async || helper!.defer || helper!.type === 'module').toBeFalsy()
  expect(helper!.src).toMatch(/^https:\/\/app[.]test\/site\/[^/]+[.]js$/)
  expect(document.querySelector('script:not([src]),[onerror],[onclick],style')).toBeNull()
  const script = document.createElement('script')
  for (const { name, value } of helper!.attributes) if (name !== 'src') script.setAttribute(name, value)
  script.textContent = String(assets.find(f => '/site/' + f.fileName === new URL(helper!.src).pathname)?.source)
  const start = () => {
    helper!.replaceWith(script)
    document.dispatchEvent(new dom.window.Event('readystatechange'))
  }
  const fail = async () => {
    document.querySelector('script[type="module"]')!.dispatchEvent(new dom.window.Event('error'))
    await new Promise((resolve) => setTimeout(resolve))
  }
  const mount = document.getElementById('root')!
  const panel = document.querySelector<HTMLElement>('[role=status]')!.parentElement!
  return { dom, document, entry, panel, mount, start, fail, site }
}

describe('the Vite startup surface', () => {
  it('ships a visible fallback and only offers a retry for the real entry, before mount', async () => {
    const a = await app()
    try {
      expect(a.panel.textContent?.trim()).not.toBe('')
      a.start()
      expect(a.document.documentElement.hasAttribute('data-starting')).toBe(true)
      const image = a.document.createElement('img')
      a.document.body.append(image)
      image.dispatchEvent(new a.dom.window.Event('error'))
      expect(a.document.querySelector('button')).toBeNull()
      await a.fail()
      expect(a.panel.querySelector('button')?.type).toBe('button')
      expect(a.document.documentElement.hasAttribute('data-starting')).toBe(false)
      a.mount.append(a.document.createElement('textarea'))
      await Promise.resolve()
      expect(a.panel.isConnected).toBe(false)
      await a.fail()
      expect(a.document.querySelector('button')).toBeNull()
    } finally { a.dom.window.close() }
  })

  it('asks again for an entry the site refused, before it offers anything', async () => {
    const a = await app()
    try {
      const timer = vi.spyOn(a.dom.window, 'setTimeout')
      a.site.status = 429
      a.site.type = 'text/html'
      a.start()
      for (const gap of [1_000, 4_000, 12_000]) {
        const refused = a.document.querySelector('script[type="module"]')!
        await a.fail()
        expect(a.document.querySelector('button')).toBeNull()
        const [next, delay] = timer.mock.calls.at(-1)!
        expect(delay).toBeGreaterThanOrEqual(gap)
        ;(next as () => void)()
        const asked = a.document.querySelector<HTMLScriptElement>('script[type="module"]')!
        expect(asked).not.toBe(refused)
        expect(asked.src).toBe(a.entry.src)
      }
      await a.fail()
      expect(a.panel.querySelector('button')?.textContent).toBe('Try again')
    } finally { a.dom.window.close() }
  })

  it.each([
    ['nothing', ''],
    ['only words for search engines', '<!-- page --><noscript><p>Turn on scripts.</p></noscript><div style="display:none"><h1>Product</h1></div>'],
    ['a page to read', '<main><h1>Pricing</h1><form><input></form></main>'],
  ])('asks again for a refused entry when the page arrives with %s', async (name, content) => {
    const a = await app(false, content)
    const made = name === 'a page to read'
    const entry = () => a.document.querySelector<HTMLScriptElement>('script[type="module"]')!
    try {
      const timer = vi.spyOn(a.dom.window, 'setTimeout')
      a.site.status = 429
      a.start()
      expect(a.panel.isConnected).toBe(!made)
      expect(a.dom.window.getComputedStyle(a.panel).display).not.toBe('none')
      for (let tries = 0; tries < 3; tries++) {
        const refused = entry()
        await a.fail()
        expect(a.document.querySelector('button')).toBeNull()
        ;(timer.mock.calls.at(-1)![0] as () => void)()
        expect(entry()).not.toBe(refused)
      }
      await a.fail()
      expect(a.panel.isConnected).toBe(true)
      expect(a.panel.querySelector('button')?.textContent).toBe('Try again')
      expect(a.panel.textContent).toContain(made ? 'Some of this page didn’t load.' : 'This page couldn’t open.')
      expect(a.mount.innerHTML).toContain(content)
      // The app draws its page, then the browser reports that its script has run.
      a.mount.innerHTML = '<main>App</main>'
      entry().dispatchEvent(new a.dom.window.Event('load'))
      await Promise.resolve()
      expect(a.panel.isConnected).toBe(false)
    } finally { a.dom.window.close() }
  })

  it('opens the page again once when every file is there and the browser still holds on to a failure', async () => {
    const a = await app(false, '', ['/site/'])
    try {
      const timer = vi.spyOn(a.dom.window, 'setTimeout')
      a.site.status = 429
      a.start()
      await a.fail()
      ;(timer.mock.calls.at(-1)![0] as () => void)()
      expect(a.dom.window.sessionStorage.length).toBe(0)
      a.site.status = 200
      a.site.type = 'text/javascript'
      await a.fail()
      // jsdom cannot open a page. The note that it was opened once is made just before.
      expect(a.dom.window.sessionStorage.length).toBe(1)
    } finally { a.dom.window.close() }
  })

  it('keeps asking for its own stylesheet after the app has opened, and leaves a later page its own', async () => {
    const a = await app()
    try {
      const timer = vi.spyOn(a.dom.window, 'setTimeout')
      a.site.status = 429
      a.start()
      a.mount.textContent = 'Ready'
      await Promise.resolve()
      const style = () => a.document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')!
      const lose = async (link: HTMLLinkElement) => {
        link.dispatchEvent(new a.dom.window.Event('error'))
        await new Promise((resolve) => setTimeout(resolve))
      }
      for (let tries = 0; tries < 2; tries++) {
        const lost = style()
        await lose(lost)
        ;(timer.mock.calls.at(-1)![0] as () => void)()
        expect(style()).not.toBe(lost)
        expect(style().href).toBe(lost.href)
      }
      const asked = timer.mock.calls.length
      const later = a.document.createElement('link')
      later.rel = 'stylesheet'
      later.href = '/site/assets/later.css'
      a.document.head.append(later)
      await lose(later)
      expect(timer.mock.calls).toHaveLength(asked)
    } finally { a.dom.window.close() }
  })

  it('offers a manual reload only after a long empty mount, without claiming a failure', async () => {
    const a = await app()
    try {
      const timer = vi.spyOn(a.dom.window, 'setTimeout')
      a.start()
      expect(a.panel.querySelector('button')).toBeNull()
      const [handler, delay] = timer.mock.calls.at(-1)!
      expect(delay).toBeGreaterThan(8000)
      if (typeof handler !== 'function') throw new Error('Expected a callback')
      handler()
      expect(a.panel.querySelector('[role=status]')?.textContent).toContain('Still opening')
      expect(a.panel.querySelector('button')?.textContent).toBe('Reload page')
      expect(a.dom.window.sessionStorage.length).toBe(0)
    } finally { a.dom.window.close() }
  })

  it('offers a working control when the connection returns', async () => {
    const a = await app()
    try {
      Object.defineProperty(a.dom.window.navigator, 'onLine', { value: false, configurable: true })
      a.start()
      await a.fail()
      expect(a.panel.textContent).toContain('offline')
      const button = a.panel.querySelector('button')!
      expect(button.disabled).toBe(true)
      Object.defineProperty(a.dom.window.navigator, 'onLine', { value: true })
      a.dom.window.dispatchEvent(new a.dom.window.Event('online'))
      expect(button.disabled).toBe(false)
      expect(a.panel.textContent).toContain('back online')
    } finally { a.dom.window.close() }
  })

  it('can live in the page itself, and leaves pages without the root alone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-app-start-'))
    roots.push(root)
    writeFileSync(join(root, 'main.js'), 'console.log(1)')
    const page = (body: string) => `<!doctype html><html><head><title>T</title></head><body>${body}<script type="module" src="/main.js"></script></body></html>`
    writeFileSync(join(root, 'index.html'), page('<div id="root"></div>'))
    writeFileSync(join(root, 'vault.html'), page('<main id="vault"></main>'))
    const result = await build({
      root, configFile: false, logLevel: 'silent', plugins: [startupRecovery({ inline: true })],
      build: { write: false, rollupOptions: { input: [join(root, 'index.html'), join(root, 'vault.html')] } },
    }) as Rolldown.RolldownOutput
    const read = (name: string) => String(result.output.flatMap(x => x.type === 'asset' && x.fileName === name ? [x.source] : [])[0])
    expect(result.output.some(x => x.fileName.startsWith('agent-app-start'))).toBe(false)
    expect(read('vault.html')).not.toContain('agent-app')
    expect(read('index.html').slice(0, 1024)).toMatch(/<meta charset="utf-8">/i)
    const dom = new JSDOM(read('index.html'), { url: 'https://app.test/', runScripts: 'dangerously' })
    try {
      const { document } = dom.window
      expect(document.documentElement.hasAttribute('data-starting')).toBe(true)
      expect(document.getElementById('agent-app-opening')?.textContent).toContain('Opening')
    } finally { dom.window.close() }
  })

  it('rejects unsafe retry destinations and incomplete custom panels', () => {
    for (const path of ['/auth/callback', '/#/guest', '/invite', '/pilot', '/foo/form', '/post', '/app?code=one', '//other']) {
      expect(() => startupRecovery({ retryRoutes: [path] })).toThrow(/read-only/)
    }
    expect(() => startupRecovery({ openingId: 'opening' })).toThrow(/both/)
    expect(() => startupRecovery({ rootId: 'agent-app-opening' })).toThrow(/distinct/)
  })

  it('respects an existing loading screen, including a product-declared failure', async () => {
    const a = await app(true)
    try {
      a.start()
      expect(a.document.querySelectorAll('[role=status]')).toHaveLength(1)
      expect(a.panel.id).toBe('opening')
      expect(a.panel.querySelector('button')).toBeNull()
      a.panel.setAttribute('data-failed', '')
      await Promise.resolve()
      expect(a.document.querySelector('#retry button')).toBeTruthy()
      expect(a.document.getElementById('retry')?.hidden).toBe(false)
    } finally { a.dom.window.close() }
  })

  it('does not recover over an already-rendered route, even if it clears itself', async () => {
    const a = await app()
    try {
      a.start()
      a.mount.textContent = 'Saved'
      a.mount.replaceChildren()
      await Promise.resolve()
      await a.fail()
      expect(a.panel.isConnected).toBe(false)
      expect(a.document.documentElement.hasAttribute('data-starting')).toBe(false)
      expect(a.document.querySelector('button')).toBeNull()
    } finally { a.dom.window.close() }
  })
})
