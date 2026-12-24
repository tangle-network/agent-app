/**
 * A walk is one path through the app by one person, at one width and in one theme. `startJourney(id, { walk })` films it
 * and reads every screen it ends a step on (`screen.ts`); `teardown.ts` turns the four walks of each path into one page.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { installScreenKit, SCREEN_RULES, type ScreenFacts, type ScreenFinding, type ScreenRule } from './screen.js'

/** Both widths in both themes. */
export const WALK_KINDS = ['1440-dark', '390-dark', '1440-light', '390-light'] as const
export type WalkKind = (typeof WALK_KINDS)[number]

export interface Walk {
  /** The path, in lower kebab case: `reader`. */
  path: string
  /** What the person came to do, in plain words. */
  title: string
  kind: WalkKind
  /** The version walked, such as a commit. */
  candidate: string
  /** What walked it: the script and the world around the app. Walks under different harnesses are never compared. */
  harness: string
  /** Where the path stands on the page. Without it, the order the walks were made in. */
  place?: number
}

/** The screen a step ended on. */
export interface StepScreen {
  /** Clicks, taps and fields typed in. */
  presses: number
  /** Seconds from the last press to the next screen being ready. Null when the step failed. */
  waitS: number | null
  /** The name on the one thing the person pressed. */
  pressed?: string
  /** File name beside timings.json. */
  picture: string
  width: number
  height: number
  address: string
  /** Seconds into the film at which the step begins. */
  filmS: number
  findings: ScreenFinding[]
  counts: Partial<Record<ScreenRule, number>>
  facts: ScreenFacts | null
  /** What on this screen is not the real thing. */
  standIn?: string
  /** How the person can still go on when the step cannot be done. */
  detour?: string
}

export interface WalkStep {
  caption: string
  ok: boolean
  error?: string
  durationS: number
  screen: StepScreen
}

export interface WalkRecord extends Walk {
  /** The folder that holds the pictures and the film. */
  dir: string
  startedAt: string
  /** The checks that read the screens. */
  ruler: string
  film: string | null
  /** Why the walk ended early. */
  stopped: string | null
  steps: WalkStep[]
}

/** The identity of the checks: findings under two different sets of checks are never compared. */
export const SCREEN_RULER = `screen-${createHash('sha256').update(JSON.stringify(SCREEN_RULES) + String(installScreenKit)).digest('hex').slice(0, 12)}`

export const isPhone = (kind: WalkKind): boolean => kind.startsWith('390')
export const walkTheme = (kind: WalkKind): 'dark' | 'light' => kind.endsWith('light') ? 'light' : 'dark'

export const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '')

/** Every walk under a folder, in the order the paths first ran. Pictures taken for plants and questions are not walks. */
export function readWalks(folder: string): WalkRecord[] {
  const found: WalkRecord[] = []
  const look = (dir: string) => {
    const file = join(dir, 'timings.json')
    if (existsSync(file)) {
      const { walk, startedAt, steps } = JSON.parse(readFileSync(file, 'utf8')) as { walk?: Omit<WalkRecord, 'dir' | 'startedAt' | 'steps'>; startedAt: string; steps: WalkStep[] }
      if (walk && walk.path !== 'plants' && walk.path !== 'questions') found.push({ ...walk, dir, startedAt, steps: steps.filter((step) => step.screen) })
      return
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) look(join(dir, entry.name))
  }
  look(folder)
  return found.sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || a.startedAt.localeCompare(b.startedAt))
}
