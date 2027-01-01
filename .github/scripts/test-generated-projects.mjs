import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const NODE_RANGE = '>=22.13'
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000
const PACK_TIMEOUT_MS = 2 * 60 * 1000
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const shellManifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
const { packageManager, devDependencies } = shellManifest
const PNPM_VERSION = packageManager.replace(/^pnpm@/, '')
const createAgentAppDir = join(repo, 'create-agent-app')
const workspaceProof = fileURLToPath(new URL('../../create-agent-app/proof/workspace-browser.mjs', import.meta.url))
const workProof = fileURLToPath(new URL('../../create-agent-app/proof/work-browser.mjs', import.meta.url))
const require = createRequire(import.meta.url)
const semver = require('semver')
const npmPackagePath = require.resolve('npm/package.json')
const npmCli = join(dirname(npmPackagePath), 'bin', 'npm-cli.js')
const playwrightCli = join(dirname(require.resolve('playwright/package.json')), 'cli.js')
const dependencyCohort = process.env.AGENT_APP_TEST_COHORT
  ? JSON.parse(process.env.AGENT_APP_TEST_COHORT)
  : {}
const AGENT_EVAL = '@tangle-network/agent-eval'
// `--bare` proves only the bare consumers and skips the generated projects.
const bareOnly = process.argv.includes('--bare')
// `--only=work` proves one generated project while working on it.
const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice('--only='.length)
const variants = ['headless', 'chat', 'work'].filter((variant) => !only || variant === only)
if (!variants.length) throw new Error(`No generated project is called ${only}`)

function commandLabel(command, args) {
  return [command, ...args].map((value) => JSON.stringify(value)).join(' ')
}

function assertSuccess(result, label) {
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(`${label} timed out`)
  }
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${label} exited with status ${result.status ?? 'unknown'}${result.signal ? ` (signal ${result.signal})` : ''}`)
  }
}

function run(command, args, { cwd = repo, env, timeout = COMMAND_TIMEOUT_MS } = {}) {
  const label = commandLabel(command, args)
  process.stdout.write(`\n$ ${label}\n`)
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    timeout,
  })
  assertSuccess(result, label)
}

function capture(command, args, { cwd = repo, env, timeout = COMMAND_TIMEOUT_MS } = {}) {
  const label = commandLabel(command, args)
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env,
    maxBuffer: 20 * 1024 * 1024,
    timeout,
  })
  if (result.status !== 0 || result.error) {
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  }
  assertSuccess(result, label)
  return result.stdout
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`)
  }
}

function assertPaths(pack, expectedPaths) {
  const files = new Map(pack.files.map((file) => [file.path, file]))
  for (const path of expectedPaths) {
    if (!files.has(path)) {
      throw new Error(`${pack.name} tarball is missing ${path}`)
    }
  }
  return files
}

function packPackage(cwd, destination, env) {
  const output = capture(
    process.execPath,
    [npmCli, 'pack', '--ignore-scripts', '--json', '--pack-destination', destination],
    { cwd, env, timeout: PACK_TIMEOUT_MS },
  )
  const packs = Object.values(JSON.parse(output))
  if (packs.length !== 1) {
    throw new Error(`npm pack returned ${packs.length} results for ${cwd}`)
  }
  return packs[0]
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function applyDependencyCohort(manifest, cohort, variant) {
  for (const [name, version] of Object.entries(cohort)) {
    let found = false
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
      if (manifest[section]?.[name] !== undefined) {
        manifest[section][name] = version
        found = true
      }
    }
    if (!found) throw new Error(`${variant} generated project does not declare cohort package ${name}`)
  }
}

