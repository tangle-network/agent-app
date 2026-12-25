// Proof only: the stories the two changes touch, light and dark, at 1440 and 390, in three states, and a short film of each
// change. "violet" is both changes, "hand" the approval change alone (proof/hand.tar has its theme), "main" is main with its
// own install (proof/main.tar).
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'
import { measure, print } from './violet-lib.mjs'

const started = Date.now(), log = (says) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${says}`)
const work = mkdtempSync(join(tmpdir(), 'marks-')), shots = join(work, 'shots'), films = join(work, 'films')
mkdirSync(shots); mkdirSync(films)
const failures = [], facts = []
const card = ['card', 'Chat/ToolCallCard', 'awaiting-approval'], several = ['dock-several', 'Chat/Hub approvals', 'several-waiting']
const settings = ['settings', 'Settings/Settings page', 'team'], email = ['email', 'Proof/Violet', 'email']
const all = [card, several, settings, email,
  ['dock-github', 'Chat/Hub approvals', 'pull-request-dock'], ['dock-unknown', 'Chat/Hub approvals', 'may-have-run'],
  ['list', 'Chat/Hub approvals', 'approvals-list'], ['apps', 'Proof/Approval marks', 'apps'], ['run-panel', 'ChatControls/RunDrillIn', 'running-empty'],
  ['mission-lane', 'ChatControls/MissionActivityLane', 'timeline-expanded'], ['mission-panel', 'ChatControls/AgentActivityPanel', 'populated']]
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' }
const browser = await chromium.launch()
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The approval marks on the page: hands, amber words, the panel's edge, and how the approve button's label breaks. */
const marks = () => {
  const probe = document.body.appendChild(document.createElement('i')), color = (value) => { probe.style.color = value; return getComputedStyle(probe).color }
  const ambers = [color('var(--surface-warning-text)'), color('light-dark(#8f5f2c, #d5ac7a)')]
  probe.remove()
  const dock = document.querySelector('[data-hub-approval-dock]')
  const approve = [...document.querySelectorAll('button')].find((button) => /^Approve/.test(button.textContent.trim()))
  return {
    hands: document.querySelectorAll('[data-needs-you]').length,
    amber: [...document.querySelectorAll('#storybook-root *')].filter((el) => ambers.includes(getComputedStyle(el).color) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((el) => el.textContent.trim().slice(0, 40)).slice(0, 6),
    dockEdge: dock && getComputedStyle(dock).borderTopColor, approveHeight: approve?.getBoundingClientRect().height ?? null,
  }
}
async function site(label) {
  const folder = join(work, label)
  execFileSync('pnpm', ['exec', 'storybook', 'build', '--quiet', '--disable-telemetry', '-o', folder], { stdio: ['ignore', 'ignore', 'inherit'] })
  log(label + ' built')
  const server = createServer((request, response) => {
    const path = join(folder, normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
    if (!path.startsWith(folder) || !existsSync(path) || !statSync(path).isFile()) { response.writeHead(404); return response.end() }
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' })
    createReadStream(path).pipe(response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const entries = Object.values(JSON.parse(readFileSync(join(folder, 'index.json'), 'utf8')).entries)
  return { label, address([name, title, story], theme) {
    const entry = entries.find((item) => item.title === title && item.id.endsWith('--' + story))
    if (!entry) throw Error(`${label}: no story for ${name}`)
    return `http://127.0.0.1:${server.address().port}/iframe.html?id=${entry.id}&viewMode=story&globals=agentTheme:agent-${theme}`
  } }
}
async function capture(from, wanted) {
  const jobs = wanted.flatMap((story) => ['light', 'dark'].flatMap((theme) => [1440, 390].map((width) => ({ story, theme, width }))))
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { story, theme, width } = job, shot = `${from.label}-${story[0]}-${width}-${theme}`
      const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce' })
      try {
        const page = await context.newPage()
        await page.goto(from.address(story, theme), { waitUntil: 'networkidle' })
        await page.locator('#storybook-root > *').first().waitFor()
        await page.waitForTimeout(250)
        if (story[0] === 'mission-panel') await page.locator('button').filter({ hasText: /researcher/ }).first().click().catch(() => {})
        await page.screenshot({ path: join(shots, shot + '.png'), fullPage: true })
        facts.push({ shot, ...(await page.evaluate(measure)), ...(await page.evaluate(marks)) })
      } catch (error) { failures.push(`${shot}: ${error.message.split('\n')[0]}`) } finally { await context.close() }
    }
  }))
  log(from.label + ' pictured')
}

