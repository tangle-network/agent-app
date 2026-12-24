/**
 * What a person would call wrong on one screen, read from the rendered page: a control cut at its edge, letters cut off,
 * words too faint to read, a layer darker than what holds it, a press that does nothing. `checkScreen` runs in any
 * Playwright page and returns each finding in plain words with its box on the picture.
 *
 * A rule is a fault, or it is `counted`: a number to watch that working screens also show, so it is never a fault alone.
 * A rule is worth trusting on an app once a planted fault has failed it there (`plants.ts`).
 *
 * `agent-app-signoff surface-ladder` measures card and field steps on a route before merge. This reads a screen a person
 * reached, with everything open that they opened.
 */
import type { Locator, Page, Request } from 'playwright'

export const SCREEN_RULES = {
  'cut-control': { says: 'A button or name is cut at its edge' },
  'cut-letters': { says: 'Letters are cut off' },
  faint: { says: 'Words are too faint to read' },
  'field-order': { says: 'A field is on the wrong side of what holds it' },
  'control-order': { says: 'A button is darker than what holds it' },
  'hover-order': { says: 'A button gets darker under the pointer' },
  sideways: { says: 'The page slides sideways' },
  'stuck-wheel': { says: 'The wheel gets stuck in a box' },
  'said-twice': { says: 'The same words are there twice' },
  'split-word': { says: 'A word, time or price is split over two lines' },
  'off-centre': { says: 'A box sits off centre under its heading' },
  'small-target': { says: 'Too small to press with a thumb' },
  touching: { says: 'Buttons touch or lie over each other' },
  'small-frame': { says: 'A page or picture has no proper space' },
  loading: { says: 'The screen is blank or still loading' },
  'dead-press': { says: 'A press gives no sign' },
  'out-of-sight': { says: 'The next thing to press is off the screen' },
  frozen: { says: 'The page froze' },
  'script-error': { says: 'The page threw an error' },
  'server-error': { says: 'The server failed a request' },
  noted: { says: 'The walk ran into this' },
  refused: { says: 'The server refused a request', counted: true },
  moved: { says: 'Things moved while a person was reading', counted: true },
  'container-order': { says: 'A block is darker than what holds it', counted: true },
  'type-floor': { says: 'Text is under the smallest size', counted: true },
  'type-ramp': { says: 'Text is off the size scale', counted: true },
  inset: { says: 'Text sits against the edge of its box', counted: true },
} as const satisfies Record<string, { says: string; counted?: true }>

export type ScreenRule = keyof typeof SCREEN_RULES

export const isCounted = (rule: ScreenRule): boolean => 'counted' in SCREEN_RULES[rule]

/** CSS pixels from the top left of the screen. */
export interface ScreenBox { x: number; y: number; width: number; height: number }

export interface ScreenFinding {
  rule: ScreenRule
  /** Plain words, with the thing a person sees in quotes. */
  detail: string
  /** The element, for whoever fixes it. */
  at?: string
  box?: ScreenBox
}

export interface ScreenFacts {
  /** Words on the screen. */
  words: number
  /** Words above the first field or strong button. Null when there is neither. */
  wordsBefore: number | null
  /** Things to press. */
  controls: number
  /** Buttons that stand out from the page. */
  loud: string[]
  /** Buttons in one place that all look the same. */
  alike: string[]
  /** Text sizes in use, in px, with the letters set in each. */
  sizes: Record<string, number>
  /** Movement the person did not cause since the last reading, as the browser scores it. */
  shift: number
  /** The longest the page could not answer since the last reading. */
  frozenMs: number
}

export interface ScreenReading {
  findings: ScreenFinding[]
  /** Every hit of every rule, including repeats left out of `findings`. */
  counts: Partial<Record<ScreenRule, number>>
  facts: ScreenFacts
}

/** What one walk already knows, so the same header is photographed and the same button hovered once. */
export interface ScreenMemory { letters: Map<string, boolean>; hovered: Set<string> }
export const screenMemory = (): ScreenMemory => ({ letters: new Map(), hovered: new Set() })

export interface ScreenCheckOptions {
  /** The app's text sizes, in px. The first is the smallest allowed. Default: the brand scale. */
  sizes?: readonly number[]
  memory?: ScreenMemory
}

/** The brand type scale (`@tangle-network/brand/styles/foundation.css`). */
const BRAND_SIZES = [15, 16, 18, 20, 22, 32, 44]
/** A page that cannot answer for this long is frozen to a person. Working screens stay under half of it. */
const FROZEN_MS = 1_000

interface PageKit {
  read(): Omit<ScreenReading, 'facts'> & { facts: Omit<ScreenFacts, 'shift' | 'frozenMs'>; letters: { id: string; key: string; detail: string; at: string; box: ScreenBox }[]; wheels: { id: string; detail: string; at: string; box: ScreenBox }[] }
  hoverTargets(seen: string[]): { signature: string; L: number }[]
  hoverPlanes(): ({ L: number; name: string; at: string; box: ScreenBox } | null)[]
}
type KitWindow = Window & { __journeyScreen?: PageKit; __journeyMotion?: { shifts: { value: number; moved: number; what: string }[]; frames: number[] } }

/** Runs before the page's own scripts: what moves without the person, and what freezes. Self-contained. */
export function watchMotion(): void {
  const seen: NonNullable<KitWindow['__journeyMotion']> = { shifts: [], frames: [] }
  ;(window as KitWindow).__journeyMotion = seen
  const watch = (type: string, take: (entry: never) => void) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach((entry) => take(entry as never))).observe({ type, buffered: true })
    } catch { /* a browser without this entry type */ }
  }
  watch('layout-shift', (entry: { value: number; hadRecentInput: boolean; sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] }) => {
    if (entry.hadRecentInput) return
    let moved = 0
    let what = ''
    for (const { node, previousRect: a, currentRect: b } of entry.sources) {
      const by = Math.round(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)))
      const text = (node?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)
      if (by > moved && text) { moved = by; what = text }
    }
    seen.shifts.push({ value: entry.value, moved, what })
  })
  watch('long-animation-frame', (entry: { duration: number }) => seen.frames.push(Math.round(entry.duration)))
}

