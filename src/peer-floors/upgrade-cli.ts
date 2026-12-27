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
import {
  likelyCopies, matchingSet, outgrownNeeds, readImports, readPackageNames, readPins, removedImports, rewritePins,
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
  const pins = readPins(appDir)
  if (!pins[SHELL]) throw new Error(`${appDir} pins no ${SHELL}`)

  const packuments = Object.fromEntries(await Promise.all(Object.keys(pins).map(async (name): Promise<[string, Packument]> =>
    [name, await (await get(`${url.replace(/\/$/, '')}/${name.replace('/', '%2f')}`)).json() as Packument])))
  const registry: Registry = Object.fromEntries(Object.entries(packuments).map(([name, doc]) => [name, { latest: doc['dist-tags'].latest, versions: doc.versions }]))
  const set = matchingSet(pins, registry, to)
  if (!set.succeeded) throw new Error(set.error)
  const moved = Object.entries(set.versions).filter(([name, version]) => pins[name] !== version)

  section('Moves', moved.map(([name, version]) => `${name} ${pins[name]} -> ${version}`))
  section('Stays, though newer is published', Object.entries(set.versions)
    .filter(([name, version]) => pins[name] === version && registry[name]!.latest !== version)
    .map(([name, version]) => `${name} ${version} (latest ${registry[name]!.latest})`))
  const { edits, byHand } = rewritePins(appDir, set.versions, pins)
  for (const edit of edits) {
    if (write) writeFileSync(join(appDir, edit.file), edit.after)
    section(`${write ? 'Wrote' : 'Would write'} ${edit.file}`, edit.changes)
  }

  const imports = readImports(appDir)
  const before: PackageNames = new Map()
  const after: PackageNames = new Map()
  const temp = mkdtempSync(join(tmpdir(), 'agent-app-upgrade-'))
  try {
    await Promise.all(moved.filter(([name]) => imports.some(({ module }) => module === name || module.startsWith(`${name}/`))).flatMap(([name, version]) =>
      ([[before, pins[name]!], [after, version]] as const).map(async ([names, at]) => {
        const dir = await unpack(packuments[name]!.versions[at]!.dist.tarball, temp)
        for (const [path, listed] of readPackageNames(dir)) names.set(path, listed)
      })))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  const required = [
    ...Object.entries(set.missing).map(([name, range]) => `add ${name} ${range}: a package above needs it`),
    ...outgrownNeeds(appDir, set.versions, pins, registry),
    ...byHand,
    ...removedImports(imports, before, after),
  ]
  section('Change by hand', required)
  section('Your own copy? The shared package offers the same name', likelyCopies(appDir, imports, before, after))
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
