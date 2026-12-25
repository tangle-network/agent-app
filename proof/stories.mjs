// Proof only: the approval stories and a settings page, light and dark, at 1440 and 390, in three states. "hand" has both
// changes, "violet" the one-violet change alone, "main" neither, with its own install. proof/main.tar holds main's files.
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'
import { measure, print } from './violet-lib.mjs'

const started = Date.now(), log = (says) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${says}`)
const work = mkdtempSync(join(tmpdir(), 'marks-')), shots = join(work, 'shots')
mkdirSync(shots)
const failures = [], facts = []
const stories = [
  ['card', 'Chat/ToolCallCard', 'awaiting-approval'], ['dock-github', 'Chat/Hub approvals', 'pull-request-dock'],
  ['dock-several', 'Chat/Hub approvals', 'several-waiting'], ['list', 'Chat/Hub approvals', 'approvals-list'],
  ['run-panel', 'ChatControls/RunDrillIn', 'running-empty'], ['mission-panel', 'ChatControls/AgentActivityPanel', 'populated'],
]
const settings = ['settings', 'Settings/Settings page', 'team']
const email = ['email', 'Proof/Violet', 'email']
const more = [
  ['card-readonly', 'Chat/ToolCallCard', 'awaiting-approval-read-only'], ['card-variants', 'Chat/ToolCallCard', 'variants'],
  ['dock-gmail', 'Chat/Hub approvals', 'email-dock'], ['dock-unknown', 'Chat/Hub approvals', 'may-have-run'],
  ['mission-lane', 'ChatControls/MissionActivityLane', 'timeline-expanded'],
  ['apps', 'Proof/Approval marks', 'apps'], ['others', 'Proof/Approval marks', 'others'],
]
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' }
const browser = await chromium.launch()

/** The approval marks on the page: hands, amber words, the panel's edge, and how the approve button's label breaks. */
const marks = () => {
  const probe = document.body.appendChild(document.createElement('i'))
  probe.style.color = 'var(--surface-warning-text)'
  const amber = getComputedStyle(probe).color
  probe.remove()
  const dock = document.querySelector('[data-hub-approval-dock]')
  const approve = [...document.querySelectorAll('button')].find((button) => /^Approve/.test(button.textContent.trim()))
  return {
    hands: document.querySelectorAll('[data-needs-you]').length,
    amber: [...document.querySelectorAll('#storybook-root *')].filter((el) => getComputedStyle(el).color === amber && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((el) => el.textContent.trim().slice(0, 40)).slice(0, 6),
    dockEdge: dock && getComputedStyle(dock).borderTopColor, approveHeight: approve?.getBoundingClientRect().height ?? null,
  }
}
async function capture(label, wanted) {
  const site = join(work, label)
  execFileSync('pnpm', ['exec', 'storybook', 'build', '--quiet', '--disable-telemetry', '-o', site], { stdio: ['ignore', 'ignore', 'inherit'] })
  log(label + ' built')
  const server = createServer((request, response) => {
    const path = join(site, normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
    if (!path.startsWith(site) || !existsSync(path) || !statSync(path).isFile()) { response.writeHead(404); return response.end() }
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' })
    createReadStream(path).pipe(response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const entries = Object.values(JSON.parse(readFileSync(join(site, 'index.json'), 'utf8')).entries)
  const jobs = wanted.flatMap(([name, title, story]) => {
    const entry = entries.find((item) => item.title === title && item.id.endsWith('--' + story))
    if (!entry) { failures.push(`${label}: no story for ${name}`); return [] }
    return ['light', 'dark'].flatMap((theme) => [1440, 390].map((width) => ({ name, id: entry.id, theme, width })))
  })
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { name, id, theme, width } = job, shot = `${label}-${name}-${width}-${theme}`
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce' })
      try {
        const page = await context.newPage()
        await page.goto(`${origin}/iframe.html?id=${id}&viewMode=story&globals=agentTheme:agent-${theme}`, { waitUntil: 'networkidle' })
        await page.locator('#storybook-root > *').first().waitFor()
        await page.waitForTimeout(250)
        if (name === 'mission-panel') await page.locator('button').filter({ hasText: /researcher/ }).first().click().catch(() => {})
        await page.screenshot({ path: join(shots, shot + '.png'), fullPage: true })
        facts.push({ shot, ...(await page.evaluate(measure)), ...(await page.evaluate(marks)) })
      } catch (error) { failures.push(`${shot}: ${error.message.split('\n')[0]}`) } finally { await context.close() }
    }
  }))
  server.close()
  log(label + ' pictured')
}
const step = (name, command, args) => { execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'], maxBuffer: 1 << 28 }); log(name) }
step('installed', 'pnpm', ['install', '--no-frozen-lockfile'])
step('theme written', 'node', ['src/theme/build.mjs', '--write'])
await capture('hand', [...stories, ...more])
step('approval change taken out', 'tar', ['-xf', 'proof/main.tar', 'src/web-react', 'src/hub-approvals-react', 'src/stories/chat/ToolCallCard.stories.tsx'])
await capture('violet', [...stories, settings, email, ['dark-buttons', 'Proof/Violet', 'dark-buttons']])
step('violet change taken out', 'tar', ['-xf', 'proof/main.tar'])
step('installed as main is', 'pnpm', ['install', '--frozen-lockfile'])
await capture('main', [stories[0], stories[1], settings, email])
await browser.close()
for (const failure of failures) console.log('FAILED ' + failure)
for (const fact of facts.sort((a, b) => a.shot.localeCompare(b.shot))) console.log('FACT ' + JSON.stringify(fact))
print(shots)
process.exitCode = failures.length ? 1 : 0
