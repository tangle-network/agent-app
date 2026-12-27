// Imports nothing: the release check loads this file with plain Node, before anything is installed.

/**
 * Minimal range satisfaction for the ranges peer floors actually use:
 * `>=x <y`, `^x.y.z`, `~x.y.z`, `x.y.z`, `x`, `x.y`, and `*`.
 *
 * Hand-rolled rather than taking a `semver` dependency, because this package
 * ships zero runtime dependencies and a checker that forces one on every
 * consumer is a worse trade than 40 lines of comparison. Prerelease versions
 * compare by their release part — a floor is about the wire contract, and a
 * prerelease of a satisfying version speaks it.
 */
function parseVersion(version: string): [number, number, number] {
  const [core] = version.split(/[-+]/)
  const parts = (core ?? '').split('.').map((p) => Number.parseInt(p, 10))
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

function compare(a: string, b: string): number {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  for (let i = 0; i < 3; i += 1) {
    if (va[i]! !== vb[i]!) return va[i]! < vb[i]! ? -1 : 1
  }
  return 0
}

function satisfiesComparator(version: string, comparator: string): boolean {
  const trimmed = comparator.trim()
  if (!trimmed || trimmed === '*' || trimmed === 'x') return true
  const match = /^(>=|<=|>|<|=|\^|~)?\s*v?(.+)$/.exec(trimmed)
  if (!match) return false
  const [, op = '=', target = ''] = match
  const cmp = compare(version, target)
  switch (op) {
    case '>=': return cmp >= 0
    case '<=': return cmp <= 0
    case '>': return cmp > 0
    case '<': return cmp < 0
    // A bare `4` or `4.2` takes every version that starts with it.
    case '=': return parseVersion(version).slice(0, target.split(/[-+]/)[0]!.split('.').filter((part) => /^\d+$/.test(part)).length || 3)
      .every((part, index) => part === parseVersion(target)[index])
    case '~': {
      // ~1.2.3 allows patch bumps; ~1.2 allows minor.
      const [major, minor] = parseVersion(target)
      const [vMajor, vMinor] = parseVersion(version)
      return cmp >= 0 && vMajor === major && vMinor === minor
    }
    case '^': {
      // A caret on a 0.x version is MINOR-locked: ^0.36.0 can never resolve to
      // 0.38.0. That is the single most common reason a floor cannot be met by
      // reinstalling, so it is modelled exactly rather than approximated.
      const [major, minor] = parseVersion(target)
      const [vMajor, vMinor] = parseVersion(version)
      if (cmp < 0) return false
      if (major > 0) return vMajor === major
      if (minor > 0) return vMajor === 0 && vMinor === minor
      return vMajor === 0 && vMinor === 0
    }
    default: return false
  }
}

export function satisfiesRange(version: string, range: string): boolean {
  // `||` is alternation; whitespace inside an alternative is conjunction.
  return range.split('||').some((alternative) =>
    alternative.trim().split(/\s+/).filter(Boolean).every((c) => satisfiesComparator(version, c)),
  )
}
