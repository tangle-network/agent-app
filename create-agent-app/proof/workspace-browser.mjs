// Real local Worker + D1 + packed browser assets. Never invokes a model or
// overrides a production handler. Run by the existing test:generated gate.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { proveStartup } from './startup.mjs'

const [projectArg, evidenceArg, flow] = process.argv.slice(2)
if (!projectArg || !evidenceArg) throw new Error('Usage: node workspace-browser.mjs <generated-project> <evidence-dir>')
const project = resolve(projectArg)
const evidence = resolve(evidenceArg)
const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))
const config = join(project, 'wrangler.workspace-proof.toml')
const vars = join(project, '.dev.vars')
const state = join(project, '.workspace-proof-state')
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const server = createServer()
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
const port = server.address().port
await new Promise((resolve) => server.close(resolve))
const origin = `http://127.0.0.1:${port}`
const email = 'workspace-proof@example.test'
const accountButton = { name: `Account for ${email.split('@')[0]}`, exact: true }
const password = randomBytes(24).toString('hex')
const authSecret = randomBytes(32).toString('hex')
const turnSecret = randomBytes(32).toString('hex')
const sensitiveValues = new Set([password, authSecret, turnSecret])
const failures = []
const recordings = []
let turnRequests = 0
let child
let browser
let workerOutput = ''
let phase = 'setup'
let proofFailure
const phases = []
const workerRuns = []

