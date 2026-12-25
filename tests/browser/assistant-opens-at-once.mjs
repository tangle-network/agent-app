// The assistant takes typing from the moment it opens, before its panel's code has arrived, and loses none of it.
// Run against a static Storybook build: pnpm build-storybook && node tests/browser/assistant-opens-at-once.mjs
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

const port = process.env.STORYBOOK_PORT ?? '6099'
const server = process.env.STORYBOOK_PORT ? null : spawn('python3', ['-m', 'http.server', port, '--directory', 'storybook-static'], { stdio: 'ignore' })
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })

/** The closed assistant on its page, with the panel's code held until `arrive()` or `fail()`. */
async function closedAssistant(width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  let asked = 0
  let answer
  const held = new Promise((resolve) => { answer = resolve })
  await page.route(/\/AssistantPanel-[^/]*\.js$/, async (route) => {
    asked += 1
    await ((await held) === 'fail' && asked === 1 ? route.abort() : route.continue())
  })
  await page.goto(`http://127.0.0.1:${port}/iframe.html?id=assistant-dock--dock-collapsed&viewMode=story`)
  await page.getByRole('button', { name: 'Open assistant' }).waitFor()
  await page.waitForTimeout(500)
  assert.equal(asked, 0, `${width}: a closed assistant loads no panel`)
  return { page, arrive: () => answer('here'), fail: () => answer('fail'), asked: () => asked }
}
const box = (page) => page.getByLabel('Message input')
const composer = (page) => page.locator('textarea[data-composer-input]')

try {
  await new Promise((resolve) => setTimeout(resolve, 500))
  for (const width of [1440, 390]) {
    // Typed before, while and after the code arrives.
    const { page, arrive } = await closedAssistant(width)
    await page.keyboard.press('Control+e')
    await page.keyboard.type('Every Monday, send costs')
    for (let i = 0; i < 'costs'.length; i++) await page.keyboard.press('ArrowLeft')
    assert.equal(await composer(page).count(), 0, `${width}: the panel is still on its way`)
    arrive()
    const words = "me last week's "
    await page.keyboard.type(words, { delay: 40 })
    await composer(page).waitFor()
    assert.equal(await box(page).inputValue(), `Every Monday, send ${words}costs`, `${width}: every key is in the box, where it was typed`)
    assert.ok(await composer(page).evaluate((field) => field === document.activeElement), `${width}: the composer has the focus`)
    await page.close()

    // Sent before the code arrives.
    const sent = await closedAssistant(width)
    await sent.page.keyboard.press('Control+e')
    await sent.page.keyboard.type('What did last week cost?')
    await sent.page.keyboard.press('Enter')
    assert.equal(await box(sent.page).inputValue(), '')
    sent.arrive()
    await sent.page.getByRole('log').getByText('What did last week cost?').waitFor()
    assert.equal(await sent.page.getByText('What did last week cost?').count(), 1, `${width}: it is sent once`)
    await sent.page.close()

    // The code fails, and arrives on the second try.
    const failing = await closedAssistant(width)
    await failing.page.keyboard.press('Control+e')
    await failing.page.keyboard.type('Name my keys')
    failing.fail()
    await failing.page.getByRole('alert').getByText("The assistant didn't load.").waitFor()
    await failing.page.getByRole('button', { name: 'Try again' }).click()
    await composer(failing.page).waitFor()
    assert.equal(await box(failing.page).inputValue(), 'Name my keys', `${width}: the words outlast a failed load`)
    await failing.page.close()

    // Pointing at the button is enough to start.
    const pointed = await closedAssistant(width)
    await pointed.page.getByRole('button', { name: 'Open assistant' }).hover()
    await pointed.page.waitForTimeout(300)
    assert.equal(pointed.asked(), 1, `${width}: pointing at the button loads the panel`)
    await pointed.page.close()
    console.log(`${width}: typed, sent and kept from the first key`)
  }
} finally {
  await browser.close()
  server?.kill()
}
