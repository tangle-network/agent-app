/**
 * Every place an app's manifests name a version, by its path in the file.
 *
 * One list serves finding the versions, changing them and saying what is left for a person, so a place that is
 * found but not changed is always named. Each entry keeps the offset of its text, so an edit leaves the rest alone.
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { trackedFiles } from '../signoff/worker-defaults'
import { satisfiesRange } from './range'
import { sourceDirectoryEntries } from './source-entries'

export const SCOPE = '@tangle-network/'
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.wrangler', '.react-router', '.next', '.turbo', '.cache', '.worktrees', '.claude', 'fixtures', '__fixtures__'])

/** Regular app files, relative to the app root. In a Git checkout, only tracked files are eligible. */
export function appFiles(appDir: string, wanted: (path: string) => boolean): string[] {
  const root = realpathSync(appDir)
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      return trackedFiles(root).filter(rel => {
        if (!wanted(rel) || rel.split('/').some(part => SKIP.has(part))) return false
        const file = join(root, rel)
        return lstatSync(file, { throwIfNoEntry: false })?.isFile() && realpathSync(file) === file
      })
    }
    if (dir === dirname(dir)) break
  }
  // An unpacked app can also be upgraded. Keep nested checkouts outside its file list.
  const walk = (dir: string): string[] => sourceDirectoryEntries(dir, appDir, []).flatMap(({ entry, full, rel }) =>
    entry.isDirectory() ? (SKIP.has(entry.name) || existsSync(join(full, '.git')) ? [] : walk(full)) : entry.isFile() && wanted(rel) ? [rel] : [])
  return walk(appDir)
}

interface Entry { path: string[]; value: string; at: number }

