/**
 * Connecting a plan in Chromium, as a person does it: real windows, the real
 * clipboard and HTTP, against recorded replies of the sign-in interface. The
 * vendor's page is on another origin and sends the header Claude's does
 * (`Cross-Origin-Opener-Policy: same-origin`), which cuts the window's handle.
 *
 *   node scripts/prove-plan-connect.mjs --output ~/reviews/plan-connect [--only name] [--source] [--no-film] [--browser webkit]
 *
 * `--browser webkit` or `firefox` runs the cases of a page that is gone, where every browser must let the window ask by itself.
 * It runs the built package. `--source` bundles `src/` instead, to look at a change before a build. Films need Playwright's
 * ffmpeg (`playwright install ffmpeg`); `--no-film` keeps the pictures alone.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as browsers from 'playwright/test'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1] }
const output = path.resolve(option('--output') ?? path.join(os.homedir(), 'reviews', 'plan-connect'))
const { expect } = browsers, engine = option('--browser') ?? 'chromium'
const only = option('--only'), source = process.argv.includes('--source'), films = !process.argv.includes('--no-film')
await mkdir(output, { recursive: true })
const temp = await mkdtemp(path.join(os.tmpdir(), 'plan-connect-'))

const app = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectPlans, ModelPlansSection, continuePlanWindow, useModelPlans } from './src/settings-react/index.ts'
const params = new URLSearchParams(location.search), key = params.get('key'), theme = params.get('theme')
document.documentElement.dataset.theme = theme
document.documentElement.classList.add(theme)
const base = '/' + key, endpoint = base + '/api/model-plans'
const apps = {
  read: async id => (await fetch(base + '/apps/' + id)).json(),
  set: async (id, app, allowed) => (await fetch(base + '/apps/' + id, { method: 'PUT', body: JSON.stringify({ app, allowed }) })).ok
    ? { succeeded: true, value: null } : { succeeded: false, message: 'That didn’t save. Try again.' },
}
const errand = params.has('errand') ? { said: '“Tiny sailing” is waiting for a Claude plan.', note: 'Machinist’s plays can use this plan too.',
  providers: ['claude-subscription'], after: 'Taking you back to your play…', use: 'Use this plan',
  done: async id => { await new Promise(r => setTimeout(r, 600)); location.assign('/play?plan=' + id) } } : undefined
const listed = params.has('listed')
const adding = params.has('adding') ? { ...(!listed && { after: 'Adding it…' }), done: async id => { document.title = 'Added ' + id; return 'Added.' } } : undefined
// An app's own transport that keeps the signal to itself: what the page gave up on is answered all the same.
const deaf = params.has('deaf') ? (path, { signal, ...init }) => fetch(path, init) : params.has('own') ? (path, init) => fetch(path, init) : undefined
// Whether this page is running, for one that must not be.
setInterval(() => localStorage.setItem('beat', Date.now()), 100)
function App() {
  const plans = useModelPlans({ endpoint, request: deaf, creditHref: '/play?credit', ...(params.has('marked') && { windowRequest: { credentials: 'include', headers: { 'x-window': '1' } } }) })
  return <main className="mx-auto max-w-3xl p-3 sm:p-8">
    {listed && <ul aria-label="Plans and keys" className="mb-6 grid gap-3">{plans.data?.plans.map(plan => <li key={plan.id} data-listed={plan.provider}>{plan.displayName}</li>)}</ul>}
    {params.has('bare') ? <ConnectPlans plans={plans} errand={errand ?? adding} adding={!!adding}/>
    : params.has('only') ? <ConnectPlans plans={plans} only={params.get('only')}/>
    : <ModelPlansSection plans={plans} errand={errand} choose={!params.has('apps')} apps={params.has('apps') ? apps : undefined}/>}</main>
}
if (location.pathname === '/window') continuePlanWindow((words, code = '', again) => {
  document.body.textContent = words + ' ' + code
  if (again) document.body.append(Object.assign(document.createElement('button'), { textContent: 'Try again', onclick: again }))
})
else {
  const shown = createRoot(document.getElementById('root'))
  shown.render(<App/>)
  // The person goes to another part of the app.
  window.goElsewhere = () => shown.unmount()
}`

const built = {
  name: 'built-package',
  setup(build) {
    if (!source) build.onResolve({ filter: /^\.\/src\/settings-react\/index\.ts$/ }, () => ({ path: path.join(root, 'dist/settings-react/index.js') }))
  },
}
const require = createRequire(import.meta.url)
const { build } = await import(createRequire(require.resolve('tsup')).resolve('esbuild'))
const theme = source ? 'src' : 'dist'
await writeFile(path.join(temp, 'tailwind.mjs'), source ? `export { default } from ${JSON.stringify(path.join(root, 'tailwind.config.cjs'))}`
  : `import preset from ${JSON.stringify(path.join(root, 'dist/theme/tailwind-preset.js'))};export default {presets:[preset]}`)
await Promise.all([
  build({ stdin: { contents: app, loader: 'tsx', resolveDir: root }, outfile: path.join(temp, 'app.js'), absWorkingDir: root, bundle: true, platform: 'browser',
    format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, plugins: [built], logLevel: 'warning', loader: { '.png': 'dataurl', '.svg': 'dataurl' } }),
  build({ entryPoints: [path.join(root, 'src/stories/settings/plans-backend.ts')], outfile: path.join(temp, 'backend.mjs'), bundle: true, platform: 'node', format: 'esm',
    jsx: 'automatic', packages: 'external', logLevel: 'warning' }),
  postcss([tailwind({ base: root })]).process(
    `@import "tailwindcss";\n@import "./${theme}/theme/tailwind.css";\n@source "./src/settings-react";\n@config ${JSON.stringify(path.join(temp, 'tailwind.mjs'))};`,
    { from: path.join(root, 'proof.css') }).then(css => writeFile(path.join(temp, 'app.css'), css.css)),
])
// The backend's own imports resolve from the package.
const backendFile = path.join(root, 'node_modules', `.plan-connect-backend-${process.pid}.mjs`)
await rename(path.join(temp, 'backend.mjs'), backendFile).catch(async () => writeFile(backendFile, await readFile(path.join(temp, 'backend.mjs'))))
const { createPlansBackend } = await import(pathToFileURL(backendFile).href).finally(() => rm(backendFile, { force: true }))

const backends = new Map()
const html = (body, head = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${head}<body class="bg-background text-foreground">${body}</body></html>`
async function bodyOf(request) { let text = ''; for await (const chunk of request) text += chunk; return text }

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://app')
  const asset = { '/app.js': 'text/javascript', '/app.css': 'text/css' }[url.pathname]
  if (asset) { response.writeHead(200, { 'content-type': asset }); return response.end(await readFile(path.join(temp, url.pathname))) }
  const [, key, kind, rest] = /^\/([\w-]+)\/(api\/model-plans|apps)(.*)$/.exec(url.pathname) ?? []
  const held = backends.get(key)
  if (held) {
    const text = await bodyOf(request)
    // Signed in by a cookie, as in an app.
    if (!/session=proof/.test(request.headers.cookie ?? '')) { response.writeHead(401, { 'content-type': 'application/json' }); return response.end('{"error":"Sign in first."}') }
    if (kind === 'apps') {
      const id = rest.slice(1)
      if (request.method === 'PUT') { const { app, allowed } = JSON.parse(text); await held.backend.apps.set(id, app, allowed) }
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(JSON.stringify(await held.backend.apps.read(id)))
    }
    if (request.method === 'GET' && rest) {
      held.reading = (held.reading ?? 0) + 1
      held.mostReads = Math.max(held.mostReads ?? 0, held.reading)
      response.on('close', () => { held.reading-- })
    }
    if (request.method === 'POST' && rest === '/sign-ins') (held.presses ??= []).push(text)
    const answer = await held.backend.handle(rest, { method: request.method, body: text || undefined })
    const sent = await answer.text()
    // The server did it and its answer is lost on the way: the connection stays open and nothing comes, until `late` sends something.
    if (held.loses === request.method && rest) {
      held.loses = undefined
      held.lost = sent
      held.late = (late = sent) => new Promise(done => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(late, done) })
      return
    }
    // Only the window's own reads are answered.
    if (held.quiet && request.method === 'GET' && rest && !request.headers['x-window']) return
    // A slow network: what was read before an answer arrives after it.
    if (held.slowReads && request.method === 'GET' && rest) await new Promise(resolve => setTimeout(resolve, held.slowReads))
    response.writeHead(answer.status, { 'content-type': 'application/json' })
    return response.end(sent)
  }
  response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'session=proof; Path=/; HttpOnly; SameSite=Lax' })
  if (url.pathname === '/play') return response.end(html('<h1>Tiny sailing is ready to start</h1>'))
  response.end(html('<div id="root"></div><script type="module" src="/app.js"></script>', '<link rel="stylesheet" href="/app.css"><title>Plans</title>'))
})
const vendor = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://vendor'), [, key, id] = url.pathname.split('/'), held = backends.get(key)
  if (!held) { response.writeHead(200, { 'content-type': 'text/html' }); return response.end(html('<h1>Your keys</h1>')) }
  if (request.method === 'POST') {
    const code = new URLSearchParams(await bodyOf(request)).get('code')
    const right = code === null || code === held.backend.codeOf(id)
    if (right) held.backend.approve(id)
    response.writeHead(200, { 'content-type': 'text/html', 'cross-origin-opener-policy': 'same-origin' })
    return response.end(html(right ? '<h1>Approved. You can close this window.</h1>' : '<h1>Wrong code</h1>'))
  }
  response.writeHead(200, { 'content-type': 'text/html', 'cross-origin-opener-policy': 'same-origin' })
  if (id !== 'consent') held.visits = (held.visits ?? 0) + 1
  if (id === 'consent') return response.end(html(`<h1>Allow the app?</h1><a href="${origin}/window">Allow</a>`))
  const answer = ['claude-subscription', 'openrouter'].includes(url.searchParams.get('provider')) && held.backend.answerOf(id)
  response.end(html(answer ? `<h1>Vendor</h1><button onclick="navigator.clipboard.writeText('${answer}').then(()=>this.textContent='Copied')">Approve and copy code</button>`
    : `<h1>Vendor</h1><form method="post">${held.backend.codeOf(id) ? '<input name="code" aria-label="Code" autofocus>' : ''}<button>Approve</button></form>`))
})
server.listen(0, '127.0.0.1')
vendor.listen(0, '127.0.0.1')
await Promise.all([once(server, 'listening'), once(vendor, 'listening')])
const origin = `http://127.0.0.1:${server.address().port}`, vendorOrigin = `http://localhost:${vendor.address().port}`

const results = [], errors = []

/** A browser whose pages can be stopped. Playwright's own keep every page shown and running. */
async function stoppable(held) {
  // On a busy machine Chrome can end before it says where it listens. That says nothing about the window, so it starts again.
  for (let left = 3; left; left--) {
    const child = spawn(browsers.chromium.executablePath(), ['--headless=new', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', '--window-size=800,900',
      '--user-data-dir=' + await mkdtemp(path.join(temp, 'profile-')), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
    held.child = child
    let said = ''
    for await (const chunk of child.stderr) if (/DevTools listening on \S+/.test(said += chunk)) break
    const at = /DevTools listening on (\S+)/.exec(said)?.[1]
    if (at) return browsers.chromium.connectOverCDP(at, { noDefaults: true })
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
    if (left === 1) throw new Error(`Chrome did not start (${child.signalCode ?? child.exitCode}, ${browsers.chromium.executablePath()}): ` + said.slice(-400))
  }
}

/** One person at one screen, with a server and a browser of their own: every page of one browser shares its clipboard. */
async function person(name, { width = 1440, theme = 'light', backend = {}, query = '', slowReads, clipboard = true, film = false, stops = false, setup }, run) {
  if (only && !name.includes(only)) return
  if (engine !== 'chromium' && !/^page (?:closed|gone)/.test(name)) return
  const key = name.replace(/\W+/g, '-') + '-' + width + '-' + theme, phone = width < 600, tag = `${name.replace(/\W+/g, '-')}-${width}-${theme}`
  const held = { slowReads, backend: createPlansBackend({ startMs: 500, vendorPage: (id, provider) => `${vendorOrigin}/${key}/${id}?provider=${provider}`,
    ...backend, says: { openrouter: { keyPage: vendorOrigin + '/keys?for=proof#new' }, ...backend.says }, ...(backend.consent && { consent: `/${key}-consent` }) }) }
  backends.set(key, held)
  const size = { width, height: phone ? 844 : 900 }, browser = await (stops ? stoppable(held) : browsers[engine].launch({ headless: true }))
  const context = stops ? browser.contexts()[0] : await browser.newContext({ viewport: size, colorScheme: theme, reducedMotion: 'reduce', ...(phone && engine !== 'firefox' && { isMobile: true, hasTouch: true }),
    ...(film && films && { recordVideo: { dir: path.join(temp, 'film'), size } }) })
  if (clipboard && engine === 'chromium') await Promise.all([origin, vendorOrigin].map(site => context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site })))
  if (setup) await setup(context, held, key)
  const page = stops ? context.pages()[0] : await context.newPage(), started = Date.now()
  let clicks = 0
  page.on('pageerror', error => errors.push(`${tag}: ${error.message}`))
  const row = id => page.locator(`[data-plan="${id}"]`).first()
  const press = async target => { clicks++; await target.click() }
  const shot = async label => {
    await page.screenshot({ path: path.join(output, `${tag}-${label}.jpg`), type: 'jpeg', quality: 80 })
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('button, a')].filter(item => item.textContent.trim() && item.scrollWidth > item.clientWidth + 1).map(item => item.textContent)), [], 'words are cut in ' + label)
    const drawn = await page.evaluate(() => {
      const left = (item, at = item.getBoundingClientRect()) => at.width > 1 ? [Math.round(at.left + (item.matches('button[aria-expanded]') ? parseFloat(getComputedStyle(item).paddingLeft) : 0))] : []
      const list = document.querySelector('[class~="@container/plans"]'), tiles = [...document.querySelectorAll('[data-plan] > [data-plan-first]')]
      const columns = tiles.flatMap(tile => left(tile)), first = columns.length ? [Math.min(...columns)] : []
      /** The words of a name that stand on two lines. */
      const broken = tiles.flatMap(tile => {
        const text = tile.querySelector('[data-plan-name]').firstChild, range = document.createRange()
        return [...text.data.matchAll(/\S+/g)].filter(word => { range.setStart(text, word.index); range.setEnd(text, word.index + word[0].length); return range.getClientRects().length > 1 }).map(([word]) => word)
      })
      return { broken, edge: list && left(list), starts: list && [document.querySelector('h2'), ...list.querySelectorAll('li[data-step] > [aria-hidden]:first-child, [role=note], p[aria-hidden], button[aria-expanded]:not([aria-haspopup], [data-plan-first])')]
        .filter(Boolean).flatMap(item => left(item)).concat(first) }
    })
    assert.deepEqual(drawn.broken, [], 'a name is broken inside a word in ' + label)
    if (drawn.edge) assert.ok(drawn.starts.every(start => Math.abs(start - drawn.edge[0]) <= 1), `not at one edge in ${label}: ${drawn.edge} ${drawn.starts}`)
  }
  /** What a page asks our server from here on. */
  const askedBy = opened => { const asked = []; opened.on('request', request => { if (request.url().includes('/sign-ins')) asked.push(request.method()) }); return asked }
  /** Puts the page out of sight and stops it, as a phone does: its timers, its requests and their answers. Returns the way back. */
  const freeze = async () => {
    const session = await context.newCDPSession(page), { windowId } = await session.send('Browser.getWindowForTarget')
    const set = async (windowState, state) => {
      await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState } })
      await session.send('Page.setWebLifecycleState', { state })
    }
    await set('minimized', 'frozen')
    return { stoppedAt: Date.now(), wake: () => set('normal', 'active') }
  }
  /** The small window, which is as large as the screen on a phone. */
  const windowShot = (opened, label) => opened.screenshot({ path: path.join(output, `${tag}-window-${label}.jpg`), type: 'jpeg', quality: 80 })
  try {
    await page.goto(`${origin}/?key=${key}&theme=${theme}${query && '&' + query}`)
    await expect(page.locator('[data-plan]').first()).toBeVisible()
    await run({ page, context, backend: held.backend, held, row, press, shot, windowShot, askedBy, freeze, popup: action => Promise.all([context.waitForEvent('page'), action()]).then(([opened]) => opened) })
    if (!page.isClosed()) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page scrolls sideways')
    assert.ok(!held.backend.requests.some(line => /claude-|WDJB|sk-/.test(line)), 'a code or an answer reached an address')
    results.push({ name: tag, result: 'PASS', clicks, seconds: Math.round((Date.now() - started) / 100) / 10 })
  } catch (error) {
    await page.screenshot({ path: path.join(output, `FAIL-${tag}.jpg`), type: 'jpeg', quality: 80 }).catch(() => undefined)
    results.push({ name: tag, result: 'FAIL', error: String(error?.message ?? error).slice(0, 900), row: await page.locator('[data-active=true]').first().innerText({ timeout: 500 }).catch(() => '') })
  }
  const video = page.video()
  if (!stops) await context.close()
  if (video) await video.saveAs(path.join(output, `${tag}.webm`))
  await browser.close()
  if (held.child?.exitCode === null) { held.child.kill(); await once(held.child, 'exit') }
}