/** Puts the reader on `window`. It is sent to the page as text, so it uses nothing from this module. */
export function installScreenKit(o: { phone: boolean; width: number; sizes: readonly number[] }): void {
  // A phone zooms out to fit a page that is too wide, and innerWidth grows with it.
  const W = o.width
  const H = innerHeight
  type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }
  type Rgba = [number, number, number, number]

  const styles = new Map<Element, CSSStyleDeclaration>()
  const css = (el: Element) => { let s = styles.get(el); if (!s) styles.set(el, s = getComputedStyle(el)); return s }
  const squash = (text: string) => text.trim().replace(/\s+/g, ' ')
  const words = (el: Element) => squash(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || '')
  const cutTo = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text
  const quote = (el: Element) => words(el) ? `“${cutTo(words(el), 44)}”` : `A ${el.tagName.toLowerCase()} with no name`
  const at = (el: Element) => {
    const name = (el.getAttribute('class') ?? '').split(/\s+/).find((c) => c && !/[:[]/.test(c))
    return el.tagName.toLowerCase() + (name ? `.${name}` : '')
  }
  const hides = (value: string) => value === 'hidden' || value === 'clip'
  const scrolls = (value: string) => value === 'auto' || value === 'scroll'
  const inView = (r: Box) => r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W
  const labelOnly = (el: Element) => {
    for (let n: Element | null = el, k = 0; n && k < 4; n = n.parentElement, k += 1) {
      if (css(n).position === 'absolute' && (n.clientWidth <= 1 || css(n).clipPath === 'inset(50%)')) return true
    }
    return false
  }
  const visible = (el: Element) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !labelOnly(el)
  /** What a person sees at its middle is the thing itself, not a sheet or a menu over it. */
  const onTop = (el: Element, r: Box) => {
    const hit = document.elementFromPoint(Math.min(W - 1, Math.max(0, (r.left + r.right) / 2)), Math.min(H - 1, Math.max(0, (r.top + r.bottom) / 2)))
    return !!hit && (el.contains(hit) || hit.contains(el))
  }
  const boxOf = (r: Box) => {
    const x = Math.max(0, r.left)
    const y = Math.max(0, r.top)
    return { x: Math.round(x), y: Math.round(y), width: Math.round(Math.min(W, r.right) - x), height: Math.round(Math.min(H, r.bottom) - y) }
  }
  const findings: ScreenFinding[] = []
  const counts: Record<string, number> = {}
  const add = (rule: ScreenRule, el: Element, detail: string, r: Box = el.getBoundingClientRect()) => {
    counts[rule] = (counts[rule] ?? 0) + 1
    if (findings.some((f) => f.rule === rule && f.detail === detail) || findings.filter((f) => f.rule === rule).length >= 12) return
    findings.push({ rule, detail, at: at(el), ...(inView(r) ? { box: boxOf(r) } : {}) })
  }

  // Colour. A layer is what a person sees there: every see-through fill laid over the first solid one.
  const pixel = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!
  const colours = new Map<string, Rgba>()
  const rgba = (value: string): Rgba => {
    let c = colours.get(value)
    if (c) return c
    pixel.clearRect(0, 0, 1, 1)
    pixel.fillStyle = '#000'
    pixel.fillStyle = value
    pixel.fillRect(0, 0, 1, 1)
    const d = pixel.getImageData(0, 0, 1, 1).data
    colours.set(value, c = [d[0]!, d[1]!, d[2]!, d[3]! / 255])
    return c
  }
  const over = (top: Rgba, under: Rgba, alpha = top[3]): Rgba => [0, 1, 2].map((i) => top[i]! * alpha + under[i]! * (1 - alpha)).concat(1) as Rgba
  const linear = (c: number) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  const lightness = (c: Rgba) => {
    const r = linear(c[0]), g = linear(c[1]), b = linear(c[2])
    return 21.04542553 * Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
      + 79.3617785 * Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
      - 0.40720468 * Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  }
  const contrast = (a: Rgba, b: Rgba) => {
    const light = (c: Rgba) => 0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]) + 0.05
    return Math.max(light(a), light(b)) / Math.min(light(a), light(b))
  }
  /** An element's own paint: its fill, and a one-colour gradient laid on it, as a hover layer is. */
  const own = (el: Element): Rgba => {
    const fill = rgba(css(el).backgroundColor)
    const stops = css(el).backgroundImage.startsWith('linear-gradient(') ? css(el).backgroundImage.match(/(rgba?|oklab|oklch|color|hsla?)\([^)]*\)/g) : null
    if (stops?.length !== 2 || stops[0] !== stops[1]) return fill
    return fill[3] ? over(rgba(stops[0]!), fill) : rgba(stops[0]!)
  }
  const planes = new Map<Element, Rgba>()
  const plane = (el: Element | null): Rgba => {
    if (!el) return [255, 255, 255, 1]
    let c = planes.get(el)
    if (c) return c
    const fill = own(el)
    c = fill[3] >= 0.999 ? fill : fill[3] ? over(fill, plane(el.parentElement)) : plane(el.parentElement)
    planes.set(el, c)
    return c
  }
  const step = (el: Element) => {
    const under = lightness(plane(el.parentElement))
    return { under, by: lightness(plane(el)) - under }
  }
  const fade = (el: Element) => { let a = 1; for (let n: Element | null = el; n; n = n.parentElement) a *= Number(css(n).opacity); return a }
  const off = (el: Element) => !!el.closest(':disabled, [aria-disabled=true], [data-disabled]')

  /** The part of the page a box can be seen through, and whether it slides sideways on purpose. */
  const windows = new Map<Element, Box & { slides?: boolean }>()
  const windowOf = (el: Element | null): Box & { slides?: boolean } => {
    const all: Box & { slides?: boolean } = { left: -1e4, top: 0, right: 1e4, bottom: H, width: 2e4, height: H }
    if (!el || el === document.body || el === document.documentElement) return all
    let w = windows.get(el)
    if (w) return w
    const s = css(el)
    const up = s.position === 'fixed' ? all : windowOf(el.parentElement)
    const r = el.getBoundingClientRect()
    w = s.overflowX === 'visible' && s.overflowY === 'visible' ? up : { ...seen(r, up), slides: up.slides || scrolls(s.overflowX) }
    windows.set(el, w)
    return w
  }
  const seen = (r: Box, w: Box): Box => {
    const left = Math.max(r.left, w.left), top = Math.max(r.top, w.top), right = Math.min(r.right, w.right), bottom = Math.min(r.bottom, w.bottom)
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  }

  function read(): ReturnType<PageKit['read']> {
    const range = document.createRange()
    const texts: { node: Text; el: Element; lines: Box[]; box: DOMRect }[] = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      const el = node.parentElement
      if (!node.data.trim() || !el || el.closest('script,style,noscript,svg,canvas,textarea,[aria-hidden=true],#__journey_cursor')) continue
      range.selectNodeContents(node)
      const box = range.getBoundingClientRect()
      if (!inView(box) || !visible(el)) continue
      const lines = [...range.getClientRects()].map((r) => seen(r, windowOf(el))).filter((r) => r.width > 1 && r.height > 3)
      if (lines.length) texts.push({ node, el, lines, box })
    }
    const controls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=switch], [role=menuitem], [contenteditable=true]')]
      .map((el) => ({ el, full: el.getBoundingClientRect() as Box, r: seen(el.getBoundingClientRect(), windowOf(el.parentElement)) }))
      .filter(({ el, r }) => inView(r) && visible(el) && onTop(el, r))
    const inline = (el: Element) => css(el).display === 'inline'
    const isButton = (el: Element) => el.matches('button, a, [role=button]') && !inline(el)

    // A control pushed a few pixels past the edge of a box that hides what leaves it.
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea, [role=tab], [role=radio], [class*=avatar]')) {
      const box = el.getBoundingClientRect()
      if (box.width < 12 || box.height < 12 || !inView(box) || inline(el) || !visible(el)) continue
      let placed = css(el).position === 'absolute'
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
        const s = css(up)
        if (css(el).position === 'fixed' || s.position === 'fixed') break
        // A control placed by hand is only cut by a box it is placed in.
        if (placed && s.position === 'static') continue
        placed = s.position === 'absolute'
        if (up.id && document.querySelector(`[aria-controls="${CSS.escape(up.id)}"][aria-expanded="false"]`)) break
        const edge = up.getBoundingClientRect()
        const cuts = { left: edge.left - box.left, right: box.right - edge.right, top: edge.top - box.top, bottom: box.bottom - edge.bottom }
        for (const [side, px] of Object.entries(cuts)) {
          const across = side === 'left' || side === 'right'
          if (hides(across ? s.overflowX : s.overflowY) && px > 1.5 && px < (across ? box.width : box.height) / 2)
            add('cut-control', el, `${quote(el)} loses ${Math.round(px)} px at its ${side}`)
        }
        if (scrolls(s.overflowX) || scrolls(s.overflowY)) break
      }
    }

    // Lines that may be too short or too narrow for their letters. Only a photograph can say (`cutLetters`).
    const letters: ReturnType<PageKit['read']>['letters'] = []
    for (const { node, el } of texts) {
      const s = css(el)
      const tight = Math.max(0, -parseFloat(s.letterSpacing) || 0)
      range.selectNodeContents(node)
      const ink = range.getBoundingClientRect()
      for (let up: Element | null = el, k = 0; up && k < 3; up = up.parentElement, k += 1) {
        const u = css(up)
        if (!hides(u.overflowX) && !hides(u.overflowY)) continue
        const edge = up.getBoundingClientRect()
        const fits = up.scrollWidth <= up.clientWidth + 6 && up.scrollHeight <= up.clientHeight + 8
        const low = /[gjpqy@,;()_]/.test(node.data) && hides(u.overflowY) && ink.bottom > edge.bottom - parseFloat(u.paddingBottom) - 0.5
        const side = tight > 0.2 && hides(u.overflowX) && edge.right - ink.right < tight + 0.4
        if (fits && (low || side) && edge.height >= 12 && edge.height <= 140 && edge.top >= 0 && edge.bottom <= H && edge.left >= 0 && edge.right <= W && !letters.some((l) => up!.getAttribute('data-journey-cut') === l.id)) {
          up.setAttribute('data-journey-cut', String(letters.length))
          letters.push({ id: String(letters.length), key: `${at(up)}|${s.font}|${words(up).slice(0, 60)}`, detail: `${quote(up)} is cut ${side && !low ? 'after its last letter' : 'at the bottom'}`, at: at(up), box: boxOf(edge) })
        }
        break
      }
    }

    // Faint words, small words, and words off the size scale.
    const sizes: Record<string, number> = {}
    for (const { el, node, lines } of texts) {
      const size = parseFloat(css(el).fontSize)
      const heavy = Number(css(el).fontWeight) >= 700
      sizes[Math.round(size * 2) / 2] = (sizes[Math.round(size * 2) / 2] ?? 0) + node.data.trim().length
      if (size < o.sizes[0]! - 0.5) add('type-floor', el, `${quote(el)} is ${Math.round(size * 10) / 10} px`)
      else if (!o.sizes.some((px) => Math.abs(px - size) <= 0.5)) add('type-ramp', el, `${quote(el)} is ${Math.round(size * 10) / 10} px`)
      const colour = rgba(css(el).color)
      const line = lines[0]!
      if (off(el) || colour[3] < 0.1) continue
      if (document.elementsFromPoint((line.left + line.right) / 2, (line.top + line.bottom) / 2).some((n) => n.matches('img,video,canvas,iframe'))) continue
      let art = false
      for (let n: Element | null = el; n && !art && own(n)[3] < 0.999; n = n.parentElement) art = css(n).backgroundImage.includes('url(')
      if (art) continue
      const under = plane(el)
      const alpha = colour[3] * fade(el)
      const ratio = contrast(over(colour, under, alpha), under)
      if (ratio < (size >= 24 || (size >= 18.66 && heavy) ? 3 : 4.5)) add('faint', el, `“${cutTo(squash(node.data), 44)}” reads at ${ratio.toFixed(1)} to 1${alpha < colour[3] - 0.01 ? ', because its block is faded' : ''}`)
    }

    // The order of layers. On dark, what holds is darker than what it holds.
    const fieldLike = 'input:not([type=checkbox],[type=radio],[type=range],[type=hidden],[type=file],[type=color],[type=submit],[type=button]), textarea, select, [role=combobox], [role=radiogroup], [data-testid=composer-card]'
    /** A see-through input is painted by the tight box around it. A much bigger box is a toolbar that holds it. */
    const painted = (el: Element): Element | null => {
      if (own(el)[3] >= 0.01) return el
      if (el.matches('[role=radiogroup]')) return null
      const { width, height } = el.getBoundingClientRect()
      for (let n = el.parentElement, k = 0; n && k < 3; n = n.parentElement, k += 1) {
        const r = n.getBoundingClientRect()
        if (r.height > height + 24 || r.width > width + 96) return null
        if (own(n)[3] >= 0.01) return n
      }
      return null
    }
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width >= 2 && r.height >= 2 && inView(r) && visible(el) && onTop(el, seen(r, windowOf(el.parentElement))) ? r : null }
    const by = (value: number) => `${Math.abs(value).toFixed(1)} steps of 100`
    const fields = new Set<Element>()
    for (const input of document.querySelectorAll(fieldLike)) {
      const el = shown(input) && fade(input) > 0.999 ? painted(input) : null
      fields.add(input)
      if (!el || (el !== input && fields.has(el))) continue
      fields.add(el)
      const { under, by: rise } = step(el)
      if (under < 50 && rise < 2.5) add('field-order', el, `${quote(input)} is ${rise < 0 ? `${by(rise)} darker than` : 'hardly lighter than'} what holds it`)
      if (under >= 60 && rise > -2.5) add('field-order', el, `${quote(input)} is ${rise > 0 ? `${by(rise)} lighter than` : 'hardly darker than'} what holds it`)
    }
    for (const el of document.querySelectorAll('button, [role=button], a[class*="bg-"], [role=radio][aria-checked=true], [role=tab][aria-selected=true]')) {
      if (fields.has(el) || !shown(el) || fade(el) < 0.999 || off(el) || own(el)[3] < 0.01) continue
      const { under, by: rise } = step(el)
      if (under < 50 && rise < 2.5) add('control-order', el, `${quote(el)} is ${rise < 0 ? `${by(rise)} darker than` : 'hardly lighter than'} what holds it`)
    }
    const holders = new Set<Element>()
    for (const el of document.querySelectorAll('div, section, article, aside, header, footer, main, nav, form, ul, ol, figure, fieldset, dialog, details, blockquote')) {
      if (el.matches('[role=radio],[role=tab],[role=menuitem],[role=option],[role=button],[role=row],[role=cell],[role=separator]')) continue
      const r = shown(el)
      if (!r || r.width < 120 || r.height < 32) continue
      const s = css(el)
      const { under, by: rise } = step(el)
      if ((parseFloat(s.borderLeftWidth) >= 1 && parseFloat(s.borderRightWidth) >= 1 && rgba(s.borderLeftColor)[3] > 0.1) || Math.abs(rise) >= 1.5) holders.add(el)
      const scrim = s.position === 'fixed' && r.width >= W * 0.9 && r.height >= H * 0.9
      if (own(el)[3] > 0.01 && under < 50 && rise < -1 && !scrim && fade(el) > 0.999) add('container-order', el, `A block is ${by(rise)} darker than what holds it`)
    }
    for (const { el, box } of texts) {
      let holder = el.parentElement
      while (holder && !holders.has(holder)) holder = holder.parentElement
      if (!holder || fade(el) < 0.999) continue
      const r = el.getBoundingClientRect(), b = holder.getBoundingClientRect(), s = css(holder)
      const left = Math.max(box.left, r.left) - b.left - parseFloat(s.borderLeftWidth), right = b.right - parseFloat(s.borderRightWidth) - Math.min(box.right, r.right)
      if (left >= -2 && right >= -2 && (left < 4 || right < 4)) add('inset', el, `${quote(el)} is ${Math.max(0, Math.round(Math.min(left, right)))} px from the edge of its box`)
    }

    // A word over two lines, or a number parted from its unit.
    for (const { node, el, lines } of texts) {
      if (lines.length < 2 || el.closest('pre,code,kbd') || css(el).hyphens === 'auto') continue
      const split = (from: number, text: string) => {
        range.setStart(node, from)
        range.setEnd(node, from + text.length)
        const rows = [...range.getClientRects()].filter((r) => r.width > 1)
        return rows.length > 1 && Math.abs(rows[0]!.top - rows.at(-1)!.top) > rows[0]!.height / 2 ? range.getBoundingClientRect() : null
      }
      for (const { 0: word, index } of node.data.matchAll(/\S+/g)) {
        if (word.length > 20 || /[/@._#\-\u2013\u2014\u00ad\u200b]/.test(word.slice(0, -1)) || !/[\p{L}\p{N}]{3,}/u.test(word)) continue
        const box = split(index, word)
        if (box) add('split-word', el, `“${word}” is broken over two lines`, box)
      }
      for (const { 0: value, index } of node.data.matchAll(/[$€£]?\d[\d,.:]*[ \u00a0\u202f](?:%|[AP]M\b|[KMGT]i?B\b|ms\b|USD\b|min\b|px\b)/g)) {
        const box = split(index, value)
        if (box) add('split-word', el, `“${value}” is parted over two lines`, box)
      }
    }

    // The same words twice in one row, and the same sentence twice in one article.
    const plain = (text: string) => squash(text.toLowerCase()).replace(/^@|[.,:;·•]+$/g, '').trim()
    for (const row of document.querySelectorAll('header, li, article, [role=row], [role=menuitem], [role=dialog] h2, [class*=byline]')) {
      const long = row.matches('article')
      if (!long && row.getBoundingClientRect().height > 90) continue
      const first = new Map<string, Element>()
      for (const t of texts) {
        if (!row.contains(t.el) || (long && t.el.closest('button, a, [role=button]'))) continue
        const said = plain(t.node.data)
        if (said.length < (long ? 18 : 4) || /^[\d\s.,:%$]+$/.test(said)) continue
        if (first.has(said) && first.get(said) !== t.el) add('said-twice', t.el, `“${cutTo(squash(t.node.data), 50)}” is there twice`, t.box)
        first.set(said, t.el)
      }
    }

    // Two controls that stand against each other, or lie over each other.
    const together = '[role=tablist],[role=radiogroup],[role=group],[role=menu],[role=listbox],nav,table'
    const floating = (el: Element) => { let n: Element | null = el; while (n && !/fixed|sticky/.test(css(n).position)) n = n.parentElement; return n }
    const layer = (el: Element) => el.closest('[role=dialog],[role=menu]')
    const edged = (el: Element) => (parseFloat(css(el).borderTopWidth) > 0 && rgba(css(el).borderTopColor)[3] > 0.05) || own(el)[3] > 0.05
    for (let i = 0; i < controls.length; i += 1) for (let j = i + 1; j < controls.length; j += 1) {
      const a = controls[i]!, b = controls[j]!
      if (a.el.contains(b.el) || b.el.contains(a.el) || inline(a.el) || inline(b.el) || layer(a.el) !== layer(b.el) || floating(a.el) !== floating(b.el)) continue
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
      const [small, big] = a.r.width * a.r.height < b.r.width * b.r.height ? [a.r, b.r] : [b.r, a.r]
      // A card that is one link, with a button standing in it, is meant to overlap.
      const inside = big.width * big.height > 3 * small.width * small.height && w >= small.width - 2 && h >= small.height - 2
      const both = { left: Math.min(a.r.left, b.r.left), top: Math.min(a.r.top, b.r.top), right: Math.max(a.r.right, b.r.right), bottom: Math.max(a.r.bottom, b.r.bottom), width: 2, height: 2 }
      if (w > 3 && h > 3 && !inside) add('touching', a.el, `${quote(a.el)} and ${quote(b.el)} lie over each other`, both)
      else if (((w > 12 && h > -4 && h <= 3) || (h > 12 && w > -4 && w <= 3)) && isButton(a.el) && isButton(b.el) && edged(a.el) && edged(b.el)
        && !(a.el.closest(together) && a.el.parentElement === b.el.parentElement)) add('touching', a.el, `${quote(a.el)} and ${quote(b.el)} stand ${Math.max(0, Math.round(-Math.min(w, h)))} px apart`, both)
    }

    // Wider than the screen. A box that scrolls down also slides sideways when one thing in it is too wide.
    for (const el of document.querySelectorAll('html, body, body *')) {
      const root = el === document.documentElement
      if (el.clientWidth < 0.9 * W || el.scrollWidth <= el.clientWidth + 1 || !(root || scrolls(css(el).overflowX)) || el.matches('[role=tablist],pre,table,textarea') || el.querySelector(':scope > table, :scope > pre')) continue
      const edge = root ? W : el.getBoundingClientRect().right
      const wide = [...el.querySelectorAll('button,a,input,h1,h2,p,img,div')].find((n) => { const r = n.getBoundingClientRect(); return r.right > edge + 1 && r.width > 4 && visible(n) && !windowOf(n.parentElement).slides })
      add('sideways', wide ?? el, `The page slides ${el.scrollWidth - el.clientWidth} px sideways${wide && words(wide) ? `, because of ${quote(wide)}` : ''}`)
    }

    // How far from its middle a press still reaches a control.
    if (o.phone) for (const { el, r, full } of controls) {
      if (off(el) || r.height < full.height - 2 || r.width < full.width - 2 || inline(el) || el.closest('p') || el.matches('input:not([type=checkbox],[type=radio]),textarea,select,[contenteditable]')) continue
      const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2
      const reach = (dx: number, dy: number) => {
        let n = 0
        for (; n < 24; n += 1) {
          const hit = document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1))
          if (!hit || !(el.contains(hit) || el.closest('label')?.contains(hit) || (el.id && hit.closest(`label[for="${CSS.escape(el.id)}"]`)))) break
        }
        return n
      }
      const w = reach(1, 0) + reach(-1, 0) + 1, h = reach(0, 1) + reach(0, -1) + 1
      if (Math.min(w, h) < 24) add('small-target', el, `${quote(el)} is ${w} by ${h} px to a thumb`)
    }

    // A box that sits to one side of the centred heading above it.
    for (const head of document.querySelectorAll('h1, h2')) {
      const face = head.getBoundingClientRect(), around = head.parentElement!.getBoundingClientRect()
      const middled = around.width > face.width + 60 && Math.abs(around.left + around.right - face.left - face.right) <= 4
      if (!inView(face) || !visible(head) || !(middled || css(head).textAlign === 'center')) continue
      range.selectNodeContents(head)
      const title = range.getBoundingClientRect()
      for (let up: Element | null = head.parentElement, k = 0; up && k < 5; up = up.parentElement, k += 1) {
        const field = [...up.querySelectorAll('textarea, input:not([type=hidden],[type=checkbox],[type=radio]), [contenteditable=true]')].find((el) => shown(el))
        if (!field) continue
        // The box a person sees is the first one around the field with a fill or an edge, and what stands beside it.
        let box = field
        while (box.parentElement !== up && own(box)[3] < 0.01 && rgba(css(box).borderTopColor)[3] * parseFloat(css(box).borderTopWidth) < 0.1) box = box.parentElement!
        const r = box.getBoundingClientRect()
        const row = controls.filter((c) => up!.contains(c.el) && !box.contains(c.el) && !c.el.contains(box) && c.r.top < r.bottom - 4 && c.r.bottom > r.top + 4).map((c) => c.r)
        const by = Math.round((Math.min(r.left, ...row.map((c) => c.left)) + Math.max(r.right, ...row.map((c) => c.right)) - title.left - title.right) / 2)
        if (r.width > 200 && Math.abs(by) > 4) add('off-centre', box, `The box is ${Math.abs(by)} px to the ${by < 0 ? 'left' : 'right'} of ${quote(head)}`)
        break
      }
    }

    // A page in the browser's own 300 by 150 box, or a picture that never came.
    for (const el of document.querySelectorAll('iframe, img')) {
      const r = el.getBoundingClientRect()
      if (!inView(r) || !visible(el)) continue
      if (el.tagName === 'IFRAME' && Math.round(el.clientWidth) === 300 && Math.round(el.clientHeight) === 150) add('small-frame', el, 'A page plays in the browser’s own 300 by 150 box')
      if (el instanceof HTMLImageElement && el.complete && !el.naturalWidth) add('small-frame', el, `The picture ${el.alt ? `“${cutTo(el.alt, 44)}” ` : ''}never came`)
    }

    // Nothing to read, no style, or grey shapes that are still there.
    const count = (list: typeof texts) => list.reduce((n, t) => n + t.node.data.trim().split(/\s+/).length, 0)
    const total = count(texts)
    if (total < 3) add('loading', document.body, 'There is nothing to read', { left: 0, top: 0, right: W, bottom: H, width: W, height: H })
    else if (/^"?times/i.test(css(document.body).fontFamily) && !document.styleSheets.length) add('loading', document.body, 'The page has no style')
    const grey = [...document.querySelectorAll('[aria-busy=true], [class*=skeleton], [class*=Skeleton], .animate-pulse')].map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ el, r }) => inView(r) && r.width >= 40 && r.height >= 8 && visible(el) && !el.textContent?.trim())
    if (grey.length) add('loading', grey[0]!.el, 'Grey shapes stand where the content should be', { left: Math.min(...grey.map((g) => g.r.left)), top: Math.min(...grey.map((g) => g.r.top)), right: Math.max(...grey.map((g) => g.r.right)), bottom: Math.max(...grey.map((g) => g.r.bottom)), width: 2, height: 2 })

    // Boxes that scroll up and down inside a page that does too. `stuckWheel` turns the wheel over each.
    const wheels: ReturnType<PageKit['read']>['wheels'] = []
    for (const el of document.querySelectorAll('body *')) {
      if (!scrolls(css(el).overflowY) || el.scrollHeight <= el.clientHeight + 1 || !visible(el)) continue
      const r = el.getBoundingClientRect()
      if (!inView(r) || el.matches('textarea,pre,code,[role=listbox],[role=menu]') || el.closest('[role=dialog],[role=menu],nav,aside,.xterm')) continue
      let page = el.parentElement
      while (page && !((scrolls(css(page).overflowY) || (page === document.documentElement && !hides(css(page).overflowY))) && page.scrollHeight > page.clientHeight + 1)) page = page.parentElement
      if (!page) continue
      el.setAttribute('data-journey-wheel', String(wheels.length))
      wheels.push({ id: String(wheels.length), detail: `${quote(el)} scrolls by itself, ${el.clientHeight} of ${el.scrollHeight} px, and the page stands still`, at: at(el), box: boxOf(r) })
    }

    // Numbers to watch.
    const loud = controls.filter(({ el }) => isButton(el) && !off(el) && own(el)[3] > 0.8 && contrast(plane(el), plane(el.parentElement)) >= 3)
    const first = [...loud, ...controls.filter(({ el }) => el.matches('textarea, [contenteditable=true], input:not([type=checkbox],[type=radio])'))].sort((a, b) => a.r.top - b.r.top)[0]
    const groups = new Map<Element, Map<string, string[]>>()
    for (const { el } of controls) {
      if (!isButton(el) || el.closest(`p, ul, ol, aside, ${together}`) || !el.textContent?.trim()) continue
      const place = el.closest('article, [role=dialog], form, section, header, main') ?? document.body
      const s = css(el)
      const look = [s.backgroundColor, s.color, s.fontSize, s.fontWeight, s.borderTopWidth, s.borderTopColor].join()
      const group = groups.get(place) ?? new Map<string, string[]>()
      groups.set(place, group.set(look, [...(group.get(look) ?? []), cutTo(words(el), 30)]))
    }
    return {
      findings, counts, letters, wheels,
      facts: {
        words: total, controls: controls.length, sizes,
        wordsBefore: first ? count(texts.filter((t) => t.box.bottom <= first.r.top && !t.el.closest('nav, aside'))) : null,
        loud: loud.map(({ el }) => cutTo(words(el), 30)),
        alike: [...groups.values()].flatMap((g) => [...g.values()].filter((names) => names.length >= 3).map((names) => names.join(' | '))),
      },
    }
  }

  ;(window as KitWindow).__journeyScreen = {
    read,
    /** Up to ten kinds of button and row not hovered before, marked so the browser can be told the pointer is on them. */
    hoverTargets(seenBefore) {
      const known = new Set(seenBefore)
      const out: { signature: string; L: number }[] = []
      for (const el of document.querySelectorAll('[role=menuitem], [role=menuitemradio], [role=option], [role=tab], [role=row], button, a[href]')) {
        if (out.length >= 10) break
        const r = el.getBoundingClientRect()
        const signature = `${el.tagName}|${el.getAttribute('role') ?? ''}|${(el.getAttribute('class') ?? '').split(/\s+/).sort().join('.')}|${[...el.attributes].map((a) => a.name).filter((n) => n.startsWith('data-') && n !== 'data-journey-hover').sort().join()}`
        if (known.has(signature) || r.width < 24 || !inView(r) || !visible(el) || !onTop(el, r) || off(el) || fade(el) < 0.999) continue
        known.add(signature)
        el.setAttribute('data-journey-hover', String(out.length))
        out.push({ signature, L: lightness(plane(el)) })
      }
      return out
    },
    hoverPlanes() {
      styles.clear()
      planes.clear()
      return [...document.querySelectorAll('[data-journey-hover]')].sort((a, b) => Number(a.getAttribute('data-journey-hover')) - Number(b.getAttribute('data-journey-hover')))
        .map((el) => ({ L: lightness(plane(el)), name: quote(el), at: at(el), box: boxOf(el.getBoundingClientRect()) }))
    },
  }
}

