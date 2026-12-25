// Proof only. Shared by the violet pictures: what a page's violets are, and how pictures leave a gate.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** In the page: each violet button with its label's contrast, and anything still painted the bright blue-violet. */
export const measure = () => {
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  const known = new Map()
  const rgba = (value) => {
    if (!known.has(value)) { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = value; pen.fillRect(0, 0, 1, 1); known.set(value, [...pen.getImageData(0, 0, 1, 1).data]) }
    return known.get(value)
  }
  const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
  const light = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
  const contrast = (a, b) => { const x = light(a), y = light(b); return +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2) }
  const violet = ([r, g, b, a]) => a > 230 && b > r && r >= g && b - g > 30
  const shown = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden' }
  const buttons = {}, bright = []
  for (const el of document.querySelectorAll('body *')) {
    if (!shown(el)) continue
    const style = getComputedStyle(el), fill = rgba(style.backgroundColor), ink = rgba(style.color)
    if (el.matches('button, a, [role=button], input') && violet(fill)) {
      const key = `${hex(fill)} with ${hex(ink)} ${contrast(fill, ink)}:1`
      ;(buttons[key] ??= new Set()).add((el.textContent.trim() || el.getAttribute('aria-label') || el.tagName).slice(0, 30))
    }
    const words = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim())
    if ((words || el instanceof SVGElement) && hex(ink) === '#3822f6') bright.push('ink ' + (el.textContent.trim() || el.closest('[class]')?.getAttribute('class') || el.tagName).slice(0, 40))
    if (hex(fill) === '#3822f6' && fill[3] > 230) bright.push('fill ' + (el.textContent.trim() || el.className || el.tagName).toString().slice(0, 40))
  }
  const root = getComputedStyle(document.documentElement)
  return {
    buttons: Object.fromEntries(Object.entries(buttons).map(([key, names]) => [key, [...names].slice(0, 5)])),
    bright: [...new Set(bright)].slice(0, 8), brightCount: bright.length,
    selection: root.getPropertyValue('--editor-selection-background').trim(),
    overflow: document.documentElement.scrollWidth - innerWidth,
  }
}

/** Each picture on its own, twice, in numbered pieces with checksums: a gate's log can lose characters. */
export function print(directory) {
  const sha = (value) => createHash('sha256').update(value).digest('hex')
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.png') || name.endsWith('.jpg')).sort()) {
    const bytes = readFileSync(join(directory, file)), text = bytes.toString('base64')
    console.log(`SHOT ${file} ${bytes.length} ${sha(bytes)}`)
    for (let copy = 0; copy < 2; copy += 1)
      for (let at = 0, n = 0; at < text.length; at += 1500, n += 1) {
        const piece = text.slice(at, at + 1500)
        console.log(`PIECE ${file} ${n} ${sha(piece).slice(0, 12)} ${piece}`)
      }
  }
  console.log('SHOTS END')
}
