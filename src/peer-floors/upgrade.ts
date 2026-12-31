/**
 * Move one app to the current shared packages.
 *
 * `checkPeerFloors` says that an installed set does not fit. This says which published set does, writes it
 * everywhere the app pins a version, and lists what the move breaks before anything is installed.
 *
 * A package moves only when it has to: the newest agent-app fixes the ranges, and whatever no longer fits
 * goes to the newest release of the major agent-app itself was tested with, or of the app's own major
 * when something the app keeps still needs that one.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { appFiles, SCOPE, type Manifest } from './pins'
import { satisfiesRange } from './range'

export interface PublishedVersion {
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  devDependencies?: Record<string, string>
  deprecated?: string
}
/** What the registry says about one package. */
interface PublishedPackage { latest: string; versions: Record<string, PublishedVersion> }
export type Registry = Record<string, PublishedPackage>

const SHELL = '@tangle-network/agent-app'
const EXACT = /^\d+\.\d+\.\d+$/

const parts = (version: string) => version.split('.').map(Number)
const major = (version: string | undefined) => version?.split('.')[0]
const newestFirst = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)]
  return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!
}

/** The versions the app writes for each package that `wanted` takes, newest first. The first is the floor: no place may go below its own. */
export function pinnedVersions(manifests: readonly Manifest[], wanted = (name: string) => name.startsWith(SCOPE)): Record<string, [string, ...string[]]> {
  const found: Record<string, [string, ...string[]]> = {}
  for (const { name, version } of manifests.flatMap(({ pins }) => pins)) {
    if (wanted(name)) found[name] = [...new Set([version, ...(found[name] ?? [])])].sort(newestFirst) as [string, ...string[]]
  }
  return found
}

type MatchingSet =
  | { succeeded: true; versions: Record<string, string>; missing: string[]; secondCopies: string[] }
  | { succeeded: false; error: string }

/** Whether one version can satisfy every range. If any can, one just at or just above a number in them does. */
function overlap(ranges: readonly string[]): boolean {
  const near = ranges.flatMap(range => range.match(/\d+(?:\.\d+){0,2}/g) ?? []).flatMap(version => {
    const [x = 0, y = 0, z = 0] = parts(version)
    return [`${x}.${y}.${z}`, `${x}.${y}.${z + 1}`]
  })
  return ['0.0.0', ...near].some(version => ranges.every(range => satisfiesRange(version, range)))
}

