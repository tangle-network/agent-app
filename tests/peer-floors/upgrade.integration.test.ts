import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { upgradeApp } from '../../src/peer-floors/upgrade-cli'

const T = '@tangle-network/'
type Release = { peerDependencies?: Record<string, string>; devDependencies?: Record<string, string>; files?: Record<string, string> }

let root: string
let server: Server
let registry: string
let releases: Record<string, Record<string, Release>>

const write = (dir: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}
const app = () => join(root, 'app')
const read = (file: string) => readFileSync(join(app(), file), 'utf8')

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'app-upgrade-test-'))
  server = createServer((request, response) => {
    const [path, version] = decodeURIComponent(request.url!.slice(1)).split('?')
    const published = releases[path!]
    if (!published) return void response.writeHead(404).end()
    if (!version) {
      return void response.end(JSON.stringify({
        'dist-tags': { latest: Object.keys(published).at(-1) },
        versions: Object.fromEntries(Object.entries(published).map(([at, { files: _, ...release }]) =>
          [at, { ...release, dist: { tarball: `${registry}/${encodeURIComponent(path!)}%3F${at}` } }])),
      }))
    }
    const dir = mkdtempSync(join(root, 'tar-'))
    const files = published[version]!.files ?? {}
    write(join(dir, 'package'), {
      'package.json': JSON.stringify({ name: path, version, exports: Object.fromEntries(Object.keys(files).map(file =>
        [`./${file}`, { types: `./dist/${file}.d.ts`, import: `./dist/${file}.js` }])) }),
      ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`dist/${file}.d.ts`, text])),
    })
    response.end(spawnSync('tar', ['-czf', '-', '-C', dir, 'package']).stdout)
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await new Promise(done => server.close(done))
  rmSync(root, { recursive: true, force: true })
})

