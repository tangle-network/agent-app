/** The page a teardown opens as: its data, its style and its script. One file, no network, and readable from disk. */
import type { ScreenBox } from './screen.js'
import type { WalkKind } from './walk.js'

export interface TeardownFault { detail: string; known: boolean; box?: ScreenBox }
export interface TeardownFrame {
  caption: string
  waitS: number | null
  /** The same step on the version it is compared with. */
  waitBefore: number | null
  presses: number
  pressesBefore: number | null
  words: number | null
  shift: number | null
  frozenMs: number | null
  filmS: number
  /** The id of its picture. */
  picture: string
  width: number
  height: number
  faults: TeardownFault[]
  standIn?: string
  /** Why the step could not be done, and how the person goes on. */
  failed?: string
}
export interface TeardownWalk {
  film: string | null
  stopped: string | null
  /** All the waiting on the version it is compared with, whatever steps that one had. */
  waitBefore: number | null
  frames: TeardownFrame[]
}
export interface TeardownData {
  title: string
  now: string
  /** The version it is compared with, or null when there is none. */
  before: string | null
  paths: { id: string; title: string; walks: Partial<Record<WalkKind, TeardownWalk>> }[]
  plants: { says: string; detail: string | null; found: boolean; picture: string; width: number; height: number; box?: ScreenBox }[]
}

