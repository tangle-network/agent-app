// Draws the viewers named in ?order= one after another. The next one loads only once the last has lines on the page,
// so the first one named is the one that registers <diffs-container>.
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

const line = (n: number) => `const row${n} = rows[${n}] // part ${n} of the total`
const lines = Array.from({ length: 40 }, (_, n) => line(n))
const before = ['export function total(rows: number[]) {', ...lines, '  return rows.reduce((sum, row) => sum + row, 0)', '}', ''].join('\n')
const after = ['export function total(rows: number[], tax = 0) {', ...lines.slice(0, 20), "  if (!rows.length) return 0 // nothing to total", ...lines.slice(20),
  '  return rows.reduce((sum, row) => sum + row, tax)', '}', ''].join('\n')

const views: Record<string, () => Promise<ReactNode>> = {
  async ui() {
    const { FileChanges } = await import('@tangle-network/ui/files')
    return <FileChanges path="src/total.ts" before={before} after={after}/>
  },
  async code() {
    const { FileBrowser, memorySource } = await import('@tangle-network/ui/files')
    return <FileBrowser source={memorySource('proof', { 'src/total.ts': after })} show="file" style={{ height: 440 }}/>
  },
  async sandbox() {
    const { DiffView } = await import('@tangle-network/sandbox-ui/workbench/diff')
    return <DiffView filename="src/total.ts" baseline={before} current={after} themeType={dark ? 'dark' : 'light'}/>
  },
}

const asked = new URLSearchParams(location.search), dark = asked.get('theme') === 'dark'
document.documentElement.classList.add(dark ? 'dark' : 'light')
document.documentElement.dataset.theme = dark ? 'dark' : 'light'

const drawn = (box: Element) => [...box.querySelectorAll('diffs-container')].some(host => host.shadowRoot?.querySelector('[data-line]'))
for (const name of asked.get('order')!.split(',')) {
  const box = document.createElement('section')
  box.id = name
  box.style.cssText = 'height: 440px; overflow: hidden; margin: 0 0 16px'
  document.getElementById('page')!.append(box)
  createRoot(box).render(await views[name]!())
  while (!drawn(box)) await new Promise(done => setTimeout(done, 30))
}
document.documentElement.dataset.done = 'yes'
