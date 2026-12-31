// The private page of `/reach` as a person uses it: on a phone and a desk, in English and Spanish, with scripts turned off.
// Prints each picture as base64 between `PNG <name>` and `ENDPNG`. Run: node tests/browser/reach-page.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as playwright from 'playwright'
import { build } from 'tsup'

const root = resolve(import.meta.dirname, '../..')
const work = await mkdtemp(join(root, 'node_modules/.reach-'))
await build({ config: false, silent: true, entry: { reach: join(root, 'src/reach/index.ts'), d1: join(root, 'tests/launch-invariants/sqlite-d1.ts'), theme: join(root, 'src/theme/index.ts') }, outDir: work, format: ['esm'], outExtension: () => ({ js: '.mjs' }), skipNodeModulesBundle: true, dts: false })
const load = (name) => import(pathToFileURL(join(work, `${name}.mjs`)).href)
const { createReach, createReachPage, REACH_D1_SCHEMA_SQL } = await load('reach')
const { sqliteD1 } = await load('d1')
const { lightTheme, darkTheme } = await load('theme')

const files = new Map()
const objects = { put: async (key, bytes) => void files.set(key, bytes), delete: async (key) => void files.delete(key), get: async () => null, head: async () => null }
const answers = []
const themed = (primary, theme) => ({ ...theme, primary, ring: primary })
const apps = {
  en: { name: 'Books Agent', mark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h7a1 1 0 0 1 1 1v14H5a1 1 0 0 1-1-1zM20 5h-7a1 1 0 0 0-1 1v14h7a1 1 0 0 0 1-1z"/></svg>' },
  // Another app's own colors.
  es: { name: 'Obra', theme: { light: themed('24 80% 38%', lightTheme), dark: themed('24 80% 45%', darkTheme) } },
}
const { d1 } = sqliteD1(REACH_D1_SCHEMA_SQL)
let port = 0, sentUrl = ''
const reach = createReach({
  db: d1, objects, maxBytes: 2 * 1024 * 1024, linkUrl: (token) => `http://127.0.0.1:${port}/en/${token}`, canFile: async () => true, notify: async () => {},
  onAnswer: async (request, received) => void answers.push({ request, received }),
  senders: { email: { send: async (message) => { sentUrl = message.url; return { state: 'sent', providerId: 'm1' } } } },
})
const pages = Object.fromEntries(Object.entries(apps).map(([lang, app]) => [lang, createReachPage({ reach, ...app })]))
const server = createServer(async (incoming, outgoing) => {
  const chunks = []
  for await (const chunk of incoming) chunks.push(chunk)
  const url = `http://127.0.0.1:${port}${incoming.url}`, [, lang, token] = new URL(url).pathname.split('/')
  if (!pages[lang]) return void outgoing.writeHead(404).end()
  const response = await pages[lang](new Request(url, { method: incoming.method, headers: incoming.headers, ...incoming.method === 'POST' ? { body: Buffer.concat(chunks) } : {} }), token)
  outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
}).listen(0, '127.0.0.1')
await new Promise((done) => server.once('listening', done))
port = server.address().port

const words = {
  en: { from: 'Harbor Tax', title: 'Last year’s tax return', file: 'Your 2025 federal return', choice: 'How did you file?', options: ['Single', 'Married, jointly', 'Head of household'], done: 'Done, thank you', none: 'I don’t have this', part: 'knows you do not have the rest', late: 'already has an answer here', closed: 'This link is closed', send: 'Send' },
  es: { from: 'Construcciones Vega', title: 'Certificado de seguro vigente', file: 'Certificado de responsabilidad civil', choice: '¿Cubre a tus trabajadores?', options: ['Sí', 'No'], done: 'Listo, gracias', none: 'No lo tengo', part: 'sabe que no tienes lo demás', late: 'ya tiene una respuesta aquí', closed: 'Este enlace está cerrado', send: 'Enviar' },
}
const PDF = Buffer.from('%PDF-1.7\nlast year\n%%EOF')
async function send(lang) {
  const { from, title, file, choice, options } = words[lang]
  const drafted = await reach.draft({ workspaceId: 'ws', from, title, channel: 'email', record: { client: 'c1' }, person: { id: 'p1', name: 'Dana Ruiz', language: lang, addresses: { email: 'dana@example.com' } },
    asks: [{ id: 'doc', kind: 'file', label: file, accept: ['application/pdf', 'image/*'] }, { id: 'how', kind: 'choice', label: choice, options }] }, 'u1')
  const { request } = drafted.value
  await reach.approve(request, { contentHash: request.contentHash, by: 'u1' })
  return { request, url: sentUrl.replace('/en/', `/${lang}/`) }
}

const browser = await playwright.chromium.launch({ headless: true })
async function shoot(page, name) {
  const { wide, view } = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, view: innerWidth }))
  assert.ok(wide <= view, `${name} scrolls sideways: ${wide} > ${view}`)
  console.log(`PNG ${name}\n${(await page.screenshot({ fullPage: true })).toString('base64')}\nENDPNG`)
}
try {
  for (const [lang, width, scripts, colorScheme] of [['en', 390, false, 'light'], ['es', 390, false, 'light'], ['en', 1440, true, 'light'], ['es', 1440, true, 'dark']]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, javaScriptEnabled: scripts, colorScheme, deviceScaleFactor: width === 390 ? 2 : 1 })
    // `evaluate` still works with page scripts off, so the measure above is the same in both.
    const page = await context.newPage(), t = words[lang], name = (state) => `${lang}-${width}-${colorScheme}-${state}.png`, button = page.getByRole('button', { name: t.send, exact: true })
    const { request, url } = await send(lang)
    // The same page, left open in another tab.
    const other = await context.newPage()
    await other.goto(url)
    await page.goto(url)
    await shoot(page, name('open'))
    await page.locator('input[type=file]').setInputFiles({ name: 'return.pdf', mimeType: 'application/pdf', buffer: Buffer.from('MZ this is a program') })
    await page.getByLabel(t.options[0], { exact: true }).check()
    await button.click()
    await page.getByRole('alert').first().waitFor()
    await shoot(page, name('wrong-type'))
    await page.locator('input[type=file]').setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([PDF, Buffer.alloc(3 * 1024 * 1024)]) })
    await button.click()
    await page.locator('[role=alert]:visible').first().waitFor()
    await shoot(page, name('too-large'))
    if (scripts) await page.goto(url)
    await page.locator('input[type=file]').setInputFiles({ name: '2025 return.pdf', mimeType: 'application/pdf', buffer: PDF })
    await button.click()
    await page.getByRole('heading', { name: t.done }).waitFor()
    await shoot(page, name('saved'))
    assert.deepEqual(answers.at(-1).received.map((item) => item.askId).sort(), ['doc', 'how'])
    await other.getByLabel(t.options[1], { exact: true }).check()
    await other.getByRole('button', { name: t.send, exact: true }).click()
    await other.getByText(t.late).waitFor()
    await shoot(other, name('late'))
    await other.close()
    const part = await send(lang)
    await page.goto(part.url)
    await page.getByLabel(t.options[0], { exact: true }).check()
    await page.getByLabel(t.none, { exact: true }).check()
    await shoot(page, name('none'))
    await button.click()
    await page.getByText(t.part).waitFor()
    await shoot(page, name('part'))
    assert.equal(answers.at(-1).request.complete, false)
    const second = await send(lang)
    await page.goto(second.url)
    await page.locator('textarea[name=note]').fill('Something typed as it closed')
    await reach.close(second.request, 'u1')
    await button.click()
    await page.getByRole('heading', { name: t.closed }).waitFor()
    assert.ok((await page.content()).includes('Something typed as it closed'))
    await shoot(page, name('closed'))
    const third = await send(lang)
    await page.goto(third.url)
    await page.getByRole('link').click()
    await shoot(page, name('stop'))
    await page.getByRole('button').click()
    await page.getByRole('status').waitFor()
    await shoot(page, name('stopped'))
    // A stop holds for this address, so the next language asks again.
    await reach.allow({ workspaceId: 'ws', personId: 'p1', channel: 'email', address: 'dana@example.com', wording: 'Yes', source: 'test', at: Date.now() })
    assert.equal((await reach.get(request)).request.state, 'done')
    await context.close()
  }
  console.log('reach page: every state passed')
} finally {
  await browser.close()
  server.close()
  await rm(work, { recursive: true, force: true })
}
