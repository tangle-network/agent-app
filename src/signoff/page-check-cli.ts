/**
 * The page checks of `agent-app-signoff`, each measured in Chromium on every
 * `--route`, width and theme:
 *
 *   shell-alignment     each main header divider continues the sidebar rail's first divider
 *   surface-ladder      cards and fields step off the surface they sit on, field borders read,
 *                       and card body copy stays one short line
 *   workspace-surface   every route renders one shared floating panel under an inset ShellHeader
 *
 *   agent-app-signoff shell-alignment --base-url http://127.0.0.1:8787 \
 *     --route /app/w1/chat --route /app/w1/inbox --storage-state auth.json
 *
 * Exit 0 when every page passes, 1 on any finding, 2 on a usage error, 3 when the
 * pages passed but the run went over the shared edge budget (browser-budget.ts).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { formatNetworkCount, networkExitCode, type NetworkCount } from './browser-budget'
import type { PageCheckOptions } from './page-check'
import { checkShellAlignment, formatShellAlignmentReport, type ShellAlignmentOptions } from './shell-alignment'
import { checkSurfaceLadder, formatSurfaceLadderReport, type SurfaceLadderOptions } from './surface-ladder'
import { checkWorkspaceSurface, formatWorkspaceSurfaceReport } from './workspace-surface'

class UsageError extends Error {}

type Take = () => string
/** The flags only one check takes. */
type Flags<Own> = Readonly<Record<string, {
  /** The line `--help` prints; a flag without one is accepted and not advertised. */
  readonly help?: string
  readonly read: (take: Take) => Partial<Own>
}>>

type Parsed<Own> = PageCheckOptions & Partial<Own> & { readonly jsonPath?: string }

interface PageReport {
  readonly findings: readonly unknown[]
  readonly network?: NetworkCount
}

interface PageCheck<Own, Report extends PageReport> {
  readonly name: string
  readonly flags: Flags<Own>
  readonly check: (options: Parsed<Own>) => Promise<Report>
  readonly format: (report: Report) => string
}

function nonNegative(flag: string, take: Take): number {
  const n = Number(take())
  if (!(n >= 0)) throw new UsageError(`${flag} needs a non-negative number`)
  return n
}

const SHELL_ALIGNMENT_FLAGS: Flags<Omit<ShellAlignmentOptions, keyof PageCheckOptions>> = {
  '--tolerance': {
    help: '  --tolerance <px>         allowed divider offset (default 0.5)',
    read: (take) => ({ tolerancePx: nonNegative('--tolerance', take) }),
  },
}

const SURFACE_LADDER_FLAGS: Flags<Omit<SurfaceLadderOptions, keyof PageCheckOptions>> = {
  '--tolerance': {
    help: '  --tolerance <L>          minimum |ΔL| (OKLCH L x100) for a card or field (default 3)',
    read: (take) => ({ minDeltaL: nonNegative('--tolerance', take) }),
  },
  '--min-border-contrast': {
    help: '  --min-border-contrast <r> minimum field border contrast against its parent (default 3)',
    read: (take) => ({ minBorderContrast: nonNegative('--min-border-contrast', take) }),
  },
  '--max-words': {
    help: '  --max-words <n>          maximum words in one card body-copy element (default 12)',
    read: (take) => {
      const n = Number(take())
      if (!Number.isInteger(n) || n < 1) throw new UsageError('--max-words needs a positive integer')
      return { maxWords: n }
    },
  },
  '--inject-css': {
    help: '  --inject-css <file>      calibration only: add this stylesheet to each page before measuring',
    read: (take) => ({ injectCss: readFileSync(resolve(take()), 'utf8') }),
  },
}

const WORKSPACE_SURFACE_FLAGS: Flags<object> = {
  // One command line serves all three checks, so this one takes the flag and ignores it.
  '--tolerance': { read: (take) => { nonNegative('--tolerance', take); return {} } },
}

function usage(name: string, flags: Flags<object>): string {
  return [
    `Usage: agent-app-signoff ${name} --base-url <url> --route <path> [--route <path> ...] [options]`,
    '',
    '  --widths <w,w>           viewport widths (default 1440,390)',
    '  --themes <t,t>           light,dark (default both)',
    '  --storage-state <file>   Playwright storage state for an authenticated app',
    '  --theme-script <file>    JS run before each page loads with `theme` in scope',
    '  --ready <selector>       wait for this after navigation (default [data-shell-header])',
    ...Object.values(flags).flatMap((flag) => flag.help ?? []),
    '  --screenshots <dir>      screenshot each failing page here',
    '  --json <path>            write every sample and finding',
  ].join('\n')
}

