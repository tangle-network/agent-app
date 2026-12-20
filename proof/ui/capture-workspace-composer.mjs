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
      await page.goto(origin + '/iframe.html?id=workspace-chat-rail--workspace&globals=agentTheme:agent-' + theme)
      const input = page.getByRole('textbox', { name: 'Message input' })
      const card = page.getByTestId('composer-card')
      await input.waitFor()
      await page.evaluate(() => document.fonts.ready)
      const bounds = await card.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1)
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
      const field = await input.boundingBox()
      const send = await page.getByRole('button', { name: 'Send', exact: true }).boundingBox()
      assert.ok(field && send)
      if (width === 1440) assert.ok(Math.abs((field.y + field.height / 2) - (send.y + send.height / 2)) < 5)
      await page.screenshot({ path: out + '/' + theme + '-' + width + '.png' })
      const add = page.getByRole('button', {name: 'Add to chat'})
      await add.click()
      await page.getByRole('menuitem', {name: /Files and photos/}).waitFor()
      await page.screenshot({ path: out + '/attach-' + theme + '-' + width + '.png' })
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('menuitem', { name: /Files and photos/ }).click()
      await (await chooser).setFiles({ name: 'survey.txt', mimeType: 'text/plain', buffer: Buffer.from('Field survey') })
      await card.getByText('survey.txt', { exact: true }).waitFor()
      await input.fill('Summarize the field survey.')
      await input.press('Enter')
      await page.getByRole('button', {name: 'Stop response'}).click()
      assert.equal(await input.inputValue(), '')
      const video = page.video()
      await context.close()
      if (video) await rename(await video.path(), out + '/composer.webm')
    }
  }
} finally {
  await browser.close()
}
