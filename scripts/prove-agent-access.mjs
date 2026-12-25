/**
 * An agent asks for access, its owner opens the link it gives them, and the
 * agent connects: the built `settings-react` panel in Chromium against the
 * built `createAgentAccess` over HTTP and SQLite, at 1440 and 390 wide in
 * light and dark. It also proves that a file opened inside a chat keeps its
 * place (`useChatScroll().pauseFollowing`) and saves `TeamChips` with marks.
 *
 *   node scripts/prove-agent-access.mjs --output artifacts/agent-access
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from 'playwright/test'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argument = process.argv.indexOf('--output')
const output = path.resolve(argument < 0 ? 'artifacts/agent-access' : process.argv[argument + 1])
await mkdir(output, { recursive: true })
const temp = await mkdtemp(path.join(os.tmpdir(), 'agent-access-'))
const checks = []
const shots = []
const browserErrors = []

const page = `import React from 'react'
import { createRoot } from 'react-dom/client'
import { TeamChips, useChatScroll } from './src/web-react/index.tsx'
import { AgentAccessDemo } from './src/stories/settings/agent-access-demo.tsx'
const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset.theme = theme
document.documentElement.classList.add(theme)

function Transcript() {
  const scroll = useChatScroll()
  const [grown, grow] = React.useState(false)
  const [open, setOpen] = React.useState(false)
  const line = i => <p key={i} style={{ height: 60 }}>Message {i}</p>
  // Chrome's own scroll anchoring would hide the fault other browsers show.
  return <div ref={scroll.viewportRef} data-following={scroll.following} style={{ height: 400, overflowY: 'auto', overflowAnchor: 'none' }}>
    <div ref={scroll.contentRef}>
      {[1, 2, 3, 4, 5, 6].map(line)}
      {grown && <div style={{ height: 300 }}>An earlier picture that finished loading</div>}
      {[7, 8].map(line)}
      <button type="button" onClick={event => { if (params.has('hold')) scroll.pauseFollowing(event.currentTarget); setOpen(true); setTimeout(() => grow(true), 200) }}>Open report</button>
      {open && <div style={{ height: 500 }}>The report</div>}
      {[9, 10].map(line)}
    </div>
  </div>
}
const mark = color => <svg viewBox="0 0 20 20" width="20" height="20"><rect width="20" height="20" rx="5" fill={color}/><circle cx="10" cy="10" r="4" fill="white"/></svg>
const view = params.get('view')
// The page reads the code after # itself, as a product does.
const code = location.hash.slice(1) || undefined
createRoot(document.getElementById('root')).render(<React.StrictMode>{view === 'scroll' ? <Transcript/>
  : view === 'team' ? <main className="space-y-6 p-8"><TeamChips members={[{ name: 'Claude Code', role: 'lead' }, { name: 'Codex' }]}/>
      <TeamChips members={[{ name: 'Claude Code', role: 'lead', avatar: mark('#c2410c') }, { name: 'Codex', avatar: mark('#1d4ed8') }]}/></main>
  : <AgentAccessDemo custom={params.has('custom')} initialCode={code}/>}</React.StrictMode>)`

const distPackage = {
  name: 'dist-package',
  setup(build) {
    build.onResolve({ filter: /^(\.\.\/\.\.\/settings-react|\.\/src\/web-react\/index\.tsx)$/ }, args => ({
      path: path.join(root, 'dist', args.path.includes('web-react') ? 'web-react' : 'settings-react', 'index.js'),
    }))
  },
}
const require = createRequire(import.meta.url)
const { build } = await import(createRequire(require.resolve('tsup')).resolve('esbuild'))
await build({
  stdin: { contents: page, loader: 'tsx', resolveDir: root },
  outfile: path.join(temp, 'app.js'), absWorkingDir: root, bundle: true, platform: 'browser', format: 'esm',
  jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' }, plugins: [distPackage], logLevel: 'warning',
})
await build({
  entryPoints: [path.join(root, 'tests/helpers/agent-access-db.ts')], outfile: path.join(temp, 'db.mjs'),
  bundle: true, platform: 'node', format: 'esm', logLevel: 'warning',
})
const config = path.join(temp, 'tailwind.mjs')
await writeFile(config, `import preset from ${JSON.stringify(path.join(root, 'dist/theme/tailwind-preset.js'))};export default {presets:[preset]}`)
const css = await postcss([tailwind({ base: root })]).process(
  `@import "tailwindcss";\n@import "./dist/theme/tailwind.css";\n@source "./src/stories/settings";\n@source inline("p-8 space-y-6");\n@config ${JSON.stringify(config)};`,
  { from: path.join(root, 'proof.css') },
)
await writeFile(path.join(temp, 'app.css'), css.css)

const { AGENT_ACCESS_HOST_TABLES, d1, keyStore, mintKey, sha256 } = await import(path.join(temp, 'db.mjs'))
const { createAgentAccess } = await import(path.join(root, 'dist/agent-access/index.js'))

/** Every path the server was asked for, as a server log would hold it. */
const requested = []
let hold = null
let access
const server = createServer(async (request, response) => {
  requested.push(request.url)
  const asset = request.url === '/app.js' ? ['app.js', 'text/javascript'] : request.url === '/app.css' ? ['app.css', 'text/css'] : null
  if (asset) {
    response.writeHead(200, { 'content-type': asset[1] })
    return response.end(await readFile(path.join(temp, asset[0])))
  }
  if (request.url.startsWith('/api/')) {
    let body = ''
    for await (const chunk of request) body += chunk
    const input = body ? JSON.parse(body) : {}
    if (request.url.endsWith('/keys')) await hold
    // What a product's own server adds: a public name for an agent that may publish.
    const answer = input.publicName === 'atlas'
      ? Response.json({ error: 'name_taken', field: 'publicName', error_description: 'atlas is taken. Choose another name.' }, { status: 409 })
      : await access.handle(new Request(origin + request.url, {
          method: request.method, headers: { ...request.headers, 'cf-connecting-ip': '203.0.113.7' }, ...(body && { body }),
        }))
    response.writeHead(answer?.status ?? 404, Object.fromEntries(answer?.headers ?? []))
    return response.end(answer ? await answer.text() : '')
  }
  response.writeHead(200, { 'content-type': 'text/html' })
  response.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><title>Agent access</title><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/app.js"></script></body></html>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}`

const { demoRoles } = await (async () => {
  await build({
    entryPoints: [path.join(root, 'src/stories/settings/agent-access-demo.tsx')], outfile: path.join(root, 'node_modules/.agent-access-roles.mjs'),
    bundle: true, packages: 'external', platform: 'node', format: 'esm', jsx: 'automatic', plugins: [distPackage], logLevel: 'warning',
  })
  return import(path.join(root, 'node_modules/.agent-access-roles.mjs'))
})()

function freshAccount(verificationUri) {
  const db = new DatabaseSync(':memory:')
  db.exec(AGENT_ACCESS_HOST_TABLES)
  access = createAgentAccess({
    db: d1(db), keys: keyStore(db), roles: demoRoles, origin, mintKey, hashKey: sha256, verificationUri, intervalSeconds: 0,
    claimRequest: async () => ({ allowed: true }), getSession: async () => ({ userId: 'owner' }), account: async () => ({ handle: '@rowan' }),
    apiUrl: `${origin}/api/operator/v1`, manageUrl: origin, log: () => {},
  })
  for (const statement of access.schemaStatements) db.exec(statement)
}
const post = async (route, body, headers = {}) => {
  const response = await fetch(origin + route, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, ...(body && { body: JSON.stringify(body) }) })
  return response.json()
}
const poll = key => post('/api/connect/poll', null, { authorization: `Bearer ${key}` })

async function check(name, run) {
  try { await run() } catch (error) {
    console.error(`FAIL ${name}`)
    throw error
  }
  checks.push(name)
}

const browser = await chromium.launch({ headless: true })
try {
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    const tag = `${width}-${theme}`
    const phone = width === 390
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme, ...(phone && { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }) })
    const page = await context.newPage()
    page.on('pageerror', error => browserErrors.push(`${tag}: ${error.message}`))
    const shot = async name => {
      await page.waitForTimeout(350)
      await page.screenshot({ path: path.join(output, `${name}-${tag}.png`) })
      shots.push(`${name}-${tag}.png`)
    }
    const sheet = page.getByRole('dialog')
    const button = name => page.getByRole('button', { name, exact: true })

    // The default panel: link, review, approve.
    freshAccount(`${origin}/connect?theme=${theme}`)
    await page.goto(`${origin}/connect?theme=${theme}`)
    await expect(page.getByLabel('Code from your agent')).toBeVisible()
    await shot('panel')
    const started = await post('/api/connect/start', { name: 'Claude Code', role: 'drafter' })
    requested.length = 0
    await page.goto('about:blank')
    await page.goto(started.verification_uri_complete)
    await expect(sheet.getByRole('heading', { name: 'Connect Claude Code?' })).toBeVisible()
    await shot('approve')
    await check(`${tag}: the link opens the review once, approves nothing, and no server sees the code`, async () => {
      assert.equal((await poll(started.api_key)).error, 'authorization_pending')
      assert.equal(requested.filter(url => url === '/api/connect/lookup').length, 1)
      assert.ok(!requested.some(url => url.replace('-', '').includes(started.user_code.replace('-', '')) || url === '/api/connect/approve'), requested.join(' '))
      await expect(sheet).toContainText('It will read your files and send drafts you approve.')
      await expect(sheet).toContainText('Connect only if you just asked this agent to connect.')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways')
    })
    await button('Connect').click()
    await expect(sheet).toHaveCount(0)
    await check(`${tag}: Connect approves, names the agent and its access, and lists it`, async () => {
      await expect(page.getByRole('status')).toHaveText('Claude Code is connected · Can send drafts.')
      assert.equal((await poll(started.api_key)).role, 'drafter')
      await expect(button('Claude Code')).toBeVisible()
    })
    await shot('connected')
    await page.goto('about:blank')
    await page.goto(started.verification_uri_complete)
    await check(`${tag}: a spent link says so and opens nothing`, async () => {
      await expect(page.getByRole('alert')).toHaveText('That code is wrong or has expired. Check it, or ask your agent for a new one.')
      await expect(sheet).toHaveCount(0)
    })
    await shot('spent-link')

    // Create a key: no way out while saving, and the shown key is never lost by accident.
    await button('Create a key').click()
    await page.getByLabel('Name', { exact: true }).fill('Nightly digest')
    await expect(sheet).toContainText('It will read every file in your account.')
    await shot('create-key')
    let release
    hold = new Promise(resolve => { release = resolve })
    await button('Create key').click()
    await check(`${tag}: the sheet cannot close while the key is being made`, async () => {
      await page.keyboard.press('Escape')
      await sheet.getByRole('button', { name: 'Close' }).click()
      await page.waitForTimeout(300)
      await expect(sheet.getByRole('heading', { name: 'Create a key' })).toBeVisible()
    })
    release()
    hold = null
    const key = page.getByLabel('Key', { exact: true })
    await expect(key).toHaveValue(/^ak_/)
    await shot('key')
    await check(`${tag}: closing after the key shows asks first, and Cancel keeps it`, async () => {
      for (const leave of [() => page.keyboard.press('Escape'), () => sheet.getByRole('button', { name: 'Close', exact: true }).click()]) {
        await leave()
        await expect(page.getByText('Close without saving the key?')).toBeVisible()
        if (leave.toString().includes('Escape')) await shot('leave-key')
        await button('Cancel').click()
        await expect(page.getByText('Close without saving the key?')).toHaveCount(0)
        await expect(key).toHaveValue(/^ak_/)
      }
    })
    await check(`${tag}: Escape on the question keeps the key`, async () => {
      await page.keyboard.press('Escape')
      await expect(page.getByText('Close without saving the key?')).toBeVisible()
      await page.waitForTimeout(300)
      await page.keyboard.press('Escape')
      await expect(page.getByText('Close without saving the key?')).toHaveCount(0)
      await expect(key).toHaveValue(/^ak_/)
    })
    await button('I saved my key').click()
    await expect(sheet).toHaveCount(0)
    await expect(button('Nightly digest')).toBeVisible()

    // A product's own guide, account line, question and list.
    freshAccount(`${origin}/connect?theme=${theme}&custom=1`)
    const publisher = await post('/api/connect/start', { name: 'Codex', role: 'publisher' })
    await page.goto(`${origin}/connect?theme=${theme}&custom=1`)
    await shot('custom-panel')
    requested.length = 0
    await page.goto('about:blank')
    await page.goto(publisher.verification_uri_complete)
    await expect(sheet).toContainText('Fieldnote account rowan@example.com')
    await check(`${tag}: starts at the access asked for, and waits for the product's question`, async () => {
      await expect(sheet).toContainText('Posts go live without your review.')
      await expect(button('Connect')).toBeDisabled()
    })
    await check(`${tag}: what the access allows stands above the question and stays in view in a short window`, async () => {
      const size = page.viewportSize(), notice = sheet.getByText('Posts go live without your review.')
      await page.setViewportSize({ width: phone ? 390 : 1280, height: 420 })
      const [above, asked] = await Promise.all([notice, page.getByLabel('Public name')].map(item => item.boundingBox()))
      assert.ok(above.y < asked.y, 'the question comes first')
      await sheet.evaluate(node => node.scrollTo(0, node.scrollHeight))
      assert.ok(await sheet.evaluate(node => node.scrollTop > 0), 'nothing scrolled')
      assert.ok(await notice.evaluate(node => { const box = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) }), 'the notice is out of view or covered')
      await shot('custom-short')
      await page.setViewportSize(size)
    })
    await page.getByLabel('Public name').fill('atlas')
    await button('Connect').click()
    await check(`${tag}: a refused answer says why, waits for another and stays unapproved`, async () => {
      await expect(sheet.getByRole('alert')).toHaveText('atlas is taken. Choose another name.')
      await expect(button('Connect')).toBeDisabled()
      assert.equal((await poll(publisher.api_key)).error, 'authorization_pending')
    })
    await shot('custom-refused')
    await page.getByLabel('Public name').fill('codex-notes')
    await button('Connect').click()
    await check(`${tag}: the product hears of the change and the panel reads no list`, async () => {
      await expect(page.getByText('Connections changed 1 times.')).toBeVisible()
      assert.equal((await poll(publisher.api_key)).role, 'publisher')
      assert.ok(!requested.includes('/api/agent-access'))
    })

    await page.goto(`${origin}/?theme=${theme}&view=team`)
    await shot('team')
    await context.close()
  }

  // What the reader opened stays put while an earlier picture loads; without the call the chat runs to its end.
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
  const moved = async query => {
    await page.goto(`${origin}/?view=scroll${query}`)
    const open = page.getByRole('button', { name: 'Open report' })
    const before = (await open.boundingBox()).y
    await open.click()
    await page.getByText('An earlier picture').waitFor({ state: 'attached' })
    await page.waitForTimeout(200)
    return (await open.boundingBox()).y - before
  }
  await check('an opened file keeps its place while earlier content loads, until the reader scrolls', async () => {
    const held = await moved('&hold=1')
    assert.ok(Math.abs(held) < 1, `it moved ${held}px`)
    await expect(page.locator('[data-following]')).toHaveAttribute('data-following', 'false')
    const loose = await moved('')
    assert.ok(Math.abs(loose) > 100, `without the call it moved only ${loose}px`)
  })
} finally {
  await browser.close()
  server.close()
}

assert.deepEqual(browserErrors, [])
await writeFile(path.join(output, 'report.json'), `${JSON.stringify({ checks, shots }, null, 2)}\n`)
console.log(`${checks.length} checks passed; ${shots.length} screenshots in ${output}`)
