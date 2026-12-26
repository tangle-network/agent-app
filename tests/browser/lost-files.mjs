// A file that is refused for a moment, or that left with a release, on a small built app: what the person in front of it gets.
// Each page is opened with React Router and with a router of the app's own.
// Run: node tests/browser/lost-files.mjs. ENGINES=chromium,webkit,firefox by default.
import * as playwright from 'playwright'
import { build } from 'vite'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { startupRecovery } from '../../src/worker-build/startup.ts'

const boundary = JSON.stringify(resolve('src/web-react/lazy-load-boundary.tsx'))
mkdirSync('node_modules/.cache', { recursive: true })
const root = mkdtempSync(resolve('node_modules/.cache/lost-files-'))
const sources = {
  'index.html': '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>',
  'inner.js': "export const title = 'Deals'",
  'Later.js': `import { createElement as h } from 'react'
    export const Later = ({ search }) => h('div', null, h('h1', null, 'Later'), h('button', { onClick: () => search((old) => { old.set('sort', 'new'); return old }) }, 'Sort'))`,
  'main.js': `import { createElement as h, Suspense, useState, useSyncExternalStore } from 'react'
    import { createRoot } from 'react-dom/client'
    import { createBrowserRouter, Outlet, RouterProvider, useLocation, useNavigate, useSearchParams } from 'react-router'
    import { hasUnsentText, lazyRoute, RouteChunkBoundary, RouteLoading } from ${boundary}
    import { title } from './inner.js'
    const Later = lazyRoute(async () => (await import('./Later.js')).Later)
    const Deals = ({ query, search }) => h('div', null, h('h1', null, title), h('input', { type: 'search', 'aria-label': 'Search deals', value: query.get('q') ?? '',
      onChange: ({ target }) => search((old) => { old.set('q', target.value); return old }) }))
    const Frame = ({ path, go, children }) => h('div', null, h('textarea', { 'aria-label': 'Message' }), h('button', { onClick: () => go('later') }, 'Go to Later'),
      h(RouteChunkBoundary, { resetKey: path, autoReloadOnChunkError: () => !hasUnsentText() }, h(Suspense, { fallback: h(RouteLoading) }, children)))
    function Shared() {
      const { pathname } = useLocation(), navigate = useNavigate()
      return h(Frame, { path: pathname, go: (page) => navigate('/shared/' + page) }, h(Outlet))
    }
    const Page = ({ of }) => { const [query, change] = useSearchParams(); return h(of, { query, search: (next) => change(next, { replace: true }) }) }
    // The app's own router keeps the address it read first, as a store does.
    let at = new URL(location.href)
    const listeners = new Set()
    const tell = () => { at = new URL(location.href); for (const listener of listeners) listener() }
    addEventListener('popstate', tell)
    function Own() {
      const url = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => at)
      const search = (change) => { const next = change(new URLSearchParams(at.search)); history.replaceState(history.state, '', '?' + next); tell() }
      return h(Frame, { path: url.pathname, go: (page) => { history.pushState({}, '', '/own/' + page); tell() } }, h(url.pathname.endsWith('later') ? Later : Deals, { query: url.searchParams, search }))
    }
    createRoot(document.getElementById('root')).render(location.pathname.startsWith('/own') ? h(Own) : h(RouterProvider, { router: createBrowserRouter([
      { path: '/shared', element: h(Shared), children: [{ path: 'deals', element: h(Page, { of: Deals }) }, { path: 'later', element: h(Page, { of: Later }) }] }]) }))`,
}
for (const [name, source] of Object.entries(sources)) writeFileSync(join(root, name), source)