const connected = (row, name) => expect(row.getByRole('button', { name: 'Disconnect ' + name })).toBeVisible({ timeout: 15_000 })
/** From here on, whether the vendor had no row for even one frame. A tile is not a row. */
const watchRow = (page, id) => page.evaluate(id => {
  window.gone = 0
  new MutationObserver(() => { if (!document.querySelector(`[data-plan="${id}"]:is([data-step], [data-connection])`)) window.gone++ }).observe(document.body, { subtree: true, childList: true })
}, id)
const stayed = async page => assert.equal(await page.evaluate(() => window.gone), 0, 'the row went away on its way to connected')
/** On from our own words to the vendor's page. */
const go = async opened => { await opened.getByRole('link', { name: /^(?:Continue to|Copy code and continue)/ }).click(); await opened.waitForURL(vendorOrigin + '/**') }
/** What was asked of the server beside the looks at where a sign-in is, and which sign-ins were looked at. */
const asked = backend => backend.requests.filter(line => !line.startsWith('GET')).map(line => line.replace(/signin_\d+/, 'ID'))
const followed = backend => [...new Set(backend.requests.flatMap(line => /^GET \/sign-ins\/(\w+)$/.exec(line)?.[1] ?? []))]
const shows = 'Claude shows you a code. Copy it and paste it here.', asks = 'ChatGPT asks for it after you sign in.'
const tiles = page => page.getByRole('list', { name: 'Your subscription' }).locator('li > button')
const chooseCompany = async (page, name) => {
  await page.getByRole('button', { name: /^Company:/ }).click()
  const list = page.getByRole('dialog', { name: 'Company' })
  await list.getByLabel('Find company').fill(name)
  await list.getByRole('button', { name, exact: true }).click()
}
const claude = async ({ page, row, press, shot, windowShot, popup, backend, held, askedBy }) => {
  // A plan can take a key, and OpenRouter can issue a key through sign-in.
  assert.deepEqual((await tiles(page).allInnerTexts()).slice(0, 8), ['Claude', 'ChatGPT', 'Kimi Code', 'Grok', 'GLM Coding Plan', 'GitHub Copilot', 'Gemini', 'Amp'])
  await expect(tiles(page)).toHaveCount(11)
  await shot('1-list')
  const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
  const own = askedBy(opened)
  // The sentence is there before the vendor's page is, and does not move when the button comes.
  const sentence = opened.getByRole('status'), next = opened.getByRole('link', { name: 'Continue to Claude' })
  await expect(sentence).toHaveText('Claude shows you a code. Copy it and come back here.')
  await expect(next).toHaveCount(0)
  const stands = (await sentence.boundingBox()).y
  await windowShot(opened, '1-opening')
  await expect(next).toBeFocused()
  assert.ok(Math.abs((await sentence.boundingBox()).y - stands) < 1, 'the sentence moved under the reader')
  await windowShot(opened, '2-continue')
  assert.equal(opened.url(), 'about:blank', 'the window left before the person did')
  await expect(row('claude-subscription')).toContainText(shows)
  await expect(row('claude-subscription').getByLabel('Code from Claude')).toBeVisible()
  await go(opened)
  assert.equal(held.visits, 1, 'the window went to the vendor twice')
  assert.ok(!own.length, 'the window asked the server while its page did: ' + own)
  await shot('2-waiting')
  await press(opened.getByRole('button', { name: 'Approve and copy code' }))
  await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
  await opened.close()
  await page.bringToFront()
  await watchRow(page, 'claude-subscription')
  await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
  await expect(row('claude-subscription')).toContainText('Checking your plan…')
  const at = (await row('claude-subscription').boundingBox()).y
  await connected(row('claude-subscription'), 'Claude')
  await stayed(page)
  assert.ok(Math.abs((await row('claude-subscription').boundingBox()).y - at) < 2, 'the row moved when its plan was connected')
  // Nothing moved up: its tile is there for one more account.
  await expect(tiles(page)).toHaveCount(11)
  await expect(tiles(page).first()).toHaveAccessibleName('Add another Claude')
  await expect(row('claude-subscription')).toContainText('Runs Opus, Sonnet, and Haiku')
  await expect(page.getByText('Claude is connected.')).toBeAttached()
  await shot('3-connected')
  assert.equal(backend.requests.filter(line => line === 'POST /sign-ins').length, 1)
}
const codex = async ({ page, row, press, shot, windowShot, popup }) => {
  const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
  await expect(opened.getByRole('status')).toHaveText('ChatGPT asks for this code after you sign in.')
  const code = await row('codex').locator('code').innerText()
  await expect(opened.getByText(code, { exact: true })).toBeVisible()
  await windowShot(opened, '1-code')
  // It stays until the person goes on, and the press copies it.
  await page.evaluate(() => navigator.clipboard.writeText('something else'))
  assert.equal(opened.url(), 'about:blank', 'the window left before the person did')
  await go(opened)
  await expect(row('codex')).toContainText('Code copied. ' + asks)
  await expect(row('codex').locator('code')).toHaveText(code)
  await shot('1-code')
  // The person pastes. Nothing is typed.
  await opened.getByLabel('Code').focus()
  await opened.keyboard.press('ControlOrMeta+v')
  assert.equal(await opened.getByLabel('Code').inputValue(), code)
  await press(opened.getByRole('button', { name: 'Approve' }))
  await connected(row('codex'), 'ChatGPT')
  await expect(row('codex')).toContainText('Runs GPT-5.6-codex, GPT-5.6, GPT-5.5, and 1 more')
}
const problem = (id, name, cases, said, button, prepare) => ['problem ' + cases[id], { backend: { cases } }, async ({ page, row, press, shot, popup, context }) => {
  const opened = await popup(() => press(row(id).getByRole('button', { name: 'Connect ' + name })))
  if (prepare) await prepare(opened, { row, press })
  await expect(row(id).getByRole('alert')).toHaveText(said, { timeout: 20_000 })
  await expect(row(id).getByRole(button === 'See plans' ? 'link' : 'button', { name: button })).toBeVisible()
  await shot('said')
  // The one button goes on from there, in the same press.
  if (['Try again', 'Open again'].includes(button)) assert.ok(await popup(() => press(row(id).getByRole('button', { name: button }))))
  assert.ok(context.pages().length >= 1)
}]
const approve = async opened => { if (opened.url() === 'about:blank') await go(opened); await opened.waitForURL(vendorOrigin + '/**'); await opened.getByLabel('Code').focus().catch(() => undefined); await opened.keyboard.press('ControlOrMeta+v'); await opened.getByRole('button', { name: 'Approve' }).click() }