function browserEvidenceDir() {
  if (process.env.VERIFICATION_DIR) return resolve(process.env.VERIFICATION_DIR)
  const state = process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state')
  const root = join(state, 'agent-app', 'generated-proof')
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    return mkdtempSync(join(root, 'workspace-'))
  } catch (error) {
    // A verification host may mount an existing state directory read-only.
    // Preserve the recording outside the project's scrubbed scratch tree.
    // Creating parents there, Node answers ENOENT in place of EROFS.
    if (!['EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(error.code)) throw error
    return mkdtempSync(join(tmpdir(), 'agent-app-generated-proof-'))
  }
}

function assertGeneratedPeerFloors(project, env) {
  const source = [
    "import { checkAllPeerFloors } from '@tangle-network/agent-app/peer-floors'",
    'const reports = checkAllPeerFloors({ appDir: process.cwd() })',
    'const violations = reports.flatMap((report) => report.violations)',
    "if (violations.length > 0) throw new Error(JSON.stringify(violations))",
    "process.stdout.write(`all ${reports.length} installed Tangle peer contracts satisfied\\n`)",
  ].join('\n')
  run(process.execPath, ['--input-type=module', '--eval', source], { cwd: project, env })
}

// The scaffold must pass the same Worker-defaults check `agent-app-signoff`
// runs on a product, read through the project's own Wrangler.
function assertGeneratedWorkerDefaults(project, env) {
  const source = [
    "import { checkWorkerDefaults, formatWorkerDefaults } from '@tangle-network/agent-app/signoff'",
    "const result = checkWorkerDefaults(process.cwd(), ['wrangler.toml'])",
    'process.stdout.write(formatWorkerDefaults(result))',
    'if (result.findings.length > 0) process.exit(1)',
  ].join('\n')
  run(process.execPath, ['--input-type=module', '--eval', source], { cwd: project, env })
}

// The chat scaffold carries every agent-app default a new app can have today: the report fails on any row that is
// not in place or exempted with a reason in its signoff.config.mjs. The pin is the one row skipped: this test installs
// the packed tarball with a `file:` range. It reads the built Worker, so it runs after the build.
function assertGeneratedAppDefaults(project, env) {
  run('git', ['init', '-q'], { cwd: project, env })
  run('git', ['add', '-A'], { cwd: project, env })
  const rows = join(project, '.app-defaults.json')
  run('pnpm', ['exec', 'agent-app-signoff', 'defaults', '--json', rows], { cwd: project, env })
  const [app] = JSON.parse(readFileSync(rows, 'utf8')).apps
  rmSync(rows)
  const missing = app.rows.filter((row) => !['pin', 'tool-count'].includes(row.id) && !['ok', 'exempt', 'na'].includes(row.status))
  if (missing.length > 0) {
    throw new Error(`generated chat app lacks agent-app defaults: ${missing.map((row) => `${row.label} (${row.status}: ${row.detail})`).join('; ')}`)
  }
  const deploy = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).scripts?.deploy
  if (!/\bsignoff\b/.test(deploy ?? '')) throw new Error(`generated chat deploy script does not run signoff: ${deploy}`)
}

// ── Bare consumers: the packed shell beside each admitted Agent Eval line ────
//
// A generated project pins one engine cohort, so it proves one Agent Eval
// release. The peer range promises more: every major it admits. A bare consumer
// is an empty project holding only the packed shell and the peers a product must
// install (Agent Eval at the release under test, the others at the development
// install), under the headless template's dependency policy: strict peers and
// no automatic peer installs. It proves the release under test (the cohort's,
// else the development install) and the lowest release of each major the peer
// range admits.

const installedVersion = (name) =>
  JSON.parse(readFileSync(join(repo, 'node_modules', name, 'package.json'), 'utf8')).version

function requiredPeers(manifest) {
  const meta = manifest.peerDependenciesMeta ?? {}
  return Object.keys(manifest.peerDependencies ?? {}).filter((name) => meta[name]?.optional !== true)
}

function agentEvalReleases(manifest) {
  const range = manifest.peerDependencies?.[AGENT_EVAL]
  if (!range) throw new Error(`package.json declares no ${AGENT_EVAL} peer`)
  const floors = range.split('||').map((alternative) => {
    const floor = semver.minVersion(alternative.trim())
    if (!floor) throw new Error(`${AGENT_EVAL} peer alternative "${alternative.trim()}" admits no release`)
    return floor.version
  })
  return [...new Set([dependencyCohort[AGENT_EVAL] ?? installedVersion(AGENT_EVAL), ...floors])]
}

