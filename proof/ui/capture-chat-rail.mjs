// node proof/ui/capture-chat-rail.mjs <storybook origin> <output directory>
import assert from 'node:assert/strict'
import { mkdir, rename } from 'node:fs/promises'
import { chromium } from 'playwright'

const [origin, out] = process.argv.slice(2)
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  for (const width of [1440, 390]) {
    for (const theme of ['dark', 'light']) {
      const viewport = { width, height: width === 390 ? 844 : 900 }
      const record = width === 1440 && theme === 'dark'
      const context = await browser.newContext({ viewport, colorScheme: theme,
        recordVideo: record ? { dir: out, size: viewport } : undefined })
      const page = await context.newPage()
      page.on('pageerror', error => console.error(error.message))
      await page.goto(origin + '/iframe.html?id=workspace-chat-rail--workspace&globals=agentTheme:agent-' + theme)
      const accountButton = page.getByRole('button', { name: 'Account for Alex Rivera' })
      if (width === 390) {
        await accountButton.click()
        await page.getByRole('menu', { name: 'Account for Alex Rivera' }).waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: 'Open navigation' }).click()
      }
      const nav = page.locator('nav:visible').first()
      const section = nav.getByRole('link', { name: 'Recents' })
      const titles = ['New chat', 'Projects', 'Field survey', 'Weekly digest', 'Review the brief', 'Observation notes']
      await section.waitFor()
      await page.evaluate(() => document.fonts.ready)
      if (width === 390) await page.locator('#sidebar-mobile-nav').evaluate(async drawer => {
        await Promise.allSettled(drawer.getAnimations().map(animation => animation.finished))
      })
      // Measure the heading and every text run in one frame, including on a
      // drawer that slides in from the left.
      const edges = await nav.evaluate((el, labels) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const result = {}
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!labels.includes(node.textContent)) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          result[node.textContent] = range.getBoundingClientRect().left
        }
        return result
      }, ['Recents', ...titles])
      for (const label of titles) assert.ok(Math.abs(edges[label] - edges.Recents) <= 1,
        label + ' at ' + edges[label] + ', Recents at ' + edges.Recents)
      const selected = nav.getByRole('link', { name: /Field survey/ })
      const fill = await selected.evaluate(el => getComputedStyle(el).backgroundColor)
      assert.equal(fill, theme === 'dark' ? 'rgb(36, 35, 53)' : 'rgb(215, 217, 228)')
      await page.screenshot({ path: out + '/' + theme + '-' + width + '.png' })
      const toggle = nav.getByRole('button', { name: 'Collapse Recents' })
      await toggle.focus()
      await toggle.press('Enter')
      await nav.getByRole('link', { name: /Field survey/ }).waitFor({ state: 'hidden' })
      await nav.getByRole('button', { name: 'Expand Recents' }).click()
      await accountButton.click()
      const menu = page.getByRole('menu', { name: 'Account for Alex Rivera' })
      const themeOption = menu.getByRole('menuitemradio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
      await themeOption.waitFor()
      assert.equal(await menu.getByRole('progressbar', { name: 'Remaining balance' }).getAttribute('aria-valuenow'), '60')
      assert.equal(await themeOption.getAttribute('aria-checked'), 'true')
      assert.equal(await menu.getByRole('menuitem', { name: 'Settings' }).getAttribute('href'), '/dashboard/settings')
      await page.screenshot({ path: out + '/account-' + theme + '-' + width + '.png' })
      const nextTheme = theme === 'dark' ? 'Light' : 'Dark'
      await menu.getByRole('menuitemradio', { name: nextTheme, exact: true }).click()
      assert.equal(await page.locator('html').getAttribute('data-theme'), nextTheme.toLowerCase())
      await page.keyboard.press('Escape')
      if (width === 1440) {
        await page.getByRole('button', { name: 'Collapse sidebar' }).click()
        assert.equal(await accountButton.locator('svg').count(), 0)
        await accountButton.click()
        await menu.waitFor()
        await page.keyboard.press('Escape')
      }
      const video = page.video()
      await context.close()
      if (video) await rename(await video.path(), out + '/rail.webm')
    }
  }
} finally {
  await browser.close()
}