function jsonEntries(text: string, file: string): Entry[] {
  try {
    JSON.parse(text)
  } catch (error) {
    throw new Error(`Invalid manifest ${file}: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
  const entries: Entry[] = []
  const token = /\s*("(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+)/y
  const next = () => token.exec(text)![1]!
  const read = (path: string[]): void => {
    const start = next()
    if (start === '{') {
      for (let key = next(); key !== '}'; key = next()) {
        if (key === ',') key = next()
        next()
        read([...path, JSON.parse(key) as string])
      }
    } else if (start === '[') {
      for (let index = 0; ; index += 1) {
        const from = token.lastIndex
        const item = next()
        if (item === ']') break
        if (item !== ',') token.lastIndex = from
        read([...path, String(index)])
      }
    } else if (start.startsWith('"')) entries.push({ path, value: JSON.parse(start) as string, at: token.lastIndex - start.length + 1 })
  }
  read([])
  return entries
}

/** The block style pnpm writes. A line that names a shared package in any other style is returned as unread. */
function yamlEntries(text: string): { entries: Entry[]; unread: number[] } {
  const entries: Entry[] = []
  const unread: number[] = []
  const parents: { indent: number; key: string; items: number }[] = []
  let start = 0
  for (const [index, line] of text.split('\n').entries()) {
    const lineStart = start
    start += line.length + 1
    const [, space, dash, rest] = /^(\s*)(-\s+)?(.*?)\s*$/.exec(line)!
    if (!rest || rest.startsWith('#')) continue
    const indent = space!.length
    while (parents.length && (dash ? parents.at(-1)!.indent > indent : parents.at(-1)!.indent >= indent)) parents.pop()
    const key = dash ? null : /^(?:"([^"]*)"|'([^']*)'|([^\s"'#{[][^:]*?))\s*:(?=\s|$)\s*/.exec(rest)
    const from = key ? key[0].length : 0
    const scalar = /^(?:"([^"]*)"|'([^']*)'|([^\s"'#{[|>&*][^#]*?))(?:\s+#.*)?$/.exec(rest.slice(from))
    const name = key && (key[1] ?? key[2] ?? key[3]!)
    if ((key || dash) && scalar) {
      const parent = parents.at(-1)
      entries.push({
        path: [...parents.map(at => at.key), name ?? String(parent ? parent.items++ : 0)],
        value: scalar[1] ?? scalar[2] ?? scalar[3]!,
        at: lineStart + indent + (dash?.length ?? 0) + from + (scalar[3] === undefined ? 1 : 0),
      })
    } else if (name && /^(?:#.*)?$/.test(rest.slice(from))) parents.push({ indent, key: name, items: 0 })
    else if (rest.includes(SCOPE)) unread.push(index + 1)
  }
  return { entries, unread }
}

type Kind = 'pin' | 'override' | 'peer' | 'rule' | 'patch' | 'age'

/** What a path in a manifest means, and the name or selector it is about. `null` means a place this does not know. */
function placeOf(path: readonly string[]): { kind: Kind; key: string } | null {
  const [top, ...rest] = path[0] === 'pnpm' || path[0] === 'workspaces' ? path.slice(1) : path
  const key = rest.at(-1) ?? ''
  if (rest.length === 1 && ['dependencies', 'devDependencies', 'optionalDependencies', 'catalog'].includes(top!)) return { kind: 'pin', key }
  if (top === 'catalogs' && rest.length === 2) return { kind: 'pin', key }
  // npm nests one object per parent; `.` is the parent itself.
  if (top === 'overrides' || top === 'resolutions') return { kind: 'override', key: rest.filter(part => part !== '.').join('>') }
  if (top === 'peerDependencies' && rest.length === 1) return { kind: 'peer', key }
  if (top === 'peerDependencyRules' && rest[0] === 'allowedVersions') return { kind: 'rule', key }
  if (top === 'patchedDependencies') return { kind: 'patch', key }
  if (top === 'minimumReleaseAgeExclude') return { kind: 'age', key }
  return null
}

interface Selector { parent?: string; name: string; range?: string }

/** `parent>name@range`, in the spellings of pnpm, npm and yarn. */
function readSelector(key: string): Selector | null {
  const name = '((?:@[\\w.-]+/)?[\\w.-]+)(?:@([\\s\\d.x*^~<>=|-]+))?$'
  const alone = new RegExp(`^${name}`).exec(key)
  if (alone) return { name: alone[1]!, range: alone[2] }
  const nested = new RegExp(`^(.+?)[>/]${name}`).exec(key)
  return nested && { parent: nested[1] === '**' ? undefined : nested[1], name: nested[2]!, range: nested[3] }
}

interface Pin { name: string; version: string; at: number }
interface Place extends Entry { kind: Kind | null; key: string; target: Selector | null }
export interface Manifest { file: string; text: string; places: Place[]; pins: Pin[]; unread: number[] }

const VERSION = /^[\^~]?(\d+\.\d+\.\d+)$/

/** Every manifest of the app. A pin is a version this command changes: a dependency, a catalog entry or an override for the whole app. */
export function readManifests(appDir: string): Manifest[] {
  return appFiles(appDir, path => /(^|\/)(package\.json|pnpm-workspace\.yaml)$/.test(path)).map((file): Manifest => {
    const text = readFileSync(join(appDir, file), 'utf8')
    const { entries, unread } = file.endsWith('.yaml') ? yamlEntries(text) : { entries: jsonEntries(text, file), unread: [] }
    const places = entries.map((entry): Place => {
      const { kind, key } = placeOf(entry.path) ?? { kind: null, key: entry.path.at(-1) ?? '' }
      return { ...entry, kind, key, target: readSelector(key) }
    })
    const pins = places.flatMap(({ kind, target, value, at }): Pin[] => {
      const version = VERSION.exec(value)?.[1]
      if (!version || !target || target.parent || target.range || (kind !== 'pin' && kind !== 'override')) return []
      return [{ name: target.name, version, at: at + value.length - version.length }]
    })
    return { file, text, places, pins, unread }
  })
}

interface PinEdit { file: string; after: string; changes: string[] }

/** Each pin raised to the chosen version, and each moved package put on the release-age list the app already keeps. */
export function rewritePins(manifests: readonly Manifest[], versions: Record<string, string>): PinEdit[] {
  const behind = (pin: Pin) => versions[pin.name] !== undefined && versions[pin.name] !== pin.version
  const moved = [...new Set(manifests.flatMap(({ pins }) => pins.filter(behind).map(({ name }) => name)))]
  return manifests.flatMap(({ file, text, places, pins }) => {
    const changes: string[] = []
    const splices: { at: number; drop: number; put: string }[] = pins.filter(behind).map(({ name, version, at }) => {
      changes.push(`${name} ${version} -> ${versions[name]}`)
      return { at, drop: version.length, put: versions[name]! }
    })
    // pnpm holds back a fresh release unless the list names it. The first entry that matches a name decides.
    const list = places.filter(({ kind }) => kind === 'age').map(place => {
      const [, glob, range] = /^(@?[^@]+)(?:@(.*))?$/.exec(place.value) ?? ['', place.value]
      return { ...place, range, names: new RegExp(`^${glob!.replace(/[.+?^${}()|[\]\\/]/g, '\\$&').replace(/\*/g, '.*')}$`) }
    })
    const last = list.at(-1)
    let added = ''
    for (const name of last ? moved : []) {
      const version = versions[name]!
      const entry = list.find(({ names }) => names.test(name))
      if (entry && (entry.range === undefined || satisfiesRange(version, entry.range))) continue
      const put = list.some(({ value, range }) => value.startsWith(SCOPE) && range) ? `${name}@${version}` : name
      changes.push(`${put} may be new`)
      if (entry) splices.push({ at: entry.at + entry.value.length - entry.range!.length, drop: entry.range!.length, put: version })
      else if (file.endsWith('.yaml')) added += `\n${/^[ \t]*-[ \t]+/.exec(text.slice(text.lastIndexOf('\n', last!.at) + 1))![0]}'${put}'`
      else added += `,${/\s*$/.exec(text.slice(0, last!.at - 1))![0] || ' '}"${put}"`
    }
    if (added) {
      const end = last!.at + last!.value.length
      const lineEnd = /\r?\n|$/.exec(text.slice(end))!.index
      splices.push({ at: file.endsWith('.yaml') ? end + lineEnd : end + 1, drop: 0, put: added })
    }
    const after = splices.sort((a, b) => b.at - a.at).reduce((so, { at, drop, put }) => so.slice(0, at) + put + so.slice(at + drop), text)
    return after === text ? [] : [{ file, after, changes }]
  })
}

/** Every other place that names a shared package and does not agree with the chosen versions. This command leaves them as they are. */
export function leftByHand(manifests: readonly Manifest[], versions: Record<string, string>): string[] {
  const own = new Set(manifests.flatMap(({ places }) => places.filter(({ path }) => path.join() === 'name').map(({ value }) => value)))
  const moved = new Set(manifests.flatMap(({ pins }) => pins.filter(({ name, version }) => versions[name] && versions[name] !== version).map(({ name }) => name)))
  const fits = (name: string, range: string) => versions[name] !== undefined && satisfiesRange(versions[name], range)
  const lines = manifests.flatMap(({ file, places, pins, unread }) => [
    ...unread.map(line => `${file}:${line} names a shared package in a style this does not read`),
    ...places.flatMap(({ path, kind, target, value, key, at }): string[] => {
      const alias = /^npm:(@tangle-network\/[\w.-]+)@(.+)$/.exec(value)
      if (alias) return fits(alias[1]!, alias[2]!) ? [] : [`${file}: ${key} is ${alias[1]} ${alias[2]} under another name`]
      const parent = target?.parent ? readSelector(target.parent) : null
      if (kind === 'override' && parent?.range && parent.name.startsWith(SCOPE) && versions[parent.name] && !fits(parent.name, parent.range)) {
        return [`${file}: the override ${key} is for ${parent.range}, and ${parent.name} is now ${versions[parent.name]}`]
      }
      if (!target?.name.startsWith(SCOPE)) return []
      const { name, range } = target
      const chosen = versions[name]
      const now = chosen ?? 'a version this did not check'
      if (kind === 'patch') {
        const settled = chosen ? range === chosen || (!moved.has(name) && fits(name, range ?? '*')) : !moved.size
        return settled ? [] : [`${file}: ${name} has a patch made for ${range ?? 'every version'}; check that it still applies to ${now}`]
      }
      if (/^(?:workspace:|link:|\$|-$)/.test(value) || pins.some(pin => pin.at >= at && pin.at <= at + value.length)) return []
      if (value.startsWith('catalog:') ? chosen : fits(name, value)) return []
      switch (kind) {
        case 'pin': return own.has(name) ? [] : [`${file}: ${name} is ${value}, and the others get ${now}`]
        case 'override': return range && chosen && !fits(name, range) ? []
          : [`${file}: ${target.parent ? `under ${target.parent}, ` : ''}${name}${range ? `@${range}` : ''} is forced to ${value}, and the app gets ${now}; left as it is`]
        case 'peer': return chosen ? [`${file}: peerDependencies takes ${name} ${value}, not ${chosen}`] : []
        case 'rule': return chosen ? [`${file}: allowedVersions keeps ${name} at ${value}, but it is now ${chosen}`] : []
        default: return VERSION.test(value) ? [`${file}: ${path.join('.')} says ${value}, and the app gets ${now}`] : []
      }
    }),
  ])
  return [...new Set(lines)]
}