/** The app's consent, on its own server and then on another origin. The window posts at once: no page of the app's own asks the person to go on. */
const consent = (context, held, key) => context.route(`${origin}/${key}-consent`, route => {
  if (route.request().method() !== 'POST' || route.request().postData() !== 'returnTo=plan') return route.fulfill({ status: 400, body: 'The consent was not posted.' })
  held.backend.consent()
  return route.fulfill({ status: 302, headers: { location: `${vendorOrigin}/${key}/consent` } })
})

const cases = [
  ...[1440, 390].flatMap(width => ['light', 'dark'].map(theme => ['claude', { width, theme, film: true }, claude])),
  ...[1440, 390].flatMap(width => ['light', 'dark'].map(theme => ['codex', { width, theme, film: theme === 'light' }, codex])),
  ...[1440, 390].flatMap(width => ['light', 'dark'].map(theme => ['connected', { width, theme, backend: { connected: ['claude-subscription', 'codex'] }, query: 'apps' }, async ({ page, row, press, shot }) => {
    const other = row('claude-subscription').getByRole('switch', { name: 'GTM' })
    await press(other)
    await expect(other).toBeChecked()
    await page.reload()
    await expect(row('claude-subscription').getByRole('switch', { name: 'GTM' })).toBeChecked()
    // No sign-in answer is requested until a person selects a vendor.
    await expect(page.locator('input[name=answer]')).toHaveCount(0)
    await shot('apps')
    await press(row('codex').getByRole('button', { name: 'Disconnect ChatGPT' }))
    await press(page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    await expect(row('codex').getByRole('button', { name: 'Connect ChatGPT' })).toBeVisible()
  }])),
  ...[1440, 390].map(width => ['a play is waiting', { width, theme: width === 390 ? 'dark' : 'light', query: 'errand&bare', film: true }, async ({ page, row, press, shot, popup }) => {
    await expect(page.getByText('“Tiny sailing” is waiting for a Claude plan.')).toBeVisible()
    await expect(row('codex')).toHaveCount(0)
    await shot('1-waiting')
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(opened)
    await press(opened.getByRole('button', { name: 'Approve and copy code' }))
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await opened.close()
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await expect(page.getByText('Taking you back to your play…')).toBeVisible({ timeout: 10_000 })
    await shot('2-going-back')
    await expect(page.getByRole('heading', { name: 'Tiny sailing is ready to start' })).toBeVisible({ timeout: 10_000 })
  }]),
  ['choose Kimi before sign-in', { width: 390, backend: { globalKimi: true, cases: { 'kimi-code-global': 'no-plan' } } }, async ({ page, row, press, popup, shot }) => {
    await press(page.getByRole('button', { name: 'Connect Kimi', exact: true }))
    const regions = row('kimi-code-global')
    await expect(regions.getByRole('button')).toHaveText(['Kimi', 'kimi.ai · Outside mainland China', 'kimi.com · Mainland China'])
    await shot('region')
    await approve(await popup(() => press(regions.getByRole('button', { name: /kimi.ai/ }))))
    await expect(regions.getByRole('link', { name: 'See plans' })).toBeVisible({ timeout: 20_000 })
    await popup(() => press(regions.getByRole('button', { name: 'Try kimi.com' })))
    await expect(row('kimi-code').locator('code')).toBeVisible()
  }],
  problem('codex', 'ChatGPT', { codex: 'no-plan' }, 'That account has no paid plan.', 'See plans', approve),
  problem('github-copilot', 'GitHub Copilot', { 'github-copilot': 'signed-out' }, 'You were signed out there.', 'Open again', approve),
  problem('kimi-code', 'Kimi Code', { 'kimi-code': 'expires' }, 'The code ran out before it was used.', 'Try again'),
  problem('grok', 'Grok', { grok: 'refused' }, 'This sign-in can’t start right now.', 'Try again'),
  problem('kimi-code', 'Kimi Code', { 'kimi-code': 'lost' }, 'We lost touch with the sign-in.', 'Check again'),
  // The server opens it late. Both places say so and offer the same press: here the window's, on a phone the row's.
  ...[1440, 390].map(width => ['takes long', { width, theme: width === 390 ? 'dark' : 'light', backend: { cases: { codex: 'late' } } }, async ({ page, row, press, shot, popup, backend, context }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' }))), tag = `takes-long-${width}`
    await expect(row('codex')).toContainText('Opening the sign-in…')
    await expect(opened.getByRole('status')).toHaveText('Opening ChatGPT…')
    await expect(row('codex').getByRole('button', { name: 'Try again' })).toHaveCount(0)
    await expect(row('codex').getByRole('status')).toHaveText('This is taking longer than usual.', { timeout: 17_000 })
    await expect(opened.getByRole('status')).toHaveText('ChatGPT is taking longer than usual.')
    await shot('said')
    await opened.screenshot({ path: path.join(output, tag + '-window.jpg'), type: 'jpeg', quality: 80 })
    // The next reads still say "opening". Neither place forgets that it takes long.
    const reads = backend.requests.length
    await expect.poll(() => backend.requests.length, { timeout: 10_000 }).toBeGreaterThan(reads + 1)
    await expect(row('codex').getByRole('button', { name: 'Try again' })).toBeVisible()
    assert.ok(await opened.evaluate(() => innerWidth) <= 520, 'a phone draws the window as wide as a desk')
    await press((width === 1440 ? opened : row('codex')).getByRole('button', { name: 'Try again' }))
    // The same window goes on with the same sign-in: nothing is ended, and no second sandbox is made.
    await expect(opened.getByRole('status')).toHaveText('Opening ChatGPT…')
    await go(opened)
    assert.equal(context.pages().length, 2, 'a second window was opened')
    assert.deepEqual(asked(backend), ['POST /sign-ins', 'POST /sign-ins'])
    assert.ok(followed(backend).length === 1 && opened.url().includes('/' + followed(backend)[0] + '?'), 'a second sign-in was started: ' + followed(backend))
    await expect(row('codex')).toContainText('after you sign in.')
    await approve(opened)
    await connected(row('codex'), 'ChatGPT')
  }]),
  // It never opens, also after a press. The server ends it, the row and the window say so, and the next press starts a new one.
  ...[1440, 390].map(width => ['never opens', { width, backend: { cases: { codex: 'stuck' }, givesUpMs: 24_000 } }, async ({ row, press, shot, popup, backend, windowShot }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' }))), place = width === 1440 ? opened : row('codex'), again = place.getByRole('button', { name: 'Try again' })
    await expect(opened.getByRole('status')).toHaveText('ChatGPT is taking longer than usual.', { timeout: 17_000 })
    await press(again)
    await expect(row('codex').getByRole('alert')).toHaveText('The sign-in could not be opened.', { timeout: 14_000 })
    await expect(opened.getByRole('status')).toHaveText('The sign-in could not be opened.')
    await shot('ended')
    await windowShot(opened, 'ended')
    const [ended, ...others] = followed(backend)
    assert.deepEqual(others, [], 'the press started a second sign-in')
    const next = width === 1440 ? (await press(again), opened) : await popup(() => press(again))
    await go(next)
    assert.ok(!next.url().includes('/' + ended + '?'), 'the sign-in that failed was opened again')
    assert.deepEqual(asked(backend), ['POST /sign-ins', 'POST /sign-ins', 'POST /sign-ins'])
    await approve(next)
    await connected(row('codex'), 'ChatGPT')
  }]),
  ['takes long, window closed', { backend: { cases: { 'claude-subscription': 'late' } } }, async ({ page, row, press, popup, backend }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await opened.close()
    await page.bringToFront()
    const again = row('claude-subscription').getByRole('button', { name: 'Try again' })
    await expect(again).toBeVisible({ timeout: 17_000 })
    await go(await popup(() => press(again)))
    assert.equal(followed(backend).length, 1, 'a second sign-in was started')
  }],
  // One read never comes back. The next one is asked all the same, one at a time, and nobody has to press anything.
  ['a read is lost', { setup: (_, held) => { held.loses = 'GET' } }, async ({ page, row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(opened)
    // Its answer comes after all, and says something else. The row goes by what it asked last.
    held.late(JSON.stringify({ id: 'signin_late', provider: 'claude-subscription', state: 'connected', connection: { id: 'plan_late' } }))
    const reads = backend.requests.length
    await expect.poll(() => backend.requests.length, { timeout: 10_000 }).toBeGreaterThan(reads + 1)
    await expect(row('claude-subscription')).toContainText(shows)
    await expect(page.getByRole('button', { name: 'Disconnect Claude' })).toHaveCount(0)
    assert.ok(held.mostReads <= 2, 'reads pile up: one is the page’s, one the window’s')
  }],
  // The server starts the sign-in and its answer is lost. The next try is answered with the same one, which the late answer must not end.
  ['a start is lost', { query: 'deaf', setup: (_, held) => { held.loses = 'POST' } }, async ({ row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await press(opened.getByRole('button', { name: 'Try again' }))
    await go(opened)
    await held.late()
    await approve(opened)
    await connected(row('codex'), 'ChatGPT')
    assert.deepEqual(backend.requests.filter(line => !line.startsWith('GET')), ['POST /sign-ins', 'POST /sign-ins'])
  }],
  // A read hangs and the person tries again. The same sign-in is open by now, so the window can go on. The answer that hung comes
  // last and says "connected": it connects nothing, and the window stays open.
  ['a late answer', { query: 'deaf', setup: (_, held) => { held.loses = 'GET' } }, async ({ page, row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await press(opened.getByRole('button', { name: 'Try again' }))
    await expect(opened.getByRole('link', { name: 'Copy code and continue' })).toBeVisible()
    await held.late(JSON.stringify({ id: followed(backend)[0], provider: 'codex', state: 'connected', connection: { id: 'plan_late' } }))
    await go(opened).catch(error => { throw opened.isClosed() ? new Error('the late answer closed the window') : error })
    const reads = backend.requests.length
    await expect.poll(() => backend.requests.length, { timeout: 10_000 }).toBeGreaterThan(reads + 1)
    await expect(row('codex')).toContainText('after you sign in.')
    await expect(page.getByRole('button', { name: 'Disconnect ChatGPT' })).toHaveCount(0)
    assert.deepEqual([asked(backend), followed(backend).length], [['POST /sign-ins', 'POST /sign-ins'], 1])
    await approve(opened)
    await connected(row('codex'), 'ChatGPT')
  }],
  ['window blocked', { setup: context => context.addInitScript(() => { window.open = () => null }) }, async ({ row, press, shot }) => {
    await press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' }))
    await expect(row('claude-subscription')).toContainText('Your browser blocked the window.')
    await expect(row('claude-subscription').getByRole('link', { name: 'Open Claude' })).toHaveAttribute('href', new RegExp('^' + vendorOrigin))
    await shot('said')
  }],
  ['clipboard refused', { width: 390, clipboard: false }, async ({ page, row, press, shot, popup, backend }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(opened)
    await opened.close()
    const field = row('claude-subscription').getByLabel('Code from Claude')
    await expect(field).toBeVisible()
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await expect(field).toBeFocused()
    await expect(row('claude-subscription')).toContainText(shows)
    await expect(row('claude-subscription').getByRole('button', { name: 'Finish', exact: true })).toBeVisible()
    await shot('field')
    // A wrong code is refused in the vendor's words, and the next one still works.
    await field.fill('not-the-code')
    await press(row('claude-subscription').getByRole('button', { name: 'Finish' }))
    await expect(row('claude-subscription').getByRole('alert')).toHaveText('That isn’t the code. Copy it again.')
    // The field stays, empty and ready. Part of the code is refused in it too.
    await expect(field).toBeFocused()
    assert.equal(await field.inputValue(), '')
    const id = backend.requests.map(line => /sign-ins\/([\w]+)/.exec(line)?.[1]).find(Boolean)
    await field.fill(backend.answerOf(id).slice(0, 6))
    await page.keyboard.press('Enter')
    await expect(row('claude-subscription').getByRole('alert')).toHaveText('That’s only part of the code. Copy all of it.')
    await shot('part of it')
    await expect(field).toBeFocused()
    await field.fill(backend.answerOf(id))
    await page.keyboard.press('Enter')
    await connected(row('claude-subscription'), 'Claude')
  }],
  // The browser copies nothing. The window says so and keeps the code, and the next press goes on.
  ['code not copied', { width: 390, clipboard: false, setup: context => context.addInitScript(() => { Clipboard.prototype.writeText = Clipboard.prototype.write = async () => { throw new Error('refused') } }) }, async ({ row, press, windowShot, popup }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' }))), code = await row('codex').locator('code').innerText()
    await opened.evaluate(() => { Clipboard.prototype.writeText = async () => { throw new Error('refused') } })
    await press(opened.getByRole('link', { name: 'Copy code and continue' }))
    await expect(opened.getByRole('status')).toHaveText('The code wasn’t copied. ChatGPT asks for this code after you sign in.')
    await expect(opened.getByText(code, { exact: true })).toBeVisible()
    await windowShot(opened, 'said')
    await go(opened)
    await expect(row('codex')).toContainText('ChatGPT asks for this code after you sign in.')
    await opened.getByLabel('Code').fill(code)
    await press(opened.getByRole('button', { name: 'Approve' }))
    await connected(row('codex'), 'ChatGPT')
  }],
  // A phone stopped the page while its read was open, and nothing comes back. The person returns, and it asks again at once.
  ['back from sleep', { width: 390, query: 'own', setup: (_, held) => { held.loses = 'GET' } }, async ({ page, row, press, popup, held }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await expect.poll(() => !!held.late, { timeout: 10_000 }).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await page.waitForTimeout(2_100)
    await expect(opened.getByRole('link')).toHaveCount(0)
    const back = Date.now()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(opened.getByRole('link', { name: 'Continue to Claude' })).toBeVisible()
    assert.ok(Date.now() - back < 1_400, 'the page waited for its next look: ' + (Date.now() - back) + ' ms')
    assert.ok(held.mostReads <= 2, 'reads pile up: the one given up, and the next')
    await go(opened)
  }],
  // The page behind is stopped completely, right after the press. The window goes on alone, and once the page runs again it knows what the window learned.
  ...[['claude-subscription', 'Claude'], ['codex', 'ChatGPT'], ['grok', 'Grok']].map(([id, name]) => ['page stopped, ' + name, { stops: true, backend: { startMs: 2_000 } }, async ({ page, row, press, windowShot, popup, backend, held, freeze }) => {
    const opened = await popup(() => press(row(id).getByRole('button', { name: 'Connect ' + name })))
    const beat = () => opened.evaluate(() => Number(localStorage.getItem('beat')))
    const { stoppedAt, wake } = await freeze()
    if (id !== 'grok') {
      await expect(opened.getByRole('link')).toBeVisible({ timeout: 12_000 })
      assert.ok(Date.now() - await beat() > 2_000 && await beat() - stoppedAt < 1_000, 'the page behind was running')
      await windowShot(opened, 'alone')
      await go(opened)
    } else await opened.waitForURL(vendorOrigin + '/**', { timeout: 12_000 })
    held.took = Date.now() - stoppedAt
    assert.equal(held.visits, 1, 'the window went to the vendor twice')
    assert.ok(backend.requests.filter(line => line === 'POST /sign-ins').length <= 2 && !backend.requests.some(line => line.startsWith('DELETE')), backend.requests.join())
    if (id === 'claude-subscription') { await opened.getByRole('button', { name: 'Approve and copy code' }).click(); await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible() }
    else if (id === 'codex') { await opened.getByLabel('Code').focus(); await opened.keyboard.press('ControlOrMeta+v') }
    await wake()
    await page.bringToFront()
    if (id === 'claude-subscription') { await expect(row(id)).toContainText(shows); await press(row(id).getByRole('button', { name: 'Paste and finish' })) }
    else await opened.getByRole('button', { name: 'Approve' }).click()
    await connected(row(id), name)
    console.log(`     ${name}: at the vendor ${held.took} ms after the page behind was stopped`)
  }]),
  // The press reached the server, its answer never came, and the page is stopped. The window's repeat is the same press to the letter, for a
  // new plan and for a saved one: a server takes any other for another sign-in, and ends the first.
  ...[['a new plan', {}], ['a saved plan', { connected: ['codex'] }]].map(([what, backend]) => ['page stopped, the press repeated for ' + what, { stops: true, backend,
    setup: (_, held) => { held.loses = 'POST'; if (backend.connected) held.backend.end('codex', 'You were signed out at ChatGPT.') } }, async ({ page, row, press, popup, backend, held, freeze }) => {
    const saved = await page.locator('[data-connection]').evaluateAll(rows => rows.map(item => item.dataset.connection))
    const opened = await popup(() => press(row('codex').getByRole('button', { name: /^(?:Reconnect|Connect) ChatGPT$/ })))
    await expect.poll(() => !!held.late).toBe(true)
    const { wake } = await freeze()
    await expect(opened.getByRole('link', { name: 'Copy code and continue' })).toBeVisible({ timeout: 12_000 })
    assert.equal(held.presses.length, 2)
    assert.equal(held.presses[1], held.presses[0], 'the repeat is another press')
    assert.deepEqual(JSON.parse(held.presses[1]), { provider: 'codex', ...(saved[0] && { connection: saved[0] }) })
    await go(opened)
    assert.ok(opened.url().includes('/' + JSON.parse(held.lost).id + '?') && !backend.requests.some(line => line.startsWith('DELETE')), 'the repeat began a second sign-in: ' + opened.url())
    await opened.getByLabel('Code').focus()
    await opened.keyboard.press('ControlOrMeta+v')
    await wake()
    await page.bringToFront()
    await opened.getByRole('button', { name: 'Approve' }).click()
    await connected(row('codex'), 'ChatGPT')
    if (saved[0]) assert.deepEqual(await page.locator('[data-connection]').evaluateAll(rows => rows.map(item => item.dataset.connection)), saved, 'the renewed plan is not the same plan')
  }]),
  ['page left for another while the sign-in starts', { width: 390, setup: (_, held) => { held.loses = 'POST' } }, async ({ page, row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await expect.poll(() => !!held.late).toBe(true)
    await page.evaluate(() => window.goElsewhere())
    await held.late()
    await go(opened)
    assert.ok(!backend.requests.some(line => line.startsWith('DELETE')), 'leaving the page ended the sign-in: ' + backend.requests)
  }],
  ['page stopped, a new try in the window', { stops: true, backend: { cases: { codex: 'late' } }, setup: (_, held) => { held.loses = 'POST' } }, async ({ page, row, press, popup, backend, held, freeze }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await expect.poll(() => !!held.late).toBe(true)
    const { wake } = await freeze()
    await opened.getByRole('button', { name: 'Try again' }).click({ timeout: 25_000 })
    await expect(opened.getByRole('link', { name: 'Copy code and continue' })).toBeVisible({ timeout: 12_000 })
    await wake()
    // The first press is answered only now, as it was then: still opening. The window is further.
    await held.late()
    const code = await opened.locator('strong').innerText()
    await expect(row('codex').locator('code')).toHaveText(code, { timeout: 12_000 })
    assert.deepEqual(followed(backend), [JSON.parse(held.lost).id], 'a second sign-in was started')
    assert.ok(!backend.requests.some(line => line.startsWith('DELETE')), 'the sign-in was ended')
  }],
  // The window pressed too, and the person gives up before either press is answered. The next press goes on with that sign-in; without one it ends.
  ...['and starts again', 'for good'].map(what => ['given up while the window asks, ' + what, { width: 390, setup: (_, held) => { held.loses = 'POST' } }, async ({ row, press, popup, backend, held }) => {
    const connect = () => popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await connect()
    await expect.poll(() => !!held.late).toBe(true)
    held.late = undefined
    held.loses = 'POST'
    await expect.poll(() => !!held.late, { timeout: 8_000 }).toBe(true)
    await press(row('codex').getByRole('button', { name: 'Cancel' }))
    const ends = () => backend.requests.filter(line => line.startsWith('DELETE')).length
    if (what === 'for good') {
      await held.late()
      return expect.poll(ends).toBe(1)
    }
    const next = await connect()
    await expect(next.getByRole('link', { name: 'Copy code and continue' })).toBeVisible()
    await held.late()
    await new Promise(resolve => setTimeout(resolve, 2_000))
    assert.equal(ends(), 0, 'the window that was given up ended the next sign-in')
    await approve(next)
    await connected(row('codex'), 'ChatGPT')
  }]),
  // The page behind is closed altogether.
  ...[['claude-subscription', 'Claude'], ['grok', 'Grok']].map(([id, name]) => ['page closed, ' + name, { width: 390, backend: { startMs: 2_000 } }, async ({ page, context, row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row(id).getByRole('button', { name: 'Connect ' + name })))
    await page.close()
    if (id !== 'grok') await opened.getByRole('link', { name: 'Continue to ' + name }).click({ timeout: 12_000 })
    await opened.waitForURL(vendorOrigin + '/**', { timeout: 12_000 })
    assert.equal(held.visits, 1, 'the window went to the vendor twice')
    assert.ok(backend.requests.filter(line => line === 'POST /sign-ins').length <= 2 && !backend.requests.some(line => line.startsWith('DELETE')), backend.requests.join())
    assert.equal(context.pages().length, 1)
  }]),
  // The page behind runs, and nothing it asks for comes back.
  ['page gone quiet', { width: 390, query: 'marked', setup: (_, held) => { held.quiet = true } }, async ({ row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row('grok').getByRole('button', { name: 'Connect Grok' })))
    await opened.waitForURL(vendorOrigin + '/**', { timeout: 12_000 })
    await expect(row('grok')).toContainText('Approve it in the window.')
    assert.equal(held.visits, 1, 'the window went to the vendor twice')
    assert.equal(backend.requests.filter(line => line === 'POST /sign-ins').length, 1)
  }],
  // Nothing starts without a press in the app: the window has no address, and one that is loaded again is empty.
  ['page gone, window loaded again', { backend: { cases: { 'claude-subscription': 'stuck' } } }, async ({ page, context, row, press, popup, backend }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' }))), address = opened.url()
    assert.equal(address, 'about:blank')
    await expect.poll(() => backend.requests.length).toBeGreaterThan(2)
    await page.close()
    await opened.reload()
    const link = await context.newPage()
    await link.goto(address)
    const before = backend.requests.length
    await new Promise(resolve => setTimeout(resolve, 6_000))
    assert.equal(backend.requests.length, before, 'something was started or read without a press')
  }],
  // Cancel ends it for good, also while the answer to the press is still on its way.
  ['cancelled stays cancelled', { setup: (_, held) => { held.loses = 'POST' } }, async ({ row, press, popup, backend, held }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await expect.poll(() => !!held.late).toBe(true)
    await press(row('claude-subscription').getByRole('button', { name: 'Cancel' }))
    await expect.poll(() => opened.isClosed()).toBe(true)
    await held.late()
    await expect.poll(() => backend.requests.filter(line => line.startsWith('DELETE')).length).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 5_000))
    assert.equal(backend.requests.filter(line => line === 'POST /sign-ins').length, 1, 'a cancelled sign-in was started again')
  }],
  ['ended elsewhere, page stopped', { stops: true, backend: { cases: { 'claude-subscription': 'stuck' } } }, async ({ row, press, popup, backend, freeze, windowShot }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await expect.poll(() => backend.requests.length).toBeGreaterThan(2)
    await freeze()
    await backend.handle('/sign-ins/' + backend.requests.map(line => /sign-ins\/([\w]+)/.exec(line)?.[1]).find(Boolean), { method: 'DELETE' })
    await expect(opened.getByRole('status')).toHaveText('That sign-in is over.', { timeout: 10_000 })
    await windowShot(opened, 'said')
    await expect(opened.getByRole('link', { name: 'Start again' })).toHaveAttribute('href', new RegExp('^' + origin))
    await opened.waitForTimeout(5_000)
    assert.equal(backend.requests.filter(line => line === 'POST /sign-ins').length, 1, 'a sign-in that is over was started again')
  }],
  // Both places say what is missing and where to get it, by the server's code or by its sentence alone.
  ...[false, true].map(stopped => ['no credit' + (stopped ? ', page stopped' : ''), { ...(stopped ? { stops: true } : { width: 390 }), backend: { cases: { 'claude-subscription': stopped ? 'no-credit' : 'no-credit-code' } } }, async ({ row, press, popup, shot, windowShot, freeze }) => {
    const said = 'Connecting Claude needs credit, because it opens a small sandbox.', mine = row('claude-subscription')
    const opened = await popup(() => press(mine.getByRole('button', { name: 'Connect Claude' }))), woken = stopped && await freeze()
    await expect(opened.getByRole('status')).toHaveText(said, { timeout: 12_000 })
    await expect(opened.getByRole('link', { name: 'Add credit' })).toHaveAttribute('href', origin + '/play?credit')
    await windowShot(opened, 'said')
    if (woken) await woken.wake()
    await expect(mine.getByRole('alert')).toHaveText(said)
    await expect(mine.getByRole('link', { name: 'Add credit' })).toHaveAttribute('href', '/play?credit')
    await shot('said')
    assert.ok(await popup(() => press(mine.getByRole('button', { name: 'Try again' }))))
  }]),
  // Too slow, and nobody behind to ask: the window asks again itself, and goes on with the same one.
  ['takes long, page stopped', { stops: true, backend: { cases: { 'claude-subscription': 'late' } } }, async ({ page, row, press, popup, backend, freeze, windowShot }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' }))), { wake } = await freeze()
    await opened.getByRole('button', { name: 'Try again' }).click({ timeout: 20_000 })
    await expect(opened.getByRole('link', { name: 'Continue to Claude' })).toBeVisible({ timeout: 14_000 })
    await windowShot(opened, 'again')
    assert.deepEqual([asked(backend), followed(backend).length], [['POST /sign-ins', 'POST /sign-ins'], 1])
    await go(opened)
    await press(opened.getByRole('button', { name: 'Approve and copy code' }))
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await wake()
    await page.bringToFront()
    await expect(row('claude-subscription')).toContainText(shows)
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('claude-subscription'), 'Claude')
  }],
  ['part of the code', {}, async ({ page, row, press, popup, backend }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(opened)
    await opened.close()
    await page.bringToFront()
    const id = backend.requests.map(line => /sign-ins\/([\w]+)/.exec(line)?.[1]).find(Boolean), bring = text => page.evaluate(value => navigator.clipboard.writeText(value), text)
    await bring(backend.answerOf(id).slice(0, 6))
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    const said = row('claude-subscription').getByRole('alert')
    await expect(said).toHaveText('That’s only part of the code. Copy all of it.')
    // The server still says "waiting" at every read. The sentence stays until the person brings the rest.
    const reads = backend.requests.length
    await expect.poll(() => backend.requests.length, { timeout: 10_000 }).toBeGreaterThan(reads + 2)
    await expect(said).toHaveText('That’s only part of the code. Copy all of it.')
    await bring(backend.answerOf(id))
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('claude-subscription'), 'Claude')
  }],
  ...[1440, 390].map(width => ['only what can be added', { width, theme: width === 390 ? 'dark' : 'light', query: 'adding&bare',
    backend: { connected: ['codex'], keys: true, off: 'Not here yet', says: { deepseek: { runs: 'Chats and plays' }, 'key/deepseek': { runs: 'Chats' }, 'claude-subscription': { runs: 'Runs your plays. Not chats yet.' }, grok: { note: 'Uses the same limits as the vendor’s own app.' }, 'zai-coding-plan': { keyHint: 'The key under API keys' }, 'kimi-code': { first: { said: 'Your sign-in has ended.', label: 'Sign in again', href: 'https://example.com/' } } } } }, async ({ page, row, press, shot, popup }) => {
    // Connected already, so it is there as another account. What can't be connected here is named, with the reason, and can't be pressed.
    const more = page.getByRole('list', { name: 'Your subscription' }).getByRole('button', { name: 'Add another ChatGPT' })
    await expect(more).toBeVisible()
    await expect(page.getByRole('list', { name: 'Not here yet' }).getByRole('listitem')).toHaveText(['Mystery Plan'])
    await expect(page.getByRole('list', { name: 'Not here yet' }).getByRole('button')).toHaveCount(0)
    await press(page.getByRole('button', { name: /^Company:/ }))
    const find = page.getByLabel('Find company')
    await find.fill('deep')
    await expect(page.getByRole('button', { name: /^DeepSeek ·/ })).toHaveText(['DeepSeek · Chats and plays', 'DeepSeek · Chats'])
    await find.fill('nobody')
    await expect(page.getByText('No matches. Try another search.')).toBeVisible()
    await find.press('Escape')
    await expect(find).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Disconnect/ })).toHaveCount(0)
    await expect(row('kimi-code').getByRole('link', { name: 'Sign in again' })).toHaveAttribute('href', 'https://example.com/')
    // What a plan can't do here is known before the press, to an eye and to a screen reader, and stays while it is connected.
    const half = 'Runs your plays. Not chats yet.', claude = row('claude-subscription')
    await expect(claude.getByText(half)).toBeVisible()
    await expect(claude.getByRole('button', { name: 'Connect Claude. ' + half, exact: true })).toBeVisible()
    await shot('1-list')
    await (await popup(() => press(claude.getByRole('button', { name: 'Connect Claude' })))).close()
    await page.bringToFront()
    await expect(claude.getByText(half)).toBeVisible()
    await press(claude.getByRole('button', { name: 'Cancel' }))
    // A vendor's condition shows on pointing, stands in the row from the press, and is never in the way.
    await row('grok').getByRole('button', { name: 'Connect Grok' }).hover()
    await expect(page.getByRole('tooltip')).toContainText('Uses the same limits as the vendor’s own app.')
    const grok = await popup(() => press(row('grok').getByRole('button', { name: 'Connect Grok' })))
    await expect(row('grok')).toContainText('Uses the same limits as the vendor’s own app.')
    await expect(row('grok')).toContainText('Approve it in the window.')
    await grok.close()
    await page.bringToFront()
    await press(row('grok').getByRole('button', { name: 'Cancel' }))
    // Given up, it is a tile again, and focus is on it. Nobody asked for its hint, so none covers the tiles beside it.
    await expect(row('grok').getByRole('button', { name: 'Connect Grok' })).toBeFocused()
    await page.mouse.move(1, 1)
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    // Somebody who gets there with the keyboard has it, and Escape puts it away.
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(row('grok').getByRole('button', { name: 'Connect Grok' })).toBeFocused()
    await expect(page.getByRole('tooltip')).toContainText('Uses the same limits as the vendor’s own app.')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await press(row('zai-coding-plan').getByRole('button', { name: 'Connect GLM Coding Plan' }))
    await expect(row('zai-coding-plan')).toContainText('The key under API keys. Copy it.')
    const opened = await popup(() => press(more))
    await approve(opened)
    await expect(row('codex')).toContainText('Connected', { timeout: 15_000 })
    await expect(row('codex').getByRole('button')).toHaveCount(0)
    await shot('2-added')
    // What ends the errand is the new account, not the one that was there.
    await expect.poll(() => page.title(), { timeout: 10_000 }).toMatch(/^Added plan_/)
    assert.notEqual(await page.title(), 'Added plan_0001')
    await expect(page.getByText('Added.', { exact: true })).toBeVisible()
    // Then its row goes, and one more can be added.
    await expect(more).toBeVisible()
  }]),
  // A page whose own list shows what is connected. Each plan stands in one place at every moment, and nothing is left between two.
  ...[1440, 390].map(width => ['another list shows it', { width, theme: width === 390 ? 'dark' : 'light', query: 'adding&bare&listed' }, async ({ page, row, press, shot, popup }) => {
    const mine = page.getByRole('list', { name: 'Plans and keys' }).getByRole('listitem')
    const watch = id => page.evaluate(id => {
      window.places = []
      new MutationObserver(() => {
        const now = document.querySelectorAll(`[data-listed="${id}"], [data-plan="${id}"][data-step]`).length
        if (now !== 1) window.places.push(now)
      }).observe(document.body, { subtree: true, childList: true, attributes: true })
    }, id)
    const once = async name => assert.deepEqual(await page.evaluate(() => window.places), [], name + ' stood in two places, or in none')
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(opened)
    await press(opened.getByRole('button', { name: 'Approve and copy code' }))
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await opened.close()
    await page.bringToFront()
    await watch('claude-subscription')
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await expect(mine).toHaveText(['Claude'], { timeout: 15_000 })
    await expect.poll(() => page.title(), { timeout: 10_000 }).toMatch(/^Added plan_/)
    await once('Claude')
    // Said to somebody who listens. Somebody who looks has the list.
    const said = page.getByRole('status').filter({ hasText: 'Added.' })
    await expect(said).toBeAttached()
    assert.ok((await said.boundingBox()).width <= 1, 'words about the last plan stay on the page')
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[class~="@container/plans"]')), true, 'focus left the list')
    const next = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await shot('1-second')
    await watch('codex')
    await approve(next)
    await expect(mine).toHaveText(['Claude', 'ChatGPT'], { timeout: 15_000 })
    await shot('2-both')
    await once('ChatGPT')
    await expect(page.getByRole('list', { name: 'Your plans' })).toHaveCount(0)
  }]),
  // A plan's login ended. It is renewed in its own row, and stays the same plan: what waits for it holds its id.
  ...[1440, 390].map(width => ['reconnect', { width, theme: width === 390 ? 'dark' : 'light', film: true, backend: { connected: ['claude-subscription', 'codex', 'codex'] },
    setup: (_, held) => held.backend.end('codex', 'You were signed out at ChatGPT.') }, async ({ page, press, shot, popup, backend }) => {
    const ids = () => page.locator('[data-connection]').evaluateAll(rows => rows.map(item => item.dataset.connection)), saved = await ids()
    const mine = page.locator(`[data-connection="${saved[2]}"]`), other = page.locator(`[data-connection="${saved[1]}"]`)
    await expect(mine).toContainText('You were signed out at ChatGPT.')
    await expect(tiles(page).filter({ hasText: 'ChatGPT' })).toHaveAccessibleName('Add another ChatGPT')
    await shot('1-stopped')
    const opened = await popup(() => press(mine.getByRole('button', { name: 'Reconnect ChatGPT' })))
    await expect(mine).toContainText('asks for')
    await expect(mine.locator('code')).toBeVisible()
    // The other account at the same vendor keeps its own row and its own button.
    await expect(other).toContainText('You were signed out at ChatGPT.')
    await expect(other.getByRole('button', { name: 'Reconnect ChatGPT' })).toBeVisible()
    await shot('2-code')
    await approve(opened)
    await expect(mine).toContainText('Runs GPT-5.6-codex', { timeout: 15_000 })
    await connected(mine, 'ChatGPT')
    await expect(other).toContainText('You were signed out at ChatGPT.')
    assert.deepEqual(await ids(), saved, 'the renewed plan is not the same plan')
    assert.ok(!backend.requests.some(line => line.startsWith('DELETE /plan_')), 'the old plan was removed')
    await shot('3-connected')
  }]),
  ['reconnect, given up', { backend: { connected: ['codex', 'codex'], cases: { codex: 'no-plan' } }, setup: (_, held) => held.backend.end('codex', 'You were signed out at ChatGPT.') }, async ({ page, press, popup }) => {
    const mine = page.locator('[data-connection]').nth(1), again = mine.getByRole('button', { name: 'Reconnect ChatGPT' })
    await approve(await popup(() => press(again)))
    await expect(mine.getByRole('alert')).toHaveText('That account has no paid plan.', { timeout: 15_000 })
    await press(mine.getByRole('button', { name: 'Cancel' }))
    // It still says why it stopped, and focus is on its own button, not on the first ChatGPT row's.
    await expect(mine).toContainText('You were signed out at ChatGPT.')
    await expect(again).toBeFocused()
  }],
  ['reconnect a key', { width: 390, query: 'only=plan_0002', backend: { connected: ['claude-subscription', 'zai-coding-plan'] },
    setup: (_, held) => held.backend.end('zai-coding-plan', 'This key was turned off.') }, async ({ page, row, press, shot, backend }) => {
    // One saved plan's row alone, for a list that belongs to the page.
    await expect(page.locator('[data-plan]')).toHaveCount(1)
    await press(row('zai-coding-plan').getByRole('button', { name: 'Reconnect GLM Coding Plan' }))
    await page.evaluate(() => navigator.clipboard.writeText('recorded-key-for-proof'))
    await press(row('zai-coding-plan').getByRole('button', { name: 'Paste and finish' }))
    await expect(row('zai-coding-plan')).toContainText('Runs GLM-5.4 and GLM-5.3', { timeout: 15_000 })
    await expect(page.locator('[data-connection=plan_0002]')).toHaveCount(1)
    assert.equal(backend.requests.filter(line => line === 'POST ').length, 1)
    await shot('connected')
  }],
  ['renew one that works', { query: 'only=plan_0001', backend: { connected: ['codex'] }, setup: (_, held) => held.backend.end('codex', '') }, async ({ page, row, press, popup }) => {
    await expect(row('codex')).toContainText('Runs GPT-5.6-codex')
    await approve(await popup(() => press(row('codex').getByRole('button', { name: 'Reconnect ChatGPT' }))))
    await expect(page.getByText('ChatGPT is connected.')).toBeAttached({ timeout: 15_000 })
    await expect(row('codex').getByRole('button', { name: /^Reconnect/ })).toHaveCount(0)
    await expect(page.locator('[data-connection=plan_0001]')).toHaveCount(1)
  }],
  // A play waits for the plan that stopped, in a dialog that otherwise only adds: that plan is renewed, not a second one added.
  ['reconnect, a play is waiting', { query: 'errand&bare&adding', backend: { connected: ['codex', 'claude-subscription'] },
    setup: (_, held) => held.backend.end('claude-subscription', 'You were signed out at Claude.') }, async ({ page, row, press, shot, popup }) => {
    await expect(row('claude-subscription')).toContainText('You were signed out at Claude.')
    await expect(page.locator('[data-plan="claude-subscription"]')).toHaveCount(1)
    await expect(page.locator('[data-connection]')).toHaveCount(1)
    await shot('1-stopped')
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Reconnect Claude' })))
    await go(opened)
    await press(opened.getByRole('button', { name: 'Approve and copy code' }))
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await opened.close()
    await page.bringToFront()
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await expect(row('claude-subscription')).toContainText('Connected', { timeout: 15_000 })
    await page.waitForURL(origin + '/play?plan=plan_0002', { timeout: 10_000 })
  }],
  ['reconnect elsewhere', { backend: { connected: ['claude-subscription'] },
    setup: (_, held) => held.backend.end('claude-subscription', 'You were signed out at Claude.', 'https://example.com/coding-plans') }, async ({ row, shot }) => {
    await expect(row('claude-subscription').getByRole('link', { name: 'Reconnect Claude' })).toHaveAttribute('href', 'https://example.com/coding-plans')
    await expect(row('claude-subscription').getByRole('button', { name: /^Reconnect/ })).toHaveCount(0)
    await shot('link')
  }],
  ['stopped, with no way back', { backend: { connected: ['claude-subscription'] },
    setup: (_, held) => held.backend.end('claude-subscription', 'You were signed out at Claude.', null) }, async ({ page, row }) => {
    // Then the vendor is among the tiles, to be connected anew.
    await expect(row('claude-subscription').getByRole('button', { name: 'Disconnect Claude' })).toBeVisible()
    await expect(row('claude-subscription').getByRole('button')).toHaveCount(1)
    await expect(tiles(page).first()).toHaveText('Claude')
  }],
  // The narrowest phone, where a name of one long word breaks first.
  ['find a key company on a phone', { width: 320 }, async ({ page, shot }) => {
    await chooseCompany(page, 'Vercel AI Gateway')
    await expect(page.getByRole('button', { name: 'Company: Vercel AI Gateway' })).toBeVisible()
    await shot('company')
  }],
  ['a double click', {}, async ({ page, row, popup, backend }) => {
    // On the second line: the row above moves another tile under the pointer before the second half of the press.
    const tile = await row('gemini').getByRole('button', { name: 'Connect Gemini' }).boundingBox(), at = [tile.x + tile.width / 2, tile.y + tile.height / 2]
    await popup(() => page.mouse.click(...at))
    await expect(page.locator('[data-active=true]')).toHaveCount(1)
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
    await expect(row('gemini').locator('code')).toBeVisible()
    assert.deepEqual(backend.requests.filter(line => /^(?:POST|DELETE)/.test(line)), ['POST /sign-ins'], 'the second half of a double click started or ended something')
    await expect(page.locator('[data-active=true]')).toHaveCount(1)
  }],
  ['a key needs no consent', { backend: { consent: true, keys: true } }, async ({ page, context, row, press }) => {
    await chooseCompany(page, 'OpenAI')
    assert.equal(context.pages().length, 1, 'a window opened for an API key')
  }],
  ['disconnect right after', {}, async ({ page, row, press, popup }) => {
    await approve(await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' }))))
    await connected(row('codex'), 'ChatGPT')
    await press(row('codex').getByRole('button', { name: 'Disconnect ChatGPT' }))
    await press(page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }))
    await expect(row('codex').getByRole('button', { name: 'Connect ChatGPT' })).toBeVisible()
    await expect(row('codex')).not.toContainText('Connected')
    // Once more on the same page: what is left of the first time must not hide the second.
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await expect(row('codex').locator('code')).toBeVisible()
    await watchRow(page, 'codex')
    await approve(opened)
    await connected(row('codex'), 'ChatGPT')
    await stayed(page)
  }],
  ['a late reply', { slowReads: 1_800 }, async ({ page, row, press, popup, backend }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(opened)
    await press(opened.getByRole('button', { name: 'Approve and copy code' }))
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await opened.close()
    // Answer while a reply from before it is still on its way.
    const reads = backend.requests.length
    await expect.poll(() => backend.requests.length, { timeout: 10_000 }).toBeGreaterThan(reads)
    const said = []
    await page.exposeFunction('sayLine', line => said.push(line))
    await page.evaluate(() => new MutationObserver(() => window.sayLine(document.querySelector('[data-plan="claude-subscription"] [role=status]')?.textContent ?? ''))
      .observe(document.body, { subtree: true, childList: true, characterData: true }))
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('claude-subscription'), 'Claude')
    assert.ok(!said.slice(said.indexOf('Checking your plan…')).some(line => line.startsWith('Claude shows')), 'an old reply took the row back: ' + said.join(' | '))
  }],
  ['one at a time', {}, async ({ row, press, popup, backend, context }) => {
    await popup(() => press(row('kimi-code').getByRole('button', { name: 'Connect Kimi Code' })))
    await expect(row('kimi-code').locator('code')).toBeVisible()
    await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await expect(row('kimi-code').getByRole('button', { name: 'Connect Kimi Code' })).toBeVisible()
    await expect.poll(() => backend.requests.filter(line => line.startsWith('DELETE /sign-ins/')).length).toBe(1)
    await expect(row('codex').locator('code')).toBeVisible()
    await press(row('codex').getByRole('button', { name: 'Cancel' }))
    await expect.poll(() => backend.requests.filter(line => line.startsWith('DELETE /sign-ins/')).length).toBe(2)
    const before = backend.requests.length
    await new Promise(resolve => setTimeout(resolve, 3_500))
    assert.equal(backend.requests.length, before, 'a cancelled sign-in is still being read')
    assert.ok(context.pages().length >= 1)
  }],
  ['reload in the middle', {}, async ({ page, row, press, popup, backend }) => {
    const first = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(first)
    await page.reload()
    const second = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await go(second)
    assert.equal(second.url(), first.url(), 'a second press started a second sign-in')
    assert.ok(!backend.requests.some(line => line.startsWith('DELETE')))
  }],
  ['ended elsewhere', {}, async ({ row, press, popup, backend }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await go(opened)
    const id = backend.requests.map(line => /sign-ins\/([\w]+)/.exec(line)?.[1]).find(Boolean)
    await backend.handle('/sign-ins/' + id, { method: 'DELETE' })
    await expect(row('codex').getByRole('alert')).toHaveText('That sign-in is over.', { timeout: 15_000 })
    await approve(await popup(() => press(row('codex').getByRole('button', { name: 'Try again' }))))
    await connected(row('codex'), 'ChatGPT')
  }],
  ['consent first', { backend: { consent: true }, film: true, setup: consent },async ({ row, press, popup }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await press(opened.getByRole('link', { name: 'Allow' }))
    // The same window goes on to the vendor, though its handle was cut.
    await opened.waitForURL(vendorOrigin + '/**provider=claude-subscription', { timeout: 15_000 })
    await press(opened.getByRole('button', { name: 'Approve and copy code' }))
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await press(row('claude-subscription').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('claude-subscription'), 'Claude')
  }],
  ['consent first, takes long', { backend: { consent: true, cases: { codex: 'late' } }, setup: consent }, async ({ row, press, popup, backend }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await press(opened.getByRole('link', { name: 'Allow' }))
    // The window's handle was cut, so the words and the press go over a channel.
    await expect(opened.getByText('ChatGPT is taking longer than usual.')).toBeVisible({ timeout: 25_000 })
    await press(opened.getByRole('button', { name: 'Try again' }))
    await opened.waitForURL(vendorOrigin + '/**provider=codex', { timeout: 15_000 })
    assert.deepEqual([asked(backend), followed(backend).length], [['POST /sign-ins', 'POST /sign-ins'], 1])
  }],
  // Only the channel reaches that window. When the server ends the sign-in, it closes, so the row with the reason is not covered.
  ['consent first, never opens', { width: 390, backend: { consent: true, cases: { codex: 'stuck' }, givesUpMs: 24_000 }, setup: consent }, async ({ row, press, popup, backend }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await press(opened.getByRole('link', { name: 'Allow' }))
    await expect(opened.getByText('ChatGPT is taking longer than usual.')).toBeVisible({ timeout: 25_000 })
    const closed = opened.waitForEvent('close', { timeout: 15_000 })
    await press(opened.getByRole('button', { name: 'Try again' }))
    await closed
    await expect(row('codex').getByRole('alert')).toHaveText('The sign-in could not be opened.')
    assert.equal(followed(backend).length, 1, 'the press started a second sign-in')
    const next = await popup(() => press(row('codex').getByRole('button', { name: 'Try again' })))
    await go(next)
    await approve(next)
    await connected(row('codex'), 'ChatGPT')
  }],
  ['consent once', { backend: { consent: true }, setup: consent }, async ({ page, row, press, popup }) => {
    const opened = await popup(() => press(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })))
    await press(opened.getByRole('link', { name: 'Allow' }))
    await opened.waitForURL(vendorOrigin + '/**provider=claude-subscription', { timeout: 15_000 })
    await opened.close()
    await page.bringToFront()
    await press(row('claude-subscription').getByRole('button', { name: 'Cancel' }))
    // Another plan, right after: it goes straight to its vendor.
    const next = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await go(next)
  }],
  ...[1440, 390].map(width => ['a key instead', { width }, async ({ page, row, press, shot, popup, backend }) => {
    await page.getByLabel('Or an API key').fill('sk-or-example')
    await expect(page.getByRole('button', { name: 'Company: OpenRouter' })).toBeVisible()
    await popup(() => press(page.getByRole('button', { name: 'Sign in to OpenRouter' })))
    await expect(page.getByLabel('Or an API key')).toHaveValue('')
    await expect(row('openrouter')).toContainText('OpenRouter shows you a code. Copy it and paste it here.')
    await shot('1-sign-in')
    const keys = await popup(() => press(row('openrouter').getByRole('button', { name: 'Use a key instead' })))
    await keys.waitForURL(vendorOrigin + '/keys?for=proof#new')
    await expect(row('openrouter')).toContainText('Make a key in the window and copy it.')
    await expect(row('openrouter').getByRole('button', { name: 'Use a key instead' })).toHaveCount(0)
    await expect.poll(() => backend.requests.filter(line => line.startsWith('DELETE /sign-ins/')).length).toBe(1)
    await page.bringToFront()
    await expect(row('openrouter').getByRole('button', { name: 'Paste and finish' })).toBeFocused()
    await shot('2-key')
    await page.evaluate(() => navigator.clipboard.writeText('recorded-key-for-proof'))
    await press(row('openrouter').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('openrouter'), 'OpenRouter')
  }]),
  ['consent first, a code', { width: 390, backend: { consent: true }, setup: consent }, async ({ row, press, popup }) => {
    const opened = await popup(() => press(row('codex').getByRole('button', { name: 'Connect ChatGPT' })))
    await press(opened.getByRole('link', { name: 'Allow' }))
    await opened.waitForURL(vendorOrigin + '/**provider=codex', { timeout: 15_000 })
    await expect(row('codex')).toContainText('Code copied. ' + asks)
    await opened.getByLabel('Code').focus()
    await opened.keyboard.press('ControlOrMeta+v')
    await press(opened.getByRole('button', { name: 'Approve' }))
    await connected(row('codex'), 'ChatGPT')
  }],
  ['consent first, a key', { backend: { consent: true }, setup: consent }, async ({ page, row, press, popup }) => {
    const opened = await popup(() => press(row('zai-coding-plan').getByRole('button', { name: 'Connect GLM Coding Plan' })))
    await press(opened.getByRole('link', { name: 'Allow' }))
    await expect(row('zai-coding-plan')).toContainText('Copy your GLM Coding Plan key.', { timeout: 15_000 })
    await page.bringToFront()
    await page.evaluate(() => navigator.clipboard.writeText('recorded-key-for-proof'))
    await press(row('zai-coding-plan').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('zai-coding-plan'), 'GLM Coding Plan')
  }],
  ['keys', { width: 390, backend: { keys: true } }, async ({ page, row, press, shot }) => {
    await chooseCompany(page, 'OpenAI')
    await page.getByLabel('Or an API key').fill('short')
    await press(page.getByRole('button', { name: 'Add', exact: true }))
    await expect(row('key/openai').getByRole('alert')).toHaveText('That isn’t a key. Copy it again.')
    await page.evaluate(() => navigator.clipboard.writeText('recorded-key-for-proof'))
    await press(row('key/openai').getByRole('button', { name: 'Paste and finish' }))
    await connected(row('key/openai'), 'OpenAI')
    await shot('connected')
  }],
  ['keyboard', { theme: 'dark' }, async ({ page, context, row, popup }) => {
    await page.keyboard.press('Tab')
    await expect(row('claude-subscription').getByRole('button', { name: 'Connect Claude' })).toBeFocused()
    const opened = await popup(() => page.keyboard.press('Enter'))
    await expect(opened.getByRole('link', { name: 'Continue to Claude' })).toBeFocused()
    await opened.keyboard.press('Enter')
    await opened.waitForURL(vendorOrigin + '/**')
    await opened.getByRole('button', { name: 'Approve and copy code' }).press('Enter')
    await expect(opened.getByRole('button', { name: 'Copied' })).toBeVisible()
    await opened.close()
    await page.bringToFront()
    // Focus stayed on the row's first button through every step.
    await expect(row('claude-subscription').getByRole('button', { name: 'Paste and finish' })).toBeFocused()
    await page.keyboard.press('Enter')
    await connected(row('claude-subscription'), 'Claude')
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[data-plan="claude-subscription"]')), true, 'focus left the row')
    assert.ok(context.pages().length >= 1)
  }],
]
try {
  const queue = [...cases]
  await Promise.all(Array.from({ length: Math.min(8, Math.max(3, os.availableParallelism())) }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await person(...next).catch(error => results.push({ name: next[0], result: 'FAIL', error: String(error?.message ?? error).slice(0, 900) })) }))
} finally {
  server.close()
  vendor.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 5 })
}
const failed = results.filter(item => item.result !== 'PASS')
await writeFile(path.join(output, 'results.json'), JSON.stringify({ package: source ? 'source' : 'dist', results, errors }, null, 2))
for (const item of results) console.log(item.result, item.name, item.clicks === undefined ? '' : `${item.clicks} clicks, ${item.seconds}s`, item.error ? '\n  ' + item.error.replace(/\n/g, '\n  ') + '\n  row: ' + item.row : '')
if (errors.length) console.log('page errors:\n' + errors.join('\n'))
console.log(`${results.length - failed.length} of ${results.length} passed`)
process.exit(failed.length || errors.length ? 1 : 0)
