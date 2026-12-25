// How high Chromium draws one line of text, in this shell's environment and in the stripped one of test-generated-projects.mjs.
// usage: node scripts/proof/fonts.mjs
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

const fonts = Object.fromEntries(['FONTCONFIG_FILE', 'FONTCONFIG_PATH'].filter(name => process.env[name]).map(name => [name, process.env[name]]))
console.log('font settings here: ' + (JSON.stringify(fonts) === '{}' ? 'none' : JSON.stringify(fonts)))
const home = mkdtempSync(join(tmpdir(), 'fonts-'))
const stripped = { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(), XDG_CACHE_HOME: join(home, '.cache'), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share') }
const without = Object.fromEntries(Object.entries(process.env).filter(([name]) => !(name in fonts)))
await Promise.all(Object.entries({ 'this shell': process.env, 'this shell without its font settings': without, 'the stripped environment': stripped, 'the stripped environment with the font settings': { ...stripped, ...fonts } })
  .map(async ([name, env]) => {
    const browser = await chromium.launch({ env })
    const page = await browser.newPage()
    await page.setContent('<h1 style="font-family: system-ui, sans-serif">Sign in</h1>')
    const { width, height } = await page.locator('h1').boundingBox() ?? {}
    console.log(`${name}: ${width}x${height}, visible ${await page.locator('h1').isVisible()}`)
    await browser.close()
  }))