/** The published versions that satisfy one another, changing as few of the app's pins as possible and lowering none. */
export function matchingSet(pins: Record<string, string>, registry: Registry, shellVersion?: string): MatchingSet {
  const target = shellVersion ?? registry[SHELL]?.latest
  if (!target || !registry[SHELL]?.versions[target]) return { succeeded: false, error: `${SHELL}@${target} is not published` }
  if (pins[SHELL] && newestFirst(target, pins[SHELL]) > 0) return { succeeded: false, error: `the app is at ${SHELL}@${pins[SHELL]}, newer than ${target}` }
  const tested = registry[SHELL]!.versions[target]!.devDependencies ?? {}
  const domains = new Map(Object.keys(pins).filter(name => registry[name]).map((name): [string, string[]] => {
    if (name === SHELL) return [name, [target]]
    const current = pins[name]!
    const releases = Object.keys(registry[name]!.versions)
      .filter(version => EXACT.test(version) && !registry[name]!.versions[version]!.deprecated).sort(newestFirst)
    const want = major(tested[name]?.replace(/^[\^~]/, ''))
    // Never backwards: an app below its own pin would lose code it already uses.
    const forward = releases.filter(version => newestFirst(version, current) < 0)
    return [name, [...new Set([current, ...forward.filter(v => major(v) === want), ...forward.filter(v => major(v) === major(current)), ...forward])]]
  }))
  // Shared packages the app lacks and a version cannot do without. Read once: the search asks for every pair.
  type Need = [string, string]
  const needs = new Map([...domains].map(([name, versions]): [string, Map<string, Need[]>] => [name, new Map(versions.map((version): [string, Need[]] => {
    const { peerDependencies, peerDependenciesMeta } = registry[name]!.versions[version] ?? {}
    return [version, Object.entries(peerDependencies ?? {}).filter(([peer]) => peer.startsWith(SCOPE) && !domains.has(peer) && !peerDependenciesMeta?.[peer]?.optional)]
  }))]))
  const needsOf = (name: string, version: string) => needs.get(name)!.get(version)!
  const seen = new Map<string, boolean>()
  /** The first package that both need and no version of can satisfy both. */
  const clash = (a: string, va: string, b: string, vb: string) => needsOf(a, va).find(([peer, range]) => needsOf(b, vb).some(([other, wanted]) => {
    if (peer !== other || range === wanted) return false
    const id = `${range} & ${wanted}`
    if (!seen.has(id)) seen.set(id, overlap([range, wanted]))
    return !seen.get(id)
  }))?.[0]
  const sharedCopies = new Set<string>()
  const accepts = (name: string, version: string, dependency: string, selected: string) => {
    const manifest = registry[name]!.versions[version]
    const direct = sharedCopies.has(`${name} ${dependency}`) && manifest?.dependencies?.[dependency]
    const peer = manifest?.peerDependencies?.[dependency]
    return (!direct || satisfiesRange(selected, direct)) && (!peer || satisfiesRange(selected, peer))
  }
  const fits = (a: string, va: string, b: string, vb: string) =>
    accepts(a, va, b, vb) && accepts(b, vb, a, va) && !clash(a, va, b, vb)
  const wants = (from: readonly (readonly [string, string])[], peer: string) => from.flatMap(([name, version]) =>
    needsOf(name, version).filter(([other]) => other === peer).map(([, range]) => `${name} ${version} needs ${peer} ${range}`)).join(', and ')
  /** Drop every version that no version of some other package can stand beside. */
  const prune = (from: Map<string, string[]>): Map<string, string[]> | string => {
    const next = new Map(from)
    for (let changed = true; changed;) {
      changed = false
      for (const a of next.keys()) for (const [b, bs] of next) {
        if (a === b) continue
        const kept = next.get(a)!.filter(va => bs.some(vb => fits(a, va, b, vb)))
        if (!kept.length) {
          const [va, vb] = [next.get(a)![0]!, bs[0]!], peer = clash(a, va, b, vb)
          return `no published ${a} fits ${b} ${bs.length === 1 ? vb : 'at any version'}${peer ? `: ${wants([[a, va], [b, vb]], peer)}` : ''}`
        }
        if (kept.length < next.get(a)!.length) { next.set(a, kept); changed = true }
      }
    }
    return next
  }
  let failure = ''
  const search = (from: Map<string, string[]>): Map<string, string[]> | null => {
    const pruned = prune(from)
    if (typeof pruned === 'string') { failure ||= pruned; return null }
    // Settle what can stay first, so a package that moves gives way to one that need not.
    const open = [...pruned].filter(([, versions]) => versions.length > 1)
    const choice = open.find(([name, versions]) => versions[0] === pins[name]) ?? open[0]
    if (!choice) return pruned
    for (const version of choice[1]) {
      const found = search(new Map(pruned).set(choice[0], [version]))
      if (found) return found
    }
    return null
  }
  let found = search(domains)
  if (!found) return { succeeded: false, error: failure }
  const secondCopies = (set: Map<string, string[]>) => [...set].flatMap(([name, [version]]) =>
    Object.entries(registry[name]!.versions[version!]?.dependencies ?? {}).flatMap(([dependency, range]) => {
      const selected = set.get(dependency)?.[0]
      if (!selected || satisfiesRange(selected, range)) return []
      return [{ pair: `${name} ${dependency}`, message: `${name} ${version} brings its own ${dependency} ${range}, and the app gets ${selected}: two copies` }]
    }))
  // Try sharing each ordinary dependency while preserving the peer ranges and the pairs already shared.
  const tried = new Set<string>()
  for (;;) {
    const next = secondCopies(found).find(({ pair }) => !tried.has(pair))
    if (!next) break
    tried.add(next.pair)
    sharedCopies.add(next.pair)
    const shared = search(domains)
    if (shared) found = shared
    else sharedCopies.delete(next.pair)
  }
  const chosen = [...found].map(([name, [version]]) => [name, version!] as const)
  const lacking = chosen.flatMap(([name, version]) => needsOf(name, version))
  const missing = [...new Set(lacking.map(([peer]) => peer))]
  for (const peer of missing) {
    if (!overlap(lacking.filter(([other]) => other === peer).map(([, range]) => range))) return { succeeded: false, error: `no ${peer} suits them all: ${wants(chosen, peer)}` }
  }
  return { succeeded: true, versions: Object.fromEntries(chosen), missing: missing.map(peer => `add ${peer}: ${wants(chosen, peer)}`), secondCopies: secondCopies(found).map(({ message }) => message) }
}

