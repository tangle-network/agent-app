import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterEach, expect, it } from 'vitest'
import pkg from '../../package.json'

const roots: string[] = []
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true })
})

function output() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'worker-output-'))
  roots.push(root)
  const worker = join(root, 'v1/workers/default')
  const client = join(worker, 'assets')
  const assets = join(client, 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(root, 'v1/config.json'), JSON.stringify({
    settings: { accountId: 'test' }, buildContext: { isPreview: false, mode: 'production' },
  }))
  writeFileSync(join(worker, 'worker.config.json'), JSON.stringify({ name: 'example', assets: {} }))
  return { root, worker, client, assets }
}

function carry(previous: string, current: string) {
  return spawnSync(process.execPath, [pkg.bin['agent-app-carry-assets'], '--previous', previous, '--current', current], { encoding: 'utf8' })
}

function stage(prior: string, next: string, ...extra: string[]) {
  return spawnSync(process.execPath, [pkg.bin['agent-app-carry-assets'], '--stage-into', prior, '--next', next, ...extra], { encoding: 'utf8' })
}

async function app(revision: string) {
  const out = output()
  const source = join(out.root, 'project')
  mkdirSync(source)
  writeFileSync(join(source, 'index.html'), '<script type="module" src="./main.js"></script>')
  writeFileSync(join(source, 'main.js'), 'window.openRecord = () => import("./Record.js")')
  writeFileSync(join(source, 'Record.js'), 'import "./record.css";export const openFile = () => import("./Viewer.js")')
  writeFileSync(join(source, 'Viewer.js'), `export default "${revision}"`)
  writeFileSync(join(source, 'record.css'), '@font-face{font-family:Example;src:url("./demo.woff2")}')
  writeFileSync(join(source, 'demo.woff2'), revision)
  await build({
    root: source, configFile: false, logLevel: 'silent',
    build: { outDir: out.client, emptyOutDir: true, assetsInlineLimit: 0, sourcemap: true },
  })
  return out
}

it('serves the open tab’s lazy imports, nested imports, styles and fonts for one release without replacing fresh HTML', async () => {
  const a = await app('first')
  const b = await app('second')
  const c = await app('third')
  const bHtml = readFileSync(join(b.client, 'index.html'))
  const native = (dir: string) => readdirSync(dir).filter(file => !file.endsWith('.map'))
  const aFiles = native(a.assets)
  const bFiles = native(b.assets)
  const cFiles = native(c.assets)
  expect(aFiles).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Record-.*\.js$/), expect.stringMatching(/^Viewer-.*\.js$/),
    expect.stringMatching(/\.css$/), expect.stringMatching(/\.woff2$/),
  ]))
  const first = carry(a.root, b.root)
  expect(first.status, first.stderr).toBe(0)
  for (const file of aFiles) {
    expect(readFileSync(join(b.assets, file))).toEqual(readFileSync(join(a.assets, file)))
  }
  expect(readFileSync(join(b.client, 'index.html'))).toEqual(bHtml)
  expect(readdirSync(b.assets)).not.toContain(aFiles.find(file => file.startsWith('Viewer-')) + '.map')
  const second = carry(b.root, c.root)
  expect(second.status, second.stderr).toBe(0)
  expect(native(c.assets)).toEqual([...new Set([...bFiles, ...cFiles])].sort())
})

function pair() {
  const a = output()
  const b = output()
  writeFileSync(join(a.assets, 'old-aBcD0123.js'), 'before')
  writeFileSync(join(b.assets, 'new-bCdE1234.js'), 'after')
  return { a, b }
}

it('serves new imports from the previous deployment without replacing either document or extending retention', async () => {
  const a = await app('first')
  const b = await app('second')
  const c = await app('third')
  const aHtml = readFileSync(join(a.client, 'index.html'))
  const bHtml = readFileSync(join(b.client, 'index.html'))
  const previous = readdirSync(a.assets)
  const next = readdirSync(b.assets).filter(file => !file.endsWith('.map'))
  const additions = next.filter(file => !previous.includes(file))
  expect(additions).toEqual(expect.arrayContaining([
    expect.stringMatching(/^index-.*\.js$/), expect.stringMatching(/^Viewer-.*\.js$/),
    expect.stringMatching(/\.css$/), expect.stringMatching(/\.woff2$/),
  ]))
  expect(carry(a.root, b.root).status).toBe(0)
  const inventory = readFileSync(join(b.root, 'agent-app-carry.json'))
  const result = stage(a.root, b.root)
  expect(result.status, result.stderr).toBe(0)
  expect(readdirSync(a.assets)).toEqual([...previous, ...additions].sort())
  for (const file of next) expect(readFileSync(join(a.assets, file))).toEqual(readFileSync(join(b.assets, file)))
  expect(readFileSync(join(a.client, 'index.html'))).toEqual(aHtml)
  expect(readFileSync(join(b.client, 'index.html'))).toEqual(bHtml)
  expect(readFileSync(join(b.root, 'agent-app-carry.json'))).toEqual(inventory)
  expect(JSON.parse(readFileSync(join(a.root, 'agent-app-stage.json'), 'utf8'))).toEqual({ version: 1, carried: additions })
  expect(stage(a.root, b.root).status).toBe(1)
  expect(carry(a.root, c.root).status).toBe(1)
  expect(carry(b.root, c.root).status).toBe(0)
  expect(readdirSync(c.assets)).not.toContain(previous.find(file => file.startsWith('Viewer-') && file.endsWith('.js')))
})

