/**
 * Controls for the screen checks. Each plant puts one shipped fault back on a page that works, through the same recorder
 * a walk uses, and its own rule must find it. A rule that misses its plant is not measuring anything on that app.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import type { JourneysConfig } from './config.js'
import { startJourney, type Journey } from './journey.js'
import { blankError } from './scrub.js'
import type { ScreenBox, ScreenRule } from './screen.js'
import type { WalkKind } from './walk.js'

export interface Plant {
  /** Lower kebab case, at most 40 letters. */
  id: string
  /** The rule that must find it. */
  rule: ScreenRule
  /** What a person saw, in plain words. */
  says: string
  /** `inert` is a screen that shows nothing, `false-claim` one that looks as if it works. Default `breach`. */
  kind?: 'inert' | 'false-claim' | 'breach'
  on?: WalkKind
  /** Goes to the screen that had the fault. */
  open(page: Page, journey: Journey): Promise<unknown>
  /** The style that shipped. */
  css?: string
  /** Any other change that puts it back. */
  change?(page: Page, journey: Journey): Promise<unknown>
}

export interface PlantResult {
  id: string
  rule: ScreenRule
  says: string
  kind: 'inert' | 'false-claim' | 'breach'
  on: WalkKind
  at: string
  /** What the rule found on the page as it is. */
  before: number
  /** What it found once the fault was back, beyond that. */
  found: number
  detail?: string
  box?: ScreenBox
  /** Pictures, relative to plants.json. */
  clean: string
  planted: string
  width: number
  height: number
}

async function prove(plant: Plant, config: JourneysConfig, out: string): Promise<PlantResult> {
  const { id, rule, says, kind = 'breach', on = '1440-dark' } = plant
  const at = new Date().toISOString()
  const journey = await startJourney(`plant-${id}`, { config: { ...config, outDir: out }, walk: { kind: on, path: 'plants', title: says } })
  try {
    const page = await journey.open('person', 'anon')
    await journey.step('As it is', () => plant.open(page, journey), page)
    journey.forget()
    await journey.step('With the fault back', async () => {
      // A constructed sheet, so a page's own content policy does not stop it.
      if (plant.css) await page.evaluate((css) => {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(css)
        document.adoptedStyleSheets.push(sheet)
      }, plant.css)
      await plant.change?.(page, journey)
    }, page)
  } finally {
    await journey.finish({ film: false })
  }
  const [clean, planted] = journey.steps.map((step) => step.screen!)
  const own = (screen: typeof clean) => screen!.findings.filter((finding) => finding.rule === rule)
  const known = new Set(own(clean).map((finding) => finding.detail))
  const found = own(planted).filter((finding) => !known.has(finding.detail))
  const folder = `plant-${id}-${on}`
  return {
    id, rule, says, kind, on, at, before: known.size, found: found.length, ...(found[0] ? { detail: found[0].detail, box: found[0].box } : {}),
    clean: join(folder, clean!.picture), planted: join(folder, planted!.picture), width: planted!.width, height: planted!.height,
  }
}

/** Runs every plant, a few at a time, and leaves both pictures of each and `plants.json` in `out`. */
export async function provePlants(plants: readonly Plant[], o: { config: JourneysConfig; out: string; atOnce?: number }): Promise<PlantResult[]> {
  mkdirSync(o.out, { recursive: true })
  const results: PlantResult[] = []
  const left = [...plants]
  await Promise.all(Array.from({ length: o.atOnce ?? 2 }, async () => {
    for (let plant = left.shift(); plant; plant = left.shift()) {
      const { id, rule, says, kind = 'breach', on = '1440-dark' } = plant
      results.push(await prove(plant, o.config, o.out).catch((thrown): PlantResult => {
        const error = blankError(thrown)
        console.error(`plant ${id} was not run: ${error}`)
        return { id, rule, says, kind, on, at: new Date().toISOString(), before: 0, found: 0, detail: `Not run: ${String(error).slice(0, 200)}`, clean: '', planted: '', width: 0, height: 0 }
      }))
    }
  }))
  results.sort((a, b) => plants.findIndex((p) => p.id === a.id) - plants.findIndex((p) => p.id === b.id))
  writeFileSync(join(o.out, 'plants.json'), JSON.stringify(results, null, 2))
  return results
}

export const readPlants = (folder: string): PlantResult[] => JSON.parse(readFileSync(join(folder, 'plants.json'), 'utf8')) as PlantResult[]
