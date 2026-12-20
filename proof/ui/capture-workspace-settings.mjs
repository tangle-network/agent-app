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
      const context = await browser.newContext({ viewport, colorScheme: theme,
        recordVideo: width === 1440 && theme === 'dark' ? { dir: out, size: viewport } : undefined })
      const page = await context.newPage()
      await page.goto(origin + '/iframe.html?id=workspace-chat-rail--workspace&globals=agentTheme:agent-' + theme)
      const trigger = page.getByRole('button', { name: /Surveyor/ }).first()
      await trigger.waitFor()
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: out + '/' + theme + '-' + width + '.png' })
      await trigger.click()
      const panel = page.getByRole('dialog', { name: 'Session settings' })
      await panel.waitFor()
      await panel.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)))
      const bounds = await panel.boundingBox()
      assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= width + 1)
      await page.screenshot({ path: out + '/settings-' + theme + '-' + width + '.png' })
      await panel.getByRole('button', { name: 'Agent', exact: true }).click()
      await page.getByRole('menuitemradio', { name: /Reviewer/ }).click()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /Reviewer/ }).first().waitFor()
      const video = page.video()
      await context.close()
      if (video) await rename(await video.path(), out + '/settings.webm')
    }
  }
} finally {
  await browser.close()
}
