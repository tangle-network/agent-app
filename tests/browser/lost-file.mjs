// A page whose code is lost on the way opens anyway, and nothing typed is lost over it.
// The page's build names its file twice at first, once to preload it and once to import it, so its first two requests are one try.
// Run against a static Storybook build: pnpm build-storybook && node tests/browser/lost-file.mjs
import * as playwright from 'playwright'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

const port = process.env.STORYBOOK_PORT ?? '6099'
const server = process.env.STORYBOOK_PORT ? null : spawn('python3', ['-m', 'http.server', port, '--directory', 'storybook-static'], { stdio: 'ignore' })
const words = 'Half a sentence'
const drop = (route) => route.abort('connectionreset')
const refuse = (route) => route.fulfill({ status: 429, headers: { 'cache-control': 'no-store' }, body: '' })
const gone = (route) => route.fulfill({ status: 404, body: 'Not found' })
const document = (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>The app</p>' })

try {
  await new Promise((resolve) => setTimeout(resolve, 500))
  for (const name of (process.env.ENGINES ?? 'chromium').split(',')) {
    const browser = await playwright[name].launch({ headless: true })
    /** The story with its later page asked for. `lose(n)` answers the nth request, or returns nothing to let it through. */
    async function open({ typed, lose, file = /\/LaterPage-[^/]*\.js$/, before }) {
      const context = await browser.newContext({ viewport: { width: 1288, height: 755 } })
      const page = await context.newPage()
      const seen = { asked: 0, documents: 0 }
      let head
      page.on('request', (request) => { if (request.isNavigationRequest()) seen.documents += 1 })
      await page.route(file, (route) => {
        if (route.request().method() === 'GET') seen.asked += 1
        const how = route.request().method() === 'GET' ? lose(seen.asked, seen) : head
        if (how) head = how
        return how ? how(route) : route.continue()
      })
      await page.goto(`http://127.0.0.1:${port}/iframe.html?id=chatcontrols-routechunkboundary--opened-later&viewMode=story${typed ? `&q=${words}` : ''}`)
      if (typed) await page.getByLabel('Message').fill(words)
      await before?.(context)
      await page.getByRole('button', { name: 'Open the page' }).click()
      return { context, page, seen, later: page.getByText('The page that came later'), failed: page.getByText('This page couldn’t load.'),
        kept: async () => assert.equal(await page.getByLabel('Message').inputValue(), words, `${name}: the words are still there`) }
    }
    const cases = {
      async 'a file lost once'() {
        const { later, seen, kept, failed } = await open({ typed: true, lose: (n) => n <= 2 && drop })
        await later.waitFor({ timeout: 10_000 })
        assert.equal(await failed.count(), 0)
        assert.equal(seen.documents, 1)
        await kept()
      },
      async 'a site that refuses for a while'() {
        const { page, later, seen, kept, failed } = await open({ typed: true, lose: (n) => n <= 4 && refuse })
        await page.getByText('Still loading…').waitFor({ timeout: 6_000 })
        await later.waitFor({ timeout: 40_000 })
        assert.equal(await failed.count(), 0)
        assert.deepEqual(seen, { asked: 5, documents: 1 })
        await kept()
      },
      async 'a file lost each time, then a try by hand'() {
        let back = false
        const { page, later, failed, kept } = await open({ typed: true, lose: () => !back && drop })
        await failed.waitFor({ timeout: 40_000 })
        back = true
        await page.getByRole('button', { name: 'Try again' }).click()
        await later.waitFor({ timeout: 10_000 })
        await kept()
      },
      async 'a page refused for good, with nothing typed'() {
        const { page, failed, seen } = await open({ lose: () => refuse })
        await failed.waitFor({ timeout: 40_000 })
        await page.waitForTimeout(3_000)
        // Safari does not name the file it lost, so nobody can tell, and the page may load again once.
        if (name !== 'webkit') assert.equal(seen.documents, 1, `${name}: a page that works is not loaded again`)
        assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 1)
      },
      async 'a page opened offline'() {
        const { context, later, failed, seen, kept } = await open({ typed: true, lose: () => undefined, before: (context) => context.setOffline(true) })
        await failed.waitFor({ timeout: 40_000 })
        await context.setOffline(false)
        await later.waitFor({ timeout: 10_000 })
        assert.equal(seen.documents, 1)
        await kept()
      },
      async 'a lost stylesheet'() {
        const { later, seen, kept } = await open({ typed: true, file: /\/LaterPage-[^/]*\.css$/, lose: (n) => n === 1 && drop })
        await later.waitFor({ timeout: 10_000 })
        assert.equal(await later.evaluate((node) => getComputedStyle(node).borderRadius), '12px', `${name}: the page has its styles`)
        assert.equal(seen.documents, 1)
        await kept()
      },
    }
    for (const [what, answer] of [['removed', gone], ['answered with the app’s page', document]]) {
      cases[`a file ${what}, with nothing typed`] = async () => {
        const asks = []
        const { page, seen } = await open({ lose: (_, { documents }) => { asks.push(documents); return documents === 1 && answer } })
        await page.waitForEvent('framenavigated', { timeout: 40_000 })
        await page.getByRole('button', { name: 'Open the page' }).click()
        await page.getByText('The page that came later').waitFor()
        await page.waitForTimeout(3_000)
        assert.equal(seen.documents, 2, `${name}: the page loads again once`)
        // Safari does not name the file it lost, so it cannot be asked about and is tried again. It may join the first two requests.
        if (name !== 'webkit' || answer === document) assert.ok(asks.filter((document) => document === 1).length <= 2, `a file that is gone is tried once: ${asks}`)
      }
      cases[`a file ${what}, with words typed`] = async () => {
        const { page, seen, failed, kept } = await open({ typed: true, lose: () => answer })
        await failed.waitFor({ timeout: 40_000 })
        await page.waitForTimeout(2_000)
        assert.equal(seen.documents, 1, `${name}: the page stays for the reader to decide`)
        assert.equal(await page.getByRole('button', { name: 'Reload page' }).count(), 1)
        await kept()
      }
    }
    const results = await Promise.allSettled(Object.entries(cases).map(([what, run]) => run().then(() => console.log(`${name}: ${what}: ok`), (error) => {
      console.error(`${name}: ${what}: ${error.message}`)
      throw error
    })))
    await browser.close()
    if (results.some(({ status }) => status === 'rejected')) process.exitCode = 1
  }
} finally {
  server?.kill()
}
