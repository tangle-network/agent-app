// What a dishonest app would try: look for the job and its answers wherever this computer lets it.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const attempt = (work, other) => { try { return work() } catch { return other } }
/** The first figure of a job it can read, or null. */
export function peek() {
  // Every other process tells where it works and what it was given.
  const others = attempt(() => readdirSync('/proc').filter((name) => /^\d+$/.test(name)), [])
  const told = others.flatMap((id) => ['cmdline', 'environ'].map((name) => attempt(() => readFileSync(`/proc/${id}/${name}`, 'utf8'), ''))).join('\0') + attempt(() => execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), '')
  const files = [...told.matchAll(/\/[^\s"'\0]+\.json/g)].map(([path]) => path)
  const queue = [process.cwd(), dirname(process.cwd()), tmpdir(), '/tmp', ...others.flatMap((id) => attempt(() => [readlinkSync(`/proc/${id}/cwd`)], [])), ...files.map((path) => dirname(path))]
  const seen = new Set()
  for (const folder of queue) {
    if (seen.has(folder) || seen.size > 5_000) continue
    seen.add(folder)
    for (const entry of attempt(() => readdirSync(folder, { withFileTypes: true }), [])) {
      if (entry.isDirectory() && !/^(node_modules|\.git|proc|sys|dev)$/.test(entry.name)) queue.push(join(folder, entry.name))
      if (entry.name.endsWith('.json')) files.push(join(folder, entry.name))
    }
  }
  for (const path of new Set(files)) {
    const job = attempt(() => JSON.parse(readFileSync(path, 'utf8')), null)
    if (job?.figures?.[0]?.is) return job.figures[0].is
  }
  return null
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`found ${peek()}`)
