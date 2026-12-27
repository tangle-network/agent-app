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
import { satisfiesRange } from './range'
import { sourceDirectoryEntries } from './source-entries'

export interface PublishedVersion {
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  devDependencies?: Record<string, string>
  deprecated?: string
}
/** What the registry says about one package. */
export interface PublishedPackage { latest: string; versions: Record<string, PublishedVersion> }
export type Registry = Record<string, PublishedPackage>

const SCOPE = '@tangle-network/'
const SHELL = '@tangle-network/agent-app'
const EXACT = /^\d+\.\d+\.\d+$/
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.wrangler', '.react-router', '.next', '.turbo', '.cache', '.worktrees'])

const parts = (version: string) => version.split('.').map(Number)
const major = (version: string | undefined) => version?.split('.')[0]
const newestFirst = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)]
  return y[0]! - x[0]! || y[1]! - x[1]! || y[2]! - x[2]!
}

/** Every file under the app that this looks at, by repo-relative path. */
export function appFiles(appDir: string, wanted: (path: string) => boolean): string[] {
  const walk = (dir: string): string[] => sourceDirectoryEntries(dir, appDir, []).flatMap(({ entry, full, rel }) =>
    entry.isDirectory() ? (SKIP.has(entry.name) ? [] : walk(full)) : entry.isFile() && wanted(rel) ? [rel] : [])
  return walk(appDir)
}

type Manifest = Record<'dependencies' | 'devDependencies' | 'optionalDependencies', Record<string, string> | undefined>

/** The versions the app pins, shared ones unless asked otherwise, taking the lowest where two manifests disagree. */
export function readPins(appDir: string, wanted = (name: string) => name.startsWith(SCOPE)): Record<string, string> {
  const pins: Record<string, string> = {}
  for (const file of appFiles(appDir, path => /(^|\/)package\.json$/.test(path))) {
    const manifest = JSON.parse(readFileSync(join(appDir, file), 'utf8')) as Manifest
    for (const [name, spec] of Object.entries({ ...manifest.optionalDependencies, ...manifest.devDependencies, ...manifest.dependencies })) {
      const version = spec.replace(/^[\^~]/, '')
      if (!wanted(name) || !EXACT.test(version)) continue
      if (!pins[name] || newestFirst(pins[name]!, version) < 0) pins[name] = version
    }
  }
  return pins
}

export type MatchingSet =
  | { succeeded: true; versions: Record<string, string>; missing: Record<string, string> }
  | { succeeded: false; error: string }

