// The generated business app in a real browser over a local Worker, D1 and R2:
// an owner makes a company and a second one, invites an editor by link, the
// editor adds a bill that does not add up, corrects it and adds it twice, and
// the owner stops the repeat and approves the bill. No model.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const [projectArg, evidenceArg] = process.argv.slice(2)
if (!projectArg || !evidenceArg) throw new Error('Usage: node work-browser.mjs <generated-project> <evidence-dir>')
const project = resolve(projectArg)
const evidence = resolve(evidenceArg)
mkdirSync(evidence, { recursive: true, mode: 0o700 })
const { name } = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))
const config = join(project, 'wrangler.work-proof.toml')
const vars = join(project, '.dev.vars')
const state = join(project, '.work-proof-state')
const probe = createServer()
await new Promise((done) => probe.listen(0, '127.0.0.1', done))
const { port } = probe.address()
await new Promise((done) => probe.close(done))
const origin = `http://127.0.0.1:${port}`
const password = randomBytes(24).toString('hex')

writeFileSync(config, readFileSync(join(project, 'wrangler.toml'), 'utf8')
  .replace('REPLACE_WITH_D1_DATABASE_ID', '00000000-0000-0000-0000-000000000001').replace('http://localhost:8787', origin))
writeFileSync(vars, `BETTER_AUTH_SECRET=${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
const migrated = spawnSync('pnpm', ['exec', 'wrangler', 'd1', 'migrations', 'apply', name, '--local', '--config', config, '--persist-to', state], { cwd: project, stdio: 'inherit', timeout: 180_000 })
assert.equal(migrated.status, 0, 'migrations')

let output = ''
const worker = spawn('pnpm', ['exec', 'wrangler', 'dev', '--local', '--config', config, '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state], {
  cwd: project, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
})
for (const stream of [worker.stdout, worker.stderr]) stream.on('data', (chunk) => { output = (output + chunk).slice(-6000) })
const failures = []
let browser
let owner

async function shot(page, file, viewport) {
  const before = page.viewportSize()
  if (viewport) await page.setViewportSize(viewport)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
  assert.equal(wide, false, `${file} must fit the screen`)
  await page.screenshot({ path: join(evidence, `${file}.png`), fullPage: true })
  if (viewport) await page.setViewportSize(before)
}
const PHONE = { width: 390, height: 844 }
const DESK = { width: 1440, height: 900 }
/** The same screen at a desk and on a phone. */
const both = async (page, file) => { await shot(page, file); await shot(page, `${file}-phone`, PHONE) }

async function signUp(email, address) {
  const context = await browser.newContext({ viewport: DESK })
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto(address)
  await page.getByRole('button', { name: 'No account? Sign up' }).click()
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  return page
}

/** The lines do not add up to the total. */
async function fillBill(page) {
  await page.getByRole('button', { name: 'Add a bill' }).click()
  await page.getByLabel('Supplier', { exact: true }).fill('Northside Paper')
  await page.getByLabel('Bill number', { exact: true }).fill('NP-104')
  await page.getByLabel('Due', { exact: true }).fill('2027-03-31')
  await page.getByLabel('Line 1, what it is for').fill('Paper')
  await page.getByLabel('Line 1, amount').fill('1,000.00')
  await page.getByLabel('Total on the bill').fill('1,240.00')
}

try {
  for (const deadline = Date.now() + 180_000; ;) {
    if (worker.exitCode !== null || Date.now() > deadline) throw new Error(`The Worker did not start\n${output}`)
    if (await fetch(`${origin}/api/auth/get-session`).then((response) => response.ok, () => false)) break
    await delay(300)
  }
  browser = await chromium.launch({ headless: true })

  owner = await signUp('owner@example.test', `${origin}/?view=work`)
  await owner.getByLabel('Company name').waitFor()
  await both(owner, 'work-first-use')
  await owner.getByLabel('Company name').fill('Oak Books')
  await owner.getByRole('button', { name: 'Make company' }).click()
  await owner.getByText('Nothing is open.').waitFor()
  await both(owner, 'work-empty')

  // The shared navigation switches company, and makes another once there is one.
  const open = (name) => owner.getByRole('button', { name: `Company: ${name}. Switch company` }).filter({ visible: true })
  await open('Oak Books').click()
  await owner.getByRole('link', { name: 'New company' }).click()
  await owner.getByLabel('Company name').fill('Pine Books')
  await owner.getByRole('button', { name: 'Make company' }).click()
  await owner.setViewportSize(PHONE)
  await open('Pine Books').click()
  await owner.getByRole('link', { name: 'Oak Books' }).waitFor()
  await shot(owner, 'work-switch-phone')
  await owner.getByRole('link', { name: 'Oak Books' }).click()
  await owner.setViewportSize(DESK)
  await open('Oak Books').click()
  await owner.getByRole('link', { name: 'Pine Books' }).waitFor()
  await shot(owner, 'work-switch')
  await owner.keyboard.press('Escape')
  await owner.getByRole('link', { name: 'People', exact: true }).first().click()
  await owner.getByRole('button', { name: /invite/i }).first().click()
  const dialog = owner.getByRole('alertdialog')
  await dialog.getByLabel(/email/i).fill('editor@example.test')
  await dialog.getByRole('button', { name: 'Create invite link' }).click()
  const link = await owner.getByRole('textbox', { name: /Invite link for/ }).inputValue()
  await shot(owner, 'work-invite-link')

  const editor = await signUp('editor@example.test', link)
  const accept = editor.getByRole('button', { name: 'Accept invitation' })
  await accept.waitFor()
  await shot(editor, 'work-invitation')
  await accept.click()
  // The page opens the company itself, or offers a button when it needs one more press.
  await editor.waitForURL(/view=work/, { timeout: 5000 }).catch(() => editor.getByRole('button', { name: /open/i }).click())
  await fillBill(editor)
  await editor.getByLabel(/The bill itself/).setInputFiles({ name: 'np-104.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample') })
  await shot(editor, 'work-add-bill', PHONE)
  await editor.getByRole('button', { name: 'Add it' }).click()
  await editor.getByText('The lines add up to 1000.00 USD, but the bill says 1240.00 USD.').first().waitFor()
  await editor.getByRole('link', { name: 'Open np-104.pdf' }).waitFor()
  await editor.getByText('Correct this bill, or ask the supplier for a new one', { exact: true }).waitFor()
  await both(editor, 'work-problem')
  await editor.getByRole('button', { name: 'Correct it' }).click()
  await editor.getByRole('button', { name: 'Add a line' }).click()
  await editor.getByLabel('Line 2, what it is for').fill('Delivery')
  await editor.getByLabel('Line 2, amount').fill('240')
  await editor.getByRole('button', { name: 'Save the correction' }).click()
  await editor.getByText('Someone who can approve has to act', { exact: false }).waitFor()
  assert.equal(await editor.getByRole('button', { name: 'Approve', exact: true }).count(), 0, 'An editor cannot approve')

  await editor.goto(`${origin}/?view=work`)
  await fillBill(editor)
  await editor.getByRole('button', { name: 'Add it' }).click()
  await editor.getByRole('link', { name: 'Open the other bill' }).waitFor()

  await owner.goto(`${origin}/?view=work`)
  const row = owner.getByRole('link', { name: /Approve: Payment of this bill/ })
  assert.match(await row.innerText(), /Northside Paper NP-104/)
  await both(owner, 'work-list')
  await row.click()
  await owner.getByText('Paying both would pay it twice.', { exact: false }).filter({ visible: true }).waitFor()
  assert.equal(await owner.getByRole('button', { name: 'Approve', exact: true }).isDisabled(), true, 'A bill that is on file twice cannot be approved')
  await both(owner, 'work-repeat')
  const bill = owner.url()
  await owner.getByRole('link', { name: 'Open the other bill' }).click()
  await owner.getByRole('button', { name: 'Stop this work' }).click()
  await owner.getByLabel('Why does it stop?').fill('Added twice')
  await owner.getByRole('button', { name: 'Stop this work' }).click()
  await owner.getByText('Cancelled', { exact: false }).first().waitFor()
  await owner.goto(bill)
  await owner.getByRole('button', { name: 'Approve', exact: true }).waitFor()
  assert.equal(await owner.getByRole('table').count(), 1, 'The figures show once')
  assert.equal(await owner.getByRole('link', { name: 'Open np-104.pdf' }).count(), 1, 'The file is with them')
  await both(owner, 'work-approve')
  await owner.getByRole('button', { name: 'Approve', exact: true }).click()
  await owner.getByText('2 lines add up to 1240.00 USD.').waitFor()
  await both(owner, 'work-done')
  // The editor was left on the repeat, which is stopped.
  await editor.goto(bill)
  await editor.getByText('Approved for payment', { exact: false }).first().waitFor()

  const stranger = await signUp('stranger@example.test', owner.url())
  await stranger.getByText('You are not in this company.', { exact: false }).waitFor()
  assert.deepEqual(failures, [], 'Browser errors')
  console.log(JSON.stringify({ proof: 'generated-work-browser', evidence, checks: ['company', 'second company and the shared switcher', 'invite by link', 'bill refused in words', 'correction', 'editor cannot approve', 'a repeat blocks and is stopped', 'figures once with the file', 'owner approves', 'checked result', 'stranger sees nothing'] }))
} catch (error) {
  await owner?.screenshot({ path: join(evidence, 'work-failure-owner.png'), fullPage: true }).catch(() => undefined)
  for (const [index, page] of (browser?.contexts() ?? []).flatMap((context) => context.pages()).entries()) {
    await page.screenshot({ path: join(evidence, `work-failure-${index}.png`), fullPage: true }).catch(() => undefined)
    console.error(`page ${index}: ${page.url()}\n${(await page.locator('body').innerText().catch(() => '')).slice(0, 1500)}`)
  }
  console.error(output.replace(/(password|token|secret|cookie)\S*/gi, '[redacted]'))
  throw error
} finally {
  await browser?.close()
  if (worker.exitCode === null) {
    process.kill(-worker.pid, 'SIGTERM')
    await Promise.race([new Promise((done) => worker.once('exit', done)), delay(5000)])
    if (worker.exitCode === null && worker.signalCode === null) process.kill(-worker.pid, 'SIGKILL')
  }
  for (const path of [config, vars, state]) rmSync(path, { recursive: true, force: true })
}