const FIRST = /\/main-[^/]*\.js$/
const INNER = /\/inner-[^/]*\.js$/
const LATER = /\/Later-[^/]*\.js$/
let bad = 0
try {
  const { output } = await build({
    root, configFile: false, logLevel: 'warn', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [startupRecovery({ retryRoutes: ['/shared/deals', '/own/deals'] })],
    build: { write: false, rollupOptions: { input: { main: join(root, 'index.html') }, output: { manualChunks: (id) => id.endsWith('/inner.js') || /node_modules\/(react|react-dom|scheduler)\//.test(id) ? 'inner' : undefined } } },
  })
  const files = new Map(output.map((file) => ['/' + file.fileName, file.type === 'chunk' ? file.code : file.source]))
  for (const file of [FIRST, INNER, LATER]) assert.ok([...files.keys()].some((name) => file.test(name)), `built: ${[...files.keys()]}`)

  for (const engine of (process.env.ENGINES ?? 'chromium,webkit,firefox').split(',')) {
    const browser = await playwright[engine].launch()
    /** The app at `path`, with `file` answered `status` for as long as `lost` says so. */
    async function open(path, { file, status, lost, storage = true, typed }) {
      const seen = { opened: 0, checked: 0, asked: 0, since: 0 }
      const server = createServer((req, res) => {
        const { pathname, searchParams } = new URL(req.url, 'http://app')
        const send = (code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'" }); res.end(req.method === 'HEAD' ? '' : body) }
        if (file.test(pathname)) {
          seen.since ||= Date.now()
          if (req.method === 'GET') seen.asked++
          if (lost(seen)) return send(status, 'text/plain', '')
        }
        if (files.has(pathname) && pathname !== '/index.html') return send(200, pathname.endsWith('.css') ? 'text/css' : 'text/javascript', files.get(pathname))
        if (/\.\w+$/.test(pathname)) return send(404, 'text/plain', '')
        if (req.method === 'GET') seen.opened++
        else if (searchParams.has('__agent_app_route_reload')) seen.checked++
        send(200, 'text/html; charset=utf-8', files.get('/index.html'))
      })
      await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
      const context = await browser.newContext()
      const page = await context.newPage()
      if (!storage) await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage is blocked', 'SecurityError') } }))
      await page.goto(`http://127.0.0.1:${server.address().port}${path}`, { waitUntil: 'commit' })
      if (file === LATER) {
        if (typed) await page.getByLabel('Message').fill(typed)
        await page.getByLabel('Search deals').fill('checkout')
        await page.getByRole('button', { name: 'Go to Later' }).click()
      }
      return {
        page, seen, title: (name) => page.getByRole('heading', { name }), button: (name) => page.getByRole('button', { name }),
        search: () => new URL(page.url()).search,
        close: async () => { await context.close(); server.closeAllConnections(); server.close() },
      }
    }
    const moment = ({ since }) => Date.now() - since < 3_000
    const cases = {}
    for (const router of ['shared', 'own']) {
      const deals = `/${router}/deals`
      cases[`${router}: a page that left with a release opens again by itself, with a search on the page before it`] = [deals, { file: LATER, status: 404, lost: ({ opened }) => opened < 2 }, async ({ page, seen, title, button, search }) => {
        await title('Later').waitFor()
        assert.equal(seen.opened, 2)
        assert.equal(search(), '')
        await button('Sort').click()
        await page.waitForURL(/sort=/)
        assert.equal(search(), '?sort=new', 'the mark of the reload stays out of the address')
        await page.goBack()
        await title('Deals').waitFor()
        assert.equal(await page.getByLabel('Search deals').inputValue(), 'checkout')
      }]
      cases[`${router}: words in the frame hold the reload back`] = [deals, { file: LATER, status: 404, lost: () => true, typed: 'Half a sentence' }, async ({ page, seen, button }) => {
        await button('Reload page').waitFor()
        await page.waitForTimeout(2_000)
        assert.equal(seen.opened, 1)
        assert.equal(await page.getByLabel('Message').inputValue(), 'Half a sentence')
      }]
      for (const storage of [true, false]) {
        const times = storage ? 2 : 1
        cases[`${router}: a page that stays gone ends with a line, not a loop${storage ? '' : ', with storage blocked'}`] = [deals, { file: LATER, status: 404, lost: ({ back }) => !back, storage }, async ({ page, seen, title, button }) => {
          await page.waitForTimeout(4_000)
          await button('Reload page').waitFor()
          // Each time the line appears, the page asks once whether to open again.
          assert.deepEqual([seen.opened, seen.checked], [times, times])
          seen.back = true
          await button('Reload page').click()
          await title('Later').waitFor()
          assert.equal(seen.opened, times + 1)
        }]
      }
    }
    for (const storage of [true, false]) cases[`a first script that stays gone ends with a line, not a loop${storage ? '' : ', with storage blocked'}`] = ['/shared/deals', { file: FIRST, status: 404, lost: ({ back }) => !back, storage }, async ({ page, seen, title, button }) => {
      await page.waitForTimeout(4_000)
      await button('Try again').waitFor()
      assert.equal(seen.opened, storage ? 2 : 1)
      seen.back = true
      await button('Try again').click()
      await title('Deals').waitFor()
    }]
    for (const [what, file] of [['the first script', FIRST], ['a file the first script needs', INNER]]) {
      cases[`the app opens by itself after ${what} was refused for a moment`] = ['/shared/deals', { file, status: 429, lost: moment }, async ({ page, seen, title }) => {
        await title('Deals').waitFor({ timeout: 20_000 })
        await page.waitForTimeout(1_000)
        // Safari keeps the failure of an inner file until the page is opened again.
        assert.equal(seen.opened, engine === 'webkit' && file === INNER ? 2 : 1)
      }]
      cases[`${what}, refused for good, ends with a line and is not asked for on and on`] = ['/shared/deals', { file, status: 429, lost: ({ back }) => !back }, async ({ page, seen, title, button }) => {
        await button('Try again').waitFor({ timeout: 40_000 })
        await page.waitForTimeout(2_000)
        assert.equal(seen.opened, 1)
        assert.ok(seen.asked <= 8, `asked ${seen.asked} times`)
        seen.back = true
        await button('Try again').click()
        await title('Deals').waitFor()
      }]
    }
    await Promise.all(Object.entries(cases).map(async ([name, [path, how, check]]) => {
      const app = await open(path, how)
      try {
        app.page.setDefaultTimeout(15_000)
        await check(app)
        console.log(`ok  ${engine}: ${name}`)
      } catch (error) {
        bad++
        console.log(`BAD ${engine}: ${name}: ${String(error.message).split('\n').slice(0, 3).join(' ')} ${JSON.stringify(app.seen)} ${(await app.page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120)}`)
      }
      await app.close()
    }))
    await browser.close()
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(bad ? `${bad} failed` : 'all ok')
process.exitCode = bad ? 1 : 0
