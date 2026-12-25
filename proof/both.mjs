// Proof only: writes the lockfile, template pins, theme files and API pages for two stacked changes, each with the
// repository's own commands: "a" is the approval change (proof/a.tar holds its theme sources), "v" adds the one violet.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const started = Date.now()
const run = (name, command, args) => {
  const out = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 })
  console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${name}: exit ${out.status}`)
  if (out.status !== 0) { console.log(`${out.stdout}\n${out.stderr}`.slice(-6000)); process.exit(1) }
  return out.stdout
}
const sha = (value) => createHash('sha256').update(value).digest('hex')
/** In numbered pieces with checksums, each twice: a gate's log can lose characters. */
function print(name, bytes) {
  const text = gzipSync(bytes, { level: 9 }).toString('base64')
  console.log(`FILE ${name} bytes=${bytes.length} sha256=${sha(bytes)} pieces=${Math.ceil(text.length / 1500)}`)
  for (let copy = 0; copy < 2; copy += 1)
    for (let at = 0, n = 0; at < text.length; at += 1500, n += 1) {
      const piece = text.slice(at, at + 1500)
      console.log(`PIECE ${name} ${n} ${sha(piece).slice(0, 12)} ${piece}`)
    }
}
const authored = ['src/theme/build.mjs', 'src/theme/tokens.css', 'src/theme/tailwind-preset.ts']
function changed(name) {
  const files = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
    .split('\n').filter((line) => /^.M/.test(line)).map((line) => line.slice(3)).filter((file) => !file.startsWith('.claude/') && !authored.includes(file))
  console.log(`CHANGED ${name}: ${files.join(' ')}`)
  print(`${name}.tar`, execFileSync('tar', ['-cf', '-', ...files], { maxBuffer: 1 << 28 }))
}
run('approval theme sources', 'tar', ['-xf', 'proof/a.tar'])
run('install', 'pnpm', ['install', '--no-frozen-lockfile'])
for (const name of ['a', 'v']) {
  if (name === 'v') run('violet theme sources', 'git', ['checkout', '--', ...authored])
  run(name + ' theme files', 'node', ['src/theme/build.mjs', '--write'])
  run(name + ' build', 'pnpm', ['run', 'build'])
  console.log(run(name + ' templates', 'pnpm', ['run', 'adopt:sync']).trim().split('\n').slice(-6).join('\n'))
  run(name + ' docs', 'pnpm', ['run', 'docs:gen'])
  changed(name)
}
console.log('FILES END')