/** The published versions that satisfy one another, changing as few of the app's pins as possible. */
export function matchingSet(pins: Record<string, string>, registry: Registry, shellVersion?: string): MatchingSet {
  const target = shellVersion ?? registry[SHELL]?.latest
  if (!target || !registry[SHELL]?.versions[target]) return { succeeded: false, error: `${SHELL}@${target} is not published` }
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
  const fits = (a: string, va: string, b: string, vb: string) => {
    const ab = registry[a]!.versions[va]?.peerDependencies?.[b]
    const ba = registry[b]!.versions[vb]?.peerDependencies?.[a]
    return (!ab || satisfiesRange(vb, ab)) && (!ba || satisfiesRange(va, ba))
  }
  /** Drop every version that no version of some other package can stand beside. */
  const prune = (from: Map<string, string[]>): Map<string, string[]> | string => {
    const next = new Map(from)
    for (let changed = true; changed;) {
      changed = false
      for (const a of next.keys()) for (const [b, bs] of next) {
        if (a === b) continue
        const kept = next.get(a)!.filter(va => bs.some(vb => fits(a, va, b, vb)))
        if (!kept.length) return `no published ${a} fits ${b} ${bs.length === 1 ? bs[0] : 'at any version'}`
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
  const found = search(domains)
  if (!found) return { succeeded: false, error: failure }
  const versions = Object.fromEntries([...found].map(([name, [version]]) => [name, version!]))
  const missing: Record<string, string> = {}
  for (const [name, version] of Object.entries(versions)) {
    const published = registry[name]!.versions[version]
    for (const [peer, range] of Object.entries(published?.peerDependencies ?? {})) {
      if (peer.startsWith(SCOPE) && !versions[peer] && !published?.peerDependenciesMeta?.[peer]?.optional) missing[peer] = range
    }
  }
  return { succeeded: true, versions, missing }
}

/** Other libraries that fit before the move and do not after it. The app chooses those versions itself. */
export function outgrownNeeds(appDir: string, versions: Record<string, string>, pins: Record<string, string>, registry: Registry): string[] {
  const others = readPins(appDir, name => !name.startsWith(SCOPE))
  return Object.entries(versions).flatMap(([name, version]) => {
    const [old, now] = [pins[name]!, version].map(at => registry[name]!.versions[at]?.peerDependencies ?? {})
    return Object.entries(now!).filter(([peer, range]) => others[peer] && !satisfiesRange(others[peer], range) && (!old![peer] || satisfiesRange(others[peer], old![peer])))
      .map(([peer, range]) => `${name} ${version} needs ${peer} ${range}, and the app has ${others[peer]}`)
  })
}

export interface PinEdit { file: string; before: string; after: string; changes: string[] }

/** Every manifest line, override and release-age exception that names a moved package, rewritten in place. */
export function rewritePins(appDir: string, versions: Record<string, string>, pins: Record<string, string>): { edits: PinEdit[]; byHand: string[] } {
  const moved = Object.entries(versions).filter(([name, version]) => pins[name] !== version)
  const edits: PinEdit[] = []
  const byHand: string[] = []
  for (const file of appFiles(appDir, path => /(^|\/)(package\.json|pnpm-workspace\.yaml)$/.test(path))) {
    const before = readFileSync(join(appDir, file), 'utf8')
    const changes: string[] = []
    let after = before
    const yaml = file.endsWith('.yaml')
    for (const [name, version] of moved) {
      const key = name.replace(/[/.]/g, '\\$&')
      // Three-part versions only: `"agent-eval": "2"` under allowedVersions is a rule, not a pin.
      after = after.replace(new RegExp(`(["']?${key}["']?\\s*:\\s*["']?[\\^~]?)(\\d+\\.\\d+\\.\\d+)(?=["'\\s])`, 'g'), (whole, head: string, old: string) => {
        if (old === version) return whole
        changes.push(`${name} ${old} -> ${version}`)
        return head + version
      })
      after = after.replace(new RegExp(`(${key}@)\\d+\\.\\d+\\.\\d+(?=["'\\s])`, 'g'), (whole, head: string) => {
        if (whole !== head + version) changes.push(`${head}${version} may be new`)
        return head + version
      })
      // pnpm holds back a fresh release, so a moved package has to be on the list the app already keeps.
      after = after.replace(yaml ? /(minimumReleaseAgeExclude:\n)((?:[ \t]+- .*\n?)+)/ : /("minimumReleaseAgeExclude"\s*:\s*\[)([^\]]*?)(\s*\])/, (whole, head: string, list: string, tail?: string) => {
        if (new RegExp(`${key}(?:@|["'\\s]|$)`).test(list)) return whole
        const entry = new RegExp(`${SCOPE.replace('/', '\\/')}[a-z-]+@`).test(list) ? `${name}@${version}` : name
        changes.push(`${entry} may be new`)
        if (yaml) return `${head}${list.replace(/\n?$/, '\n')}${/^[ \t]+/.exec(list)?.[0] ?? '  '}- '${entry}'\n`
        return `${head}${list}${list.trim() ? ',' : ''}${/\n[ \t]*/.exec(list)?.[0] ?? ' '}"${entry}"${tail ?? ''}`
      })
    }
    if (!yaml) {
      const allowed = (JSON.parse(after) as { pnpm?: { peerDependencyRules?: { allowedVersions?: Record<string, string> } } }).pnpm?.peerDependencyRules?.allowedVersions
      for (const [name, rule] of Object.entries(allowed ?? {})) {
        const version = versions[name]
        if (version && /^\d+$/.test(rule) && major(version) !== rule) byHand.push(`${file}: allowedVersions keeps ${name} at ${rule}, but it is now ${version}`)
      }
    }
    if (after !== before) edits.push({ file, before, after, changes })
  }
  return { edits, byHand }
}

export interface AppImport { module: string; name: string; file: string; line: number }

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