const unmark = (page: Page, name: string) => page.evaluate((n) => document.querySelectorAll(`[${n}]`).forEach((el) => el.removeAttribute(n)), name).catch(() => {})

/** Photograph a box, let it overflow, photograph it again. Ink that appears outside it was cut. */
async function cutLetters(page: Page, boxes: ReturnType<PageKit['read']>['letters'], memory: ScreenMemory): Promise<ScreenFinding[]> {
  const found: ScreenFinding[] = []
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 }
  let photographed = 0
  for (const { id, key, detail, at, box } of boxes) {
    let cut = memory.letters.get(key)
    if (cut === undefined) {
      if (photographed >= 8) continue
      photographed += 1
      const x = Math.max(0, box.x - 14), y = Math.max(0, box.y - 14)
      const clip = { x, y, width: Math.min(width, box.x + box.width + 14) - x, height: Math.min(height, box.y + box.height + 14) - y }
      const photo = async () => (await page.screenshot({ clip, caret: 'hide' })).toString('base64')
      const [one, still] = [await photo(), await photo()]
      const moved = await page.evaluate((n) => {
        const el = document.querySelector<HTMLElement>(`[data-journey-cut="${n}"]`)
        if (!el) return true
        const place = () => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join() }
        const before = place()
        el.dataset.journeyWas = el.style.overflow
        el.style.setProperty('overflow', 'visible', 'important')
        return place() !== before
      }, id)
      const free = moved ? one : await photo()
      await page.evaluate((n) => {
        const el = document.querySelector<HTMLElement>(`[data-journey-cut="${n}"]`)
        if (!el) return
        el.style.overflow = el.dataset.journeyWas ?? ''
        if (!el.getAttribute('style')) el.removeAttribute('style')
        delete el.dataset.journeyWas
      }, id)
      cut = !moved && await page.evaluate(async (photos) => {
        const [a, s, b] = await Promise.all(photos.map(async (text) => {
          const image = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], { type: 'image/png' }))
          const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!
          ctx.drawImage(image, 0, 0)
          return ctx.getImageData(0, 0, image.width, image.height).data
        })) as [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray]
        const gap = (p: Uint8ClampedArray, q: Uint8ClampedArray, i: number) => Math.max(Math.abs(p[i]! - q[i]!), Math.abs(p[i + 1]! - q[i + 1]!), Math.abs(p[i + 2]! - q[i + 2]!))
        let strong = 0
        for (let i = 0; i < a.length; i += 4) if (gap(a, s, i) <= 8 && gap(a, b, i) >= 100) strong += 1
        // Five strong pixels at one device pixel to the CSS pixel.
        return strong >= 5 * devicePixelRatio ** 2
      }, [one, still, free])
      memory.letters.set(key, cut)
    }
    if (cut) found.push({ rule: 'cut-letters', detail, at, box })
  }
  return found
}