function markPhase(name) {
  phase = name
  phases.push({ phase, at: new Date().toISOString() })
}
function redact(value) {
  let text = String(value ?? '')
  for (const secret of sensitiveValues) if (secret) text = text.replaceAll(secret, '[redacted]')
  return text
    .replace(/["']?(?:authorization|set-cookie|cookie)["']?\s*[:=][^\r\n]*/gi, '[redacted authentication header]')
    .replace(/(["']?(?:password|token|secret|apiKey|access_token|sessionToken)["']?\s*[:=]\s*)(["'][^"'\r\n]*["']|[^\s,}]+)/gi, '$1[redacted]')
}
function errorDetails(error, depth = 0) {
  if (!error) return undefined
  return {
    name: error.name ?? typeof error,
    message: redact(error.message ?? error),
    ...(error.code ? { code: String(error.code) } : {}),
    ...(error.stack ? { stack: redact(error.stack) } : {}),
    ...(error.cause && depth < 3 ? { cause: errorDetails(error.cause, depth + 1) } : {}),
  }
}
function retainDiagnostics() {
  const path = join(evidence, 'workspace-worker-diagnostics.json')
  const result = {
    phase, failure: proofFailure, phases,
    workers: workerRuns.map(({ output, ...run }) => ({ ...run, outputTail: redact(output) })),
    modelTurnRequests: turnRequests,
  }
  try {
    writeFileSync(path, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
    if (proofFailure) console.error(JSON.stringify({ proof: 'generated-workspace-browser', phase, diagnostic: path, failure: proofFailure }))
  } catch (error) {
    console.error(JSON.stringify({ proof: 'generated-workspace-browser', phase, diagnosticRetentionFailure: errorDetails(error) }))
  }
}

function run(args) {
  const result = spawnSync(pnpm, args, { cwd: project, env: process.env, stdio: 'inherit', timeout: 180_000 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${pnpm} ${args.join(' ')}`)
}
async function stopWorker() {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return
  const current = child
  workerRuns.at(-1).stopRequestedAt = new Date().toISOString()
  const exited = new Promise((resolve) => current.once('exit', resolve))
  if (process.platform !== 'win32') process.kill(-current.pid, 'SIGTERM')
  else current.kill('SIGTERM')
  await Promise.race([exited, delay(5000)])
  if (current.exitCode === null && current.signalCode === null) {
    if (process.platform !== 'win32') process.kill(-current.pid, 'SIGKILL')
    else current.kill('SIGKILL')
    await exited
  }
  child = undefined
}
async function startWorker() {
  workerOutput = ''
  child = spawn(pnpm, ['exec', 'wrangler', 'dev', '--local', '--config', config, '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state], {
    cwd: project, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  })
  const run = { pid: child.pid, startedAt: new Date().toISOString(), phase, output: '', exitCode: null, signalCode: null }
  workerRuns.push(run)
  let spawnError
  child.once('error', (error) => { spawnError = error; run.spawnError = errorDetails(error) })
  child.once('exit', (exitCode, signalCode) => {
    Object.assign(run, { exitCode, signalCode, exitedAt: new Date().toISOString(), exitPhase: phase })
  })
  for (const output of [child.stdout, child.stderr]) output.on('data', (chunk) => {
    workerOutput = (workerOutput + chunk).slice(-8000)
    run.output = workerOutput
  })
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Worker exited (${child.exitCode}, signal ${child.signalCode})\n${redact(workerOutput)}`)
    try {
      if ((await fetch(`${origin}/api/auth/get-session`, { signal: AbortSignal.timeout(2000) })).ok) {
        run.readyAt = new Date().toISOString()
        return
      }
    }
    catch { /* Wait for the real build/Worker, never replace its responses. */ }
    await delay(250)
  }
  throw new Error(`Worker did not start\n${redact(workerOutput)}`)
}
async function pageInNewContext() {
  const viewport = { width: 1440, height: 960 }
  const context = await browser.newContext({ viewport, recordVideo: { dir: join(evidence, 'videos'), size: viewport } })
  const page = await context.newPage()
  const video = page.video()
  assert.ok(video, 'The generated workspace journey must retain its recording')
  recordings.push({ path: await video.path(), size: viewport })
  page.on('pageerror', (error) => failures.push(error.message))
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/chat' && request.method() === 'POST') turnRequests++
  })
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return url.origin === origin || url.protocol === 'data:' ? route.continue() : route.abort()
  })
  return { context, page }
}
async function signIn(page, signup) {
  if (signup) await page.getByRole('button', { name: 'No account? Sign up' }).click()
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
}
async function assertStyled(page) {
  const actual = await page.evaluate(() => ({
    background: getComputedStyle(document.body).backgroundColor,
    tokens: getComputedStyle(document.documentElement).getPropertyValue('--background').trim(),
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    stylesheets: document.styleSheets.length,
  }))
  assert.ok(actual.stylesheets > 0 && actual.tokens, 'Public styles and tokens must load')
  assert.notEqual(actual.background, 'rgba(0, 0, 0, 0)', 'Standalone body must not be transparent')
  assert.equal(actual.overflow, false, 'Workspace must fit the viewport')
  return actual
}

// Exercise the generated recorder twice, across an actual Worker restart. Each
// actor signs in through Better Auth and every action goes through the product.
async function reviewProof() {
  markPhase('review-accounts')
  const reviewerEmail = 'reviewer@example.test'
  const reviewerPassword = randomBytes(24).toString('hex')
  sensitiveValues.add(reviewerPassword)
  async function account(name, email, password) {
    const result = await fetch(origin + '/api/auth/sign-up/email', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ name, email, password }),
    })
    assert.equal(result.status, 200, 'Create local QA identity')
    const { user } = await result.json()
    assert.ok(user?.id)
    return user.id
  }
  const reviewerId = await account('Invoice desk', reviewerEmail, reviewerPassword)
  assert.notEqual(reviewerId, await account('Purchasing', email, password))
  await stopWorker()
  writeFileSync(vars, `BETTER_AUTH_SECRET=${authSecret}\nTURN_STREAM_AUTH_SECRET=${turnSecret}\nREVIEWER_USER_ID=${reviewerId}\nREVIEWER_NAME="Invoice desk"\n`, { mode: 0o600 })

  const runId = 'invoice-' + randomBytes(4).toString('hex')
  const receipts = join(state, 'journey')
  async function record(args) {
    await startWorker()
    const ready = await fetch(origin + '/api/health')
    assert.equal(ready.status, 200)
    const runner = spawn(process.execPath, [
      'journeys/review.mjs', '--case', 'journeys/review.example.json', '--webm', '--run', runId, ...args,
    ], { cwd: project, stdio: 'inherit', env: {
      ...process.env, JOURNEYS_BASE_URL: origin, JOURNEYS_OUT: join(evidence, 'review'),
      JOURNEYS_STATE_DIR: receipts, JOURNEY_AUTHOR_EMAIL: email, JOURNEY_AUTHOR_PASSWORD: password,
      JOURNEY_REVIEWER_EMAIL: reviewerEmail, JOURNEY_REVIEWER_PASSWORD: reviewerPassword,
    } })
    await new Promise((resolve, reject) => {
      runner.on('error', reject)
      runner.on('exit', code => code === 0 ? resolve() : reject(new Error('Generated review journey failed: ' + code)))
    })
    await stopWorker()
    return JSON.parse(readFileSync(join(receipts, runId + '.json'), 'utf8'))
  }
  markPhase('review-request-changes')
  const first = await record(['--until', 'changes'])
  assert.equal(first.checkpoint.completed.at(-1).leg, 'changes')
  markPhase('review-resume-after-restart')
  const final = await record(['--resume'])
  assert.equal(first.thread, final.thread)
  assert.equal(first.reviewId, final.reviewId)
  assert.ok(final.download)
  assert.equal(final.submissions[1], first.submissions[1])
  assert.equal(final.download, final.submissions[2])
  const steps = final.checkpoint.completed.map(s => s.leg)
  assert.deepEqual(steps, ['access', 'turn-1', 'turn-2', 'send', 'changes', 'revise', 'approve', 'download'])
  writeFileSync(join(evidence, 'review-proof.json'), JSON.stringify({
    runId, steps, source: 'Recorded sidecar output, local Worker and D1',
    modelCalls: 0, approvedDownloadSha256: final.download,
  }, null, 2) + '\n')
  markPhase('review-complete')
}

