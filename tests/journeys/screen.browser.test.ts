import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPlants, defineJourneys, journeyRegistry, journeyRows, provePlants, readWalks, startJourney, writeTeardown, type JourneysConfig, type Plant, type PlantResult } from '../../src/journeys/index'

const hasChromium = existsSync(chromium.executablePath())

/** One page with nothing wrong, and room for every fault. */
const fixture = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
  *{box-sizing:border-box} body{margin:0;background:#111;color:#eee;font:16px/1.5 sans-serif} main{max-width:900px;margin:auto;padding:24px;display:grid;gap:24px}
  h1{font-size:32px;margin:0;text-align:center} p{margin:0} header{display:flex;gap:16px;align-items:center} header b{white-space:nowrap}
  button{min-height:44px;padding:0 16px;font:inherit;color:inherit;background:#3a3a3a;border:0;border-radius:8px} button:hover{background:#4a4a4a}
  #card{background:#1c1c1c;padding:16px;border-radius:12px;display:grid;gap:16px} #form{width:100%} textarea{width:100%;height:72px;padding:12px;font:inherit;color:inherit;background:#2a2a2a;border:1px solid #555}
  #name{overflow:hidden;white-space:nowrap;font-size:20px;line-height:1.6;width:max-content;padding-right:2px} #row{display:flex;gap:16px} #list{max-height:none} #said{color:#bbb}
</style><title>Fixture</title>
<main><header><b>Ann Lee</b> <span id="handle">Writes about trams</span></header><h1>Ask a question</h1>
<div id="card"><form id="form" onsubmit="return false"><textarea aria-label="Question"></textarea></form><div id="name">Judging query</div>
<div id="row"><button id="go" type="button" onclick="said.textContent='Saved your question'">Save it</button><button id="other" type="button">Cancel</button></div>
<p id="said">The last tram left at 9:41 PM on Tuesday from the harbour stop.</p></div>
<div id="list">${Array.from({ length: 60 }, (_, i) => `<p>Line ${i + 1} of the list goes on.</p>`).join('')}</div></main>`

/** Its heading is centred by the page around it, and it holds a page of its own. */
const framed = fixture.replace('<h1>', '<h1 style="justify-self:center;text-align:left">').replace('<p id="said">', `<iframe sandbox="allow-scripts" style="width:100%;height:200px;border:0" srcdoc="${`
<body style='background:#1c1c1c;color:#eee;font:16px sans-serif'><button style='min-height:44px;color:#eee;background:#3a3a3a;border:0' onclick='n.textContent=0'>Untangle</button> <p id='n'>9 crossings</p>`}"></iframe><p id="said">`)

/** A line that is still faint when the step ends, and as clear as the rest a moment later. */
const arriving = fixture.replace('</style>', '@keyframes in{0%,90%{opacity:.2}} #said{animation:in 1.8s}</style>')

const home = (page: Page) => page.goto('/')
const plants: Plant[] = [
  { id: 'cut-control', rule: 'cut-control', says: 'A button is cut', open: home, css: '#row{overflow:hidden;height:50px} #go{margin-top:12px}' },
  { id: 'cut-letters', rule: 'cut-letters', says: 'Tails are cut off', open: home, css: '#name{line-height:18px}' },
  { id: 'faint', rule: 'faint', says: 'Faint words', open: home, css: '#said{color:#555}' },
  { id: 'faded', rule: 'faint', says: 'A faded block', open: home, css: '#card{opacity:.4}' },
  { id: 'field', rule: 'field-order', says: 'A black field on a panel', open: home, css: 'textarea{background:#0a0a0a}' },
  { id: 'button', rule: 'control-order', says: 'A button darker than its card', open: home, css: '#other{background:#0a0a0a}' },
  { id: 'hover', rule: 'hover-order', says: 'Darker under the pointer', open: home, css: 'button:hover{background:#1e1e1e}' },
  { id: 'sideways', rule: 'sideways', says: 'Too wide for a phone', on: '390-dark', open: home, css: '#go{width:600px;flex:none}' },
  { id: 'wheel', rule: 'stuck-wheel', says: 'A list scrolls by itself', open: async (page) => { await home(page); await page.addStyleTag({ content: '#card::after{content:"";height:900px}' }) }, css: '#list{max-height:200px;overflow:auto;order:-1}' },
  { id: 'twice', rule: 'said-twice', says: 'A name is there twice', open: home, change: (page) => page.evaluate(() => { document.getElementById('handle')!.textContent = '@ann lee' }) },
  { id: 'split', rule: 'split-word', says: 'A word breaks in two', open: home, css: '#other{width:40px;padding:0 4px;word-break:break-all}' },
  { id: 'off-centre', rule: 'off-centre', says: 'The box is left of its heading', open: home, css: '#form{width:600px}' },
  { id: 'thumb', rule: 'small-target', says: 'Too small for a thumb', on: '390-dark', open: home, css: '#other{min-height:0;height:18px;width:18px;padding:0;overflow:hidden}' },
  { id: 'touching', rule: 'touching', says: 'Two buttons touch', open: home, css: '#row{gap:0}' },
  { id: 'frame', rule: 'small-frame', says: 'A page in 300 by 150', open: home, change: (page) => page.evaluate(() => { document.getElementById('card')!.append(document.createElement('iframe')) }) },
  { id: 'blank', rule: 'loading', kind: 'inert', says: 'A blank page', open: home, change: (page) => page.evaluate(() => { document.body.textContent = '' }) },
  { id: 'dead', rule: 'dead-press', kind: 'false-claim', says: 'A button does nothing', open: home, change: (page, journey) => journey.click(page.getByRole('button', { name: 'Cancel' })) },
  { id: 'frozen', rule: 'frozen', says: 'The page freezes', open: home, change: (page) => page.evaluate(() => { requestAnimationFrame(() => { const from = performance.now(); while (performance.now() - from < 1300); document.title = 'again' }) }) },
  { id: 'throws', rule: 'script-error', says: 'The page throws', open: home, change: (page) => page.evaluate(() => { setTimeout(() => { throw new Error('planted') }) }) },
  { id: 'fails', rule: 'server-error', says: 'The server fails', open: home, change: (page) => page.evaluate(() => fetch('/broken')) },
]

describe.skipIf(!hasChromium)('screen checks in Chromium', () => {
  let server: Server
  let config: JourneysConfig
  let out = ''
  let results: PlantResult[] = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(req.url === '/broken' ? 500 : 200, { 'content-type': 'text/html' })
      res.end(req.url === '/broken' ? '' : req.url === '/framed' ? framed : req.url === '/arriving' ? arriving : fixture)
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    out = mkdtempSync(join(tmpdir(), 'screen-'))
    config = defineJourneys({ app: 'fixture', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, outDir: out, stateDir: join(out, 'raw'),
      identities: { nobody: { emailEnv: 'NOBODY', passwordEnv: 'NOBODY', signIn: 'tangle' } } })
    results = await provePlants(plants, { config, out: join(out, 'plants'), atOnce: 4 })
  }, 240_000)
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()))
    rmSync(out, { recursive: true, force: true })
  })

  it.each(plants.map((plant) => [plant.id]))('%s is found once it is there, and not before', (id) => {
    const result = results.find((r) => r.id === id)!
    expect({ before: result.before, found: result.found > 0 }, result.detail).toEqual({ before: 0, found: true })
  })

  it('sees a press that shows only inside a frame, and a heading its parent centres', async () => {
    const j = await startJourney('frame', { config: { ...config, outDir: join(out, 'frame') }, walk: { kind: '1440-dark', candidate: 'now', title: 'Uses a piece' } })
    const page = await j.open('person', 'anon')
    await j.step('Opens the page', () => page.goto('/framed'), page)
    await j.step('Presses it', () => j.click(page.frameLocator('iframe').getByRole('button', { name: 'Untangle' })), page)
    await j.finish()
    expect(readWalks(join(out, 'frame')).flatMap((walk) => walk.steps.map((step) => step.screen.findings))).toEqual([[], []])
  }, 60_000)

  it('waits for a line that is still fading in', async () => {
    const j = await startJourney('arriving', { config: { ...config, outDir: join(out, 'arriving') }, walk: { kind: '1440-dark', candidate: 'now', title: 'Reads a line' } })
    const page = await j.open('person', 'anon')
    await j.step('Opens the page', () => page.goto('/arriving'), page)
    await j.finish()
    expect(readWalks(join(out, 'arriving')).flatMap((walk) => walk.steps.map((step) => step.screen.findings))).toEqual([[]])
  }, 60_000)

  it('reads the finished page as clean, in both themes and at both widths, and shows the walk beside the last one', async () => {
    for (const kind of ['1440-dark', '390-light'] as const) for (const candidate of ['before', 'now']) {
      const j = await startJourney('asker', { config: { ...config, outDir: join(out, candidate) }, walk: { kind, candidate, title: 'Asks a question' } })
      const page = await j.open('person', 'anon')
      await j.step('Opens the page', () => home(page), page)
      if (candidate === 'now') await page.evaluate(() => { document.getElementById('said')!.style.color = getComputedStyle(document.body).backgroundColor })
      await j.step('Saves it', () => j.click(page.getByRole('button', { name: 'Save it' })), page)
      await j.finish()
    }
    const [now, before] = [readWalks(join(out, 'now')), readWalks(join(out, 'before'))]
    expect(before.flatMap((walk) => walk.steps.flatMap((step) => step.screen.findings))).toEqual([])
    expect(now.map((walk) => walk.steps.map((step) => step.screen.findings.map((f) => f.rule)))).toEqual([[[], ['faint']], [[], ['faint']]])
    expect(now[0]!.steps[1]!.screen).toMatchObject({ presses: 1, pressed: 'Save it' })

    const registry = await journeyRegistry(now, results)
    expect(await checkPlants(registry, (await journeyRows(registry, now, results)).filter((row) => row.split === 'plant'))).toMatchObject({ status: 'admitted' })
    const page = join(out, 'page', 'teardown.html')
    const made = await writeTeardown({ title: 'Fixture', walks: now, before, plants: results, plantsDir: join(out, 'plants'), out: page })
    expect(made.data.paths[0]!.walks['1440-dark']!.frames[1]!.faults).toMatchObject([{ known: false }])
    expect(readFileSync(join(out, 'page', 'summary.md'), 'utf8')).toContain('20 of 20 planted faults were found')

    const browser = await chromium.launch()
    const view = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const errors: string[] = []
    view.on('pageerror', (error) => errors.push(error.message))
    await view.goto(`file://${page}`)
    await view.locator('.mark').first().waitFor()
    const { wide, shown } = await view.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, shown: document.querySelectorAll('.frame').length }))
    await browser.close()
    expect({ errors, wide, shown }).toEqual({ errors: [], wide: 0, shown: 2 })
  }, 120_000)
})