function parsePageCheckArgs<Own>(argv: readonly string[], flags: Flags<Own>): Parsed<Own> {
  const routes: string[] = []
  let baseUrl: string | undefined
  let jsonPath: string | undefined
  let own: Partial<Own> = {}
  const shared: { -readonly [K in keyof PageCheckOptions]?: PageCheckOptions[K] } = {}
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] as string
    const take = (): string => {
      const value = argv[index + 1]
      if (value === undefined) throw new UsageError(`${flag} needs a value`)
      index += 1
      return value
    }
    switch (flag) {
      case '--base-url': baseUrl = take(); break
      case '--route': routes.push(take()); break
      case '--widths': shared.widths = take().split(',').map((w) => {
        const n = Number(w)
        if (!Number.isInteger(n) || n < 200) throw new UsageError(`--widths needs integers of at least 200, got "${w}"`)
        return n
      }); break
      case '--themes': shared.themes = take().split(',').map((t) => {
        if (t !== 'light' && t !== 'dark') throw new UsageError(`--themes takes light and dark, got "${t}"`)
        return t
      }); break
      case '--storage-state': shared.storageState = resolve(take()); break
      case '--theme-script': shared.themeScript = readFileSync(resolve(take()), 'utf8'); break
      case '--ready': shared.readySelector = take(); break
      case '--screenshots': shared.screenshotDir = resolve(take()); break
      case '--json': jsonPath = take(); break
      default: {
        const known = Object.hasOwn(flags, flag) ? flags[flag] : undefined
        if (!known) throw new UsageError(`unknown option: ${flag}`)
        own = { ...own, ...known.read(take) }
      }
    }
  }
  if (!baseUrl) throw new UsageError('--base-url is required')
  if (!routes.length) throw new UsageError('at least one --route is required')
  return { ...own, ...shared, ...(jsonPath === undefined ? {} : { jsonPath }), baseUrl, routes }
}

async function runPageCheckCli<Own, Report extends PageReport>(argv: readonly string[], check: PageCheck<Own, Report>): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${usage(check.name, check.flags)}\n`)
    return 0
  }
  let options: Parsed<Own>
  try {
    options = parsePageCheckArgs(argv, check.flags)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    process.stderr.write(`agent-app-signoff ${check.name}: ${error.message}\n\n${usage(check.name, check.flags)}\n`)
    return 2
  }
  if (options.screenshotDir) mkdirSync(options.screenshotDir, { recursive: true })
  const report = await check.check(options)
  if (options.jsonPath) {
    const abs = resolve(options.jsonPath)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, `${JSON.stringify(report, null, 2)}\n`)
  }
  process.stdout.write(`${check.format(report)}\n`)
  if (report.network) process.stdout.write(`${formatNetworkCount(report.network)}\n`)
  return report.findings.length ? 1 : networkExitCode(report.network)
}

export const parseShellAlignmentArgs = (argv: readonly string[]): ShellAlignmentOptions & { readonly jsonPath?: string } =>
  parsePageCheckArgs(argv, SHELL_ALIGNMENT_FLAGS)

export const parseSurfaceLadderArgs = (argv: readonly string[]): SurfaceLadderOptions & { readonly jsonPath?: string } =>
  parsePageCheckArgs(argv, SURFACE_LADDER_FLAGS)

export const runShellAlignmentCli = (argv: readonly string[]): Promise<number> => runPageCheckCli(argv, {
  name: 'shell-alignment', flags: SHELL_ALIGNMENT_FLAGS, check: checkShellAlignment, format: formatShellAlignmentReport,
})

export const runSurfaceLadderCli = (argv: readonly string[]): Promise<number> => runPageCheckCli(argv, {
  name: 'surface-ladder', flags: SURFACE_LADDER_FLAGS, check: checkSurfaceLadder, format: formatSurfaceLadderReport,
})

export const runWorkspaceSurfaceCli = (argv: readonly string[]): Promise<number> => runPageCheckCli(argv, {
  name: 'workspace-surface', flags: WORKSPACE_SURFACE_FLAGS, check: checkWorkspaceSurface, format: formatWorkspaceSurfaceReport,
})