// Runs inside a bare consumer. Imports every public JavaScript entry of the
// installed shell. An entry whose static module graph loads Agent Eval must
// import; any other entry may instead stop at an optional peer of the shell
// that the consumer did not install. Prints one JSON summary and exits 1 on a
// failed entry or when no entry loads Agent Eval (the graph scan found nothing).
async function probeEntries(agentEval, expected) {
  const { existsSync, readFileSync } = await import('node:fs')
  const { createRequire } = await import('node:module')
  const { dirname, join, resolve } = await import('node:path')
  const consumer = process.cwd()
  const installed = JSON.parse(readFileSync(join(consumer, 'node_modules', agentEval, 'package.json'), 'utf8')).version
  const manifestPath = createRequire(join(consumer, 'package.json')).resolve('@tangle-network/agent-app/package.json')
  const root = dirname(manifestPath)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const optional = new Set(Object.entries(manifest.peerDependenciesMeta ?? {}).filter(([, meta]) => meta.optional).map(([name]) => name))
  const packageOf = (specifier) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
  const STATIC = /(?:^|[;\s])(?:import|export)\s*(?:[^'";]*?\sfrom\s*)?["']([^"']+)["']/g
  const graph = new Map()
  const bare = (file) => {
    if (graph.has(file)) return graph.get(file)
    const found = new Set()
    graph.set(file, found)
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(STATIC)) {
      if (!specifier.startsWith('.')) found.add(packageOf(specifier))
      else if (existsSync(resolve(dirname(file), specifier))) for (const name of bare(resolve(dirname(file), specifier))) found.add(name)
    }
    return found
  }
  const rows = []
  for (const [key, target] of Object.entries(manifest.exports)) {
    const file = typeof target === 'object' ? target.import : undefined
    if (!file?.endsWith('.js')) continue
    const id = `@tangle-network/agent-app${key.slice(1)}`
    const loadsEval = bare(join(root, file)).has(agentEval)
    try {
      await import(id)
      rows.push({ id, loadsEval, outcome: 'imported' })
    } catch (error) {
      const missing = error?.code === 'ERR_MODULE_NOT_FOUND' ? /Cannot find package '([^']+)'/.exec(error.message)?.[1] : undefined
      const peer = missing && packageOf(missing)
      rows.push(peer && optional.has(peer) && !loadsEval
        ? { id, loadsEval, outcome: 'needs-optional-peer', peer }
        : { id, loadsEval, outcome: 'failed', error: String(error?.message ?? error).split('\n')[0] })
    }
  }
  const count = (predicate) => rows.filter(predicate).length
  const summary = {
    agentApp: manifest.version,
    agentEval: installed,
    entries: rows.length,
    loadsAgentEval: rows.filter((row) => row.loadsEval).map((row) => row.id),
    imported: count((row) => row.outcome === 'imported'),
    needsOptionalPeer: count((row) => row.outcome === 'needs-optional-peer'),
    failed: rows.filter((row) => row.outcome === 'failed'),
  }
  process.stdout.write(`${JSON.stringify(summary)}\n`)
  const ok = installed === expected && summary.failed.length === 0 && summary.loadsAgentEval.length > 0
  process.exit(ok ? 0 : 1)
}

function proveBareConsumer({ env, packedAgentApp, scratch, storeDir, agentEval }) {
  const project = join(scratch, 'consumers', `agent-eval-${agentEval}`)
  mkdirSync(project, { recursive: true })
  const dependencies = Object.fromEntries(requiredPeers(shellManifest).map((name) => [
    name,
    name === AGENT_EVAL ? agentEval : dependencyCohort[name] ?? installedVersion(name),
  ]))
  dependencies['@tangle-network/agent-app'] = `file:${packedAgentApp}`
  // agent-integrations reaches mysql2, which peers @types/node without marking
  // it optional; a TypeScript product carries it, so take the headless template's.
  const template = JSON.parse(readFileSync(join(createAgentAppDir, 'template', '_package.json'), 'utf8'))
  writeJson(join(project, 'package.json'), {
    name: `bare-consumer-agent-eval-${agentEval.replaceAll('.', '-')}`,
    version: '0.0.0',
    private: true,
    type: 'module',
    engines: { node: NODE_RANGE },
    packageManager: `pnpm@${PNPM_VERSION}`,
    dependencies,
    devDependencies: { '@types/node': template.devDependencies['@types/node'] },
  })
  writeFileSync(
    join(project, 'pnpm-workspace.yaml'),
    readFileSync(join(createAgentAppDir, 'template', 'pnpm-workspace.yaml'), 'utf8'),
  )
  run('pnpm', ['install', '--strict-peer-dependencies', '--store-dir', storeDir], { cwd: project, env })
  const source = `await (${probeEntries.toString()})(${JSON.stringify(AGENT_EVAL)}, ${JSON.stringify(agentEval)})`
  run(process.execPath, ['--input-type=module', '--eval', source], { cwd: project, env })
}

