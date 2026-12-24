import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Browser-safe subpath manifest — enumerated from package.json `exports`, not a
 * top-level `*-react` readdir. Client components import these subpaths directly;
 * if anything reachable from one gains a Node-only or agent-runtime import,
 * every consumer's client bundle crashes on module load (legal-agent #256,
 * tax-agent #372). The old readdir walked only top-level `*-react` DIRS, so
 * NESTED browser entries (`web-react/terminal`, `design-canvas-react/engine`,
 * every `*-react/lazy`, `vault/lazy`, `hosted-agent/react`) were never checked — the exact blind spot
 * that reopens the crash class. This derives the set straight from the shipped
 * `exports` map instead, so a new nested react/lazy entry is covered the moment
 * it is published.
 *
 * Server-side subpaths (Node imports fine there) are simply not browser-intended
 * and are excluded by the predicate below: runtime, sandbox, billing, tangle,
 * eval(-campaign), store, platform, teams(non-react), preset-cloudflare, tools,
 * missions, knowledge(-loop), skills, profile, run, config, composer, assistant,
 * model-resolution, integrations, intakes/design-canvas/sequences (non-react),
 * vault (non-lazy), brand-extraction, theme-contract (reads fs).
 */

const ROOT = resolve(__dirname, '..')
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
  exports: Record<string, { import?: string; default?: string } | string>
}

/** Non-react subpaths a client bundle imports directly (pure mechanism / data,
 *  no engine, no node builtins). Kept explicit — these are stable and few; the
 *  react/lazy family is derived dynamically below. */
const BROWSER_NONREACT = new Set([
  'catalog',
  'channels',
  'documents/xlsx',
  'theme',
  'theme/dom',
  'stream',
  'trace',
  'redact',
  'crypto',
  'web',
  'harness',
  // Policy predicates + catalog metadata shapes; a picker filters its offered
  // catalog client-side with the same filter the server enforces at the seam.
  'policy-filters',
  'plans',
  // The record leaf is the review-queue vocabulary + the pure fold; a client
  // renders proposed entries from it. Its drizzle sibling is a separate subpath.
  'record',
  // The openui leaf is the message-segment parser + the form/action contract; a
  // chat body imports the parser directly. Its route factory is web-standard
  // `Request`/`Response` only, so the whole subpath stays client-safe.
  'openui',
  // The copy-quality leaf is a pure scanner over strings; an editor can lint a
  // draft in the browser with the same rules the server scores.
  'copy-quality',
  // The profile editor's port types, wire client, and URL policy; its server
  // handler is the separate `profile-editor/server` subpath.
  'profile-editor',
  // Agent surfaces render strings and answer web-standard Requests; a docs
  // page imports the setup skill text from it.
  'agent-surfaces',
  // Held Hub actions in an owner's words: pure presentation a chat imports
  // beside its React surfaces.
  'hub-approvals',
])

/** Browser-intended when a client bundle imports it: the whole `*-react` family,
 *  `hosted-agent/react`, and nested `/engine`, `/lazy`, or `/terminal` entries
 *  (browser-safe by construction), or a known pure-mechanism subpath. */
function isBrowserIntended(subpath: string): boolean {
  return /-react(\/|$)/.test(subpath) || subpath.startsWith('hosted-agent/react') || subpath.endsWith('/lazy') || BROWSER_NONREACT.has(subpath)
}

function importTarget(entry: { import?: string; default?: string } | string): string | undefined {
  return typeof entry === 'string' ? entry : entry.import ?? entry.default
}

/** `./dist/x/y.js` → the `src/x/y.{ts,tsx}` that produced it, or null. */
function distToSrc(target: string): string | null {
  const m = target.match(/^\.\/dist\/(.+)\.js$/)
  if (!m) return null
  for (const ext of ['ts', 'tsx']) {
    const candidate = resolve(ROOT, 'src', `${m[1]}.${ext}`)
    if (existsSync(candidate)) return candidate
  }
  return null
}

// { subpath -> src file } for every browser-intended export.
const BROWSER_SAFE_ENTRYPOINTS: Record<string, string> = {}
/** Browser-intended `.js` exports whose src file could not be resolved — a
 *  walk blind spot; asserted empty below. */
const UNRESOLVED: string[] = []
for (const [key, entry] of Object.entries(pkg.exports)) {
  const subpath = key.replace(/^\.\/?/, '') // "./web-react" -> "web-react", "." -> ""
  if (!subpath || !isBrowserIntended(subpath)) continue
  const target = importTarget(entry)
  if (!target || target.endsWith('.css')) continue // CSS assets are not import graphs
  const src = distToSrc(target)
  if (!src) {
    UNRESOLVED.push(`${key} -> ${target}`)
    continue
  }
  BROWSER_SAFE_ENTRYPOINTS[subpath] = src
}