/** Tells the browser the pointer is on each button, without moving it, and compares each with how it stood before. */
async function hoverOrder(page: Page, memory: ScreenMemory): Promise<ScreenFinding[]> {
  const before = await page.evaluate((seen) => (window as KitWindow).__journeyScreen!.hoverTargets(seen), [...memory.hovered])
  if (!before.length) return []
  for (const { signature } of before) memory.hovered.add(signature)
  const cdp = await page.context().newCDPSession(page).catch(() => null)
  if (!cdp) return []
  try {
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-journey-hover]' })
    for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
    await page.waitForTimeout(280)
    const after = await page.evaluate(() => (window as KitWindow).__journeyScreen!.hoverPlanes())
    return before.flatMap(({ L }, i) => {
      const now = after[i]
      return now && L < 50 && now.L < L - 0.5 ? [{ rule: 'hover-order' as const, detail: `${now.name} gets ${(L - now.L).toFixed(1)} steps of 100 darker under the pointer`, at: now.at, box: now.box }] : []
    })
  } finally {
    await cdp.detach().catch(() => {})
  }
}

/** Turns the wheel over a box that scrolls by itself. The page has to move too. */
async function stuckWheel(page: Page, boxes: ReturnType<PageKit['read']>['wheels']): Promise<ScreenFinding[]> {
  const found: ScreenFinding[] = []
  for (const { id, detail, at, box } of boxes.slice(0, 4)) {
    const tops = () => page.evaluate((n) => {
      const out: number[] = []
      for (let el = document.querySelector(`[data-journey-wheel="${n}"]`); el; el = el.parentElement) out.push(el.scrollTop)
      return out
    }, id)
    const before = await tops()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, 120)
    await page.waitForTimeout(250)
    const after = await tops()
    if (after[0] !== before[0] && after.slice(1).every((top, i) => Math.abs(top - before[i + 1]!) < 60)) found.push({ rule: 'stuck-wheel', detail, at, box })
    await page.evaluate(([n, was]) => {
      let i = 0
      for (let el = document.querySelector(`[data-journey-wheel="${n}"]`); el; el = el.parentElement) el.scrollTop = was[i++]!
    }, [id, before] as const)
  }
  return found
}

