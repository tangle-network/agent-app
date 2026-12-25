// Makes a new chat project twice, without a pin on @pierre/diffs and with one at 1.7.3, builds each, and draws ui's and
// sandbox-ui's diff viewers in Chromium in both load orders. Each viewer is compared with itself drawn alone.
// usage: node scripts/proof/two-diffs/prove.mjs <output folder>
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const here = dirname(fileURLToPath(import.meta.url)), repo = resolve(here, '../../..'), out = resolve(process.argv[2])
mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'two-diffs-'))
const run = (cwd, ...args) => execFileSync('pnpm', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, CI: 'true' } })

function make(name, pin, port) {
  const project = join(scratch, name)
  execFileSync(process.execPath, [join(repo, 'create-agent-app/index.mjs'), project, '--name', name], { stdio: 'pipe' })
  const policy = join(project, 'pnpm-workspace.yaml'), text = readFileSync(policy, 'utf8')
  if (text.includes('@pierre/diffs')) throw new Error('The starter still pins @pierre/diffs')
  if (pin) writeFileSync(policy, text.replace('overrides:\n', `overrides:\n  '@pierre/diffs': ${pin}\n`))
  run(project, 'install', '--strict-peer-dependencies')
  const copies = readdirSync(join(project, 'node_modules/.pnpm')).filter(dir => dir.startsWith('@pierre+diffs@')).map(dir => dir.split('_')[0])
  let build = 'ok'
  try { run(project, 'build') } catch (error) { build = String(error.stdout ?? error).split('\n').filter(line => /MISSING|rror/.test(line)).slice(0, 4).join(' | ') }
  for (const file of ['diffs.html', 'diffs.tsx']) copyFileSync(join(here, file), join(project, 'web', file))
  copyFileSync(join(here, 'diffs.config.mjs'), join(project, 'diffs.config.mjs'))
  run(project, 'exec', 'vite', 'build', '--config', 'diffs.config.mjs')
  const server = spawn('pnpm', ['exec', 'vite', 'preview', '--config', 'diffs.config.mjs', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: project, stdio: 'ignore', detached: true })
  return { name, copies, build, server, url: `http://127.0.0.1:${port}/diffs.html` }
}

const orders = ['ui', 'code', 'sandbox', 'ui,code,sandbox', 'sandbox,ui,code']
const browser = await chromium.launch()
const canvas = await browser.newPage()
/** How many pixels of two pictures differ by more than a hair, or null where their sizes do. */
const differ = (a, b) => canvas.evaluate(async pair => {
  const [one, two] = await Promise.all(pair.map(async data => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob())
    const draw = new OffscreenCanvas(image.width, image.height).getContext('2d')
    draw.drawImage(image, 0, 0)
    return draw.getImageData(0, 0, image.width, image.height)
  }))
  if (one.width !== two.width || one.height !== two.height) return null
  let count = 0
  for (let i = 0; i < one.data.length; i += 4) if ([0, 1, 2].some(c => Math.abs(one.data[i + c] - two.data[i + c]) > 8)) count++
  return count
}, [a.toString('base64'), b.toString('base64')])

async function draw(project, theme, order) {
  const page = await browser.newPage({ viewport: { width: 940, height: 1500 } }), errors = [], shots = {}
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error' && !/favicon|404/.test(message.text())) errors.push(message.text()) })
  await page.goto(`${project.url}?order=${order}&theme=${theme}`)
  await page.waitForFunction(() => document.documentElement.dataset.done === 'yes', undefined, { timeout: 30_000 })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(600)
  const shot = name => page.locator('#' + name).screenshot({ animations: 'disabled' })
  for (const name of order.split(',')) shots[name] = await shot(name)
  const sheets = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('section')].map(box => [box.id,
    [...box.querySelectorAll('diffs-container')].map(host => [...host.shadowRoot.adoptedStyleSheets].some(sheet => [...sheet.cssRules].some(rule => rule.cssText.includes('diffs-search-match'))) ? '1.7.3' : '1.6.2')[0]])))
  let marks
  if (order.includes('code')) {
    await page.locator('#code').getByRole('button', { name: 'Find in this file' }).click()
    await page.locator('#code input').first().fill('total')
    await page.waitForFunction(() => (CSS.highlights.get('diffs-search-match')?.size ?? 0) > 3, undefined, { timeout: 10_000 })
    await page.waitForTimeout(400)
    marks = await page.evaluate(() => CSS.highlights.get('diffs-search-match').size)
    shots.search = await shot('code')
  }
  await page.close()
  return { shots, errors, sheets, marks }
}

const report = [], alone = {}
const projects = [make('no-pin', '', 4181), make('pin-173', '1.7.3', 4182)]
try {
  for (const { url } of projects) for (let tries = 0; ; tries++) {
    if (await fetch(url).then(answer => answer.ok, () => false)) break
    if (tries > 60) throw new Error('No preview at ' + url)
    await new Promise(done => setTimeout(done, 250))
  }
  for (const project of projects) {
    report.push(`== ${project.name}: installed ${project.copies.join(' and ')}; the project's own build: ${project.build}`)
    for (const theme of ['light', 'dark']) for (const order of orders) {
      const { shots, errors, sheets, marks } = await draw(project, theme, order), parts = []
      for (const [name, picture] of Object.entries(shots)) {
        writeFileSync(join(out, `${project.name}-${theme}-${order.replaceAll(',', '-')}--${name}.png`), picture)
        const key = [project.name, theme, name].join()
        // Drawn alone, ui's code reader registers the element itself, so its search is the right one to compare with.
        if (!order.includes(',')) alone[key] = picture
        else parts.push(`${name} ${await differ(alone[key], picture)} px`)
        const first = alone[['no-pin', theme, name].join()]
        if (project.name !== 'no-pin' && !order.includes(',')) parts.push(`${name} against no-pin ${await differ(first, picture)} px`)
      }
      report.push(`${theme} ${order}: styles ${JSON.stringify(sheets)}${marks ? `, ${marks} matches marked` : ''}; ${parts.length ? 'differs from alone: ' + parts.join(', ') : 'drawn'}; errors ${errors.length ? errors.slice(0, 2).join(' | ').slice(0, 300) : 'none'}`)
    }
  }
} finally {
  for (const { server } of projects) try { process.kill(-server.pid) } catch { /* It has ended. */ }
  await browser.close()
  writeFileSync(join(out, 'report.txt'), report.join('\n') + '\n')
  console.log(report.join('\n'))
}
