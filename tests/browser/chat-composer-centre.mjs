// A one-line draft sits on the composer buttons' centre line; a longer one moves above them.
// Run against a static Storybook build: pnpm build-storybook && node tests/browser/chat-composer-centre.mjs
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

// A running Storybook can be named instead: STORYBOOK_PORT=6006 node tests/browser/chat-composer-centre.mjs
const port = process.env.STORYBOOK_PORT ?? '6099'
const server = process.env.STORYBOOK_PORT ? null : spawn('python3', ['-m', 'http.server', port, '--directory', 'storybook-static'], { stdio: 'ignore' })
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const centres = (page) => page.locator('[data-testid="composer-card"]').evaluate((card) => {
  const field = card.querySelector('textarea'), style = getComputedStyle(field), box = field.getBoundingClientRect()
  const send = card.querySelector('.tc-send').getBoundingClientRect()
  return {
    expanded: card.dataset.expanded,
    line: box.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2,
    send: send.top + send.height / 2, fieldBottom: box.bottom, sendTop: send.top, overflow: field.scrollHeight - field.clientHeight,
  }
})
try {
  await new Promise((resolve) => setTimeout(resolve, 500))
  for (const [width, story] of [[1440, 'one-line'], [390, 'one-line-phone']]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    await page.goto(`http://127.0.0.1:${port}/iframe.html?id=chatcontrols-chatcomposer--${story}&viewMode=story`)
    const field = page.getByLabel('Message input')
    await field.waitFor()
    await page.evaluate(() => document.fonts.ready)
    let at = await centres(page)
    assert.equal(at.expanded, 'false', `${width}: a one-line draft shares the buttons' row`)
    assert.ok(Math.abs(at.line - at.send) <= 1, `${width}: text centre ${at.line} vs Send centre ${at.send}`)
    await field.click()
    await field.press('End')
    await page.keyboard.type(', then compare every count with last spring and mark each site that moved')
    at = await centres(page)
    assert.equal(at.expanded, 'true', `${width}: a wrapped draft moves above the buttons`)
    assert.ok(at.fieldBottom <= at.sendTop, `${width}: the field ends above Send`)
    assert.ok(at.overflow <= 1, `${width}: the field grew to show every line (${at.overflow}px hidden)`)
    await field.fill('Ship it')
    at = await centres(page)
    assert.equal(at.expanded, 'false')
    assert.ok(Math.abs(at.line - at.send) <= 1, `${width}: back on the centre line after deleting`)
    console.log(`${width}: one line on the centre line, wrapped above Send`)
    await page.close()
  }
} finally {
  await browser.close()
  server?.kill()
}