const STYLE = `
:root{color-scheme:light;--page:#fff;--panel:#f5f5f4;--line:#dfdfdc;--ink:#191919;--soft:#666;--now:#257de0;--was:#92928e;--bad:#d32f30}
:root[data-theme=dark]{color-scheme:dark;--page:#141414;--panel:#1f1f1f;--line:#383838;--ink:#efefef;--soft:#a3a3a3;--now:#338ced;--was:#7c7c7c;--bad:#e5484d}
*{box-sizing:border-box}
html{scroll-padding-top:72px}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.45 system-ui,sans-serif;-webkit-font-smoothing:antialiased}
h1,h2,p,figure,ol,dl{margin:0;padding:0}
h1,h2{font-size:22px;line-height:1.25;font-weight:650;letter-spacing:-.01em;text-wrap:balance}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
a{color:inherit;text-decoration:none}
:focus-visible{outline:2px solid var(--now);outline-offset:2px;border-radius:4px}
.soft{color:var(--soft)}
.num{font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:12px 24px;background:var(--page);border-bottom:1px solid var(--line)}
.bar h1{font-size:15px;margin-right:auto}
.switch{display:flex;border-radius:8px;background:var(--panel);padding:2px}
.switch button{min-height:32px;padding:0 14px;border-radius:6px;color:var(--soft)}
.switch button[aria-pressed=true]{background:var(--page);color:var(--ink);box-shadow:0 0 0 1px var(--line)}
main{padding:24px 0 80px}
.wide{max-width:1500px;margin:0 auto;padding:0 24px}
.key{display:flex;flex-wrap:wrap;gap:4px 20px;margin-bottom:16px;color:var(--soft)}
.key i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:7px;background:var(--now)}
.key .was{background:var(--was)}
.sum{display:grid;grid-template-columns:minmax(12rem,22rem) 1fr repeat(3,auto);gap:0 28px;align-items:center}
.sum>*{display:contents}
.sum>*>*{padding:14px 0;border-top:1px solid var(--line);align-self:stretch;display:grid;align-content:center}
.sum .head>*{border:0;padding:0 0 8px;color:var(--soft)}
.sum .right{text-align:right}
.sum a:hover .name{text-decoration:underline;text-underline-offset:3px}
.pair{display:grid;gap:2px}
.pair i{height:12px;min-width:2px;border-radius:0 4px 4px 0;background:var(--now)}
.pair .was{background:var(--was)}
section{padding-top:56px}
.about{display:flex;flex-wrap:wrap;gap:4px 20px;align-items:baseline;margin-bottom:20px}
.about h2{margin-right:auto}
.top{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:32px;align-items:end;margin-bottom:24px}
video{display:block;border-radius:8px;background:#000;height:300px;width:auto;max-width:100%}
.phone video{height:420px}
.chart{position:relative;height:220px;display:flex;align-items:stretch;padding-left:34px}
.chart .line{position:absolute;left:34px;right:0;border-top:1px solid var(--line);pointer-events:none}
.chart .line span{position:absolute;right:100%;margin-right:8px;top:-.75em;color:var(--soft)}
.chart button{position:relative;flex:1;min-width:0;display:grid;grid-template-rows:1fr 28px;justify-items:center}
.chart .cols{display:flex;gap:2px;align-items:flex-end;justify-content:center;width:100%;height:100%;border-bottom:1px solid var(--soft)}
.chart .cols i{width:min(20px,38%);min-height:2px;border-radius:4px 4px 0 0;background:var(--now)}
.chart .cols .was{background:var(--was)}
.chart .n{position:relative;align-self:end;min-width:22px;border-radius:11px;color:var(--soft)}
.chart .n i{position:absolute;right:-4px;top:-3px;width:10px;height:10px;border-radius:5px;background:var(--bad);border:2px solid var(--bad)}
.chart .n .known{background:var(--page)}
.chart button:hover .n,.chart button[aria-current] .n{background:var(--panel);color:var(--ink);font-weight:650}
.strip{display:flex;gap:20px;overflow-x:auto;padding:0 max(24px,calc((100vw - 1500px)/2 + 24px)) 20px;scroll-snap-type:x proximity;scroll-padding:0 max(24px,calc((100vw - 1500px)/2 + 24px));overscroll-behavior-x:contain}
.frame{flex:none;width:min(1000px,82vw);scroll-snap-align:start}
.phone .frame{width:min(340px,78vw)}
.frame .cap{display:flex;gap:4px 12px;justify-content:space-between;align-items:baseline;min-height:2.9em;padding-bottom:8px}
.phone .frame .cap{min-height:4.4em}
.frame .cap b{font-weight:600}
.frame .cap button:hover{color:var(--now)}
.shot{position:relative;display:block;width:100%;background:var(--panel);border-radius:8px;outline:1px solid var(--line);overflow:hidden}
.shot img{display:block;width:100%;height:100%}
.mark{position:absolute;border:2px solid var(--bad);border-radius:4px;pointer-events:none;box-shadow:0 0 0 1px #fff8}
.dot{display:inline-grid;place-items:center;min-width:22px;height:22px;padding:0 5px;border-radius:11px;background:var(--bad);color:#fff;font-weight:650;line-height:1;border:2px solid var(--bad)}
.known .dot,.dot.known{background:var(--page);color:var(--bad)}
.mark .dot{position:absolute;left:-13px;top:-13px}
.mark.in .dot{left:0;top:0}
.faults{list-style:none;display:grid;gap:6px;padding-top:12px}
.faults li{display:grid;grid-template-columns:auto 1fr;gap:8px;overflow-wrap:anywhere}
.faults button{justify-self:start;color:var(--soft);text-decoration:underline;text-underline-offset:3px}
details{margin-top:8px}
summary{cursor:pointer;color:var(--soft);width:max-content;min-height:32px}
.scroll{overflow-x:auto}
table{border-collapse:collapse;min-width:640px;width:100%}
th,td{padding:8px 16px 8px 0;text-align:right;border-top:1px solid var(--line);font-weight:400}
th:first-child,td:first-child{text-align:left}
thead th{border:0;color:var(--soft)}
.plants{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,400px),1fr));gap:28px 20px;padding-top:20px}
.plants .shot{aspect-ratio:16/10}
.plants .shot img{position:absolute}
.plants p{padding-top:8px}
dialog{border:0;padding:0;margin:0;width:100vw;height:100dvh;max-width:none;max-height:none;background:#000d;overflow:auto}
dialog[open]{display:grid;place-items:center}
dialog .shot{overflow:visible;border-radius:0;width:auto}
dialog .shot img{width:auto;height:auto;max-width:96vw;max-height:94dvh}
dialog .close{position:fixed;right:16px;top:16px;min-width:44px;min-height:44px;border-radius:22px;background:#fff;color:#111;font-weight:650}
.tip{position:fixed;z-index:9;pointer-events:none;background:var(--ink);color:var(--page);padding:8px 12px;border-radius:8px;max-width:260px}
@media (max-width:800px){
.bar{padding:10px 16px}.bar h1{flex-basis:100%}
.wide{padding:0 16px}
.strip{padding-inline:16px;scroll-padding-inline:16px;gap:14px}
.sum{grid-template-columns:1fr repeat(3,auto);gap:0 14px}
.sum .name{grid-column:1/-1;padding-bottom:4px}
.sum .pair,.sum .right{border:0;padding-top:0}
.sum .head>:first-child{display:none}.sum .head>*{padding-bottom:0}
.top{grid-template-columns:minmax(0,1fr);gap:20px}
video{width:100%;height:auto}.phone video{height:420px;width:auto;margin:0 auto}
}
@media (prefers-reduced-motion:no-preference){.strip{scroll-behavior:smooth}}
`

