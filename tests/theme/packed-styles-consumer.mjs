/** Paint public theme exports from a local pack or the archive passed after proofDir. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const proofDir = process.argv[2] ? resolve(process.argv[2]) : undefined
const scratch = mkdtempSync(join(tmpdir(), 'agent-app-theme-pack-'))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const channels = (color) => {
  const values = [...color.matchAll(/[\d.]+/g)].map((match) => Number(match[0]))
  assert.equal(values.length, 3, `Expected RGB or color(srgb): ${color}`)
  return color.startsWith('rgb(') ? values.map((value) => value / 255) : values
}
const luminance = (color) => channels(color)
  .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
const contrast = (a, b) => {
  const first = luminance(a), second = luminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}
let browser
try {
  const archive = process.argv[3] ? resolve(process.argv[3]) : (() => {
    const packOutput = execFileSync('npm', ['pack', '--ignore-scripts', '--json',
      '--pack-destination', scratch], { cwd: root, encoding: 'utf8' })
    const packResult = JSON.parse(packOutput)
    // pnpm's lifecycle environment asks npm for its keyed JSON shape; direct
    // npm returns an array. Both describe the same single archive.
    const packed = Array.isArray(packResult) ? packResult[0] : packResult['@tangle-network/agent-app']
    assert.ok(packed?.filename, `npm pack must produce one archive; got ${packOutput.slice(0, 200)}`)
    return join(scratch, packed.filename)
  })()
  const consumer = join(scratch, 'consumer')
  const installation = join(consumer, 'node_modules/@tangle-network/agent-app')
  mkdirSync(installation, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', installation])
  writeFileSync(join(consumer, 'package.json'), '{"private":true,"type":"module"}\n')
  mkdirSync(join(consumer, 'src'), { recursive: true })
  writeFileSync(join(consumer, 'src/Good.tsx'), "export const good = 'bg-surface-container-high var(--card)'\n")

  const probe = `
    import { readFileSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    const css = readFileSync(fileURLToPath(import.meta.resolve('@tangle-network/agent-app/styles')), 'utf8');
    const { lightTheme, darkTheme, themeToCssVars } = await import('@tangle-network/agent-app/theme');
    const { default: preset } = await import('@tangle-network/agent-app/tailwind-preset');
    const { checkThemeContract } = await import('@tangle-network/agent-app/theme-contract');
    const contract = checkThemeContract({ srcDirs: [process.cwd() + '/src'] });
    if (!contract.ok) throw Error('Packed default stylesheet failed its contract: ' + JSON.stringify(contract.missing));
    const old = themeToCssVars({ ...lightTheme, inputFill: undefined, warningStrong: undefined, borderSoft: undefined, cardEdge: undefined });
    if (old['--bg-input'] !== 'hsl(' + lightTheme.card + ')' || old['--warning-strong'] !== lightTheme.warningForeground) throw Error('Custom theme fallback changed');
    console.log(JSON.stringify({ css, lightTheme, darkTheme, preset, fallback: true, sourceContract: contract.ok }));
  `
  const exported = JSON.parse(execFileSync(process.execPath,
    ['--input-type=module', '-e', probe], { cwd: consumer, encoding: 'utf8' }))
  assert.equal(existsSync(join(consumer, 'node_modules/@tangle-network/brand')), false)
  assert.equal(exported.css, readFileSync(join(root, 'dist/theme/tokens.css'), 'utf8'))
  assert.equal(exported.preset.theme.extend.colors['surface-container-high'], 'var(--md3-surface-container-high)')
  assert.equal(exported.preset.theme.extend.backgroundColor.input.includes('--bg-input'), true)
  assert.match(exported.css, /\.fw-root/,'The public app stylesheet must retain charts waterfall styles')
  assert.doesNotMatch(exported.css, /@import\s|url\(\s*['"]?https?:/)

  browser = await chromium.launch()
  const results = []
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      const page = await browser.newPage({ viewport, reducedMotion })
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      const html = `<style>${exported.css}</style>
        <main style="margin:0;font-family:var(--font-sans)">
          <section id="default" style="background:hsl(var(--background));color:hsl(var(--foreground));padding:1rem">
            <button id="action" style="background:hsl(var(--primary));color:hsl(var(--primary-foreground));padding:8px">Action</button>
            <input id="field" aria-label="Field" style="background:var(--bg-input);border:1px solid hsl(var(--input));padding:8px">
            <div id="warning" style="background:color-mix(in srgb,hsl(var(--warning)) 6%,hsl(var(--card)));color:hsl(var(--warning-strong));padding:8px">Waiting for approval</div>
            <div class="dark" id="dark" style="background:hsl(var(--background));color:hsl(var(--foreground));padding:1rem">
              Dark surface
              <div id="dark-warning" style="background:color-mix(in srgb,hsl(var(--warning)) 6%,hsl(var(--card)));color:hsl(var(--warning-strong));padding:8px">Dark approval</div>
              <button id="dark-action" style="background:hsl(var(--primary));color:hsl(var(--primary-foreground));padding:8px">Dark action</button>
              <span id="dark-ink" style="color:var(--accent-text)">Dark ink</span>
              <div class="light" id="nested" style="background:hsl(var(--background));color:hsl(var(--foreground));padding:1rem">Nested light
                <button id="nested-action" style="background:hsl(var(--primary));color:hsl(var(--primary-foreground));padding:8px">Nested action</button>
              </div>
            </div>
            <span id="button-violet" style="background:var(--btn-primary-bg)">Button violet</span>
            <p class="prose"><a id="prose-link" href="#default" style="color:var(--tw-prose-links)">A link</a></p>
            <span id="ink" style="color:var(--accent-text)">Ink</span>
            <div style="--agent-app-accent-hsl:20 90% 30%;--agent-app-accent-foreground-hsl:0 0% 100%" class="light">
              <button id="own-action" style="background:hsl(var(--primary))">An app's own accent</button>
            </div>
            <div data-theme="aubergine" id="named" style="color:hsl(var(--primary))">Named accent</div>
            <section class="light" id="accent-scope" data-accent="teal">
              <button id="accent-action" style="background:hsl(var(--primary));color:hsl(var(--primary-foreground))">Accent action</button>
              <span id="accent-ink" style="color:var(--accent-text)">Accent ink</span>
              <section class="dark" id="accent-dark">
                <button id="accent-dark-action" style="background:hsl(var(--primary));color:hsl(var(--primary-foreground))">Dark accent</button>
                <span id="accent-dark-ink" style="color:var(--accent-text)">Dark ink</span>
              </section>
            </section>
            <span class="agent-shimmer">Working</span>
            ${['light', 'dark'].map((mode) => `<div class="${mode}" data-borders="${mode}">
              <i style="color:hsl(var(--border))"></i>
              <i style="color:${exported.preset.theme.extend.borderColor.border.replace('<alpha-value>', '1')}"></i>
              <i style="color:var(--card-edge)"></i>
            </div>`).join('')}
          </section>
        </main>`
      await page.setContent(html)
      const state = await page.evaluate(() => {
        const style = (id) => getComputedStyle(document.getElementById(id))
        const defaultStyle = style('default')
        const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')
        const painted = (element) => {
          pen.clearRect(0, 0, 1, 1)
          pen.fillStyle = getComputedStyle(element).color
          pen.fillRect(0, 0, 1, 1)
          return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3)
        }
        return {
          borders: Object.fromEntries([...document.querySelectorAll('[data-borders]')].map((node) => [node.dataset.borders, [...node.children].map(painted)])),
          defaultBackground: defaultStyle.backgroundColor,
          darkBackground: style('dark').backgroundColor,
          nestedBackground: style('nested').backgroundColor,
          fieldBackground: style('field').backgroundColor,
          fieldBorder: style('field').borderColor,
          namedPrimary: style('named').color,
          defaultPrimary: style('action').backgroundColor,
          primaryForeground: style('action').color,
          buttonViolet: style('button-violet').backgroundColor,
          nestedPrimary: style('nested-action').backgroundColor,
          darkPrimary: style('dark-action').backgroundColor,
          darkPrimaryForeground: style('dark-action').color,
          darkInk: style('dark-ink').color,
          ink: style('ink').color,
          proseLink: style('prose-link').color,
          ownPrimary: style('own-action').backgroundColor,
          warningText: style('warning').color,
          warningBackground: style('warning').backgroundColor,
          darkWarningText: style('dark-warning').color,
          darkWarningBackground: style('dark-warning').backgroundColor,
          duration: defaultStyle.getPropertyValue('--duration-fast').trim(),
          shimmerAnimation: getComputedStyle(document.querySelector('.agent-shimmer')).animationName,
          scrollWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
        }
      })
      const accents = []
      for (const hue of ['violet', 'orange', 'teal', 'blue', 'pink', 'brown', 'cyan', 'lime']) {
        await page.locator('#accent-scope').evaluate(async (element, value) => {
          element.setAttribute('data-accent', value)
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        }, hue)
        const pairs = await page.evaluate(() => ['accent', 'accent-dark'].map((prefix) => {
          const action = getComputedStyle(document.getElementById(`${prefix}-action`))
          const ink = getComputedStyle(document.getElementById(`${prefix}-ink`)).color
          return { prefix, fill: action.backgroundColor, label: action.color, ink }
        }))
        accents.push({ hue, pairs })
        for (const pair of pairs) {
          assert.equal(pair.fill, pair.ink, `${hue} ${pair.prefix}: Agent App's legacy primary follows accent ink`)
          assert.ok(contrast(pair.label, pair.fill) >= 4.5, `${hue} ${pair.prefix}: solid label clears AA`)
        }
      }
      assert.notEqual(state.defaultBackground, state.darkBackground)
      assert.equal(state.defaultBackground, state.nestedBackground)
      assert.notEqual(state.fieldBackground, state.fieldBorder)
      assert.notEqual(state.namedPrimary, state.defaultPrimary)
      assert.ok(contrast(state.primaryForeground, state.defaultPrimary) >= 4.5)
      assert.equal(state.defaultPrimary, state.buttonViolet, "a light button is Brand's button violet")
      assert.equal(state.nestedPrimary, state.buttonViolet, 'a light island in a dark page keeps the button violet')
      assert.equal(state.darkPrimary, state.darkInk, 'a dark button keeps the pale violet')
      assert.ok(contrast(state.darkPrimaryForeground, state.darkPrimary) >= 4.5)
      assert.equal(state.proseLink, state.ink, "a link in prose is Brand's accent ink")
      assert.equal(state.ownPrimary, 'rgb(145, 54, 8)', 'an app that sets its own accent keeps it')
      for (const [mode, [border, ...edges]] of Object.entries(state.borders))
        for (const edge of edges)
          assert.ok(edge.every((value, index) => Math.abs(value - border[index]) <= 2), `${mode}: an edge painted ${edge} instead of Brand's border ${border}`)
      assert.ok(contrast(state.warningText, state.warningBackground) >= 4.5, `warning ${state.warningText} on ${state.warningBackground}`)
      assert.ok(contrast(state.darkWarningText, state.darkWarningBackground) >= 4.5)
      assert.equal(state.scrollWidth, state.viewportWidth)
      if (reducedMotion === 'reduce') {
        assert.equal(state.duration, '1ms')
        assert.equal(state.shimmerAnimation, 'none')
      }
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'action')
      assert.notEqual(await page.locator('#action').evaluate((element) => getComputedStyle(element).outlineStyle), 'none')
      assert.deepEqual(errors, [])
      if (proofDir && reducedMotion === 'no-preference') {
        mkdirSync(proofDir, { recursive: true })
        await page.screenshot({ path: join(proofDir, `packed-${viewport.width}.png`), fullPage: true })
      }
      results.push({ viewport: viewport.width, reducedMotion, ...state, accents, errors })
      await page.close()
    }
  }
  const report = {
    packageVersion: JSON.parse(readFileSync(join(installation, 'package.json'), 'utf8')).version,
    archiveSha256: sha256(readFileSync(archive)),
    cssSha256: sha256(exported.css),
    packedFiles: execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n').filter((name) => !name.endsWith('/')).length,
    installedWithoutBrand: true,
    sourceContract: exported.sourceContract,
    publicExportsResolved: ['styles', 'theme', 'tailwind-preset', 'theme-contract'],
    browser: results,
  }
  if (proofDir) writeFileSync(join(proofDir, 'packed-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  rmSync(scratch, { recursive: true, force: true })
}
