#!/usr/bin/env node
/** Stops a release whose starter projects pin a Tangle package that agent-app itself refuses: a strict install would fail. */
import { readFileSync } from 'node:fs'
import { satisfiesRange } from '../../src/peer-floors/range.ts'

const read = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))
const { peerDependencies, peerDependenciesMeta = {} } = read('package.json')
const needed = Object.entries(peerDependencies).filter(([name]) => name.startsWith('@tangle-network/'))
const problems = []
for (const starter of ['create-agent-app/template/_package.json', 'create-agent-app/template-chat/_package.json']) {
  const { dependencies, devDependencies, peerDependencies: peers } = read(starter)
  const sections = [dependencies, devDependencies, peers].filter(Boolean)
  for (const [name, range] of needed) {
    const pins = sections.flatMap((section) => section[name] ?? [])
    if (!pins.length && !peerDependenciesMeta[name]?.optional) problems.push(`${starter} leaves out ${name}, and agent-app needs ${range}`)
    for (const pin of new Set(pins)) if (!satisfiesRange(pin, range)) problems.push(`${starter} pins ${name} ${pin}, and agent-app needs ${range}`)
  }
}
if (problems.length) {
  console.error(`A new project would not install:\n  ${problems.join('\n  ')}\nTo fix it, run \`pnpm build\` and then \`pnpm adopt:sync\`, and commit the starters.`)
  process.exit(1)
}
console.log('starter versions: ok')
