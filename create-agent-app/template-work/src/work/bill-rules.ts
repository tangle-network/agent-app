/**
 * The record, and every rule about it that can be right or wrong. Pure: no
 * database, no model. The server decides with it and the browser shows it.
 */

export interface BillLine { what: string; cents: number }
export interface Figures {
  supplier: string
  reference: string
  /** YYYY-MM-DD */
  dueOn: string
  currency: string
  lines: BillLine[]
  totalCents: number
  fileId: string | null
}
/** What a person approves. Every saved correction raises `version`, so one version is always the same figures and file. */
export interface Approval extends Figures { version: number }
export interface Bill extends Approval { id: string; approvedAt: number | null }

/** What the page shows beside the work itself. `twinId` is the other bill with this supplier and number. */
export interface BillDetails { bill: Bill; problems: string[]; twinId: string | null; file: { id: string; name: string } | null }

export const amount = (cents: number) => (cents / 100).toFixed(2)
export const money = (cents: number, currency: string) => `${amount(cents)} ${currency}`

/** The rules. Pure, so a rule and its test are one line each. */
export function billProblems(bill: Figures, twin: Pick<Figures, 'supplier' | 'reference'> | null): string[] {
  const sum = bill.lines.reduce((total, line) => total + line.cents, 0)
  return [
    ...(sum === bill.totalCents ? [] : [`The lines add up to ${money(sum, bill.currency)}, but the bill says ${money(bill.totalCents, bill.currency)}.`]),
    ...(twin ? [`${twin.supplier} ${twin.reference} is already on file. Paying both would pay it twice. Correct the number, or have someone who approves stop one of them.`] : []),
  ]
}

/** A bill as its form sends it back. `version` says which figures the person was looking at. */
export const billInput = (bill: Bill) => ({
  supplier: bill.supplier, reference: bill.reference, dueOn: bill.dueOn, currency: bill.currency, total: amount(bill.totalCents),
  lines: bill.lines.map((line) => ({ what: line.what, amount: amount(line.cents) })), fileId: bill.fileId, version: bill.version,
})