it('moves only what must move, in every place it is pinned, and names what broke', async () => {
  releases = {
    [`${T}agent-app`]: {
      '4.0.80': { files: { plans: 'export { a as resolvePlan } from "../chunk.js"', web: 'export declare function parse(): void; export declare const kept: 1', old: 'export declare const x: 1' } },
      '4.0.256': {
        peerDependencies: { [`${T}ui`]: '^12.0.71', [`${T}agent-eval`]: '^2.0.32 || ^3.0.0', [`${T}agent-runtime`]: '^10.0.0 || ^15.0.0' },
        devDependencies: { [`${T}ui`]: '12.0.71', [`${T}agent-eval`]: '3.0.14' },
        files: { plans: 'export { b as other }', 'plans/next': 'export * from "./shared"', 'plans/shared': 'export { a as resolvePlan }', web: 'export declare function parse(): void; export declare const kept: 1' },
      },
    },
    // Runtime can stay, and it needs eval 2, so eval stops at the newest 2 although agent-app was tested with 3.
    [`${T}agent-runtime`]: { '10.0.10': { peerDependencies: { [`${T}agent-eval`]: '^1.0.0 || ^2.0.0' } }, '17.0.0': {} },
    [`${T}agent-eval`]: { '2.0.29': {}, '2.0.50': {}, '3.0.14': {} },
    [`${T}ui`]: { '11.51.36': { peerDependencies: { react: '>=19.0.0', playwright: '>=1.64.1' } }, '12.0.72': { peerDependencies: { [`${T}charts`]: '^4.0.72', react: '>=19.3.0', playwright: '>=1.64.1' } } },
    [`${T}charts`]: { '4.0.28': {}, '4.0.78': {} },
  }
  write(app(), {
    'package.json': `{
  "name": "app",
  "pnpm": {
    "minimumReleaseAgeExclude": [
      "${T}agent-app",
      "cross-spawn@7.1.2"
    ],
    "overrides": { "${T}ui": "11.51.36" },
    "peerDependencyRules": { "allowedVersions": { "${T}agent-eval": "2" } }
  },
  "dependencies": {
    "${T}agent-app": "4.0.80",
    "${T}agent-eval": "2.0.29",
    "${T}agent-runtime": "10.0.10",
    "react": "^19.2.0",
    "playwright": "1.63.0"
  }
}
`,
    'apps/web/package.json': `{ "dependencies": { "${T}agent-app": "4.0.80", "${T}charts": "^4.0.28", "${T}ui": "11.51.36" } }\n`,
    'pnpm-workspace.yaml': `packages:\n  - "apps/*"\nminimumReleaseAgeExclude:\n  - '${T}ui@11.51.36'\n`,
    'apps/web/src/turn.ts': `import {\n  resolvePlan, // moved\n  type Missing,\n} from '${T}agent-app/plans'\nimport { kept } from '${T}agent-app/web'\nawait import('${T}agent-app/old')\n`,
    'apps/web/src/copy.ts': 'export function parse() {}\n',
    'apps/web/src/wrap.ts': `import { parse as shared } from '${T}agent-app/web'\nexport function parse() { shared() }\n`,
  })
  const untouched = read('package.json')
  const dry = await upgradeApp({ appDir: app(), registry })
  expect(read('package.json')).toBe(untouched)
  expect(dry).toContain('3 changes by hand')

  const report = await upgradeApp({ appDir: app(), registry, write: true })
  const manifest = JSON.parse(read('package.json'))
  expect(manifest.dependencies).toEqual({ [`${T}agent-app`]: '4.0.256', [`${T}agent-eval`]: '2.0.50', [`${T}agent-runtime`]: '10.0.10', react: '^19.2.0', playwright: '1.63.0' })
  expect(manifest.pnpm.overrides).toEqual({ [`${T}ui`]: '12.0.72' })
  expect(manifest.pnpm.peerDependencyRules.allowedVersions).toEqual({ [`${T}agent-eval`]: '2' })
  expect(manifest.pnpm.minimumReleaseAgeExclude).toEqual(expect.arrayContaining([`${T}agent-app`, 'cross-spawn@7.1.2', `${T}charts`, `${T}ui`, `${T}agent-eval`]))
  expect(JSON.parse(read('apps/web/package.json')).dependencies).toEqual({ [`${T}agent-app`]: '4.0.256', [`${T}charts`]: '^4.0.78', [`${T}ui`]: '12.0.72' })
  expect(read('pnpm-workspace.yaml')).toContain(`  - '${T}ui@12.0.72'\n  - '${T}`)
  expect(read('pnpm-workspace.yaml')).toContain(`  - '${T}agent-eval@2.0.50'\n`)

  expect(report).toContain(`apps/web/src/turn.ts:4 resolvePlan from ${T}agent-app/plans is gone; now in ${T}agent-app/plans/next`)
  expect(report).toContain(`apps/web/src/turn.ts:6 ${T}agent-app/old is gone`)
  // Playwright was too old before the move as well, so this move did not break it.
  expect(report).toContain(`${T}ui 12.0.72 needs react >=19.3.0, and the app has 19.2.0`)
  expect(report).not.toMatch(/kept|Missing|playwright/)
  expect(report).toContain(`copy.ts:1 parse is also in ${T}agent-app/web`)
  expect(report).not.toContain('wrap.ts')

  // Once it fits, there is nothing left to do.
  expect(await upgradeApp({ appDir: app(), registry })).toContain('0 packages move, 0 files to write')
})

it('names the package that cannot fit instead of writing a broken set', async () => {
  releases = {
    [`${T}agent-app`]: { '4.0.80': {}, '4.0.256': { peerDependencies: { [`${T}ui`]: '^13.0.0' } } },
    [`${T}ui`]: { '11.51.36': {} },
  }
  const manifest = `{ "dependencies": { "${T}agent-app": "4.0.80", "${T}ui": "11.51.36" } }`
  write(app(), { 'package.json': manifest })
  await expect(upgradeApp({ appDir: app(), registry, write: true })).rejects.toThrow(/no published @tangle-network\/(ui|agent-app) fits/)
  expect(read('package.json')).toBe(manifest)
})