// Every release is attempted so one report names each line's verdict.
function proveBareConsumers({ env, packedAgentApp, scratch }) {
  const storeDir = join(scratch, 'store')
  const releases = agentEvalReleases(shellManifest)
  const verdicts = releases.map((agentEval) => {
    process.stdout.write(`\nBare consumer: packed ${shellManifest.name} beside ${AGENT_EVAL}@${agentEval}\n`)
    try {
      proveBareConsumer({ env, packedAgentApp, scratch, storeDir, agentEval })
      return { agentEval, passed: true }
    } catch (error) {
      return { agentEval, passed: false, error: error.message }
    }
  })
  process.stdout.write(`\nBare consumers (${AGENT_EVAL} peer ${shellManifest.peerDependencies[AGENT_EVAL]}): ${JSON.stringify(verdicts)}\n`)
  const failed = verdicts.filter((verdict) => !verdict.passed)
  if (failed.length > 0) {
    throw new Error(`bare consumers failed beside ${failed.map((verdict) => `${AGENT_EVAL}@${verdict.agentEval}`).join(', ')}`)
  }
}

function assertToolVersions(env) {
  const npmPackage = JSON.parse(readFileSync(npmPackagePath, 'utf8'))
  assertEqual(npmPackage.version, devDependencies.npm, 'installed npm package version')
  assertEqual(
    capture(process.execPath, [npmCli, '--version'], { env, timeout: PACK_TIMEOUT_MS }).trim(),
    devDependencies.npm,
    'npm executable version',
  )
  assertEqual(
    capture('pnpm', ['--version'], { env, timeout: PACK_TIMEOUT_MS }).trim(),
    PNPM_VERSION,
    'pnpm executable version',
  )
}

