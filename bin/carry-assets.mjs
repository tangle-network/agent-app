#!/usr/bin/env node
// Run once on a clean build, before signing or archiving it. The caller verifies
// the prior successful deployment. Never merge public roots or Worker bundles.
import { constants, copyFileSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const usage = 'agent-app-carry-assets --previous <prior .cloudflare/output> --current <new .cloudflare/output>'
const hashed = /^[A-Za-z0-9_.$-]+-[A-Za-z0-9_-]{8}\.(?:m?js|css|wasm|woff2?|ttf|otf|eot|png|jpe?g|webp|gif|avif|svg|ico|mp[34]|wav|ogg|webm)$/

function readJson(path) {
  if (!lstatSync(path).isFile()) throw new Error(`Expected a regular file: ${path}`)
  return JSON.parse(readFileSync(path, 'utf8'))
}

function inspect(directory) {
  const root = resolve(directory)
  if (readdirSync(root).filter(name => /^v\d+$/.test(name)).join() !== 'v1') {
    throw new Error('Expected a single Cloudflare v1 output')
  }
  const worker = join(root, 'v1/workers/default')
  const assets = join(worker, 'assets/assets')
  if (realpathSync(assets) !== assets) throw new Error('Symlinks in build paths are unsupported')
  const { settings, buildContext } = readJson(join(root, 'v1/config.json'))
  const config = readJson(join(worker, 'worker.config.json'))
  const scope = [settings?.accountId, buildContext?.mode, config.name]
  if (scope.some(value => typeof value !== 'string' || !value.trim()) || buildContext.isPreview !== false || !config.assets) {
    throw new Error('Expected a named, non-preview Worker with an account, mode and assets')
  }
  const names = new Set()
  for (const entry of readdirSync(assets, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error(`Expected a flat asset directory of regular files: ${entry.name}`)
    if (!entry.name.startsWith('.') && hashed.test(entry.name)) names.add(entry.name)
  }
  if (![...names].some(name => /\.m?js$/.test(name))) throw new Error('Expected Vite hashed browser chunks')
  return { assets, names, scope, inventory: join(root, 'agent-app-carry.json') }
}

// Entries unique to the older generation expire. An identical chunk in both
// native builds belongs to the new build, so it remains eligible next time.
function inherited(previous) {
  if (!lstatSync(previous.inventory, { throwIfNoEntry: false })) return new Set()
  const { version, carried } = readJson(previous.inventory)
  if (version !== 1 || !Array.isArray(carried) || carried.some(name => !previous.names.has(name))) {
    throw new Error('Invalid or incomplete prior asset inventory')
  }
  return new Set(carried)
}

function carry(previous, current) {
  if (previous.assets === current.assets || previous.scope.some((value, i) => value !== current.scope[i])) {
    throw new Error('Expected distinct builds of the same account, mode and Worker')
  }
  const skip = inherited(previous)
  const carried = []
  for (const name of [...previous.names].sort()) {
    if (current.names.has(name)) {
      if (!readFileSync(join(previous.assets, name)).equals(readFileSync(join(current.assets, name)))) {
        throw new Error(`Conflicting asset: ${name}`)
      }
    } else if (!skip.has(name)) {
      carried.push(name)
    }
  }
  // Reserve the build before copying. On an interrupted run, a second attempt
  // must start from clean output instead of adopting incomplete copies as native.
  writeFileSync(current.inventory, JSON.stringify({ version: 1, carried }) + '\n', { flag: 'wx' })
  for (const name of carried) {
    copyFileSync(join(previous.assets, name), join(current.assets, name), constants.COPYFILE_EXCL)
  }
  return carried.length
}

try {
  const { values } = parseArgs({ options: {
    previous: { type: 'string' }, current: { type: 'string' }, help: { type: 'boolean' },
  } })
  if (values.help) console.log(usage)
  else {
    if (!values.previous || !values.current) throw new Error(usage)
    console.log(`Carried ${carry(inspect(values.previous), inspect(values.current))} browser assets from the prior release.`)
  }
} catch (error) {
  console.error('agent-app-carry-assets:', error.message)
  process.exitCode = 1
}