async function runProof() {
  mkdirSync(evidence, { recursive: true, mode: 0o700 })
  markPhase('local-configuration')
  // Only this throwaway generated project's local config is changed. No real
  // account, provider secret, production database, or hosted endpoint is used.
  if (flow === 'review') copyFileSync(new URL('./review-worker.mjs.in', import.meta.url), join(project, 'review-worker.mjs'))
  writeFileSync(config, readFileSync(join(project, 'wrangler.toml'), 'utf8')
    .replace('main = "src/worker.ts"', flow === 'review' ? 'main = "review-worker.mjs"' : 'main = "src/worker.ts"')
    .replace('REPLACE_WITH_D1_DATABASE_ID', '00000000-0000-0000-0000-000000000001')
    .replace('http://localhost:8787', origin))
  writeFileSync(vars, `BETTER_AUTH_SECRET=${authSecret}\n`, { mode: 0o600 })
  markPhase('local-migrations')
  run(['exec', 'wrangler', 'd1', 'migrations', 'apply', pkg.name, '--local', '--config', config, '--persist-to', state])
  markPhase('initial-worker-start')
  await startWorker()
  if (flow === 'review') return reviewProof()
  markPhase('missing-chat-key')
  const unavailable = await fetch(`${origin}/api/health`)
  assert.equal(unavailable.status, 503, 'sign-in can work while chat signing is unavailable')
  assert.equal((await unavailable.json()).chatLock, 'unavailable')
  markPhase('api-json-404s')
  for (const path of ['/api/not-a-route', '/v1/not-a-route']) {
    const response = await fetch(origin + path, { headers: { Accept: 'text/html' } })
    assert.equal(response.status, 404)
    assert.match(response.headers.get('content-type') ?? '', /application\/json/)
  }
  markPhase('browser-launch')
  browser = await chromium.launch({ headless: true })
  let { context, page } = await pageInNewContext()
  markPhase('browser-entry-recovery')
  const startup = await proveStartup(page, origin, evidence)
  markPhase('browser-signup')
  await signIn(page, true)
  await page.getByRole('heading', { name: 'What can we work on?', exact: true }).waitFor()
  markPhase('public-discovery')
  // Customer discovery and owner key issuance on the real generated Worker.
  for (const path of ['/llms.txt', '/llms-full.txt', '/agent-setup.md', '/agent-api.md', '/.well-known/tangle-agent.json']) {
    const response = await fetch(origin + path)
    assert.equal(response.status, 200, path)
    assert.ok(!response.headers.get('content-type')?.includes('text/html'), path)
  }
  const markdown = await fetch(origin, { headers: { accept: 'text/markdown' } })
  assert.match(markdown.headers.get('content-type') ?? '', /text\/markdown/)
  assert.match(markdown.headers.get('vary') ?? '', /Accept/)
  markPhase('owner-api-key-create')
  await page.getByRole('button', accountButton).press('Enter')
  await page.getByRole('menuitem', { name: 'API access', exact: true }).click()
  await page.getByRole('heading', { name: 'API access', exact: true }).waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes('gets its own capped key'), 'Manual owner-key onboarding must not advertise self-issued capped keys')
  await page.getByLabel('Name', { exact: true }).fill('Fresh external client proof')
  await page.getByRole('button', { name: 'Create key', exact: true }).click()
  const keyField = page.getByLabel('New API key', { exact: true })
  await keyField.waitFor()
  const localKey = await keyField.inputValue()
  sensitiveValues.add(localKey)
  markPhase('fresh-bearer-discovery')
  const operator = await fetch(`${origin}/api/operator/v1`, { headers: { authorization: `Bearer ${localKey}` } })
  assert.equal(operator.status, 200)
  const contract = await operator.json()
  assert.deepEqual(contract.principal.scopes, ['operator:read'])
  assert.ok(!contract.app.capabilities.includes('files.read'), 'Unconfigured bytes must not be advertised')
  await page.getByRole('button', { name: 'I’ve saved it', exact: true }).click()
  await page.screenshot({ path: join(evidence, 'workspace-api-access.png'), fullPage: true })
  markPhase('owner-api-key-revoke')
  await page.getByRole('button', { name: 'Revoke Fresh external client proof', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Key revoked' }).waitFor()
  assert.equal((await fetch(`${origin}/api/operator/v1`, { headers: { authorization: `Bearer ${localKey}` } })).status, 401)
  await page.getByRole('link', { name: 'New thread', exact: true }).click()

  await page.getByRole('heading', { name: 'What can we work on?', exact: true }).waitFor()
  markPhase('entry-desktop')
  const entryDesktop = await assertStyled(page)
  await page.screenshot({ path: join(evidence, 'workspace-entry-desktop.png'), fullPage: true })
  const initialViewport = page.viewportSize()
  assert.ok(initialViewport)
  markPhase('entry-mobile')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByRole('heading', { name: 'What can we work on?', exact: true }).waitFor()
  const entryGeometry = await page.getByRole('heading', { name: 'What can we work on?', exact: true }).boundingBox()
  assert.ok(entryGeometry && entryGeometry.width >= 330, 'Mobile entry must use the full workspace width')
  assert.ok(Math.abs(entryGeometry.x + entryGeometry.width / 2 - 195) <= 2, 'Mobile entry must be centered')
  const entryMobile = await assertStyled(page)
  await page.screenshot({ path: join(evidence, 'workspace-entry-mobile.png'), fullPage: true })
  await page.setViewportSize(initialViewport)
  markPhase('thread-create')
  const response = await page.request.post(`${origin}/api/threads`, { data: { firstMessage: 'Saved workspace proof' } })
  assert.equal(response.status(), 200)
  const { thread } = await response.json()
  const href = `/?threadId=${encodeURIComponent(thread.id)}`
  markPhase('history-navigation')
  await page.reload()
  await page.getByRole('link', { name: 'History', exact: true }).first().click()
  await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
  const historyUrl = page.url()
  const search = page.getByRole('searchbox', { name: 'Search sessions' })
  const historyReads = []
  const countHistoryRead = request => {
    if (new URL(request.url()).pathname === '/api/threads') historyReads.push(request.method())
  }
  page.on('request', countHistoryRead)
  await search.fill('no matching conversation')
  await page.getByText('No sessions match “no matching conversation”.', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Sort sessions' }).click()
  await page.getByRole('option', { name: 'Oldest' }).click()
  await search.fill('')
  await page.getByRole('link', { name: 'Saved workspace proof', exact: true }).last().waitFor()
  page.off('request', countHistoryRead)
  assert.deepEqual(historyReads, [])
  await page.getByRole('link', { name: 'Saved workspace proof', exact: true }).last().click()
  await page.waitForURL(`${origin}${href}`)
  await page.getByText('Send a message to continue this thread.', { exact: true }).waitFor()
  const desktop = await assertStyled(page)
  await page.screenshot({ path: join(evidence, 'workspace-desktop.png'), fullPage: true })
  markPhase('thread-url-reload')
  await page.reload()
  assert.equal(new URL(page.url()).searchParams.get('threadId'), thread.id)
  const saved = await page.request.get(`${origin}/api/threads/${encodeURIComponent(thread.id)}/messages`)
  assert.equal(saved.status(), 200)
  assert.equal((await saved.json()).thread.id, thread.id)
  await page.setViewportSize({ width: 390, height: 844 })
  markPhase('mobile-navigation')
  // The shared workspace menu (since @tangle-network/ui 12.0.8) names its phone opener and drawer itself.
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: 'Workspace navigation', exact: true })
  await drawer.getByRole('link', { name: 'New thread', exact: true }).waitFor()
  await drawer.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })
  await page.screenshot({ path: join(evidence, 'workspace-mobile-navigation.png'), fullPage: true })
  await drawer.getByRole('link', { name: 'History', exact: true }).click()
  await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
  const mobile = await assertStyled(page)
  await page.screenshot({ path: join(evidence, 'workspace-mobile.png'), fullPage: true })
  markPhase('mobile-account-menu')
  await page.getByRole('button', accountButton).click()
  await page.getByRole('menu').waitFor()
  assert.equal(await page.getByRole('menuitem', { name: /Settings$/ }).count(), 0, 'Apps without settings must omit the destination')
  await page.screenshot({ path: join(evidence, 'workspace-mobile-account.png'), fullPage: true })
  markPhase('sign-out')
  await page.getByRole('menuitem', { name: /Sign Out$/ }).click()
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
  assert.equal((await page.request.get(`${origin}/api/threads`)).status(), 401)
  await context.close()
  markPhase('worker-restart-stop')
  await stopWorker()
  writeFileSync(vars, `BETTER_AUTH_SECRET=${authSecret}\nTURN_STREAM_AUTH_SECRET=${turnSecret}\n`, { mode: 0o600 })
  markPhase('worker-restart-start')
  await startWorker()
  markPhase('signed-chat-read')
  const ready = await fetch(`${origin}/api/health`)
  assert.equal(ready.status, 200)
  assert.equal((await ready.json()).chatLock, 'ready')
  ;({ context, page } = await pageInNewContext())
  markPhase('fresh-browser-history-login')
  await page.goto(historyUrl)
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
  await signIn(page, false)
  await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
  assert.equal(page.url(), historyUrl, 'Sign-in must return to the requested History page')
  markPhase('persisted-thread-reopen')
  await page.getByRole('link', { name: 'Saved workspace proof', exact: true }).last().click()
  await page.waitForURL(`${origin}${href}`)
  const reopened = await page.request.get(`${origin}/api/threads/${encodeURIComponent(thread.id)}/messages`)
  assert.equal(reopened.status(), 200)
  assert.equal((await reopened.json()).thread.id, thread.id)
  await page.getByText('Send a message to continue this thread.', { exact: true }).waitFor()
  await page.screenshot({ path: join(evidence, 'workspace-reopened.png'), fullPage: true })
  await context.close()
  markPhase('final-assertions')
  assert.deepEqual(failures, [], 'Browser runtime errors')
  assert.equal(turnRequests, 0, 'Local persistence proof must make no model turn requests')
  const result = {
    node: process.version,
    browser: browser.version(),
    browserDriver: "repository-pinned Playwright Chromium, one browser",
    package: pkg.name,
    checks: ['public agent discovery', 'owner read-only key issuance', 'fresh bearer client discovery', 'key revocation', 'real signup', 'real cookie session', 'HTTP thread create', 'History navigation', 'thread URL reload', 'shared mobile drawer navigation', 'shared profile menu signout', 'fresh browser opens a protected History link, signs in and stays on History', 'fresh Worker process and browser login reopen the same D1 thread'],
    startup, entryDesktop, entryMobile, desktop, mobile, modelTurnRequests: turnRequests, recordings,
    unrun: ['hosted deployment', 'live model/sandbox turn', 'live mid-turn disconnect'],
    messagePersistence: 'Covered separately by the generated app e2e suite with its explicitly fake sandbox producer, not by this no-model browser proof.',
  }
  markPhase('complete')
  writeFileSync(join(evidence, 'workspace-proof.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result, null, 2))
}

try {
  await runProof()
} catch (error) {
  proofFailure = errorDetails(error)
  retainDiagnostics()
  const failure = new Error(proofFailure.message)
  failure.name = proofFailure.name
  failure.stack = proofFailure.stack
  throw failure
} finally {
  await browser?.close()
  await stopWorker()
  if (flow === 'review') rmSync(join(project, 'review-worker.mjs'), { force: true })
  for (const path of [config, vars, state]) rmSync(path, { recursive: true, force: true })
  if (recordings.length) writeFileSync(join(evidence, 'workspace-videos.json'), JSON.stringify({ recordings }, null, 2) + '\n')
  retainDiagnostics()
}
