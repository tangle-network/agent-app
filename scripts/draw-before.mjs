// Draws the plans screen as it is on this commit, from its own stories, and prints the pictures into the log.
//   node scripts/draw-before.mjs <built storybook>
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const root = path.resolve(process.argv[2])
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' }
const server = createServer(async (request, response) => {
  const file = path.join(root, path.normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
  const body = file.startsWith(root + path.sep) ? await readFile(file).catch(() => null) : null
  response.writeHead(body ? 200 : 404, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(body ?? '')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch()
try {
  for (const width of [1440, 390]) for (const story of ['first-connection', 'with-personal-and-workspace-plans']) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: 'light' })
    await page.goto(`http://127.0.0.1:${server.address().port}/iframe.html?viewMode=story&id=settings-model-subscriptions--${story}`)
    await page.getByRole('heading', { name: 'Model subscriptions' }).waitFor({ timeout: 20_000 })
    await page.evaluate(() => document.fonts.ready)
    const text = (await page.screenshot({ type: 'jpeg', quality: 88 })).toString('base64'), name = `before-${story}-${width}.jpg`
    for (let part = 0; part * 4_000 < text.length; part++) console.log(`@@FILE ${name} ${part} ${text.slice(part * 4_000, (part + 1) * 4_000)}`)
    console.log('DREW ' + name)
    await page.close()
  }
} finally {
  await browser.close()
  server.close()
}