/** Waits, for a second at most, until nothing is on its way in or out: words halfway through a fade are not faint. What never stops does not count. */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const end = performance.now() + 1_000
    const moving = () => document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
    while (moving() && performance.now() < end) await new Promise((next) => setTimeout(next, 50))
  })
}

/** Everything wrong on the screen as it stands, and the numbers worth watching. Leaves the page as it found it. */
export async function checkScreen(page: Page, o: ScreenCheckOptions = {}): Promise<ScreenReading> {
  const memory = o.memory ?? screenMemory()
  const width = page.viewportSize()?.width ?? await page.evaluate(() => innerWidth)
  const phone = width < 768
  await page.evaluate(installScreenKit, { phone, width, sizes: o.sizes ?? BRAND_SIZES })
  await settled(page)
  const motion = await page.evaluate(() => {
    const seen = (window as KitWindow).__journeyMotion
    return seen ? { shifts: seen.shifts.splice(0), frames: seen.frames.splice(0) } : { shifts: [], frames: [] }
  })
  const { findings, counts, letters, wheels, facts } = await page.evaluate(() => (window as KitWindow).__journeyScreen!.read())
  const more = [
    ...(phone ? [] : await hoverOrder(page, memory)),
    ...await cutLetters(page, letters, memory),
    ...(phone ? [] : await stuckWheel(page, wheels)),
  ]
  const frozenMs = Math.max(0, ...motion.frames)
  if (frozenMs >= FROZEN_MS) more.push({ rule: 'frozen', detail: `Nothing could be pressed for ${(frozenMs / 1000).toFixed(1)} seconds` })
  for (const { moved, what } of motion.shifts) if (moved > 8 && what) more.push({ rule: 'moved', detail: `“${what}” moved ${moved} px by itself` })
  for (const name of ['data-journey-cut', 'data-journey-hover', 'data-journey-wheel']) await unmark(page, name)
  for (const { rule } of more) counts[rule] = (counts[rule] ?? 0) + 1
  const shift = Math.round(motion.shifts.reduce((n, s) => n + s.value, 0) * 1000) / 1000
  return { findings: [...findings, ...more], counts, facts: { ...facts, shift, frozenMs } }
}