/** Every Node builtin, in BOTH spellings. The `node:` prefix is one regex; the
 *  BARE spelling needs the full list, and the old three-name allowlist
 *  (`child_process`/`fs`/`util`) let `import { join } from 'path'` and
 *  `import { createHash } from 'crypto'` through a browser-safe graph with all
 *  25 assertions green — measured, by injecting exactly that into
 *  `runtime/model-catalog.ts` (reachable from `/catalog`). Those two are the
 *  most common accidental server imports in this codebase, so the list is the
 *  whole builtin set rather than a growing allowlist of names someone
 *  remembered. */
const NODE_BUILTINS = [
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'fs/promises',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'path/posix',
  'path/win32',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'stream/consumers',
  'stream/promises',
  'stream/web',
  'string_decoder',
  'sys',
  'timers',
  'timers/promises',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'util/types',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
]

const FORBIDDEN = [
  /^node:/,
  /^@tangle-network\/agent-runtime/,
  ...NODE_BUILTINS.map((name) => new RegExp(`^${name.replace('/', '\\/')}$`)),
]

/** Server halves no client graph may reach: the sidecar bearer and its answer
 *  route, vault deletion policy, work-product store writes, and the turn-stream
 *  lock and broadcast protocol. */
const SERVER_ONLY_FILES =
  /src\/(?:interactions\/(?:sidecar|route)|vault\/server|work-product\/(?:route|tools|service|provenance))\.ts$|src\/turn-stream\//

/** Static + dynamic + side-effect import specifiers in a source file. */
function importSpecs(src: string): string[] {
  const specs: string[] = []
  for (const re of [
    /from\s+['"]([^'"]+)['"]/g, // import/export ... from '...'
    /import\s*\(\s*['"]([^'"]+)['"]/g, // dynamic import('...')
    /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g, // side-effect import '...'
  ]) {
    for (const m of src.matchAll(re)) if (m[1]) specs.push(m[1])
  }
  return specs
}

/** Resolve a relative specifier to a real .ts/.tsx file, or null. */
function resolveLocal(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec)
  const candidates = /\.(ts|tsx)$/.test(base)
    ? [base]
    : [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  return null
}

function walk(entry: string): Set<string> {
  const seen = new Set<string>()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    expect(file, `${entry} reaches server-only module ${file}`).not.toMatch(SERVER_ONLY_FILES)
    for (const spec of importSpecs(readFileSync(file, 'utf8'))) {
      for (const bad of FORBIDDEN) {
        expect(spec, `${file} imports forbidden "${spec}"`).not.toMatch(bad)
      }
      if (spec.startsWith('.')) {
        const next = resolveLocal(file, spec)
        // An unresolvable local import means the walk has a blind spot — fail
        // loud instead of silently skipping a subtree.
        expect(next, `${file} has unresolvable local import "${spec}"`).not.toBeNull()
        queue.push(next!)
      }
    }
  }
  return seen
}

describe('browser-safe subpath manifest', () => {
  it('every browser-intended export resolves to a source file (no walk blind spot)', () => {
    expect(UNRESOLVED, `unresolved browser-intended exports: ${UNRESOLVED.join(', ')}`).toEqual([])
    expect(Object.keys(BROWSER_SAFE_ENTRYPOINTS).length).toBeGreaterThan(0)
  })

  for (const [name, entry] of Object.entries(BROWSER_SAFE_ENTRYPOINTS)) {
    it(`${name} reaches no node builtins or agent-runtime imports`, () => {
      const seen = walk(entry)
      expect(seen.size).toBeGreaterThan(0)
    })
  }

  it('covers the nested react/lazy entries the old readdir missed (#256/#372 class)', () => {
    for (const required of [
      'web-react/terminal',
      'design-canvas-react/engine',
      'design-canvas-react/lazy',
      'vault/lazy',
    ]) {
      expect(
        BROWSER_SAFE_ENTRYPOINTS[required],
        `${required} exists in exports but is missing from the browser-safe manifest`,
      ).toBeDefined()
    }
  })

  it('the walk traverses into shared files, not just the entry module', () => {
    // catalog re-exports the model catalogue pipeline shared with /runtime;
    // if the traversal ever stops at the entry file this canary goes red.
    const catalog = walk(BROWSER_SAFE_ENTRYPOINTS.catalog!)
    expect([...catalog].some((f) => f.endsWith('runtime/model-catalog.ts'))).toBe(true)
    // web-react must pull in the chat-stream + interactions modules.
    const webReact = walk(BROWSER_SAFE_ENTRYPOINTS['web-react']!)
    expect([...webReact].some((f) => f.endsWith('web-react/chat-stream.ts'))).toBe(true)
    expect([...webReact].some((f) => f.endsWith('web-react/chat-interactions.ts'))).toBe(true)
    // The clients of those server-only files must themselves be walked.
    for (const [name, file] of [
      ['web-react', 'web-react/interaction-question-card.tsx'],
      ['web-react', 'web-react/use-chat-interactions.ts'],
      ['vault/lazy', 'vault/VaultPane.tsx'],
      ['work-product-react', 'work-product/types.ts'],
    ] as const) {
      expect([...walk(BROWSER_SAFE_ENTRYPOINTS[name]!)].some((f) => f.endsWith(file)), `${name} walks ${file}`).toBe(true)
    }
  })
})