it.each(['collision', 'other Worker', 'no carry', 'wrong prior', 'missing chunk', 'mixed modes'])(
  'rejects a mismatched stage before changing the prior release (%s)',
  reason => {
    const { a, b } = pair()
    if (reason !== 'no carry') expect(carry(a.root, b.root).status).toBe(0)
    if (reason === 'collision') writeFileSync(join(b.assets, 'old-aBcD0123.js'), 'different')
    if (reason === 'other Worker') writeFileSync(join(b.worker, 'worker.config.json'), JSON.stringify({ name: 'other', assets: {} }))
    if (reason === 'wrong prior') writeFileSync(join(a.root, 'agent-app-carry.json'), '{"version":1,"carried":["old-aBcD0123.js"]}')
    if (reason === 'missing chunk') writeFileSync(join(a.assets, 'extra-d1KTuUG5.js'), 'missing')
    const files = readdirSync(a.assets)
    const extra = reason === 'mixed modes' ? ['--previous', a.root, '--current', b.root] : []
    const result = stage(a.root, b.root, ...extra)
    expect(result.status).toBe(1)
    if (reason === 'no carry') expect(result.stderr).toContain('Missing inventory on --next')
    expect(readdirSync(a.assets)).toEqual(files)
    expect(existsSync(join(a.root, 'agent-app-stage.json'))).toBe(false)
  },
)

it('copies only hashed client dependencies and retains an identical native chunk for the next release', () => {
  const { a, b } = pair()
  const c = output()
  writeFileSync(join(c.assets, 'latest-CWe12r_2.js'), 'latest')
  for (const out of [a, b]) writeFileSync(join(out.assets, 'worker-8Ef4_-W3.mjs'), 'same')
  for (const file of ['index.html', 'app.js', 'data-CWe12r_2.json', 'old-CWe12r_2.html', 'old-CWe12r_2.js.map']) {
    writeFileSync(join(a.assets, file), 'ignore')
  }
  writeFileSync(join(a.client, 'outside-CWe12r_2.js'), 'outside')
  writeFileSync(join(a.worker, 'private-CWe12r_2.js'), 'private')
  expect(carry(a.root, b.root).status).toBe(0)
  expect(readdirSync(b.client)).toEqual(['assets'])
  expect(readdirSync(b.assets)).toEqual(['new-bCdE1234.js', 'old-aBcD0123.js', 'worker-8Ef4_-W3.mjs'])
  expect(carry(b.root, c.root).status).toBe(0)
  expect(readdirSync(c.assets)).toEqual(['latest-CWe12r_2.js', 'new-bCdE1234.js', 'worker-8Ef4_-W3.mjs'])
})

it.each(['worker', 'account', 'alias', 'symlink', 'collision', 'inventory', 'extra version'])(
  'rejects an incompatible %s before changing the new build',
  reason => {
    const { a, b } = pair()
    if (reason === 'worker') writeFileSync(join(a.worker, 'worker.config.json'), JSON.stringify({ name: 'other', assets: {} }))
    if (reason === 'account') writeFileSync(join(a.root, 'v1/config.json'), JSON.stringify({
      settings: { accountId: 'other' }, buildContext: { isPreview: false, mode: 'production' },
    }))
    if (reason === 'alias') symlinkSync(a.root, join(b.root, 'alias'), 'dir')
    if (reason === 'symlink') symlinkSync(join(b.assets, 'new-bCdE1234.js'), join(a.assets, 'other-d1KTuUG5.js'))
    if (reason === 'collision') writeFileSync(join(a.assets, 'new-bCdE1234.js'), 'different')
    if (reason === 'inventory') writeFileSync(join(a.root, 'agent-app-carry.json'), '{"version":1,"carried":["missing-abcdef12.js"]}')
    if (reason === 'extra version') mkdirSync(join(a.root, 'v2'))
    const result = carry(reason === 'alias' ? join(b.root, 'alias') : a.root, b.root)
    expect(result.status).toBe(1)
    expect(readdirSync(b.assets)).toEqual(['new-bCdE1234.js'])
    expect(readFileSync(join(b.assets, 'new-bCdE1234.js'), 'utf8')).toBe('after')
    expect(existsSync(join(b.root, 'agent-app-carry.json'))).toBe(false)
  },
)
