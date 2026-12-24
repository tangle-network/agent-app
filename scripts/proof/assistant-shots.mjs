// Pictures of the assistant's stories, for the pull request. Runs on a gate, in
// a proof commit that no branch holds: storybook-static must be built already.
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'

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

const wanted = [
  ['cards', 'assistant-proposalcard--all-cards'],
  ['dock-page', 'assistant-dock--dock-for-one-page'],
  ['dock-default', 'assistant-dock--dock-expanded'],
  ['dock-closed', 'assistant-dock--dock-collapsed'],
]
const index = await (await fetch(`${base}/index.json`)).json()
const known = Object.keys(index.entries).filter((id) => id.startsWith('assistant'))
console.log(known.join('\n'))

const browser = await chromium.launch()
for (const [name, id] of wanted) {
  const story = known.find((k) => k === id) ?? known.find((k) => k.endsWith(id.split('--')[1]))
  if (!story) throw new Error(`no story ${id}`)
  for (const theme of ['light', 'dark']) {
    for (const [width, height] of [[1440, 1100], [390, 844]]) {
      const page = await browser.newPage({ viewport: { width, height } })
      await page.goto(`${base}/iframe.html?id=${story}&viewMode=story&globals=agentTheme:agent-${theme}`)
      await page.waitForLoadState('networkidle')
      await page.screenshot({ path: `${out}/${name}-${width}-${theme}.jpg`, quality: 85, fullPage: name === 'cards' })
      if (name === 'dock-page') {
        // The labelled toggle is what a closed panel leaves behind.
        await page.getByRole('button', { name: 'Close assistant' }).first().click()
        await page.getByRole('button', { name: 'Ask the assistant' }).waitFor()
        await page.screenshot({ path: `${out}/${name}-closed-${width}-${theme}.jpg`, quality: 85 })
      }
      await page.close()
    }
  }
}
await browser.close()
server.close()
