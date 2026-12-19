// Before/after capture of ModelPicker account groups from the built Storybook (proof for the PR, not a test).
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

const root = 'storybook-static', out = process.env.PROOF_OUT ?? 'proof-shots'
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' }
const server = createServer(async (req, res) => {
  const path = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'))
  try { res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(await readFile(path)) }
  catch { res.writeHead(404).end() }
}).listen(6007)
const browser = await chromium.launch()
for (const [story, label] of [['accounts-ungrouped', 'before'], ['account-groups', 'after']]) {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await page.goto(`http://localhost:6007/iframe.html?id=chatcontrols-modelpicker--${story}&viewMode=story`)
    await page.waitForSelector('[data-agent-app-popover]', { timeout: 15000 })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${out}/${label}-${width}.png` })
    await page.close()
  }
}
await browser.close(); server.close()
console.log('captured', out)