function installAndRunScaffolder({
  env,
  packedAgentApp,
  packedCreateAgentApp,
  packedVersion,
  scratch,
  variant,
}) {
  const storeDir = join(scratch, 'store')
  const runner = join(scratch, 'runners', variant)
  const project = join(scratch, 'projects', variant)
  const intentApp = join(scratch, 'projects', 'invoice-review')
  mkdirSync(runner, { recursive: true })
  writeJson(join(runner, 'package.json'), {
    name: `generated-${variant}-runner`,
    version: '0.0.0',
    private: true,
    engines: { node: NODE_RANGE },
    packageManager: `pnpm@${PNPM_VERSION}`,
    dependencies: {
      '@tangle-network/create-agent-app': `file:${packedCreateAgentApp}`,
    },
  })

  // The runner carries no pnpm-workspace.yaml of its own, so pnpm's
  // workspace-root search walks up out of the scratch dir and can land on a
  // stray pnpm-workspace.yaml in the OS temp dir (or whatever TMPDIR points
  // into). pnpm then installs THAT workspace — printing "Already up to date"
  // while never creating the runner's node_modules — and the gate dies with
  // ENOENT reading the scaffolder's installed package.json. --ignore-workspace
  // pins this install to the runner directory alone. The generated project
  // needs no such flag: its template pnpm-workspace.yaml already makes it its
  // own workspace root.
  run(
    'pnpm',
    ['install', '--ignore-workspace', '--ignore-scripts=false', '--strict-peer-dependencies', '--store-dir', storeDir],
    { cwd: runner, env },
  )

  const installedPackage = JSON.parse(
    readFileSync(join(runner, 'node_modules', '@tangle-network', 'create-agent-app', 'package.json'), 'utf8'),
  )
  assertEqual(installedPackage.version, packedVersion, `${variant} installed scaffolder version`)
  assertEqual(installedPackage.bin?.['create-agent-app'], 'index.mjs', `${variant} installed scaffolder bin`)

  const installedCli = join(runner, 'node_modules', '.bin', 'create-agent-app')
  if ((statSync(installedCli).mode & 0o111) === 0) {
    throw new Error(`${variant} installed create-agent-app bin is not executable`)
  }

  const cliArgs = [project, '--name', `generated-${variant}`]
  // Exercise the public no-flag workspace default; headless is explicit.
  if (variant !== 'chat') cliArgs.push(`--${variant}`)
  run(installedCli, cliArgs, { cwd: runner, env, timeout: PACK_TIMEOUT_MS })

  if (variant === 'chat') {
    // Exercise the installed command before dependencies, a browser, or model access.
    const intent = 'Compare the invoice with the accepted quote and list any differences.'
    run(installedCli, [intentApp, '--name', 'Invoice review', '--intent', intent, '--action', 'Review invoice',
      '--opening', 'What did you order?', '--model', 'example/review'], { cwd: runner, env, timeout: PACK_TIMEOUT_MS })
    const task = readFileSync(join(intentApp, 'task.json'), 'utf8')
    assertEqual(JSON.parse(task).action, 'Review invoice', 'task action')
    assertEqual(JSON.parse(task).opening, 'What did you order?', 'task opening')
    assertEqual(JSON.parse(task).review, true, 'review after a saved reply')
    assertEqual(task.includes(intent), false, 'server-only goal')
    const prompt = readFileSync(join(intentApp, 'prompts/system.md'), 'utf8')
    assertEqual(prompt.includes(intent) && prompt.includes('NOT ON FILE'), true, 'goal with original hard rules')
    assertEqual(readFileSync(join(intentApp, 'agent.config.ts'), 'utf8').includes('"example/review"'), true, 'configured model')
  }

  const packagePath = join(project, 'package.json')
  const workspacePath = join(project, 'pnpm-workspace.yaml')
  const workspaceBeforeInstall = readFileSync(workspacePath, 'utf8')
  if (!workspaceBeforeInstall.includes('strictPeerDependencies: true')) {
    throw new Error(`${variant} generated project does not fail installs on incompatible peers`)
  }
  if (!workspaceBeforeInstall.includes('minimumReleaseAge: 4320')) {
    throw new Error(`${variant} generated project does not hold external releases for 72 hours`)
  }
  if (!workspaceBeforeInstall.includes('  zod@4: 4.6.7')) {
    throw new Error(`${variant} generated project does not pin zod 4 to the patched workspace version`)
  }
  const generatedPackage = JSON.parse(readFileSync(packagePath, 'utf8'))
  const expectedRange = packedVersion
  assertEqual(
    generatedPackage.dependencies?.['@tangle-network/agent-app'],
    expectedRange,
    `${variant} default @tangle-network/agent-app range`,
  )
  // The project has no lockfile until its first install, so a range here would give two people different versions.
  const ranges = Object.entries({ ...generatedPackage.dependencies, ...generatedPackage.devDependencies })
    .filter(([, version]) => !semver.valid(version)).map(([name, version]) => `${name}@${version}`)
  assertEqual(ranges.join(', '), '', `${variant} dependencies without an exact version`)
  assertEqual(generatedPackage.packageManager, `pnpm@${PNPM_VERSION}`, `${variant} package manager`)
  assertEqual(generatedPackage.engines?.node, NODE_RANGE, `${variant} Node range`)
  assertEqual(generatedPackage.scripts?.['peer-check'], 'agent-app-peer-check', `${variant} peer check`)
  assertEqual(generatedPackage.scripts?.signoff, 'agent-app-signoff', `${variant} signoff`)
  assertEqual(readFileSync(join(project, '.nvmrc'), 'utf8').trim(), '22', `${variant} Node pin`)

  applyDependencyCohort(generatedPackage, dependencyCohort, variant)
  generatedPackage.dependencies['@tangle-network/agent-app'] = `file:${packedAgentApp}`
  writeJson(packagePath, generatedPackage)

  run('pnpm', ['install', '--strict-peer-dependencies', '--store-dir', storeDir], { cwd: project, env })
  assertGeneratedPeerFloors(project, env)
  run('pnpm', ['typecheck'], { cwd: project, env })
  if (variant !== 'headless') {
    run('pnpm', ['build'], { cwd: project, env })
    // A colour token nothing defines makes a surface invisible without failing the build.
    run('pnpm', ['exec', 'agent-app-theme-check', '--src', 'src', '--src', 'web'], { cwd: project, env })
  }
  run('pnpm', ['test'], { cwd: project, env })
  run(
    'pnpm',
    ['exec', 'wrangler', 'deploy', '--dry-run', '--outdir', '.wrangler-dry-run'],
    { cwd: project, env },
  )
  assertGeneratedWorkerDefaults(project, env)
  if (variant !== 'headless') {
    assertGeneratedAppDefaults(project, env)
    const html = readFileSync(join(project, 'dist/client/index.html'), 'utf8')
    if (html.includes('/main.tsx') || !/assets\/[^"']+\.js/.test(html) || !/assets\/[^"']+\.css/.test(html)) {
      throw new Error('Chat build did not emit compiled JavaScript and standalone CSS')
    }
    // Workers Static Assets reads _headers from the assets root: hashed bundles must ship immutable.
    const headers = readFileSync(join(project, 'dist/client/_headers'), 'utf8')
    if (!/^\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable$/m.test(headers)) {
      throw new Error('Chat build did not emit dist/client/_headers with immutable /assets/*')
    }
    // Only the proof driver's versioned browser binaries survive across runs.
    // Project dependencies, credentials and browser profiles stay in the fresh workspace.
    const browserEnv = {
      ...env,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ??
        join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'agent-app', 'proof-browsers'),
    }
    run(process.execPath, [playwrightCli, 'install', '--only-shell', 'chromium'], { env: browserEnv })
    // Keep sanitized proof diagnostics and browser evidence after the scrubbed
    // project/home scratch is removed, including when the Worker dies mid-flow.
    const evidence = browserEvidenceDir()
    process.stdout.write(`Generated workspace evidence retained at ${evidence}\n`)
    run(process.execPath, [variant === 'work' ? workProof : workspaceProof, project, evidence], { env: browserEnv })
  }
  assertEqual(
    readFileSync(workspacePath, 'utf8'),
    workspaceBeforeInstall,
    `${variant} dependency policy after install`,
  )
}

