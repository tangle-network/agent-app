// Proof only: takes in the pinned versions, writes the generated files with the repository's own commands, prints the
// result as one patch, then runs types and the theme's browser test, and shows that test failing without each change.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const started = Date.now()
const problems = []
/** `wanted` is what a failing run must say; without it the command must succeed. */
const run = (name, command, args, { wanted, fatal = false } = {}) => new Promise((done) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let words = ''
  child.stdout.on('data', (chunk) => { words += chunk })
  child.stderr.on('data', (chunk) => { words += chunk })
  child.on('close', (status) => {
    const fine = wanted ? status !== 0 && words.includes(wanted) : status === 0
    console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${fine ? 'ok' : 'WRONG'} ${name}: exit ${status}`)
    if (wanted) console.log(words.split('\n').filter((line) => /AssertionError|expected|actual|instead of|\+ '|- '/.test(line)).slice(0, 8).join('\n'))
    if (!fine) {
      problems.push(name)
      console.log(words.slice(-5000))
      if (fatal) process.exit(1)
    }
    done(words)
  })
})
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
await run('install', 'pnpm', ['install', '--no-frozen-lockfile', '--ignore-scripts=false'], { fatal: true })
await run('theme files', 'node', ['src/theme/build.mjs', '--write'], { fatal: true })
await run('build', 'pnpm', ['run', 'build'], { fatal: true })
console.log((await run('templates', 'pnpm', ['run', 'adopt:sync'], { fatal: true })).trim())
await run('docs', 'pnpm', ['run', 'docs:gen'], { fatal: true })

const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
console.log(execFileSync('git', ['status', '--short'], { encoding: 'utf8', env }))
console.log(execFileSync('git', ['diff', '--stat'], { encoding: 'utf8', env }))
print('patch', execFileSync('git', ['diff', '--binary', '--full-index'], { encoding: 'buffer', maxBuffer: 1 << 28, env }))
print('tokens.css', readFileSync('dist/theme/tokens.css'))
print('tailwind-preset.js', readFileSync('dist/theme/tailwind-preset.js'))
console.log('FILES END')

await Promise.all([
  run('types', 'pnpm', ['run', 'typecheck']),
  run('theme browser test', 'pnpm', ['run', 'test:theme:packed']),
])
// Each change taken out on its own, in the built theme, must fail the same test.
const build = 'src/theme/build.mjs', tokens = 'src/theme/tokens.css'
const kept = { [build]: readFileSync(build, 'utf8'), [tokens]: readFileSync(tokens, 'utf8') }
const without = async (name, file, from, to, wanted) => {
  if (!kept[file].includes(from)) { problems.push(name); return console.log(`WRONG ${name}: nothing to take out`) }
  writeFileSync(file, kept[file].replaceAll(from, to))
  await run('rebuild ' + name, 'node', [build, '--write'])
  await run('rebuild ' + name, 'node', [build, '--dist'])
  await run('RED ' + name, 'pnpm', ['run', 'test:theme:packed'], { wanted })
  writeFileSync(file, kept[file])
}
await without('without the button violet', build, "? '--btn-primary-bg' : key", '? key : key', "a light button is Brand's button violet")
await without('with the old edge mix', tokens, 'color-mix(in srgb, hsl(var(--border))', 'color-mix(in oklch, hsl(var(--border))', "instead of Brand's border")
await run('rebuild as committed', 'node', [build, '--write'])
await run('rebuild as committed', 'node', [build, '--dist'])
await run('theme browser test again', 'pnpm', ['run', 'test:theme:packed'])
console.log(problems.length ? 'PROBLEMS ' + problems.join(', ') : 'ALL AS EXPECTED')
process.exitCode = problems.length ? 1 : 0
