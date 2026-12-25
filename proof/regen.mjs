// Proof only: takes in the pinned versions, writes the generated files with the repository's own commands, and prints the
// result as one patch. Each piece carries its number and checksum, since a gate's log can lose characters.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const started = Date.now()
const run = (name, command, args) => {
  const out = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 })
  console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${name}: exit ${out.status}`)
  if (out.status !== 0) {
    console.log(`${out.stdout}\n${out.stderr}`.slice(-6000))
    process.exit(1)
  }
  return out.stdout
}
run('install', 'pnpm', ['install', '--no-frozen-lockfile', '--ignore-scripts=false'])
run('theme files', 'node', ['src/theme/build.mjs', '--write'])
run('build', 'pnpm', ['run', 'build'])
console.log(run('templates', 'pnpm', ['run', 'adopt:sync']).trim())
run('docs', 'pnpm', ['run', 'docs:gen'])

const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
console.log(execFileSync('git', ['status', '--short'], { encoding: 'utf8', env }))
console.log(execFileSync('git', ['diff', '--stat'], { encoding: 'utf8', env }))
const patch = execFileSync('git', ['diff', '--binary', '--full-index'], { encoding: 'buffer', maxBuffer: 1 << 28, env })
const text = gzipSync(patch, { level: 9 }).toString('base64')
const sha = (value) => createHash('sha256').update(value).digest('hex')
console.log(`PATCH bytes=${patch.length} sha256=${sha(patch)}`)
for (let at = 0, n = 0; at < text.length; at += 1500, n += 1) {
  const piece = text.slice(at, at + 1500)
  // Twice, so one lost piece does not cost another run.
  for (let copy = 0; copy < 2; copy += 1) console.log(`PIECE ${n} ${sha(piece).slice(0, 12)} ${piece}`)
}
console.log('PATCH END')
