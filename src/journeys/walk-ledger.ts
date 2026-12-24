/**
 * Walks as rows of an agent-eval ledger. The paths are the journeys and the stages are their steps, so one registry
 * holds every number a teardown shows, and any reader of the ledger can compare two versions.
 *
 * The checks are measured in the same ledger, on the path `screen-checks`: one stage per rule, and one planted screen
 * per control. A rule whose plant passes is not to be trusted there.
 *
 * Needs `@tangle-network/agent-eval` 3.0.6 or later, which has `/stages`.
 */
import type { ControlCheck, MeasurementRow, MeasureSpec, PathSpec, StageRegistry, StageSpec } from '@tangle-network/agent-eval/stages'
import type { PlantResult } from './plants.js'
import { isCounted, SCREEN_RULES, type ScreenRule } from './screen.js'
import { SCREEN_RULER, slug, type WalkRecord, type WalkStep } from './walk.js'

const CHECKS = 'screen-checks'
const code = (metric: string, unit: string, description: string, pass?: number): MeasureSpec =>
  ({ metric, unit, direction: 'lower', grader: 'code', needsReference: false, description, ...(pass === undefined ? {} : { pass }) })

const MEASURES: { spec: MeasureSpec; of: (step: WalkStep) => number | null }[] = [
  { spec: code('wait', 'milliseconds', 'From the last press to the next screen being ready.'), of: ({ screen }) => screen.waitS === null ? null : Math.round(screen.waitS * 1000) },
  { spec: code('presses', 'count', 'Clicks, taps and fields typed in.'), of: ({ screen }) => screen.presses },
  { spec: code('undone', 'count', 'The step could not be done.', 0), of: ({ ok }) => ok ? 0 : 1 },
  { spec: code('faults', 'count', 'What is wrong on the screen the step ends on.', 0), of: ({ screen }) => screen.facts === null && !screen.findings.length ? null : screen.findings.filter((f) => !isCounted(f.rule)).length },
  { spec: code('words', 'count', 'Words on the screen.'), of: ({ screen }) => screen.facts?.words ?? null },
  { spec: code('words_before', 'count', 'Words above the first field or strong button.'), of: ({ screen }) => screen.facts?.wordsBefore ?? null },
  { spec: code('shift', 'score', 'Movement the person did not cause.'), of: ({ screen }) => screen.facts?.shift ?? null },
  { spec: code('longest_freeze', 'milliseconds', 'The longest the page could not answer.'), of: ({ screen }) => screen.facts?.frozenMs ?? null },
]

/** The stage of each step, unique within its walk. */
export function stageIds(walk: WalkRecord): string[] {
  const seen = new Map<string, number>()
  return walk.steps.map(({ caption }) => {
    const id = slug(`${walk.path} ${caption}`)
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return n > 1 ? `${id}-${n}` : id
  })
}

/** Every step any walk of the path took, in order: one that only a phone takes stands after the step before it. */
function stepOrder(walks: readonly WalkRecord[]): string[] {
  const order: string[] = []
  for (const walk of [...walks].sort((a, b) => b.steps.length - a.steps.length)) {
    let at = 0
    for (const id of stageIds(walk)) {
      const found = order.indexOf(id)
      if (found < 0) order.splice(at++, 0, id)
      else at = Math.max(at, found + 1)
    }
  }
  return order
}

const checkStage = (rule: ScreenRule) => `check-${rule}`

/** One registry for the walks and for the checks that read them. */
export async function journeyRegistry(walks: readonly WalkRecord[], plants: readonly PlantResult[] = []): Promise<StageRegistry> {
  const { defineStageRegistry } = await import('@tangle-network/agent-eval/stages')
  const stages: StageSpec[] = []
  const paths: PathSpec[] = []
  for (const path of new Set(walks.map((walk) => walk.path))) {
    const own = walks.filter((walk) => walk.path === path)
    const ids = stepOrder(own)
    const titles = new Map(own.flatMap((walk) => stageIds(walk).map((id, i) => [id, walk.steps[i]!.caption] as const)))
    stages.push(...ids.map((id) => ({ id, description: titles.get(id)!, measures: MEASURES.map(({ spec }) => spec) })))
    paths.push({ id: path, description: own[0]!.title, stages: ids })
  }
  if (plants.length) {
    const rules = [...new Set(plants.map(({ rule }) => rule))]
    stages.push(...rules.map((rule) => ({ id: checkStage(rule), description: SCREEN_RULES[rule].says, measures: [code('found', 'count', 'Times the rule found something.', 0)] })))
    paths.push({ id: CHECKS, description: 'Shipped faults put back, one at a time', stages: rules.map(checkStage),
      controls: plants.map(({ id, rule, kind, says }) => ({ candidate: id, kind, mustFail: [{ stage: checkStage(rule), metric: 'found' }], description: says })) })
  }
  return defineStageRegistry({ stages, paths })
}

export async function journeyRows(registry: StageRegistry, walks: readonly WalkRecord[], plants: readonly PlantResult[] = []): Promise<MeasurementRow[]> {
  const { MEASUREMENT_ROW_SCHEMA } = await import('@tangle-network/agent-eval/stages')
  const base: Pick<MeasurementRow, 'schema' | 'trial' | 'judge' | 'timeMs' | 'costUsd'> = { schema: MEASUREMENT_ROW_SCHEMA, trial: 0, judge: null, timeMs: null, costUsd: null }
  const rows: MeasurementRow[] = []
  for (const walk of walks) {
    const ids = stageIds(walk)
    walk.steps.forEach((step, i) => {
      const own = { ...base, run: walk.startedAt, path: walk.path, candidate: walk.candidate, item: walk.kind, split: 'walk', stage: ids[i]!, ruler: walk.ruler, harness: walk.harness, at: walk.startedAt }
      rows.push({ ...own, metric: 'time', unit: 'milliseconds', value: Math.round(step.durationS * 1000) })
      for (const { spec, of } of MEASURES) {
        const value = of(step)
        if (value !== null) rows.push({ ...own, metric: spec.metric, unit: spec.unit, value })
      }
    })
  }
  for (const plant of plants) {
    const own = { ...base, run: plant.at, path: CHECKS, item: plant.rule, split: 'plant', stage: checkStage(plant.rule), metric: 'found', unit: 'count', ruler: SCREEN_RULER, harness: 'plants', at: plant.at }
    rows.push({ ...own, candidate: plant.id, value: plant.found }, { ...own, run: `${plant.at}-${plant.id}`, candidate: 'clean', value: plant.before })
  }
  return rows.filter((row) => registry.paths.some((path) => path.id === row.path))
}

/** Whether the checks may be believed: every plant was found by its own rule. */
export async function checkPlants(registry: StageRegistry, rows: readonly MeasurementRow[]): Promise<ControlCheck> {
  const { checkControls } = await import('@tangle-network/agent-eval/stages')
  return checkControls(registry, rows, CHECKS)
}
