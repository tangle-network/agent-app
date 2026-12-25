import assert from 'node:assert/strict'
import { join } from 'node:path'

// Exercise the browser's real failing module path. Do not intercept the
// document, provide a replacement module, or manufacture a signed-in session.
export async function proveStartup(page, origin, evidence) {
  const documents = []
  const visits = request => {
    if (request.resourceType() === 'document') documents.push([request.method(), request.url()])
  }
  const entry = url => url.origin === origin && /^\/assets\/index-[\w-]+\.js$/.test(url.pathname)
  let drops = 0
  const outage = route => {
    drops++
    return route.abort('failed')
  }
  page.on('request', visits)
  await page.route(entry, outage)
  try {
    await page.goto(origin, { waitUntil: 'commit' })
    const retry = page.getByRole('button', { name: 'Try again', exact: true })
    await retry.waitFor()
    const path = ['GET', origin + '/']
    await page.screenshot({ path: join(evidence, 'workspace-startup-retry.png') })
    assert.equal(drops, 2, 'Retry the failed entry once before offering manual recovery')
    assert.deepEqual(documents, [path, path])
    await page.unroute(entry, outage)
    await retry.click()
    const look = async when => console.error('@@LOOK ' + when + ' ' + JSON.stringify({ browser: page.context().browser().version(), documents, ...await page.evaluate(() => {
      const chain = []
      for (let at = document.querySelector('h1'); at; at = at.parentElement) {
        const style = getComputedStyle(at), { width, height, top } = at.getBoundingClientRect()
        chain.push(`${at.tagName.toLowerCase()}${at.id ? '#' + at.id : ''}.${at.className} display ${style.display} visibility ${style.visibility} position ${style.position} size ${Math.round(width)}x${Math.round(height)} top ${Math.round(top)} inline ${at.getAttribute('style')}`)
      }
      return { chain, ready: document.readyState, seen: document.visibilityState, view: [innerWidth, innerHeight], head: document.head.innerHTML.slice(0, 1500), html: [...document.documentElement.attributes].map(a => a.name + '=' + a.value),
        body: document.body.innerHTML.slice(0, 900),
        sheets: [...document.styleSheets].map(sheet => { try { return [sheet.href, sheet.cssRules.length, sheet.disabled, sheet.media.mediaText] } catch (error) { return [sheet.href, String(error)] } }),
        loaded: performance.getEntriesByType('resource').map(item => [item.name.replace(location.origin, ''), item.responseStatus, Math.round(item.startTime), Math.round(item.responseEnd), item.renderBlockingStatus]) }
    }).catch(error => ({ error: String(error).slice(0, 400) })) }))
    try {
      await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor({ timeout: 10_000 })
      await look('visible')
    } catch {
      await look('hidden after ten seconds')
      await page.screenshot({ path: join(evidence, 'look-1.png'), timeout: 5_000 }).then(() => console.error('@@LOOK picture taken'), error => console.error('@@LOOK no picture: ' + String(error).slice(0, 300)))
      await look('after a picture')
      await page.reload({ waitUntil: 'load', timeout: 10_000 }).catch(error => console.error('@@LOOK reload: ' + String(error).slice(0, 200)))
      await page.waitForTimeout(1_500)
      await look('after a reload')
      const other = await page.context().newPage()
      await other.goto(origin, { timeout: 10_000 }).catch(error => console.error('@@LOOK other: ' + String(error).slice(0, 200)))
      await other.waitForTimeout(1_500)
      console.error('@@LOOK in a page of its own: ' + await other.locator('h1').isVisible())
      throw new Error('The heading stayed hidden')
    }
    assert.deepEqual(documents, [path, path, path])
    assert.equal(await page.locator('#agent-app-opening').count(), 0, 'Leave control with the mounted workspace')
    return { droppedEntryRequests: drops, automaticRetries: 1, manualRetries: 1 }
  } finally {
    await page.unroute(entry, outage)
    page.off('request', visits)
  }
}
