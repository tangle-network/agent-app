import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { upgradeApp } from '../../src/peer-floors/upgrade-cli'

const T = '@tangle-network/'
type Release = { dependencies?: Record<string, string>; peerDependencies?: Record<string, string>; devDependencies?: Record<string, string>; files?: Record<string, string> }

let root: string
let server: Server
let registry: string
let releases: Record<string, Record<string, Release>>
let refused: string | null

const write = (dir: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}
const app = () => join(root, 'app')
const read = (file: string) => readFileSync(join(app(), file), 'utf8')

beforeEach(async () => {
  refused = null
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
    if (refused === `${path}@${version}`) return void response.writeHead(503).end()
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

it('never moves a workspace below its own version, and names both', async () => {
  releases = {
    [`${T}agent-app`]: { '4.0.80': {}, '4.0.256': { peerDependencies: { [`${T}ui`]: '>=1.5.0' }, devDependencies: { [`${T}ui`]: '1.5.0' } } },
    [`${T}ui`]: { '1.0.0': {}, '1.5.0': {}, '2.0.0': {} },
  }
  write(app(), {
    'package.json': `{ "dependencies": { "${T}agent-app": "4.0.80", "${T}ui": "1.0.0" } }`,
    'apps/web/package.json': `{ "dependencies": { "${T}ui": "2.0.0" } }`,
  })
  const report = await upgradeApp({ appDir: app(), registry, write: true })
  expect(JSON.parse(read('package.json')).dependencies[`${T}ui`]).toBe('2.0.0')
  expect(JSON.parse(read('apps/web/package.json')).dependencies[`${T}ui`]).toBe('2.0.0')
  expect(report).toContain(`${T}ui 2.0.0 in apps/web/package.json; 1.0.0 in package.json; all get 2.0.0`)
  await expect(upgradeApp({ appDir: app(), registry, to: '4.0.80', write: true })).rejects.toThrow('newer than 4.0.80')
  expect(JSON.parse(read('package.json')).dependencies[`${T}agent-app`]).toBe('4.0.256')
})

it('raises an override that forces an old version, and names the ones it leaves alone', async () => {
  releases = {
    [`${T}agent-app`]: { '4.0.80': {}, '4.0.256': { peerDependencies: { [`${T}ui`]: '>=1.5.0' } } },
    [`${T}ui`]: { '1.0.0': {}, '1.5.0': {} },
  }
  write(app(), {
    'package.json': JSON.stringify({
      dependencies: { [`${T}agent-app`]: '4.0.80', [`${T}ui`]: '1.5.0', [`${T}charts`]: '>=4 <5' },
      peerDependencies: { [`${T}ui`]: '1.0.0' },
      overrides: { 'run-capsule': { [`${T}ui`]: '1.0.0' } },
      pnpm: { overrides: { [`${T}ui`]: '1.0.0', [`run-capsule>${T}ui`]: '1.0.0', [`${T}agent-app@4.0.80>${T}ui`]: '1.5.0' } },
    }),
  })
  const report = await upgradeApp({ appDir: app(), registry, write: true })
  const manifest = JSON.parse(read('package.json'))
  expect(manifest.pnpm.overrides).toEqual({ [`${T}ui`]: '1.5.0', [`run-capsule>${T}ui`]: '1.0.0', [`${T}agent-app@4.0.80>${T}ui`]: '1.5.0' })
  expect(manifest.overrides).toEqual({ 'run-capsule': { [`${T}ui`]: '1.0.0' } })
  expect(report).toContain(`${T}ui 1.0.0 -> 1.5.0`)
  expect(report).toContain(`under run-capsule, ${T}ui is forced to 1.0.0, and the app gets 1.5.0; left as it is`)
  expect(report).toContain(`the override ${T}agent-app@4.0.80>${T}ui is for 4.0.80, and ${T}agent-app is now 4.0.256`)
  expect(report).toContain(`peerDependencies takes ${T}ui 1.0.0, not 1.5.0`)
  expect(report).toContain(`${T}charts is >=4 <5, and the others get a version this did not check`)
  expect(report).toContain('4 changes by hand')
})

it('leaves a folder with its own lockfile or outside the workspace alone, and names both', async () => {
  releases = {
    [`${T}agent-app`]: { '4.0.80': { files: { old: 'export declare const x: 1' } }, '4.0.256': { peerDependencies: { [`${T}ui`]: '^2.0.0' } } },
    [`${T}ui`]: { '1.0.0': {}, '2.0.0': {}, '3.0.0': {} },
  }
  const manifest = `{ "dependencies": { "${T}agent-app": "4.0.80", "${T}ui": "1.0.0" } }`
  const own = { 'tools/npm': 'package-lock.json', 'apps/yarn': 'yarn.lock', 'tools/pnpm': 'pnpm-lock.yaml' }
  const kept = [...Object.keys(own), 'tools/pnpm/packages/inner', 'examples/demo', 'apps/draft'].map(folder => `${folder}/package.json`)
  write(app(), {
    'package.json': manifest,
    'pnpm-lock.yaml': '',
    'pnpm-workspace.yaml': `packages:\n  - '{apps,libs}/*'\n  - '!apps/draf?'\n`,
    'apps/web/package.json': manifest,
    ...Object.fromEntries(kept.map(file => [file, manifest])),
    ...Object.fromEntries(Object.entries(own).map(([folder, lock]) => [`${folder}/${lock}`, ''])),
    'tools/npm/src/a.ts': `import { x } from '${T}agent-app/old'\n`,
    'tools/plain/package.json': '{}',
  })
  const report = await upgradeApp({ appDir: app(), registry, write: true })
  for (const file of ['package.json', 'apps/web/package.json']) expect(JSON.parse(read(file)).dependencies, file).toEqual({ [`${T}agent-app`]: '4.0.256', [`${T}ui`]: '2.0.0' })
  for (const file of kept) expect(read(file), file).toBe(manifest)
  for (const folder of Object.keys(own)) expect(report).toContain(`  ${folder} has its own lockfile\n`)
  for (const folder of ['examples/demo', 'apps/draft']) expect(report).toContain(`  ${folder} is not in the app's workspace\n`)
  expect(report).not.toMatch(/inner|plain|is gone/)

  // Each is an app of its own when the command runs in it.
  await upgradeApp({ appDir: join(app(), 'tools/npm'), registry, write: true })
  expect(JSON.parse(read('tools/npm/package.json')).dependencies[`${T}agent-app`]).toBe('4.0.256')
})

it('writes nothing until every package is read, so a second try still sees what is gone', async () => {
  releases = { [`${T}agent-app`]: { '4.0.80': { files: { old: 'export declare const x: 1' } }, '4.0.256': { files: { web: 'export declare const y: 1' } } } }
  const manifest = `{ "dependencies": { "${T}agent-app": "4.0.80" } }`
  write(app(), { 'package.json': manifest, 'src/a.ts': `import { x } from '${T}agent-app/old'\n` })
  refused = `${T}agent-app@4.0.256`
  await expect(upgradeApp({ appDir: app(), registry, write: true })).rejects.toThrow('503')
  expect(read('package.json')).toBe(manifest)
  refused = null
  expect(await upgradeApp({ appDir: app(), registry, write: true })).toContain(`src/a.ts:1 x from ${T}agent-app/old is gone`)
  expect(read('package.json')).toContain('4.0.256')
})

it('fails with both names when two packages need different versions of one the app lacks', async () => {
  const needs = (charts: string) => ({ peerDependencies: { [`${T}charts`]: charts } })
  releases = { [`${T}agent-app`]: { '4.0.80': {}, '4.0.256': needs('^5.0.0') }, [`${T}ui`]: { '1.0.0': needs('^4.0.0') } }
  const manifest = `{ "dependencies": { "${T}agent-app": "4.0.80", "${T}ui": "1.0.0" } }`
  write(app(), { 'package.json': manifest })
  const both = (charts: string) => [`${T}agent-app 4.0.256 needs ${T}charts ${charts}`, `${T}ui 1.0.0 needs ${T}charts ^4.0.0`]
  const failure = await upgradeApp({ appDir: app(), registry, write: true }).catch(String)
  for (const line of both('^5.0.0')) expect(failure).toContain(line)
  expect(read('package.json')).toBe(manifest)

  releases[`${T}agent-app`]!['4.0.256'] = needs('>=4.0.72')
  const report = await upgradeApp({ appDir: app(), registry })
  expect(report).toContain(`add ${T}charts: ${both('>=4.0.72').join(', and ')}`)
  expect(report).toContain('1 changes by hand')
})

it('moves versions kept in pnpm catalogs, and leaves a patch for a person', async () => {
  releases = {
    [`${T}agent-app`]: { '4.0.80': {}, '4.0.256': { peerDependencies: { [`${T}ui`]: '^2.0.0', react: '>=19.3.0' } } },
    [`${T}ui`]: { '1.0.0': {}, '2.0.0': {} },
  }
  const workspace = (shell: string, ui: string) => `packages:
- apps/*

catalog:
  '${T}agent-app': ${shell} # the shell
  # kept as it is
  react: ^19.2.0
catalogs:
  screens:
    "${T}ui": "^${ui}"
minimumReleaseAgeExclude:
  - '${T}*'
patchedDependencies:
  '${T}agent-app@4.0.80': patches/agent-app@4.0.80.patch
`
  write(app(), {
    'package.json': '{ "name": "app" }',
    'apps/web/package.json': `{ "dependencies": { "${T}agent-app": "catalog:", "${T}ui": "catalog:screens", "react": "catalog:" } }`,
    'pnpm-workspace.yaml': workspace('4.0.80', '1.0.0'),
  })
  const report = await upgradeApp({ appDir: app(), registry, write: true })
  expect(read('pnpm-workspace.yaml')).toBe(workspace('4.0.256', '2.0.0'))
  expect(report).toContain(`${T}agent-app has a patch made for 4.0.80; check that it still applies to 4.0.256`)
  expect(report).toContain(`needs react >=19.3.0, and the app has 19.2.0`)
  expect(report).toContain('2 changes by hand')
})

it('upgrades only the app’s own Git files', async () => {
  releases = { [`${T}agent-app`]: { '1.0.0': {}, '1.0.1': {} } }
  const manifest = JSON.stringify({ dependencies: { [`${T}agent-app`]: '1.0.0' } })
  const excluded = ['tests/fixtures/peer-floors/package.json', '.claude/worktrees/other/package.json', 'generated/package.json']
  write(app(), {
    'package.json': manifest,
    '.gitignore': '.claude/\ngenerated/\n',
    ...Object.fromEntries(excluded.map(file => [file, manifest])),
  })
  for (const args of [['init', '-q'], ['add', '.']]) {
    expect(spawnSync('git', args, { cwd: app() }).status).toBe(0)
  }
  await upgradeApp({ appDir: app(), registry, write: true })
  expect(JSON.parse(read('package.json')).dependencies[`${T}agent-app`]).toBe('1.0.1')
  for (const file of excluded) expect(read(file), file).toBe(manifest)
})

it('keeps the selected interface compatible with an ordinary dependency of the upgraded UI', async () => {
  releases = {
    [`${T}agent-app`]: { '1.0.0': {}, '1.0.1': { peerDependencies: { [`${T}ui`]: '^12.0.72' } } },
    [`${T}ui`]: { '12.0.71': {}, '12.0.72': { dependencies: { [`${T}agent-interface`]: '^5.10.60' } } },
    [`${T}agent-interface`]: { '5.10.42': {}, '5.10.60': {} },
  }
  write(app(), { 'package.json': JSON.stringify({ dependencies: {
    [`${T}agent-app`]: '1.0.0', [`${T}ui`]: '12.0.71', [`${T}agent-interface`]: '5.10.42',
  } }) })
  await upgradeApp({ appDir: app(), registry, write: true })
  expect(JSON.parse(read('package.json')).dependencies[`${T}agent-interface`]).toBe('5.10.60')
})

it('takes a version that a package brings itself, and names the second copy when none suits both', async () => {
  releases = {
    [`${T}agent-app`]: { '4.0.80': {}, '4.0.256': { peerDependencies: { [`${T}ui`]: '^2.0.0', [`${T}charts`]: '^4.0.0 || ^5.0.0' }, devDependencies: { [`${T}charts`]: '5.0.0' } } },
    [`${T}ui`]: { '1.0.0': {}, '2.0.0': { dependencies: { [`${T}charts`]: '^4.0.72' } } },
    [`${T}charts`]: { '4.0.28': {}, '4.0.78': {}, '5.0.0': {} },
  }
  const manifest = `{ "dependencies": { "${T}agent-app": "4.0.80", "${T}charts": "4.0.28", "${T}ui": "1.0.0" } }`
  write(app(), { 'package.json': manifest })
  const one = await upgradeApp({ appDir: app(), registry })
  expect(one).toContain(`${T}charts 4.0.28 -> 4.0.78`)
  expect(one).toContain('0 changes by hand')

  releases[`${T}ui`]!['2.0.0'] = { dependencies: { [`${T}charts`]: '^3.0.0' } }
  const two = await upgradeApp({ appDir: app(), registry })
  expect(two).toContain(`${T}ui 2.0.0 brings its own ${T}charts ^3.0.0, and the app gets 4.0.28: two copies`)
  expect(two).toContain('1 changes by hand')
})