/** What a person can see change after a press: the address, the colours, the field in use and everything on the screen. */
function screenSignature(): { page: string; seen: string[] } {
  const seen: string[] = []
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || el.id === '__journey_cursor') continue
    if (el.childElementCount && !el.matches('dialog,[role=dialog],[role=menu],iframe,video,img,textarea')) continue
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const s = getComputedStyle(el)
    seen.push([el.tagName, (el.textContent || (el as HTMLInputElement).value || '').trim().slice(0, 40), Math.round(r.x / 3), Math.round(r.y / 3), Math.round(r.height / 3), s.color, s.backgroundColor, (el as HTMLInputElement).checked ?? ''].join('|'))
  }
  const on = document.activeElement
  const field = on?.matches('input,textarea,[contenteditable=true]') ? on.getAttribute('aria-label') ?? on.tagName : ''
  return { page: [location.href, getComputedStyle(document.body).backgroundColor, field].join('|'), seen }
}

/**
 * Watches for the first thing a press changes. Call it before the press; `seen`, called after, answers with a
 * finding when 1.5 seconds pass without one. Whatever moved before the press does not count, and neither does a
 * field or a tab that is already on. `over` says that the person pressed something else.
 */
export async function watchPress(target: Locator): Promise<{ name: string; seen(over: () => boolean): Promise<ScreenFinding | null> } | null> {
  const page = target.page()
  // The press may be inside a frame, and show only there.
  const signature = async () => {
    const frames = await Promise.all(page.frames().map((frame) => frame === page.mainFrame() ? frame.evaluate(screenSignature)
      : Promise.race([frame.evaluate(screenSignature).catch(() => null), new Promise<null>((done) => setTimeout(done, 400, null))])))
    return { page: frames[0]!.page, seen: frames.flatMap((frame, i) => frame?.seen.map((x) => `${i}|${x}`) ?? []) }
  }
  const before = await signature()
  await page.waitForTimeout(250)
  const about = await target.evaluate((el) => {
    if (el.matches('input, textarea, select, [contenteditable=true], [aria-selected=true], [aria-pressed=true], [aria-current]')) return null
    const r = el.getBoundingClientRect()
    return { name: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 44), at: el.tagName.toLowerCase(), box: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } }
  })
  if (!about) return null
  const still = await signature()
  const first = new Set(before.seen)
  const settled = new Set(still.seen)
  const restless = new Set([...before.seen.filter((x) => !settled.has(x)), ...still.seen.filter((x) => !first.has(x))])
  let left = false
  const leaves = () => { left = true }
  const asks = (request: Request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) left = true }
  page.on('popup', leaves).on('download', leaves).on('filechooser', leaves).on('request', asks)
  const seen = async (over: () => boolean): Promise<ScreenFinding | null> => {
    const pressed = Date.now()
    try {
      while (Date.now() - pressed < 1_500) {
        if (left || over()) return null
        const now = await signature()
        const here = new Set(now.seen)
        if (now.page !== still.page || now.seen.some((x) => !settled.has(x) && !restless.has(x)) || still.seen.some((x) => !here.has(x) && !restless.has(x))) return null
        await page.waitForTimeout(100)
      }
      return { rule: 'dead-press', detail: `“${about.name}” gives no sign for 1.5 seconds`, at: about.at, box: about.box }
    } catch {
      return null // The page went away, which a person sees.
    } finally {
      page.off('popup', leaves).off('download', leaves).off('filechooser', leaves).off('request', asks)
    }
  }
  return { name: about.name, seen }
}