function main(scratch) {
  const home = join(scratch, 'home')
  const temp = join(scratch, 'tmp')
  const npmCache = join(scratch, 'npm-cache')
  const packsDir = join(scratch, 'packs')
  const userNpmrc = join(scratch, 'user-npmrc')
  const globalNpmrc = join(scratch, 'global-npmrc')
  for (const dir of [home, temp, npmCache, packsDir]) mkdirSync(dir, { recursive: true })
  writeFileSync(userNpmrc, '')
  writeFileSync(globalNpmrc, '')

  const inheritedPath = process.env.PATH
  if (!inheritedPath) throw new Error('PATH is required')
  // Preserve managed network access without inheriting application credentials or Node flags.
  // An image without system fonts names its own here. Without them Chromium draws text 0 px high, and no heading counts as visible.
  const transportNames = [
    'FONTCONFIG_FILE', 'FONTCONFIG_PATH',
    'SSL_CERT_FILE', 'NIX_SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'CURL_CA_BUNDLE',
    'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy',
  ]
  const transportEnv = Object.fromEntries(
    transportNames.filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
  )
  const env = {
    ...transportEnv,
    PATH: inheritedPath,
    CI: 'true',
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    COREPACK_HOME: join(home, '.cache', 'corepack'),
    PNPM_HOME: join(home, '.local', 'share', 'pnpm'),
    NPM_CONFIG_CACHE: npmCache,
    NPM_CONFIG_GLOBALCONFIG: globalNpmrc,
    NPM_CONFIG_USERCONFIG: userNpmrc,
    NPM_CONFIG_FUND: 'false',
    NPM_CONFIG_AUDIT: 'false',
    PNPM_CONFIG_IGNORE_SCRIPTS: 'false',
    NO_COLOR: '1',
    WRANGLER_SEND_METRICS: 'false',
  }

  assertToolVersions(env)

  const agentAppPack = packPackage(repo, packsDir, env)
  const createAgentAppPack = packPackage(createAgentAppDir, packsDir, env)
  assertEqual(agentAppPack.name, '@tangle-network/agent-app', 'Agent App tarball package name')
  assertEqual(createAgentAppPack.name, '@tangle-network/create-agent-app', 'scaffolder tarball package name')
  assertEqual(createAgentAppPack.version, agentAppPack.version, 'packed package versions')

  assertPaths(agentAppPack, [
    'package.json',
    'dist/runtime/index.js',
    'dist/runtime/index.d.ts',
    'dist/studio-react/styles.d.ts',
    'dist/theme/styles.d.ts',
    'dist/theme/tokens.css',
    'dist/theme/tailwind-preset.js',
    'dist/workspace-react/index.js',
    'dist/workspace-react/index.d.ts',
    'dist/web-react/index.js',
    'dist/web-react/index.d.ts',
  ])
  const createFiles = assertPaths(createAgentAppPack, [
    'index.mjs',
    'package.json',
    'template-common/.nvmrc',
    'template/_package.json',
    'template/_tsconfig.json',
    'template/pnpm-workspace.yaml',
    'template/src/worker.ts',
    'template/src/agent-surfaces.ts',
    'template/tests/agent-app.test.ts',
    'template-chat/_package.json',
    'template-chat/_tsconfig.json',
    'template-chat/pnpm-workspace.yaml',
    'template-chat/migrations/0002_agent_gateway.sql',
    'template-chat/src/gateway.ts',
    'template-chat/src/operator.ts',
    'template-chat/src/openapi.ts',
    'template-chat/src/agent-surfaces.ts',
    'template-chat/migrations/0004_operator_admissions.sql',
    'template-chat/migrations/0005_turn_stream_identity.sql',
    'template-chat/src/turn-lock.ts',
    'template-chat/tests/turn-lock.test.ts',
    'template-chat/web/ApiAccess.tsx',
    'template-chat/src/worker.ts',
    'template-chat/tests/chat-turn.e2e.test.ts',
    'template-chat/web/index.html',
    'template-chat/web/public/_headers',
    'template-chat/web/main.tsx',
    'template-chat/web/App.tsx',
    'template-chat/web/Conversation.tsx',
    'template-chat/task.json',
    'template-chat/src/journey.ts',
    'template-chat/web/ReviewReply.tsx',
    'template-chat/web/CopyReviewQueue.tsx',
    'template-chat/src/reviews.ts',
    'template-chat/src/review-ledger.ts',
    'template-chat/migrations/0008_review.sql',
    'template-chat/scripts/check-journey.mjs',
    'template-chat/web/api.ts',
    'template-chat/web/uploads.ts',
    'template-chat/web/styles.css',
    'template-chat/web/tsconfig.json',
    'template-chat/web/env.d.ts',
    'template-chat/vite.config.mjs',
    'template-chat/tailwind.config.mjs',
    'template-chat/src/product.ts',
    'template-chat/web/pages.tsx',
    'template-work/_append.wrangler.toml',
    'template-work/migrations/0009_work.sql',
    'template-work/src/product.ts',
    'template-work/src/work/bill.ts',
    'template-work/tests/work.e2e.test.ts',
    'template-work/web/pages.tsx',
  ])
  if (createFiles.has('template-chat/public/index.html')) throw new Error('Scaffolder still ships the replaced diagnostic page')
  if ((createFiles.get('index.mjs').mode & 0o111) === 0) {
    throw new Error('create-agent-app tarball bin is not executable')
  }

  const packedAgentApp = join(packsDir, agentAppPack.filename)
  const packedCreateAgentApp = join(packsDir, createAgentAppPack.filename)
  process.stdout.write(
    `Packed ${agentAppPack.name}@${agentAppPack.version} (${agentAppPack.entryCount} files) and ` +
      `${createAgentAppPack.name}@${createAgentAppPack.version} (${createAgentAppPack.entryCount} files).\n`,
  )
  process.stdout.write(`${JSON.stringify({ agentAppIntegrity: agentAppPack.integrity, scaffolderIntegrity: createAgentAppPack.integrity })}\n`)

  if (!only) proveBareConsumers({ env, packedAgentApp, scratch })
  if (bareOnly) return

  for (const variant of variants) {
    installAndRunScaffolder({
      env,
      packedAgentApp,
      packedCreateAgentApp,
      packedVersion: agentAppPack.version,
      scratch,
      variant,
    })
  }
}