/** Other libraries a moved package needs that the app has too old or not at all. The app chooses those versions itself. */
export function outgrownNeeds(manifests: readonly Manifest[], versions: Record<string, string>, floors: Record<string, string>, registry: Registry): string[] {
  const others = pinnedVersions(manifests, name => !name.startsWith(SCOPE))
  const all = manifests.flatMap(({ places }) => places.filter(({ kind }) => kind === 'pin').map(({ key, value }) => [key, value] as const))
  const fromCatalog = ([, value]: readonly [string, string]) => value.startsWith('catalog:')
  const named = new Map([...all.filter(fromCatalog), ...all.filter(entry => !fromCatalog(entry))])
  return Object.entries(versions).flatMap(([name, version]) => {
    const [old, now] = [floors[name]!, version].map(at => registry[name]!.versions[at])
    return Object.entries(now?.peerDependencies ?? {}).flatMap(([peer, range]) => {
      const before = old?.peerDependencies?.[peer]
      if (peer.startsWith(SCOPE) || before === range) return []
      const need = `${name} ${version} needs ${peer} ${range}`
      if (!named.has(peer)) return before || now!.peerDependenciesMeta?.[peer]?.optional ? [] : [`${need}, and the app does not have it`]
      if (!others[peer]) return satisfiesRange(named.get(peer)!, range) ? [] : [`${need}, and the app has it as ${named.get(peer)}`]
      return others[peer].filter(has => !satisfiesRange(has, range) && (!before || satisfiesRange(has, before))).map(has => `${need}, and the app has ${has}`)
    })
  })
}

interface AppImport { module: string; name: string; file: string; line: number }

