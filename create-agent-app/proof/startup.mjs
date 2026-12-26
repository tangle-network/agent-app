import assert from 'node:assert/strict'
import { join } from 'node:path'

// Exercise the browser's real failing module path: a release that removed the file the page names. Do not intercept the
// document, provide a replacement module, or manufacture a signed-in session.
export async function proveStartup(page, origin, evidence) {
  const documents = []
  const visits = request => {
    if (request.resourceType() === 'document') documents.push([request.method(), request.url()])
  }
  const entry = url => url.origin === origin && /^\/assets\/index-[\w-]+\.js$/.test(url.pathname)
  let drops = 0
  const outage = route => {
    if (route.request().method() === 'GET') drops++
    return route.fulfill({ status: 404, body: 'Not found' })
  }
  page.on('request', visits)
  await page.route(entry, outage)
  try {
    await page.goto(origin, { waitUntil: 'commit' })
    const retry = page.getByRole('button', { name: 'Try again', exact: true })
    await retry.waitFor()
    const path = ['GET', origin + '/']
    await page.screenshot({ path: join(evidence, 'workspace-startup-retry.png') })
    assert.equal(drops, 2, 'Open the page afresh once before offering manual recovery')
    assert.deepEqual(documents, [path, path])
    await page.unroute(entry, outage)
    await retry.click()
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor()
    assert.deepEqual(documents, [path, path, path])
    assert.equal(await page.locator('#agent-app-opening').count(), 0, 'Leave control with the mounted workspace')
    return { droppedEntryRequests: drops, automaticRetries: 1, manualRetries: 1 }
  } finally {
    await page.unroute(entry, outage)
    page.off('request', visits)
  }
}
