/**
 * The record, and every rule about it that can be right or wrong. Pure: no
 * database, no model. The server decides with it and the browser shows it.
 */

export interface BillLine { what: string; cents: number }
export interface Bill {
  id: string
  supplier: string
  reference: string
  /** YYYY-MM-DD */
  dueOn: string
  currency: string
  lines: BillLine[]
  totalCents: number
  fileId: string | null
  approvedAt: number | null
}

/** What the page shows beside the work itself. */
export interface BillDetails { bill: Bill; problems: string[]; file: { id: string; name: string } | null }

export const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`

/** The rules. Pure, so a rule and its test are one line each. */
export function billProblems(bill: Bill, twin: Bill | null): string[] {
  const sum = bill.lines.reduce((total, line) => total + line.cents, 0)
  return [
    ...(sum === bill.totalCents ? [] : [`The lines add up to ${money(sum, bill.currency)}, but the bill says ${money(bill.totalCents, bill.currency)}.`]),
    ...(twin ? [`${twin.supplier} ${twin.reference} is already on file. Paying both would pay it twice.`] : []),
  ]
}
