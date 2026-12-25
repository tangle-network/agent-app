// Where a card, its text and the turn's price start and end, for one pull request.
// Runs from the checkout's root on a gate: node <this file> <before|after>
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'

const when = process.argv[2]
const root = 'storybook-static'
const out = 'artifacts/shots'
mkdirSync(out, { recursive: true })
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const server = createServer((req, res) => {
  const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)))
  const file = path.startsWith(root) && existsSync(path) && statSync(path).isFile() ? path : null
  if (!file) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
}).listen(0)
const base = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch()
for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']]) {
  const page = await browser.newPage({ viewport: { width, height: 844 } })
  await page.goto(`${base}/iframe.html?id=assistant-panel--panel-with-proposal&viewMode=story&globals=agentTheme:agent-${theme}`)
  await page.waitForLoadState('networkidle')
  const prose = page.getByText('Slack isn’t connected yet').first()
  const title = page.locator('p.font-semibold').first()
  const price = page.getByText(/this turn$/).first()
  await title.waitFor()
  const edges = (box) => ({ left: Math.round(box.x), right: Math.round(box.x + box.width) })
  const card = title.locator('xpath=ancestor::div[contains(@class,"border")][1]')
  console.log(`EDGES ${when} ${width} ${theme} ${JSON.stringify({
    prose: edges(await prose.boundingBox()),
    card: edges(await card.boundingBox()),
    price: edges(await price.boundingBox()),
  })}`)
  await page.screenshot({ path: `${out}/${when}-${width}-${theme}.jpg`, quality: 85 })
  await page.close()
}
await browser.close()
server.close()
