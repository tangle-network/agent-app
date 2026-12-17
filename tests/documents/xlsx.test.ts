import { expect, it } from 'vitest'
import { readXlsxPreview } from '../../src/documents/xlsx'
import { buildZip } from './fixtures'

function book(body: string, extra = '', shared?: string) {
  return buildZip([
    { name: 'xl/workbook.xml', content: '<workbook xmlns:r="urn:rel"><sheets>' +
      '<sheet name="Notes" state="veryHidden" r:id="r1"/><sheet name="Parts &amp; stock" r:id="r2"/>' +
      '<sheet name="Delivery" r:id="r3"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', content: '<Relationships>' +
      '<Relationship Id="r3" Target="/xl/worksheets/delivery.xml"/>' +
      '<Relationship Id="r2" Target="worksheets/parts.xml"/></Relationships>' },
    { name: 'xl/worksheets/parts.xml', content: '<worksheet>' + extra + '<sheetData>' + body + '</sheetData></worksheet>' },
    { name: 'xl/worksheets/delivery.xml', content: '<worksheet><sheetData/></worksheet>' },
    ...(shared ? [{ name: 'xl/sharedStrings.xml', content: '<sst>' + shared + '</sst>' }] : []),
  ])
}

it('previews visible cells in workbook order with their printed coordinates and saved results', async () => {
  const preview = await readXlsxPreview(book(
    '<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3"><v>123</v></c><c r="AA3"><v>0</v></c></row>' +
    '<row r="4" hidden="true"><c r="A4"><v>5</v></c></row>' +
    '<row r="7"><c r="A7" t="inlineStr"><is><t>001</t></is></c><c r="C7" t="b"><v>0</v></c></row>' +
    '<row r="8"><c r="C8"><f>0+1</f><v>8</v></c><c r="AA8"><f>SUM(C3:C7)</f></c></row>',
    '<cols><col min="2" max="2" hidden="1"/></cols>',
    '<si><r><t>Gate </t></r><r><t>latch</t></r></si>',
  ))
  expect(preview).toEqual({ succeeded: true, value: [
    { name: 'Parts & stock', columns: ['A', 'C', 'AA'], clipped: false, rows: [
      { number: 3, cells: ['Gate latch', '', '0'] },
      { number: 7, cells: ['001', 'FALSE', ''] },
      { number: 8, cells: ['', '8', 'No saved result'] },
    ] },
    { name: 'Delivery', columns: [], rows: [], clipped: false },
  ] })
})

it('labels a partial sheet and keeps the original coordinates', async () => {
  const preview = await readXlsxPreview(book(
    Array.from({ length: 501 }, (_, i) => '<row><c><v>' + i + '</v></c></row>').join(''),
  ))
  if (!preview.succeeded) throw Error(preview.error)
  expect(preview.value[0]?.clipped).toBe(true)
  expect(preview.value[0]?.rows).toHaveLength(500)
  expect(preview.value[0]?.rows.at(-1)).toEqual({ number: 500, cells: ['499'] })
})

it('keeps the file downloadable without guessing at ambiguous or missing saved cells', async () => {
  for (const body of [
    '<row><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row>',
    '<row><c r="A3"><v>4</v></c></row>',
    '<row><c t="s"><v>0</v></c></row>',
    '<row><c t="b"><v>unknown</v></c></row>',
  ]) {
    expect(await readXlsxPreview(book(body))).toEqual({ succeeded: false, error: 'unreadable' })
  }
})

it('bounds the original and inflated parts separately', async () => {
  const refusal = { succeeded: false, error: 'too-large' }
  expect(await readXlsxPreview(new Uint8Array(8 * 1024 * 1024 + 1))).toEqual(refusal)
  const large = book('<row><c><v>' + '9'.repeat(4 * 1024 * 1024) + '</v></c></row>')
  expect(large.byteLength).toBeLessThan(8192)
  expect(await readXlsxPreview(large)).toEqual(refusal)
})