/** Each name the app imports from a shared package. `*` stands for the whole module. */
export function readImports(appDir: string): AppImport[] {
  const found: AppImport[] = []
  const statement = /(?:^|\n)[ \t]*(?:import|export)\s+(?:type\s+)?([^'"`;]*?)\s*from\s*['"](@tangle-network\/[^'"]+)['"]/g
  const whole = /(?:import\s*\(\s*|(?:^|\n)[ \t]*(?:@?import|@config|@plugin)\s+(?:url\()?)['"](@tangle-network\/[^'"]+)['"]/g
  for (const file of appFiles(appDir, path => /\.(?:[cm]?[jt]sx?|css)$/.test(path))) {
    const text = readFileSync(join(appDir, file), 'utf8')
    const lineAt = (index: number) => text.slice(0, index).split('\n').length
    for (const match of text.matchAll(statement)) {
      const line = lineAt(match.index + match[0].length)
      const braces = /\{([\s\S]*)\}/.exec(match[1]!)?.[1]
      const names = braces?.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').split(',')
        .map(part => part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter(Boolean) ?? ['*']
      for (const name of names) found.push({ module: match[2]!, name, file, line })
    }
    for (const match of text.matchAll(whole)) found.push({ module: match[1]!, name: '*', file, line: lineAt(match.index + match[0].length) })
  }
  return found
}

/** One package's public names per import path, read from its published files. `null` means a path whose names cannot be listed. */
export type PackageNames = Map<string, Set<string> | null>

function targetFile(entry: unknown): string | null {
  if (typeof entry === 'string') return entry
  if (!entry || typeof entry !== 'object') return null
  const conditions = entry as Record<string, unknown>
  for (const key of ['types', 'import', 'style', 'default', 'require']) {
    const file = targetFile(conditions[key])
    if (file) return file
  }
  return null
}

function declaredNames(file: string, seen = new Set<string>()): Set<string> | null {
  if (seen.has(file)) return new Set()
  seen.add(file)
  let text: string
  try { text = readFileSync(file, 'utf8') } catch { return null }
  const names = new Set<string>()
  for (const match of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of match[1]!.split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).at(-1)
      if (name) names.add(name)
    }
  }
  for (const match of text.matchAll(/export\s+(?:declare\s+)?(?:abstract\s+)?(?:const|let|function|class|interface|type|enum|namespace)\s+([\w$]+)/g)) names.add(match[1]!)
  for (const match of text.matchAll(/export\s+\*\s+from\s+['"]([^'"]+)['"]/g)) {
    if (!match[1]!.startsWith('.')) return null
    const nested = declaredNames(join(file, '..', `${match[1]!.replace(/\.js$/, '')}.d.ts`), seen)
      ?? declaredNames(join(file, '..', match[1]!, 'index.d.ts'), seen)
    if (!nested) return null
    nested.forEach(name => names.add(name))
  }
  return names
}

/** Read an unpacked package's import paths and the names each one offers. */
export function readPackageNames(packageDir: string): PackageNames {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { name: string; exports?: Record<string, unknown> }
  const files = (readdirSync(packageDir, { recursive: true }) as string[]).map(file => `./${file.split(sep).join('/')}`)
  const names: PackageNames = new Map()
  for (const [path, entry] of Object.entries(manifest.exports ?? {})) {
    const target = targetFile(entry)
    if (!target) continue
    const [head, tail] = target.split('*')
    const matches = tail === undefined ? [['', target]] : files.filter(file => file.startsWith(head!) && file.endsWith(tail)).map(file => [file.slice(head!.length, file.length - tail.length), file])
    for (const [star, file] of matches) {
      names.set(manifest.name + path.slice(1).replace('*', star!), /\.d\.[cm]?ts$/.test(file!) ? declaredNames(join(packageDir, file!)) : null)
    }
  }
  return names
}

/** What the app uses that the new release no longer offers, each with where the name lives now. */
export function removedImports(imports: readonly AppImport[], before: PackageNames, after: PackageNames): string[] {
  const gone: string[] = []
  for (const { module, name, file, line } of imports) {
    const old = before.get(module)
    if (old === undefined) continue
    const now = after.get(module)
    if (now === undefined ? false : name === '*' || !old?.has(name) || now === null || now.has(name)) continue
    const homes = name === '*' ? [] : [...after].filter(([, names]) => names?.has(name)).map(([path]) => path)
    gone.push(`${file}:${line} ${name === '*' ? module : `${name} from ${module}`} is gone${homes.length ? `; now in ${homes.slice(0, 3).join(' or ')}` : ''}`)
  }
  return [...new Set(gone)]
}

/** App code whose exported name the shared package also offers, unless that file wraps the shared one: likely its own copy. */
export function likelyCopies(appDir: string, imports: readonly AppImport[], before: PackageNames, after: PackageNames): string[] {
  const homes = new Map<string, { path: string; fresh: boolean }>()
  const wrapped = new Set(imports.map(({ file, name }) => `${file} ${name}`))
  const known = new Set([...before.values()].flatMap(names => [...(names ?? [])]))
  for (const [path, names] of after) for (const name of names ?? []) if (!homes.has(name)) homes.set(name, { path, fresh: !known.has(name) })
  const copies: { text: string; fresh: boolean }[] = []
  for (const file of appFiles(appDir, path => /\.tsx?$/.test(path) && !/(^|\/)(tests?|e2e|scripts|fixtures|routes)\/|\.(test|spec|d)\.tsx?$/.test(path))) {
    const text = readFileSync(join(appDir, file), 'utf8')
    for (const match of text.matchAll(/^export (?:async )?(?:function|class) ([\w$]+)/gm)) {
      const home = homes.get(match[1]!)
      if (home && !wrapped.has(`${file} ${match[1]}`)) {
        copies.push({ fresh: home.fresh, text: `${file}:${text.slice(0, match.index).split('\n').length} ${match[1]} is also in ${home.path}${home.fresh ? ' (new since your version)' : ''}` })
      }
    }
  }
  return copies.sort((a, b) => Number(b.fresh) - Number(a.fresh)).map(copy => copy.text)
}