/** Runs in the page. It reads the data and each picture from their own script tags, so it uses nothing from this module. */
function client(): void {
  type Child = Node | string | null | false | undefined
  const data = JSON.parse(document.getElementById('data')!.textContent!) as TeardownData
  const $ = (tag: string, props: Record<string, unknown> = {}, ...children: Child[]) => {
    const el = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on')) el.addEventListener(key.slice(2), value as EventListener)
      else if (key === 'style') Object.assign(el.style, value)
      else if (value !== undefined && value !== false && value !== null) el.setAttribute(key, value === true ? '' : String(value))
    }
    el.append(...children.filter((child): child is Node | string => !!child))
    return el
  }
  const seconds = (s: number) => `${s >= 10 ? Math.round(s) : Math.round(s * 10) / 10} s`
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
  const sum = (list: (number | null)[]) => list.reduce<number>((a, b) => a + (b ?? 0), 0)
  const load = (id: string, type: string) => {
    const bytes = Uint8Array.from(atob(document.getElementById(id)!.textContent!), (c) => c.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes], { type }))
  }
  const urls = new Map<string, string>()
  const picture = (id: string) => { let url = urls.get(id); if (!url) urls.set(id, url = load(id, document.getElementById(id)!.dataset.type!)); return url }
  const near = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) if (isIntersecting) {
      near.unobserve(target)
      ;(target as HTMLImageElement).src = picture((target as HTMLElement).dataset.id!)
    }
  }, { rootMargin: '600px 1200px' })

  const kinds = ['1440-dark', '390-dark', '1440-light', '390-light'].filter((kind) => data.paths.some((path) => path.walks[kind as WalkKind]))
  let size = matchMedia('(max-width: 800px)').matches ? '390' : '1440'
  if (!kinds.some((kind) => kind.startsWith(size))) size = kinds[0]?.split('-')[0] ?? size
  let theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  if (!kinds.some((kind) => kind.endsWith(theme))) theme = kinds[0]?.split('-')[1] ?? theme

  /** The walk the two switches name, or the nearest one there is. */
  const kind = () => (kinds.find((k) => k === `${size}-${theme}`) ?? kinds.find((k) => k.startsWith(size)) ?? kinds[0]) as WalkKind

  const mark = (box: ScreenBox, width: number, height: number, n: number, known: boolean) => $('span', {
    class: `mark${known ? ' known' : ''}${box.x < 14 || box.y < 14 ? ' in' : ''}`,
    style: { left: `${box.x / width * 100}%`, top: `${box.y / height * 100}%`, width: `${box.width / width * 100}%`, height: `${box.height / height * 100}%` },
  }, $('span', { class: 'dot' }, String(n)))
  const marks = (frame: { width: number; height: number; faults: TeardownFault[] }) => frame.faults.map((fault, i) => fault.box && mark(fault.box, frame.width, frame.height, i + 1, fault.known))

  const big = document.querySelector('dialog')!
  let row: { frame: TeardownFrame; name: string }[] = []
  let at = 0
  const show = (n: number) => {
    const item = row[at = Math.max(0, Math.min(row.length - 1, n))]!
    big.replaceChildren(
      $('div', { class: 'shot' }, $('img', { src: picture(item.frame.picture), alt: item.name, width: item.frame.width, height: item.frame.height }), ...marks(item.frame)),
      $('button', { class: 'close', 'aria-label': 'Close', onclick: () => big.close() }, '×'))
    if (!big.open) big.showModal()
  }
  big.addEventListener('click', (event) => { if (event.target === big) big.close() })
  big.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') show(at + 1)
    if (event.key === 'ArrowLeft') show(at - 1)
  })

  const tip = $('div', { class: 'tip', role: 'status', hidden: true })
  const hint = (el: HTMLElement, lines: () => string[]) => {
    const open = () => {
      const [name, ...rest] = lines()
      tip.replaceChildren($('div', {}, name!), ...rest.map((line) => $('div', { class: 'num' }, line)))
      tip.hidden = false
      const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect()
      tip.style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`
      tip.style.top = `${Math.max(8, r.top - t.height - 6)}px`
    }
    const shut = () => { tip.hidden = true }
    el.addEventListener('pointerenter', open)
    el.addEventListener('focus', open)
    el.addEventListener('pointerleave', shut)
    el.addEventListener('blur', shut)
  }

  const chart = (frames: TeardownFrame[], go: (i: number) => void) => {
    const top = Math.max(0.5, ...frames.flatMap((f) => [f.waitS ?? 0, f.waitBefore ?? 0]))
    const step = [0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300].find((s) => top / s <= 3) ?? 600
    const max = Math.ceil(top / step) * step
    const lines = Array.from({ length: Math.round(max / step) }, (_, i) => (i + 1) * step)
    const y = (value: number) => `${value / max * 100}%`
    return $('div', { class: 'chart', role: 'group', 'aria-label': 'Seconds of waiting at each step' },
      ...lines.map((value) => $('div', { class: 'line num', style: { top: `calc((100% - 28px) * ${1 - value / max})` } }, $('span', {}, `${value} s`))),
      ...frames.map((frame, i) => {
        const button = $('button', { 'aria-label': `${i + 1}. ${frame.caption}`, onclick: () => go(i) },
          $('span', { class: 'cols' }, $('i', { style: { height: y(frame.waitS ?? 0) } }), data.before && $('i', { class: 'was', style: { height: y(frame.waitBefore ?? 0), visibility: frame.waitBefore === null ? 'hidden' : 'visible' } })),
          $('span', { class: 'n num' }, String(i + 1), frame.faults.length > 0 && $('i', { class: frame.faults.every((fault) => fault.known) ? 'known' : '' })))
        hint(button, () => [frame.caption, frame.waitS === null ? 'Could not be done' : `${seconds(frame.waitS)} now`, ...(frame.waitBefore === null ? [] : [`${seconds(frame.waitBefore)} before`]), ...(frame.faults.length ? [count(frame.faults.length, 'fault')] : [])])
        return button
      }))
  }

  const faultList = (faults: TeardownFault[]) => {
    const line = (fault: TeardownFault, i: number) => $('li', {}, $('span', { class: `dot${fault.known ? ' known' : ''}`, title: fault.known ? 'Already there before' : '' }, String(i + 1)), $('span', {}, fault.detail))
    const list = $('ol', { class: 'faults' }, ...faults.slice(0, 5).map(line))
    if (faults.length > 5) {
      const more = $('li', {}, $('button', { onclick: () => { more.remove(); list.append(...faults.slice(5).map((fault, i) => line(fault, i + 5))) } }, `${faults.length - 5} more`))
      list.append(more)
    }
    return list
  }

  const section = (path: TeardownData['paths'][number]) => {
    const walk = path.walks[kind()]
    if (!walk) return null
    const { frames } = walk
    const strip = $('div', { class: 'strip', tabindex: '0', role: 'group', 'aria-label': path.title })
    const film = walk.film && ($('video', { controls: true, playsinline: true, muted: true, preload: 'metadata' }) as HTMLVideoElement)
    if (film) new IntersectionObserver((entries, seen) => { if (entries.some((e) => e.isIntersecting)) { seen.disconnect(); film.poster = picture(frames[0]!.picture); film.src = picture(walk.film!) } }, { rootMargin: '400px' }).observe(film)
    const play = (i: number) => { if (film) { film.currentTime = frames[i]!.filmS + 0.05; void film.play(); film.scrollIntoView({ block: 'nearest' }) } }
    const jump = (i: number) => {
      strip.scrollTo({ left: (strip.children[i] as HTMLElement).offsetLeft - parseFloat(getComputedStyle(strip).paddingLeft) })
      if (film) film.currentTime = frames[i]!.filmS + 0.05
    }
    const bars = chart(frames, jump)
    strip.append(...frames.map((frame, i) => {
      const image = $('img', { alt: frame.caption, 'data-id': frame.picture, width: frame.width, height: frame.height })
      near.observe(image)
      const meta = [frame.waitS === null ? null : seconds(frame.waitS), frame.presses ? count(frame.presses, 'press', 'presses') : null].filter(Boolean).join(' · ')
      return $('figure', { class: 'frame' },
        $('figcaption', { class: 'cap' }, $('b', {}, `${i + 1}  ${frame.caption}`), meta && (film ? $('button', { class: 'soft num', title: 'Play the film from here', onclick: () => play(i) }, `▶ ${meta}`) : $('span', { class: 'soft num' }, meta))),
        $('button', { class: 'shot', 'aria-label': `Open ${frame.caption}`, style: { aspectRatio: `${frame.width} / ${frame.height}` }, onclick: () => { row = frames.map((f) => ({ frame: f, name: f.caption })); show(i) } }, image, ...marks(frame)),
        frame.failed && $('p', { class: 'faults' }, frame.failed),
        frame.faults.length > 0 && faultList(frame.faults),
        frame.standIn && $('p', { class: 'soft', style: { paddingTop: '8px' } }, `Stand-in: ${frame.standIn}`))
    }))
    const buttons = [...bars.querySelectorAll('button')]
    strip.addEventListener('scroll', () => {
      const edge = strip.scrollLeft + strip.clientWidth / 3
      const on = [...strip.children].filter((el) => (el as HTMLElement).offsetLeft <= edge).length - 1
      buttons.forEach((button, i) => i === Math.max(0, on) ? button.setAttribute('aria-current', 'step') : button.removeAttribute('aria-current'))
    }, { passive: true })
    buttons[0]?.setAttribute('aria-current', 'step')
    const cell = (value: number | null, unit = '') => $('td', { class: 'num' }, value === null ? '' : `${value}${unit}`)
    return $('section', { id: path.id, class: size === '390' ? 'phone' : '' },
      $('div', { class: 'wide' },
        $('div', { class: 'about' }, $('h2', {}, path.title), $('span', { class: 'soft num' }, `${seconds(sum(frames.map((f) => f.waitS)))} waiting · ${count(sum(frames.map((f) => f.presses)), 'press', 'presses')}`)),
        $('div', { class: 'top' }, bars, film)),
      strip,
      $('div', { class: 'wide' }, walk.stopped && $('p', {}, `The walk stopped here: ${walk.stopped}`),
        $('details', {}, $('summary', {}, 'All the numbers'), $('div', { class: 'scroll' }, $('table', {},
          $('thead', {}, $('tr', {}, ...['Step', 'Wait', ...(data.before ? ['Wait before'] : []), 'Presses', 'Faults', 'Words', 'Movement', 'Longest freeze'].map((name) => $('th', { scope: 'col' }, name)))),
          $('tbody', {}, ...frames.map((f) => $('tr', {}, $('td', {}, f.caption), cell(f.waitS, ' s'), data.before && cell(f.waitBefore, ' s'), cell(f.presses), cell(f.faults.length), cell(f.words), cell(f.shift), cell(f.frozenMs, ' ms')))))))))
  }

  const overview = () => {
    const rows = data.paths.flatMap((path) => { const walk = path.walks[kind()]; return walk ? [{ path, ...walk }] : [] })
    const now = rows.map(({ frames }) => sum(frames.map((f) => f.waitS)))
    const was = rows.map(({ waitBefore }) => waitBefore ?? 0)
    const max = Math.max(1, ...now, ...was)
    return $('div', { class: 'wide' },
      $('div', { class: 'key num' }, $('span', {}, $('i'), `This version, ${data.now}`), data.before && $('span', {}, $('i', { class: 'was' }), `The one before, ${data.before}`),
        data.before && $('span', {}, $('span', { class: 'dot' }, 'n'), ' New fault'), data.before && $('span', {}, $('span', { class: 'dot known' }, 'n'), ' Already there')),
      $('div', { class: 'sum' },
        $('div', { class: 'head' }, ...['', 'Waiting', '', 'Presses', 'Faults'].map((name, i) => $('span', { class: i < 2 ? '' : 'right' }, name))),
        ...rows.map(({ path, frames }, i) => {
          const faults = frames.flatMap((f) => f.faults), fresh = faults.filter((f) => !f.known).length
          return $('a', { href: `#${path.id}` }, $('span', { class: 'name' }, path.title),
            $('span', { class: 'pair' }, $('i', { style: { width: `${now[i]! / max * 100}%` } }), data.before && $('i', { class: 'was', style: { width: `${was[i]! / max * 100}%` } })),
            $('span', { class: 'right num' }, seconds(now[i]!)), $('span', { class: 'right num' }, String(sum(frames.map((f) => f.presses)))),
            $('span', { class: 'right num' }, data.before && fresh ? `${faults.length} (${fresh} new)` : String(faults.length)))
        })))
  }

  const plants = () => {
    if (!data.plants.length) return null
    const found = data.plants.filter((plant) => plant.found).length
    return $('section', { id: 'checks' }, $('div', { class: 'wide' },
      $('h2', {}, `${found} of ${data.plants.length} old faults, put back on purpose, were found`),
      $('div', { class: 'plants' }, ...data.plants.map((plant) => {
        const image = $('img', { alt: plant.says, 'data-id': plant.picture })
        const card = $('button', { class: 'shot', 'aria-label': `Open ${plant.says}`, onclick: () => {
          row = data.plants.map((p) => ({ name: p.says, frame: { ...p, faults: p.box ? [{ detail: p.says, known: false, box: p.box }] : [] } as unknown as TeardownFrame }))
          show(data.plants.indexOf(plant))
        } }, image)
        if (plant.picture) near.observe(image)
        // Close enough to see it, with its surroundings.
        const box = plant.box ?? { x: 0, y: 0, width: plant.width, height: plant.height }
        const w = Math.min(plant.width, Math.max(360, box.width * 1.6)), h = w * 10 / 16
        const x = Math.max(0, Math.min(plant.width - w, box.x + box.width / 2 - w / 2)), y = Math.max(0, Math.min(plant.height - h, box.y + box.height / 2 - h / 2))
        Object.assign(image.style, { width: `${plant.width / w * 100}%`, height: `${plant.height / h * 100}%`, left: `${-x / w * 100}%`, top: `${-y / h * 100}%`, maxWidth: 'none' })
        if (plant.box) card.append(mark({ ...box, x: box.x - x, y: box.y - y }, w, h, 1, false))
        return $('figure', {}, card, $('p', {}, plant.says), $('p', { class: 'soft' }, plant.found ? plant.detail ?? '' : 'Missed'))
      }))))
  }

  const pick = (label: string, options: [string, string][], now: () => string, set: (value: string) => void) => {
    const own = options.filter(([value]) => kinds.some((kind) => kind.split('-').includes(value)))
    return own.length > 1 && $('div', { class: 'switch', role: 'group', 'aria-label': label }, ...own.map(([value, name]) =>
      $('button', { 'aria-pressed': String(now() === value), onclick: () => { set(value); draw() } }, name)))
  }
  function draw() {
    document.documentElement.dataset.theme = theme
    // Stay on the path a person is looking at.
    const here = [...document.querySelectorAll('section')].filter((el) => el.getBoundingClientRect().top < innerHeight / 2).at(-1)?.id
    document.getElementById('page')!.replaceChildren(
      $('header', { class: 'bar' }, $('h1', {}, data.title),
        pick('Size', [['1440', 'Laptop'], ['390', 'Phone']], () => size, (value) => { size = value }),
        pick('Theme', [['light', 'Light'], ['dark', 'Dark']], () => theme, (value) => { theme = value })),
      $('main', {}, ...[overview(), ...data.paths.map(section), plants()].filter((el) => !!el)), tip)
    if (here) document.getElementById(here)?.scrollIntoView()
  }
  draw()
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
}

const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

/** `assets` holds each picture and film by the id the data names it with. */
export function teardownPage(data: TeardownData, assets: ReadonlyMap<string, { type: string; base64: string }>): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escaped(data.title)}</title>
<meta name="description" content="${escaped(`${data.paths.length} paths, each step with its picture, its wait, its presses and its faults`)}">
<style>${STYLE}</style>
<div id="page"></div>
<dialog></dialog>
<script type="application/json" id="data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>
${[...assets].map(([id, { type, base64 }]) => `<script type="text/plain" id="${id}" data-type="${type}">${base64}</script>`).join('\n')}
<script>(${String(client)})()</script>
</html>
`
}
