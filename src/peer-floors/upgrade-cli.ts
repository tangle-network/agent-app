#!/usr/bin/env node
/**
 * `agent-app-upgrade` moves an app to the current shared packages.
 *
 * Usage: agent-app-upgrade [repoDir] [--to <agent-app version>] [--write]
 *
 * It needs nothing installed in the app, so it runs on one that is far behind:
 *
 *     pnpm dlx --package @tangle-network/agent-app agent-app-upgrade . --write
 *
 * Without `--write` it only prints. It reads published packages and runs none of their code.
 * The lockfile, the type check and the tests come after it.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { leftAlone, leftByHand, readManifests, rewritePins } from './pins'
import {
  likelyCopies, matchingSet, outgrownNeeds, pinnedVersions, readImports, readPackageNames, removedImports,
  type PackageNames, type PublishedVersion, type Registry,
} from './upgrade'
import { invokedAsScript } from '../signoff/invoked-as-script'

const SHELL = '@tangle-network/agent-app'

interface Packument { 'dist-tags': { latest: string }; versions: Record<string, PublishedVersion & { dist: { tarball: string } }> }

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response
}

async function unpack(tarball: string, into: string): Promise<string> {
  const dir = mkdtempSync(join(into, 'package-'))
  const { status, stderr } = spawnSync('tar', ['-xzf', '-', '-C', dir], { input: Buffer.from(await (await get(tarball)).arrayBuffer()), encoding: 'utf8' })
  if (status !== 0) throw new Error(`could not unpack ${tarball}: ${stderr}`)
  return join(dir, 'package')
}

export interface UpgradeOptions { appDir: string; to?: string; write?: boolean; registry?: string }

/** Work out the move, write the pins when asked, and return the report. */
export async function upgradeApp({ appDir, to, write = false, registry: url = 'https://registry.npmjs.org' }: UpgradeOptions): Promise<string> {
  const report: string[] = []
  const section = (title: string, lines: readonly string[]) => {
    if (lines.length) report.push(`${title} (${lines.length})`, ...lines.map(line => `  ${line}`), '')
  }
  const manifests = readManifests(appDir)
  const pinned = pinnedVersions(manifests)
  const others = leftAlone(appDir)
  if (!pinned[SHELL]) {
    const [found] = manifests.flatMap(({ file, places }) => places.filter(({ target }) => target?.name === SHELL).map(({ value }) => `${file} has it as ${value}`))
    throw new Error(`${appDir} pins no version of ${SHELL}${[found, ...others].filter(Boolean).map(why => `; ${why}`).join('')}`)
  }

  const packuments = Object.fromEntries(await Promise.all(Object.keys(pinned).map(async (name): Promise<[string, Packument]> =>
    [name, await (await get(`${url.replace(/\/$/, '')}/${name.replace('/', '%2f')}`)).json() as Packument])))
  const registry: Registry = Object.fromEntries(Object.entries(packuments).map(([name, doc]) => [name, { latest: doc['dist-tags'].latest, versions: doc.versions }]))
  const floors = Object.fromEntries(Object.entries(pinned).map(([name, [newest]]) => [name, newest]))
  const set = matchingSet(floors, registry, to)
  if (!set.succeeded) throw new Error(set.error)
  const { versions } = set
  const old = (name: string) => pinned[name]!.filter(version => version !== versions[name])
  const moved = Object.keys(versions).filter(name => old(name).length)

  section('Pinned at more than one version', Object.entries(pinned).filter(([, all]) => all.length > 1).map(([name, all]) =>
    `${name} ${all.map(at => `${at} in ${[...new Set(manifests.filter(({ pins }) => pins.some(pin => pin.name === name && pin.version === at)).map(({ file }) => file))].join(', ')}`).join('; ')}; all get ${versions[name]}`))
  section('Moves', moved.map(name => `${name} ${old(name).join(', ')} -> ${versions[name]}`))
  section('Stays, though newer is published', Object.entries(versions)
    .filter(([name, version]) => !moved.includes(name) && registry[name]!.latest !== version)
    .map(([name, version]) => `${name} ${version} (latest ${registry[name]!.latest})`))

  section('Left alone: run this in each one that should move too', others)

  const imports = readImports(appDir)
  const before: PackageNames = new Map()
  const after: PackageNames = new Map()
  const temp = mkdtempSync(join(tmpdir(), 'agent-app-upgrade-'))
  try {
    await Promise.all(moved.filter(name => imports.some(({ module }) => module === name || module.startsWith(`${name}/`)))
      .flatMap(name => [...old(name).map(at => [before, name, at] as const), [after, name, versions[name]!] as const])
      .map(async ([names, name, at]) => {
        const release = packuments[name]!.versions[at]
        if (!release) return
        // Two workspaces on two versions: a name either had is one the app may use.
        for (const [path, listed] of readPackageNames(await unpack(release.dist.tarball, temp))) {
          const known = names.get(path)
          names.set(path, known && listed ? new Set([...known, ...listed]) : listed ?? known ?? null)
        }
      }))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  const unpublished = Object.entries(pinned).flatMap(([name, all]) => all.filter(at => !packuments[name]!.versions[at])
    .map(at => `${name} ${at} is not published, so what it needs and offers was not checked`))
  const required = [
    ...set.missing,
    ...set.secondCopies,
    ...outgrownNeeds(manifests, versions, floors, registry),
    ...leftByHand(manifests, versions),
    ...unpublished,
    ...removedImports(imports, before, after),
  ]
  const copies = likelyCopies(appDir, imports, before, after)

  // Written last: once the pins have moved, a second try could no longer see what the move took away.
  const edits = rewritePins(manifests, versions)
  for (const edit of edits) {
    if (write) writeFileSync(join(appDir, edit.file), edit.after)
    section(`${write ? 'Wrote' : 'Would write'} ${edit.file}`, edit.changes)
  }
  section('Change by hand', required)
  section('Your own copy? The shared package offers the same name', copies)
  report.push(`${moved.length} packages move, ${edits.length} files ${write ? 'written' : 'to write'}, ${required.length} changes by hand. Next: pnpm install, then the app's own checks.`)
  return `${report.join('\n')}\n`
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { to: { type: 'string' }, write: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
  if (values.help) return void process.stdout.write('Usage: agent-app-upgrade [repoDir] [--to <agent-app version>] [--write]\n')
  process.stdout.write(await upgradeApp({ appDir: resolve(positionals[0] ?? '.'), to: values.to, write: values.write, registry: process.env.npm_config_registry }))
}

/* c8 ignore start — process wiring, exercised by the bin itself */
if (invokedAsScript(import.meta.url, process.argv[1])) {
  main().catch((error: unknown) => {
    process.stderr.write(`agent-app-upgrade: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
/* c8 ignore stop */
