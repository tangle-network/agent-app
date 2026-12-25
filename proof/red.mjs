// Proof only: the theme's browser test passes on this head, and fails without each of the two changes.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'

// Without a browser nothing below means anything, so that is known first.
await (await chromium.launch()).close()

const started = Date.now(), problems = []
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
    done()
  })
})
await run('build', 'pnpm', ['run', 'build'], { fatal: true })
await run('theme browser test', 'pnpm', ['run', 'test:theme:packed'], { fatal: true })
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