// ── The scratch store: 1.5 to 3 GB per run, gone on every exit ──────────────
//
// `finally` covers completion and throws. This runner blocks in synchronous
// child spawns, so a signal cannot run a handler until the child ends, and a
// killed parent orphans the install: 12 stores (about 30 GB) were left on one
// Mac between 2026-10-24 and 10-27. So each run marks its scratch with its pid
// and starts a detached janitor that removes the scratch once this process is
// gone, however it went; signal handlers cover the case where the child ends
// first; and every start sweeps sibling stores whose owner is gone. `--sweep`
// runs only the sweep.
const SCRATCH_PREFIX = 'agent-app-generated-'
const OWNER_FILE = 'owner.pid'
const removeScratch = (dir) => rmSync(dir, { force: true, maxRetries: 3, recursive: true, retryDelay: 100 })

function ownerAlive(dir) {
  let pid
  try {
    pid = Number(readFileSync(join(dir, OWNER_FILE), 'utf8').trim())
  } catch {
    // No marker: a store from before markers, or one still being created. Keep it for two hours.
    try {
      return Date.now() - statSync(dir).mtimeMs < 2 * 60 * 60 * 1000
    } catch {
      return false
    }
  }
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function sweepStaleScratch() {
  const root = tmpdir()
  const swept = []
  for (const name of readdirSync(root)) {
    if (!name.startsWith(SCRATCH_PREFIX)) continue
    const dir = join(root, name)
    if (ownerAlive(dir)) continue
    removeScratch(dir)
    swept.push(dir)
  }
  if (swept.length) process.stdout.write(`Removed ${swept.length} stale generated store(s): ${swept.join(', ')}\n`)
  return swept
}

sweepStaleScratch()
if (process.argv.includes('--sweep')) process.exit(0)

/** A detached process that outlives this one: it polls the owner pid and removes the scratch after it
 *  dies, retrying every 5 s for up to 20 minutes while an orphaned child (an install the dead run
 *  started) still writes there; the orphan ends with its one command, the scratch ends with it. */
const JANITOR = `
const [dir, pid] = [process.argv[1], Number(process.argv[2])]
const { rmSync, existsSync } = require('node:fs')
const alive = () => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }
let tries = 0
const sweep = () => {
  // An orphaned install may still write here; a failed removal is retried, never fatal.
  try { rmSync(dir, { force: true, maxRetries: 3, recursive: true, retryDelay: 200 }) } catch {}
  if (existsSync(dir) && ++tries < 240) return setTimeout(sweep, 5000)
  process.exit(0)
}
const tick = () => (alive() ? setTimeout(tick, 2000) : sweep())
tick()
`
function startJanitor(dir) {
  const child = spawn(process.execPath, ['-e', JANITOR, dir, String(process.pid)], { detached: true, stdio: 'ignore' })
  child.unref()
}

let scratch
const leave = (signal) => {
  if (scratch) removeScratch(scratch)
  process.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGHUP' ? 1 : 15))
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, leave)
try {
  scratch = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX))
  chmodSync(scratch, 0o700)
  writeFileSync(join(scratch, OWNER_FILE), String(process.pid))
  startJanitor(scratch)
  main(scratch)
} finally {
  if (scratch) removeScratch(scratch)
}
