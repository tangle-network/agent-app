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
      if (width === 390) await page.getByRole('button', { name: 'Open navigation' }).click()
      const nav = page.locator('nav:visible').first()
      const section = nav.getByRole('link', { name: 'Recents' })
      const titles = ['Field survey', 'Weekly digest', 'Review the brief', 'Observation notes']
      const leftEdge = async label => {
        const text = nav.getByText(label, { exact: true })
        await text.waitFor()
        return text.evaluate(el => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return range.getBoundingClientRect().left
        })
      }
      await section.waitFor()
      await page.evaluate(() => document.fonts.ready)
      const edge = await leftEdge('Recents')
      for (const label of titles) assert.ok(Math.abs(await leftEdge(label) - edge) <= 1, label + ' shares the section edge')
      await page.screenshot({ path: out + '/' + theme + '-' + width + '.png' })
      const toggle = nav.getByRole('button', { name: 'Collapse Recents' })
      await toggle.focus()
      await toggle.press('Enter')
      await nav.getByRole('link', { name: /Field survey/ }).waitFor({ state: 'hidden' })
      await nav.getByRole('button', { name: 'Expand Recents' }).click()
      const account = page.locator('button:visible').filter({ hasText: 'Alex Rivera' }).last()
      await account.click()
      await page.getByRole('menuitemradio', { name: 'light' }).waitFor()
      await page.screenshot({ path: out + '/account-' + theme + '-' + width + '.png' })
      await page.keyboard.press('Escape')
      const video = page.video()
      await context.close()
      if (video) await rename(await video.path(), out + '/rail.webm')
    }
  }
} finally {
  await browser.close()
}