/** Frames as the browser paints them, with the time each one stays; ffmpeg makes the film from them afterwards. */
async function film(name, act) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await context.newPage()
  const cdp = await context.newCDPSession(page), frames = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    if (!frames.length || metadata.timestamp - frames.at(-1).at >= 0.08) frames.push({ at: metadata.timestamp, data })
    else frames.at(-1).data = data
  })
  /** A pointer people can see, and a line that says which state this is. */
  const dress = (says) => page.evaluate((words) => {
    const dot = Object.assign(document.createElement('div'), { id: 'film-pointer' })
    dot.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:18px;height:18px;margin:-9px;border-radius:50%;background:rgb(128 128 128/.55);border:2px solid #fff;box-shadow:0 0 0 1px rgb(0 0 0/.4);pointer-events:none'
    addEventListener('mousemove', (event) => { dot.style.transform = `translate(${event.clientX}px,${event.clientY}px)` })
    document.body.append(dot)
    if (!words) return
    const line = Object.assign(document.createElement('div'), { textContent: words })
    line.style.cssText = 'position:fixed;z-index:99998;left:24px;bottom:24px;padding:8px 14px;border-radius:8px;background:#212227;color:#fff;font:600 18px system-ui'
    document.body.append(line)
  }, says)
  const point = async (target) => { const box = await target.boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 }); await pause(500) }
  try {
    await act({ page, dress, point, begin: () => cdp.send('Page.startScreencast', { format: 'jpeg', quality: 82, everyNthFrame: 2 }) })
    await cdp.send('Page.stopScreencast')
    const end = Date.now() / 1000, folder = join(work, 'film-' + name)
    mkdirSync(folder)
    const lines = frames.map((frame, n) => {
      writeFileSync(join(folder, `${String(n).padStart(4, '0')}.jpg`), Buffer.from(frame.data, 'base64'))
      return `file '${String(n).padStart(4, '0')}.jpg'\nduration ${Math.max(0.04, (frames[n + 1]?.at ?? end) - frame.at).toFixed(3)}`
    })
    writeFileSync(join(folder, 'frames.txt'), lines.join('\n') + `\nfile '${String(frames.length - 1).padStart(4, '0')}.jpg'\n`)
    execFileSync('tar', ['-C', folder, '-cf', join(films, name + '.tar.png'), '.'])
    log(`film ${name}: ${frames.length} frames, ${(end - frames[0].at).toFixed(1)} s`)
  } catch (error) { failures.push(`film ${name}: ${error.message.split('\n')[0]}`) } finally { await context.close() }
}

// Three parts that do not need each other run side by side: "after", "before" (main) and "films".
const part = process.argv[2]
if (part === 'after' || part === 'films') {
const violet = await site('violet')
if (part === 'after') await capture(violet, [card, several, settings, email, ['dark-buttons', 'Proof/Violet', 'dark-buttons']])
execFileSync('tar', ['-xf', 'proof/hand.tar'])
const hand = await site('hand')
if (part === 'after') await capture(hand, all)
else {
await film('hand', async ({ page, dress, point, begin }) => {
  await page.goto(hand.address(several, 'light'), { waitUntil: 'networkidle' })
  await dress()
  await begin()
  await pause(2_500)
  const row = page.locator('[data-hub-approval-dock-row]').first()
  await point(row); await row.click(); await pause(2_000)
  const approve = page.getByRole('button', { name: 'Approve', exact: true })
  await point(approve); await approve.click(); await pause(4_500)
  await pause(1_500)
})
await film('violet', async ({ page, dress, point, begin }) => {
  const show = async (from, story, theme, words) => {
    await page.goto(from.address(story, theme), { waitUntil: 'networkidle' })
    await dress(words)
    await point(page.getByRole('button', { name: story === settings ? /Invite|Send|Create/ : /^Approve/ }).first()).catch(() => {})
    await pause(1_700)
  }
  await page.goto(hand.address(card, 'light'), { waitUntil: 'networkidle' })
  await begin()
  await show(hand, card, 'light', 'Before'); await show(violet, card, 'light', 'After')
  await show(hand, settings, 'light', 'Before'); await show(violet, settings, 'light', 'After')
  await show(violet, settings, 'dark', 'After, dark: unchanged')
})
}
} else if (part === 'before') {
execFileSync('tar', ['-xf', 'proof/main.tar'])
execFileSync('pnpm', ['install', '--frozen-lockfile'], { stdio: ['ignore', 'ignore', 'inherit'] })
log('installed as main is')
await capture(await site('main'), all)
} else throw Error('Say which part: after, before or films')
await browser.close()
for (const failure of failures) console.log('FAILED ' + failure)
for (const fact of facts.sort((a, b) => a.shot.localeCompare(b.shot))) console.log('FACT ' + JSON.stringify(fact))
print(films)
print(shots)
// The servers keep this process alive, and leaving before the pipe is empty would cut the pictures off.
process.stdout.write('ALL PRINTED\n', () => process.exit(failures.length ? 1 : 0))
