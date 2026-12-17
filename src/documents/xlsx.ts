import { readZipDirectory, readZipEntry } from './zip'
import { XMLParser } from 'fast-xml-parser'

/** Saved values only. No macro, style, link, drawing or formula evaluation. */
export type XlsxWorksheet = {
  name: string
  columns: string[]
  rows: { number: number; cells: string[] }[]
  clipped: boolean
}

type Text = { t?: string; r?: { t?: string }[] }
type Cell = { '@_r'?: string; '@_t'?: string; is?: Text; v?: string; f?: unknown }
type Row = { '@_hidden'?: string; '@_r'?: string; c?: Cell[] }
type Column = { '@_min': string; '@_max': string; '@_hidden'?: string }
type Sheet = { '@_name': string; '@_state'?: string; '@_id': string }
type Relation = { '@_Id': string; '@_Target': string; '@_TargetMode'?: string }

export type XlsxPreview =
  | { succeeded: true; value: XlsxWorksheet[] }
  | { succeeded: false; error: 'too-large' | 'unreadable' }

const limit = new Error('too-large')
const invalid = new Error('unreadable')
export const MAX_XLSX_PREVIEW_BYTES = 8 * 1024 * 1024

/** Reads a bounded projection for a file viewer. A host supplies authorized
 *  originals and runs the reader in its own worker with a deadline. Saved
 *  formula values can be stale. External references are never followed. */
export async function readXlsxPreview(bytes: Uint8Array): Promise<XlsxPreview> {
  try {
    if (bytes.byteLength > MAX_XLSX_PREVIEW_BYTES) throw limit
    return { succeeded: true, value: await readWorkbook(bytes) }
  } catch (error) {
    return { succeeded: false, error: error === limit ? 'too-large' : 'unreadable' }
  }
}

const textOf = (s: Text) => s.t ?? s.r?.map((part) => part.t ?? '').join('') ?? ''
const hidden = (node: Row | Column) => ['1', 'true'].includes(node['@_hidden'] ?? '')
const letter = (n: number): string => n > 0 ? letter(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + (n - 1) % 26) : ''

function cellValue(cell: Cell, shared: string[]) {
  const value = cell.v
  if (cell.f !== undefined && (value == null || value === '')) return 'No saved result'
  if (cell.is) return textOf(cell.is)
  if (value == null || value === '') return ''
  if (cell['@_t'] === 's') {
    if (!/^\d+$/.test(value)) throw invalid
    const str = shared[Number(value)]
    if (str === undefined) throw invalid
    return str
  }
  if (cell['@_t'] === 'b') {
    if (value === '1' || value === 'true') return 'TRUE'
    if (value === '0' || value === 'false') return 'FALSE'
    throw invalid
  }
  return value
}

async function readWorkbook(source: Uint8Array): Promise<XlsxWorksheet[]> {
  const directory = readZipDirectory(source)
  if (!directory.succeeded) throw invalid
  if (directory.value.length > 2048) throw limit
  const entries = new Map(directory.value.map((entry) => [entry.name, entry]))
  if (entries.size !== directory.value.length) throw invalid
  let remaining = 12 * 1024 * 1024
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const multiple = new Set(['si', 'r', 'sheet', 'Relationship', 'row', 'c', 'col'])
  const parser = new XMLParser({
    ignoreAttributes: false, removeNSPrefix: true, trimValues: false, parseTagValue: false, maxNestedTags: 32,
    isArray: (tag) => multiple.has(tag),
  })
  async function xml(name: string) {
    const entry = entries.get(name)
    if (!entry) throw invalid
    const maxUncompressedBytes = Math.min(4 * 1024 * 1024, remaining)
    if (entry.uncompressedSize > maxUncompressedBytes) throw limit
    const part = await readZipEntry(source, entry, { maxUncompressedBytes })
    if (!part.succeeded || part.value.byteLength !== entry.uncompressedSize) throw invalid
    remaining -= part.value.byteLength
    const text = decoder.decode(part.value)
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw invalid
    return parser.parse(text, true)
  }
  const sheets: Sheet[] = (await xml('xl/workbook.xml')).workbook.sheets.sheet
  const links: Relation[] = (await xml('xl/_rels/workbook.xml.rels')).Relationships.Relationship
  const strings: Text[] = entries.has('xl/sharedStrings.xml') ? (await xml('xl/sharedStrings.xml')).sst.si ?? [] : []
  const shared = strings.map(textOf)
  let shown = 0
  const visible = sheets.filter((sheet) => (sheet['@_state'] ?? 'visible') === 'visible')
  if (!visible.length) throw invalid
  if (visible.length > 32) throw limit
  if (new Set(visible.map((sheet) => sheet['@_name'])).size !== visible.length) throw invalid
  const result: XlsxWorksheet[] = []
  for (const sheet of visible) {
    const matches = links.filter((item) => item['@_Id'] === sheet['@_id'])
    if (matches.length !== 1) throw invalid
    const link = matches[0]
    if (!sheet['@_id'] || !sheet['@_name'] || !link || (link['@_TargetMode'] ?? 'Internal') !== 'Internal') throw invalid
    const ref = link['@_Target']
    const target = ref.startsWith('/') ? ref.slice(1) : 'xl/' + ref
    if (!/^xl\/worksheets\/[\w .-]+\.xml$/.test(target)) throw invalid
    const data = (await xml(target)).worksheet
    // Declare skipped columns once so reviewing each cell takes constant time.
    const omitted = new Uint8Array(16385)
    let previous = 0
    for (const col of (data.cols?.col ?? []) as Column[]) {
      const start = Number(col['@_min'])
      const end = Number(col['@_max'])
      if (!Number.isInteger(start) || !Number.isInteger(end) || start <= previous || end < start || end > 16384) throw invalid
      if (hidden(col)) omitted.fill(1, start, end + 1)
      previous = end
    }
    const columns = new Set<number>()
    const rows = []
    let last = 0
    let clipped = false
    for (const row of (data.sheetData.row ?? []) as Row[]) {
      const number = Number(row['@_r'] ?? last + 1)
      if (!Number.isSafeInteger(number) || number <= last || number > 1048576) throw invalid
      last = number
      if (hidden(row)) continue
      if (rows.length === 500) {
        clipped = true
        break
      }
      const cells = new Map<number, string>()
      let column = 0
      for (const cell of row.c ?? []) {
        const ref = cell['@_r']
        if (ref) {
          const match = /^([A-Z]{1,3})(\d+)$/.exec(ref)
          if (!match?.[1] || Number(match[2]) !== number) throw invalid
          const index = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
          if (index <= column) throw invalid
          column = index
        } else column++
        if (column > 16384) throw invalid
        if (omitted[column]) continue
        const value = cellValue(cell, shared)
        if (!value) continue
        if (typeof value !== 'string') throw invalid
        shown += value.length
        if (shown > 1_000_000 || value.length > 16000) throw limit
        if (!columns.has(column) && columns.size >= 40) {
          clipped = true
          continue
        }
        columns.add(column)
        cells.set(column, value)
      }
      if (cells.size) rows.push({ number, cells })
    }
    const order = [...columns].sort((a, b) => a - b)
    result.push({
      name: sheet['@_name'], clipped, columns: order.map(letter),
      rows: rows.map(({ number, cells }) => ({ number, cells: order.map((col) => cells.get(col) ?? '') })),
    })
  }
  return result
}
