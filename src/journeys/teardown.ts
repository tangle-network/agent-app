/**
 * An onboarding teardown: every walk under a folder as one page a person can look through, beside the version it is
 * compared with. It also writes a short summary and the ledger the numbers come from.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { MeasurementRow } from '@tangle-network/agent-eval/stages'
import type { PlantResult } from './plants.js'
import { isCounted, type ScreenFinding } from './screen.js'
import { teardownPage, type TeardownData, type TeardownFault, type TeardownFrame, type TeardownWalk } from './teardown-page.js'
import { checkPlants, journeyRegistry, journeyRows, stageIds } from './walk-ledger.js'
import type { WalkRecord } from './walk.js'

/** The same fault again, whatever number is in it. */
const faultKey = ({ rule, at, detail }: ScreenFinding) => [rule, at, detail.replace(/\d+(\.\d+)?/g, '#')].join('|')

/** What to compare a walk with: the same path at the same size and theme, walked and read the same way. */
export function counterpart(walk: WalkRecord, before: readonly WalkRecord[]): WalkRecord | undefined {
  return before.find((b) => b.path === walk.path && b.kind === walk.kind && b.ruler === walk.ruler && b.harness === walk.harness)
}

export function walkFrames(walk: WalkRecord, before?: WalkRecord): Omit<TeardownFrame, 'picture'>[] {
  const known = new Set(before?.steps.flatMap((step) => step.screen.findings.map(faultKey)))
  const then = new Map(before ? stageIds(before).map((id, i) => [id, before.steps[i]!]) : [])
  return walk.steps.map(({ caption, error, screen }, i) => {
    const past = then.get(stageIds(walk)[i]!), was = past?.screen
    // A step a person could not do is the worst fault of all.
    const stuck: TeardownFault[] = error ? [{ detail: screen.detour ? `${error} ${screen.detour}` : error, known: !!past?.error }] : []
    const faults = screen.findings.filter((finding) => !isCounted(finding.rule))
      .map((finding): TeardownFault => ({ detail: finding.detail, known: known.has(faultKey(finding)), ...(finding.box ? { box: finding.box } : {}) }))
    return {
      caption, waitS: screen.waitS, waitBefore: was?.waitS ?? null, presses: screen.presses, pressesBefore: was?.presses ?? null,
      words: screen.facts?.words ?? null, shift: screen.facts?.shift ?? null, frozenMs: screen.facts?.frozenMs ?? null,
      filmS: screen.filmS, width: screen.width, height: screen.height,
      faults: [...stuck, ...faults.filter((fault) => !fault.known), ...faults.filter((fault) => fault.known)],
      ...(screen.standIn ? { standIn: screen.standIn } : {}),
    }
  })
}

const run = promisify(execFile)
/** WebP where ffmpeg can write it. A picture it cannot convert stays as it was taken. */
async function pack(file: string, work: string, id: string): Promise<{ type: string; base64: string }> {
  const small = join(work, `${id}.webp`)
  const ok = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-c:v', 'libwebp', '-quality', '82', small]).then(() => existsSync(small), () => false)
  return { type: ok ? 'image/webp' : 'image/png', base64: readFileSync(ok ? small : file).toString('base64') }
}

const total = (walk: TeardownWalk, of: (frame: TeardownFrame) => number | null) => walk.frames.reduce((n, frame) => n + (of(frame) ?? 0), 0)

/** One line per path and size, then the faults the compared version does not have. */
export function teardownSummary(data: TeardownData): string {
  const lines = [`# ${data.title}`, '', data.before ? `${data.now}, beside ${data.before}` : data.now, '',
    `| | Size | Waiting${data.before ? ' | Before' : ''} | Presses | Faults${data.before ? ' | New' : ''} |`, `|---|---|--:|--:|--:|${data.before ? '--:|--:|' : ''}`]
  const fresh = new Map<string, string>()
  for (const path of data.paths) for (const [kind, walk] of Object.entries(path.walks)) {
    const faults = walk.frames.flatMap((frame, i) => frame.faults.map((fault) => ({ ...fault, where: `${path.title}, step ${i + 1}` })))
    const added = faults.filter((fault) => !fault.known)
    for (const { detail, where } of added) if (!fresh.has(detail)) fresh.set(detail, `${where}, ${kind}`)
    lines.push(`| ${path.title}${walk.stopped ? ' (stopped early)' : ''} | ${kind} | ${total(walk, (f) => f.waitS).toFixed(1)} s${data.before ? ` | ${walk.waitBefore === null ? '' : `${walk.waitBefore.toFixed(1)} s`}` : ''} | ${total(walk, (f) => f.presses)} | ${faults.length}${data.before ? ` | ${added.length}` : ''} |`)
  }
  if (fresh.size) lines.push('', data.before ? '## New faults' : '## Faults', '', ...[...fresh].map(([detail, where]) => `- ${detail} (${where})`))
  const missed = data.plants.filter((plant) => !plant.found)
  if (data.plants.length) lines.push('', `${data.plants.length - missed.length} of ${data.plants.length} planted faults were found.${missed.length ? ` Missed: ${missed.map((plant) => plant.says).join('; ')}.` : ''}`)
  return lines.join('\n') + '\n'
}

