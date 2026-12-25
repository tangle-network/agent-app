// Proof only: builds the few stories the approval marks touch, then takes each one light and dark at 1440 and 390.
// The pictures leave the gate on stdout as base64 between two markers, since a gate keeps no files.
//
//   node proof/ui/capture-approval-marks.mjs <label>
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'

const label = process.argv[2] ?? 'after'
const started = Date.now()
const log = (message) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`)
const work = mkdtempSync(join(tmpdir(), 'marks-'))
const site = join(work, 'site')
const shots = join(work, 'shots')
mkdirSync(shots)

execFileSync('pnpm', ['exec', 'storybook', 'build', '--quiet', '--disable-telemetry', '-o', site], { stdio: ['ignore', 'ignore', 'inherit'] })
log('storybook built')
const index = JSON.parse(readFileSync(join(site, 'index.json'), 'utf8')).entries

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' }
const server = createServer((request, response) => {
  const path = join(site, normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
  if (!path.startsWith(site) || !existsSync(path) || !statSync(path).isFile()) { response.writeHead(404); return response.end() }
  response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' })
  createReadStream(path).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const wanted = [
  ['card', 'Chat/ToolCallCard', 'AwaitingApproval'],
  ['card-readonly', 'Chat/ToolCallCard', 'AwaitingApprovalReadOnly'],
  ['dock-github', 'Chat/Hub approvals', 'PullRequestDock'],
  ['dock-gmail', 'Chat/Hub approvals', 'EmailDock'],
  ['dock-several', 'Chat/Hub approvals', 'SeveralWaiting'],
  ['dock-unknown', 'Chat/Hub approvals', 'MayHaveRun'],
  ['list', 'Chat/Hub approvals', 'ApprovalsList'],
  ['run-panel', 'ChatControls/RunDrillIn', 'RunningEmpty'],
  ['mission-lane', 'ChatControls/MissionActivityLane', 'TimelineExpanded'],
  ['mission-panel', 'ChatControls/AgentActivityPanel', 'Populated'],
  ['apps', 'Proof/Approval marks', 'Apps'],
  ['others', 'Proof/Approval marks', 'Others'],
]
const entries = Object.values(index).filter((entry) => entry.type === 'story')
const find = (title, exportName) => entries.find((entry) => entry.title === title && (entry.exportName === exportName || entry.id.endsWith(`--${exportName.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`)))

const jobs = []
for (const [name, title, exportName] of wanted) {
  const entry = find(title, exportName)
  if (!entry) { log(`no story for ${name}`); continue }
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) jobs.push({ name, id: entry.id, theme, width })
}

const browser = await chromium.launch({ headless: true })
const facts = []
const failures = []
async function shoot({ name, id, theme, width }) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    await page.goto(`${origin}/iframe.html?id=${id}&viewMode=story&globals=agentTheme:agent-${theme}`, { waitUntil: 'networkidle' })
    await page.locator('#storybook-root > *').first().waitFor()
    await page.waitForTimeout(250)
    if (name === 'mission-panel') await page.locator('button').filter({ hasText: /researcher/ }).first().click().catch(() => {})
    await page.screenshot({ path: join(shots, `${label}-${name}-${width}-${theme}.png`), fullPage: true })
    facts.push({ shot: `${name}-${width}-${theme}`, ...(await page.evaluate(() => {
      const warning = getComputedStyle(document.documentElement).getPropertyValue('--surface-warning-text').trim()
      const probe = document.createElement('i'); probe.style.color = warning; document.body.append(probe)
      const amber = getComputedStyle(probe).color; probe.remove()
      const dock = document.querySelector('[data-hub-approval-dock]')
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        hands: document.querySelectorAll('[data-needs-you]').length,
        amberText: [...document.querySelectorAll('#storybook-root *')].filter((el) => getComputedStyle(el).color === amber && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((el) => `${el.className?.baseVal ?? el.className}`.slice(0, 60) + ' | ' + el.textContent.trim().slice(0, 40)).slice(0, 6),
        dockBorder: dock ? getComputedStyle(dock).borderTopColor : null,
      }
    })) })
  } catch (error) { failures.push(`${name}-${width}-${theme}: ${error.message.split('\n')[0]}`) } finally { await context.close() }
}
const queue = [...jobs]
await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await shoot(queue.shift()) }))
await browser.close()
server.close()
log(`${facts.length} pictures, ${failures.length} failures`)
for (const failure of failures) console.log(`FAILED ${failure}`)
for (const fact of facts.sort((a, b) => a.shot.localeCompare(b.shot))) console.log(`FACT ${JSON.stringify(fact)}`)
console.log(`files ${readdirSync(shots).length}`)
const archive = execFileSync('tar', ['-C', shots, '-cz', '.'], { maxBuffer: 1 << 28 }).toString('base64')
console.log('-----BEGIN SHOTS-----')
for (let at = 0; at < archive.length; at += 4000) console.log(archive.slice(at, at + 4000))
console.log('-----END SHOTS-----')
process.exitCode = failures.length ? 1 : 0
