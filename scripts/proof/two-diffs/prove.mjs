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
  const line = `  '@tangle-network/sandbox-ui>@pierre/diffs': 1.7.3\n`
  if (!text.includes(line)) throw new Error('The starter does not give sandbox-ui 1.7.3')
  if (!pin) writeFileSync(policy, text.replace(line, ''))
  run(project, 'install', '--strict-peer-dependencies')
  const copies = readdirSync(join(project, 'node_modules/.pnpm')).filter(dir => dir.startsWith('@pierre+diffs@')).map(dir => dir.split('_')[0])
  let build = 'ok'
  try { run(project, 'build') } catch (error) { build = String(error.stdout ?? error).split('\n').filter(line => /MISSING|rror/.test(line)).slice(0, 4).join(' | ') }
  for (const file of ['diffs.html', 'diffs.tsx']) copyFileSync(join(here, file), join(project, 'web', file))
  copyFileSync(join(here, 'diffs.config.mjs'), join(project, 'diffs.config.mjs'))
  run(project, 'exec', 'vite', 'build', '--config', 'diffs.config.mjs')
  const serve = (config, at) => spawn('pnpm', ['exec', 'vite', 'preview', '--config', config, '--host', '127.0.0.1', '--port', String(at), '--strictPort'], { cwd: project, stdio: 'ignore', detached: true })
  return { name, copies, build, servers: [serve('diffs.config.mjs', port), serve('vite.config.mjs', port + 10)], url: `http://127.0.0.1:${port}/diffs.html`, home: `http://127.0.0.1:${port + 10}/` }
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

/** The project's own first page, for somebody who is not signed in: is the form visible, and if not, what hides it? */
async function signInPage(project) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [], failed = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('requestfailed', request => failed.push(request.url()))
  await page.route('**/api/**', route => route.fulfill({ contentType: 'application/json', body: 'null' }))
  await page.goto(project.home)
  await page.locator('h1').waitFor({ state: 'attached', timeout: 20_000 })
  await page.waitForTimeout(2_000)
  const chain = await page.evaluate(() => {
    const all = []
    for (let at = document.querySelector('h1'); at; at = at.parentElement) {
      const style = getComputedStyle(at), { width, height, top } = at.getBoundingClientRect()
      all.push(`${at.tagName.toLowerCase()}${at.id ? '#' + at.id : ''} display ${style.display} visibility ${style.visibility} opacity ${style.opacity} size ${Math.round(width)}x${Math.round(height)} top ${Math.round(top)}`)
    }
    return all
  })
  const visible = await page.locator('h1').isVisible()
  const rules = visible ? [] : await page.evaluate(() => {
    const found = [], targets = [...document.querySelectorAll('html, body, #root, main, form, h1')]
    const walk = (list, where) => { for (const rule of list) {
      if (rule.selectorText && /hidden|none|0px|clip/.test(rule.style?.cssText ?? '')) {
        const hit = targets.find(node => { try { return node.matches(rule.selectorText) } catch { return false } })
        if (hit && /visibility: hidden|display: none|content-visibility|clip-path|clip:|width: (0|1px)|height: (0|1px)/.test(rule.style.cssText)) found.push(`${where} ${hit.tagName}: ${rule.cssText.slice(0, 260)}`)
      }
      if (rule.cssRules?.length) walk(rule.cssRules, where)
    } }
    for (const sheet of document.styleSheets) walk(sheet.cssRules, sheet.href ? sheet.href.split('/').at(-1) : 'inline')
    return found.slice(0, 12)
  })
  await page.screenshot({ path: join(out, `${project.name}-light-first-page.png`) })
  await page.close()
  return [`first page of ${project.name}: heading ${visible ? 'visible' : 'HIDDEN'}; errors ${errors.join(' | ') || 'none'}; failed requests ${failed.join(' ') || 'none'}`, ...(visible ? [] : [...chain, ...rules])].join('\n  ')
}

const report = [], alone = {}
const projects = [make('no-pin', '', 4181), make('pin-173', '1.7.3', 4182)]
try {
  for (const url of projects.flatMap(project => [project.url, project.home])) for (let tries = 0; ; tries++) {
    if (await fetch(url).then(answer => answer.ok, () => false)) break
    if (tries > 60) throw new Error('No preview at ' + url)
    await new Promise(done => setTimeout(done, 250))
  }
  for (const project of projects) {
    report.push(`== ${project.name}: installed ${project.copies.join(' and ')}; the project's own build: ${project.build}`)
    report.push(await signInPage(project).catch(error => 'first page: ' + error.message.slice(0, 400)))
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
  for (const server of projects.flatMap(({ servers }) => servers)) try { process.kill(-server.pid) } catch { /* It has ended. */ }
  await browser.close()
  writeFileSync(join(out, 'report.txt'), report.join('\n') + '\n')
  console.log(report.join('\n'))
}