export interface TeardownInput {
  title: string
  walks: readonly WalkRecord[]
  /** Walks of the version it is compared with. */
  before?: readonly WalkRecord[]
  plants?: readonly PlantResult[]
  /** The folder the plants' pictures are in. */
  plantsDir?: string
  /** The page. `summary.md` and `ledger.jsonl` go beside it. */
  out: string
}

export async function writeTeardown(o: TeardownInput): Promise<{ data: TeardownData; rows: MeasurementRow[]; checks: 'admitted' | 'refused' | 'unproven' | null; files: string[] }> {
  if (!o.walks.length) throw new Error('there is no walk to show')
  const folder = dirname(o.out)
  mkdirSync(folder, { recursive: true })
  const work = mkdtempSync(join(tmpdir(), 'teardown-'))
  const jobs: { id: string; file: string }[] = []
  const films = new Map<string, string>()
  const picture = (file: string) => { const id = `p${jobs.length}`; jobs.push({ id, file }); return id }
  const compared = o.walks.flatMap((walk) => counterpart(walk, o.before ?? []) ?? [])
  const plants = o.plants ?? []
  const data: TeardownData = {
    title: o.title, now: o.walks[0]!.candidate.slice(0, 9), before: compared[0]?.candidate.slice(0, 9) ?? null,
    paths: [...new Set(o.walks.map((walk) => walk.path))].map((id) => {
      const own = o.walks.filter((walk) => walk.path === id)
      return { id, title: own[0]!.title, walks: Object.fromEntries(own.map((walk) => {
        const film = walk.film && existsSync(join(walk.dir, walk.film)) ? `f${films.size}` : null
        if (film) films.set(film, join(walk.dir, walk.film!))
        const was = counterpart(walk, compared)
        return [walk.kind, { film, stopped: walk.stopped, waitBefore: was ? was.steps.reduce((n, step) => n + (step.screen.waitS ?? 0), 0) : null, frames: walkFrames(walk, was).map((frame, i) => ({ ...frame, picture: picture(join(walk.dir, walk.steps[i]!.screen.picture)) })) }]
      })) }
    }),
    plants: plants.map((plant) => ({ says: plant.says, detail: plant.detail ?? null, found: plant.found > 0, width: plant.width, height: plant.height,
      picture: plant.planted && o.plantsDir ? picture(join(o.plantsDir, plant.planted)) : '', ...(plant.box ? { box: plant.box } : {}) })),
  }
  const assets = new Map<string, { type: string; base64: string }>()
  try {
    const left = [...jobs]
    await Promise.all(Array.from({ length: Math.max(2, availableParallelism()) }, async () => {
      for (let job = left.shift(); job; job = left.shift()) assets.set(job.id, await pack(job.file, work, job.id))
    }))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  for (const [id, file] of films) assets.set(id, { type: 'video/mp4', base64: readFileSync(file).toString('base64') })

  const registry = await journeyRegistry([...compared, ...o.walks], plants)
  const rows = await journeyRows(registry, [...compared, ...o.walks], plants)
  const { openMeasurementLedger } = await import('@tangle-network/agent-eval/stages')
  const files = { page: o.out, summary: join(folder, 'summary.md'), ledger: join(folder, 'ledger.jsonl') }
  rmSync(files.ledger, { force: true })
  await openMeasurementLedger(files.ledger, registry).append(rows)
  writeFileSync(files.page, teardownPage(data, assets))
  writeFileSync(files.summary, teardownSummary(data))
  const checks = plants.length ? (await checkPlants(registry, rows.filter((row) => row.split === 'plant'))).status : null
  return { data, rows, checks, files: Object.values(files) }
}
