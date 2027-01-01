import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runShellAlignmentCli, runSurfaceLadderCli, runWorkspaceSurfaceCli } from '../src/signoff/page-check-cli'

const FONT_MS = 4_500
const shell = ({ headerPx = 56, surface = 'data-workspace-surface', card = '#fff', body = '' }) => `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><style>
*{box-sizing:border-box;margin:0} body{background:#ddd;--shell-header-height:56px} nav,header{height:56px;border-bottom:1px solid #888} header{height:${headerPx}px}
nav{position:absolute;left:0;top:0;width:260px} main{position:absolute;left:260px;right:0;top:0;height:600px}
#card{margin:20px;height:120px;border-radius:12px;background:${card};transition:background-color .3s} .styled #card{background:#fff}
@media (max-width:700px){nav{width:100%} main{left:0;top:56px}}
</style><nav>Rail</nav><main ${surface}><header data-shell-header="inset">Page</header><div id="card"><p>Short copy</p></div></main>${body}</html>`
const pages: Record<string, string> = {
  '/good': shell({}),
  '/bad': shell({ headerPx: 80, surface: '', card: '#ddd' }),
  // The card steps off the page only once a slow font has settled, and fades there.
  '/slow-font': shell({ card: '#ddd', body: `<script>const font = new FontFace('Slow', 'url(/font)'); document.fonts.add(font)
font.load().catch(() => {}).finally(() => document.body.classList.add('styled'))</script>` }),
}
const server = createServer((req, res) => {
  const page = pages[req.url ?? '']
  if (page) res.writeHead(200, { 'content-type': 'text/html' }).end(page)
  else setTimeout(() => res.writeHead(404).end(), req.url === '/font' ? FONT_MS : 0)
})
const out = mkdtempSync(join(tmpdir(), 'page-checks-'))

beforeAll(() => new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready)))
afterAll(() => { server.close(); rmSync(out, { recursive: true, force: true }) })

async function run(cli: (argv: readonly string[]) => Promise<number>, route: string, ...flags: string[]) {
  let text = ''
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { text += String(chunk); return true })
  try {
    const code = await cli(['--base-url', `http://127.0.0.1:${(server.address() as AddressInfo).port}`, '--route', route, ...flags])
    return { code, text }
  } finally {
    write.mockRestore()
  }
}

describe.skipIf(!existsSync(chromium.executablePath()))('the page checks in Chromium', () => {
  it.each([
    ['shell-alignment', runShellAlignmentCli, "header divider is +24px from the rail's first divider"],
    ['surface-ladder', runSurfaceLadderCli, 'card is ΔL +0 against body'],
    ['workspace-surface', runWorkspaceSurfaceCli, 'not on the shared panel'],
  ])('%s passes a good page, and names, reports and pictures a bad one', async (name, cli, reason) => {
    const good = await run(cli, '/good')
    expect(good.text).toContain('  ok: ')
    expect(good.code).toBe(0)

    const json = join(out, `${name}.json`), shots = join(out, name)
    const bad = await run(cli, '/bad', '--widths', '1440', '--themes', 'light', '--json', json, '--screenshots', shots)
    expect(bad.text).toContain(reason)
    expect(bad.code).toBe(1)
    expect(JSON.parse(readFileSync(json, 'utf8')).findings).not.toHaveLength(0)
    expect(readdirSync(shots)).toEqual(['bad-1440-light.png'])
  }, 120_000)

  it('surface-ladder measures a page at rest after a slow font restyles it', async () => {
    const { code, text } = await run(runSurfaceLadderCli, '/slow-font', '--widths', '1440', '--themes', 'light')
    expect(text).toContain('  ok: ')
    expect(code).toBe(0)
  }, 60_000)
})
