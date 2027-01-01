/** The browser half the page checks share: open every route at each width and theme, measure it, judge it. */
import type { BrowserContextOptions, Page } from 'playwright'
import { createMeteredBrowserPage, createRequestMeter, gotoRoute, QUIET_CHROMIUM_ARGS, type NetworkCount } from './browser-budget'

export interface PageCheckOptions {
  readonly baseUrl: string
  readonly routes: readonly string[]
  readonly widths?: readonly number[]
  readonly themes?: readonly ('light' | 'dark')[]
  /** Playwright storage state (cookies, localStorage) for an authenticated app. */
  readonly storageState?: string
  /** Run in each page before the app loads, with `theme` in scope, to apply the app's own theme switch. */
  readonly themeScript?: string
  /** Write a screenshot per failing route, width and theme here. */
  readonly screenshotDir?: string
  /** Wait for this selector after navigation (default `[data-shell-header]`). */
  readonly readySelector?: string
}

/** Where a sample was measured. */
export interface PageSite {
  readonly route: string
  readonly width: number
  readonly theme: string
}

/** Drive Chromium over every route × width × theme. Needs the optional `playwright` peer. */
export async function measurePages<Measured extends object, Finding>(options: PageCheckOptions, check: {
  /** Runs in the page (Playwright serializes it). */
  readonly collect: () => Measured
  readonly judge: (sample: PageSite & Measured) => readonly Finding[]
  readonly context?: BrowserContextOptions
  /** Runs once the page is ready, before its fonts are awaited. */
  readonly prepare?: (page: Page) => Promise<unknown>
  /** Wait this long after the fonts, so a page they restyle is measured at rest. */
  readonly settleMs?: number
}): Promise<{ samples: (PageSite & Measured)[]; findings: Finding[]; network: NetworkCount }> {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ args: [...QUIET_CHROMIUM_ARGS] })
  const meter = createRequestMeter()
  const samples: (PageSite & Measured)[] = []
  const findings: Finding[] = []
  try {
    for (const width of options.widths ?? [1440, 390]) {
      for (const theme of options.themes ?? ['light', 'dark'] as const) {
        const { context, page } = await createMeteredBrowserPage(browser, {
          ...check.context,
          viewport: { width, height: width < 768 ? 844 : 900 },
          colorScheme: theme,
          ...(options.storageState ? { storageState: options.storageState } : {}),
        }, meter, options.themeScript)
        for (const route of options.routes) {
          await meter.pace()
          await gotoRoute(page, new URL(route, options.baseUrl).toString())
          // An app that polls never reaches network idle, so wait for the shell to
          // render and give in-flight data a short, capped settle.
          await page.waitForSelector(options.readySelector ?? '[data-shell-header]', { state: 'visible', timeout: 15_000 }).catch(() => undefined)
          await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined)
          await check.prepare?.(page)
          await page.evaluate(() => document.fonts?.ready)
          if (check.settleMs) await page.waitForTimeout(check.settleMs)
          const measured: Measured = await page.evaluate(check.collect)
          const sample = { route, width, theme, ...measured }
          samples.push(sample)
          const found = check.judge(sample)
          findings.push(...found)
          if (found.length && options.screenshotDir) {
            const name = `${route.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'root'}-${width}-${theme}.png`
            // Evidence only: a screenshot that stalls must not lose the measurement.
            await page.screenshot({ path: `${options.screenshotDir}/${name}`, timeout: 10_000, animations: 'disabled' }).catch(() => undefined)
          }
        }
        await context.close()
      }
    }
  } finally {
    await browser.close()
  }
  return { samples, findings, network: meter.count() }
}
