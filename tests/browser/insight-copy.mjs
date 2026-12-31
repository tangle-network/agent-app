// Run against the actual shared Storybook examples: pnpm build-storybook && node tests/browser/insight-copy.mjs
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

const port = process.env.STORYBOOK_PORT ?? '6088'
const server = process.env.STORYBOOK_PORT ? null : spawn('python3', ['-m', 'http.server', port, '--directory', 'storybook-static'], { stdio: 'ignore' })
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox'],
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
})
try {
  if (server) await new Promise(resolve => setTimeout(resolve, 500))
  for (const theme of ['agent-light', 'agent-dark']) for (const width of [390, 1024]) {
    for (const story of ['insights-insightcard--spend-today', 'insights-insightdeck--paged']) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
      const errors = []
      page.on('pageerror', error => errors.push(String(error)))
      await page.goto(`http://127.0.0.1:${port}/iframe.html?id=${story}&viewMode=story&globals=agentTheme:${theme}`)
      const spend = page.getByRole('heading', { name: 'Spend today' }).locator('xpath=ancestor::article')
      await spend.waitFor()
      await page.evaluate(() => document.fonts.ready)
      assert.equal(await spend.locator('[data-insight-eyebrow]').count(), 0)
      const copy = await spend.innerText()
      for (const text of ['41.20', '33.80', 'all workspaces since 00:00 UTC', 'same time yesterday']) assert.ok(copy.includes(text), text)
      const action = spend.getByRole('button', { name: 'Open spend report' })
      await action.focus()
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Open spend report')
      await action.press('Enter')
      if (story.endsWith('paged')) {
        const missions = page.getByRole('heading', { name: 'Missions landed' }).locator('xpath=ancestor::article')
        const evals = page.getByRole('heading', { name: 'Pass rate' }).locator('xpath=ancestor::article')
        assert.equal(await missions.locator('[data-insight-eyebrow]').count(), 0)
        assert.match(await evals.innerText(), /Release evals/)
        assert.match(await evals.innerText(), /one lane did not report/)
        await page.getByRole('button', { name: 'Next insights' }).click()
        await page.getByRole('heading', { name: 'Queue depth' }).waitFor()
        assert.match(await page.getByRole('heading', { name: 'Queue depth' }).locator('xpath=ancestor::article').innerText(), /Updating/)
        await page.getByRole('button', { name: 'Previous insights' }).click()
        await spend.waitFor()
      }
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), `${story} at ${width}px should not overflow`)
      assert.deepEqual(errors, [])
      await page.close()
      console.log(theme, width, story, 'passed')
    }
  }
} finally {
  await browser.close()
  server?.kill()
}
