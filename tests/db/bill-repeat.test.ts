// A bill request that arrives twice (audit BIZ-01, 15 Dec 2026): lib/billing/bill-repeat.ts.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { freezeSaleBill } from '../../lib/billing/sale-bill'
import { repeatedBill } from '../../lib/billing/bill-repeat'
import type { Actor } from '../../lib/db/types'

describe('repeated bill requests (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0
  const biller: Actor = { id: 'u-biller', name: 'Biller One' }
  const lines = [{ artNumber: 'PUG-1', mrp: 339.5, qty: 20, disc: 30 }, { artNumber: 'FL-20', mrp: 239.5, qty: 6, disc: 30 }]
  const num = async (s: ReturnType<typeof sql>) => Number(Object.values((await h.db.execute(s)).rows[0] ?? { x: 0 })[0])
  const writes = () => num(sql`SELECT (SELECT count(*) FROM sale_bills) + (SELECT count(*) FROM party_ledger_entries) + (SELECT count(*) FROM bill_lines)`)

  /** A billed order with its bill lines and frozen bill, as billOrder leaves it. */
  const billed = async (retailerId: string | null) => {
    const id = Number((await h.db.execute<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status) VALUES (${`ORD-R-${++n}`}, 'Om Shoes', ${retailerId}, 'billed') RETURNING id`)).rows[0].id)
    for (const l of lines) await h.db.execute(sql`INSERT INTO bill_lines ("orderId", "artNumber", mrp, qty, "lineDiscPct") VALUES (${id}, ${l.artNumber}, ${l.mrp}, ${l.qty}, ${l.disc})`)
    const b = await h.db.transaction((tx) => freezeSaleBill(tx, biller, {
      orderId: id, source: 'invoice', lines, lineDiscPct: 30,
      party: retailerId ? { retailerId, taxType: 'intra_state' } : { walkIn: { name: 'Walk-in', paidMode: 'cash', discountPct: 0 } },
    }))
    return { id, billNo: b.billNo }
  }

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-biller', 'Biller One', 'b@test.local', 'biller')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType") VALUES ('V1', 'Om Shoes', 'intra_state')`)
  })
  after(async () => { await h?.close() })

  test('the same request again returns the bill already made and writes nothing', async () => {
    const o = await billed('V1')
    const before = await writes()
    const got = await h.db.transaction((tx) => repeatedBill(tx, o.id, { lines: [...lines].reverse(), walkIn: false, taxType: 'intra_state' }))
    assert.equal(got?.billNo, o.billNo)
    assert.equal(got?.walkIn, false)
    assert.equal(got?.totals.totalQty, 26)
    assert.equal(got!.totals.grandTotalPaise, got!.totals.netPaise + got!.totals.roundOffPaise)
    assert.equal(await writes(), before)
  })

  test('different lines (someone else billed it) are refused and the bill stays', async () => {
    const o = await billed('V1')
    const before = await writes()
    await assert.rejects(
      h.db.transaction((tx) => repeatedBill(tx, o.id, { lines: [{ ...lines[0], qty: 19 }, lines[1]], walkIn: false, taxType: 'intra_state' })),
      new RegExp(`billed a moment ago by Biller One \\(bill ${o.billNo}\\)`),
    )
    assert.equal(await writes(), before)
    assert.equal(await num(sql`SELECT count(*) FROM sale_bills WHERE "orderId" = ${o.id} AND status = 'active'`), 1)
  })

  test('another bill type or a walk-in instead of the party is refused', async () => {
    const o = await billed('V1')
    await assert.rejects(h.db.transaction((tx) => repeatedBill(tx, o.id, { lines, walkIn: false, taxType: 'inter_state' })), /billed a moment ago/)
    await assert.rejects(h.db.transaction((tx) => repeatedBill(tx, o.id, { lines, walkIn: true, taxType: null })), /billed a moment ago/)
  })

  test('a walk-in repeat is recognised too', async () => {
    const o = await billed(null)
    const got = await h.db.transaction((tx) => repeatedBill(tx, o.id, { lines, walkIn: true, taxType: null }))
    assert.equal(got?.billNo, o.billNo)
    assert.equal(got?.walkIn, true)
  })

  test('an order without a frozen bill (before migration 0017) is left to the old flow', async () => {
    const id = Number((await h.db.execute<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", status) VALUES ('ORD-R-OLD', 'Old', 'billed') RETURNING id`)).rows[0].id)
    assert.equal(await h.db.transaction((tx) => repeatedBill(tx, id, { lines, walkIn: false, taxType: 'intra_state' })), null)
  })
})
