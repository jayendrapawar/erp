// A bill request that arrives twice (audit BIZ-01, 15 Dec 2026). Server only (except sameBillLines).
//
// Before: billOrder on an order that was already billed always cancelled that bill and billed again
// (the "billed again" flow). A network retry or a second tap therefore left a cancelled sale_bills row,
// a reversed ledger pair and stock released + re-posted — totals right, records noisy. Worse, a biller
// whose list was out of date could silently cancel a bill a colleague had just made.
//
// Now the screen says which status it saw when the biller opened the order. If the order is billed
// but the biller saw it unbilled:
//   - the same lines, party type and bill type → it is a repeat: the existing bill is returned, nothing
//     is written;
//   - anything else → someone else billed it: refused, the bill stays as it is.
// Billing an order the biller saw as billed (sent back, billed again) is unchanged. No migration.

import { sql } from 'drizzle-orm'
import type { Tx } from '@/lib/db/types'
import { toBp, toPaise, type BillTotalsPaise, type TaxType } from './bill-totals'

export interface RepeatLine { artNumber: string; mrp: number | string; qty: number; disc: number | string }

/** True when both lists bill the same pairs at the same MRP and discount (order does not matter). */
export function sameBillLines(a: RepeatLine[], b: RepeatLine[]): boolean {
  const key = (l: RepeatLine) => `${String(l.artNumber).trim().toUpperCase()}|${toPaise(l.mrp)}|${toBp(l.disc)}`
  const count = (ls: RepeatLine[]) => {
    const m = new Map<string, number>()
    for (const l of ls) if (l.qty > 0) m.set(key(l), (m.get(key(l)) ?? 0) + l.qty)
    return m
  }
  const x = count(a), y = count(b)
  if (x.size !== y.size) return false
  for (const [k, q] of x) if (y.get(k) !== q) return false
  return true
}

export interface ExistingBill {
  billNo: string; taxType: TaxType; walkIn: boolean; createdByName: string | null; totals: BillTotalsPaise
}

/**
 * The order's active bill when this request repeats it, else null; throws when the order was billed
 * differently. Call inside the billing transaction, after the order row is locked. 2 statements.
 */
export async function repeatedBill(
  tx: Tx, orderId: number, attempt: { lines: RepeatLine[]; walkIn: boolean; taxType: TaxType | null },
): Promise<ExistingBill | null> {
  const [b] = (await tx.execute<{
    billNo: string; taxType: TaxType; walkIn: boolean; createdByName: string | null; totalQty: number; grossPaise: string; discountPct: string
    discountPaise: string; taxablePaise: string; cgstPct: string; cgstPaise: string; sgstPct: string; sgstPaise: string; igstPct: string
    igstPaise: string; roundOffPaise: number; grandTotalPaise: string
  }>(sql`
    SELECT "billNo", "taxType", "retailerId" IS NULL AS "walkIn", "createdByName", "totalQty", "grossPaise", "discountPct", "discountPaise",
           "taxablePaise", "cgstPct", "cgstPaise", "sgstPct", "sgstPaise", "igstPct", "igstPaise", "roundOffPaise", "grandTotalPaise"
    FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'active'`)).rows
  if (!b) return null // billed status without a frozen bill (bills before 0017): the old flow handles it
  const lines = (await tx.execute<{ artNumber: string; mrp: string; qty: number; disc: string }>(sql`
    SELECT "artNumber", mrp, qty, "lineDiscPct" AS disc FROM bill_lines WHERE "orderId" = ${orderId}`)).rows
  const sameParty = b.walkIn === attempt.walkIn && (attempt.walkIn || attempt.taxType == null || attempt.taxType === b.taxType)
  if (!sameParty || !sameBillLines(lines, attempt.lines)) {
    throw new Error(`This order was billed a moment ago${b.createdByName ? ` by ${b.createdByName}` : ''} (bill ${b.billNo}). Nothing was changed. Open it from Receipts to see or change it.`)
  }
  const N = Number
  const grand = N(b.grandTotalPaise), round = N(b.roundOffPaise)
  return {
    billNo: b.billNo, taxType: b.taxType, walkIn: b.walkIn, createdByName: b.createdByName,
    totals: {
      totalQty: N(b.totalQty), grossPaise: N(b.grossPaise), discountBp: toBp(b.discountPct), discountPaise: N(b.discountPaise),
      taxablePaise: N(b.taxablePaise), cgstBp: toBp(b.cgstPct), cgstPaise: N(b.cgstPaise), sgstBp: toBp(b.sgstPct), sgstPaise: N(b.sgstPaise),
      igstBp: toBp(b.igstPct), igstPaise: N(b.igstPaise), netPaise: grand - round, roundOffPaise: round, grandTotalPaise: grand,
    },
  }
}
