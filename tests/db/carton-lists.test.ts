import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { countStocktakeCarton } from '../../lib/inventory/stocktake-carton'
import { recordBoxScan } from '../../lib/inventory/scan-service'
import { readCartonList } from '../../lib/inventory/carton-list-read'
import { applyCartonFixes, cartonListCheck, cartonsForRelaxo, removeCartonList, saveCartonList } from '../../lib/inventory/carton-lists'
import { voidCartonReceipt } from '../../lib/purchases/store'
import type { Actor } from '../../lib/db/types'

// Two-size cartons (6–7) of PUG105G BRBR, and box labels with their own serials.
const CARTON_A = 'PUG105GBRBR0607A339.500109202610101000000071'
const CARTON_S = 'PUG105GBRBR0607A339.500109202610101000000072'
const CARTON_X = 'PUG105GBRBR0607A339.500109202610101000000073'
const box = (size: number, serial: number) => `A1PUG105G-BRBR${String(size).padStart(4, '0')}-0726R10MA0-339.50-1010-Z76BB-${1006100000 + serial}`
const list = (rows: Array<[string, string]>) => readCartonList([{ name: 'Sheet1', rows: rows.map(([c, b]) => [[c], [b]]) }])

describe('carton lists from Relaxo (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const bal = async (size: string, provenance: string) => Number((await h.db.execute<{ q: number }>(sql`
    SELECT coalesce(sum(b.quantity),0)::int q FROM stock_balances b JOIN article_sizes s ON s.id = b."skuId" JOIN articles a ON a.id = s."articleId"
     WHERE a."artCode" = 'PUG105G' AND s."sizeLabel" = ${size} AND b.provenance = ${provenance}`)).rows[0].q)
  const count = (raw: string, sizes: Array<{ size: string; pairs: number }>) =>
    countStocktakeCarton(h.db, admin, { rawInput: raw, clientEventId: randomUUID(), flag: null, answer: { newAssortment: { segment: 'Gents', sizes } } })
  const receiptId = async (raw: string) => Number((await h.db.execute<{ id: number }>(sql`SELECT id FROM carton_receipts WHERE "rawInput" = ${raw} AND status = 'active'`)).rows[0].id)

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
    const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division,segment) VALUES ('PUG-105','PUG105G','Brown','BRBR','Flite PU','Gents') RETURNING id`)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") SELECT ${a.rows[0].id}, x::text, x FROM generate_series(6, 7) x`)
  })
  after(async () => { await h?.close() })

  test('counted twice and sold-without-stock boxes are fixed once; carton undo waits; Remove reverses', async () => {
    assert.equal((await count(CARTON_A, [{ size: '6', pairs: 2 }, { size: '7', pairs: 2 }])).status, 'counted')
    assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(6, 1) })).status, 'saved')
    // Box 7/3 went on a bill that took no stock (nothing in stock for it then).
    await h.db.execute(sql`INSERT INTO bill_scans ("clientEventId", "rawInput", "dedupeKey", "articleCode", "colourCode", "sizeLabel", "stockSource", status, "postedAt")
      VALUES (${randomUUID()}, ${box(7, 3)}, ${`box:${box(7, 3)}`}, 'PUG105G', 'BRBR', '7', 'unscanned_dispatch', 'active', now())`)
    assert.deepEqual([await bal('6', 'carton'), await bal('7', 'carton'), await bal('6', 'scanned')], [2, 2, 1])

    // The download lists the carton (not single boxes) and says it has no list yet.
    const out = await cartonsForRelaxo(h.db, true)
    assert.deepEqual(out.map((c) => [c.raw, c.pairs, c.hasList]), [[CARTON_A, 4, false]])

    const file = list([[CARTON_A, box(6, 1)], [CARTON_A, box(6, 2)], [CARTON_A, box(7, 3)], [CARTON_A, box(7, 4)]])
    const saved = await saveCartonList(h.db, admin, 'relaxo.xlsx', file)
    assert.deepEqual([saved.added, saved.already, saved.cartons], [4, 0, 1])
    assert.equal((await saveCartonList(h.db, admin, 'relaxo.xlsx', file)).already, 4, 'uploading again adds nothing')
    assert.equal((await cartonsForRelaxo(h.db, true)).length, 0)

    const check = await cartonListCheck(h.db)
    assert.equal(check.totals.toFix, 1)
    assert.deepEqual(check.totals.pending, { carton: -2, scanned: 0, unscanned: 0 })
    assert.deepEqual(check.cartons[0].states, { counted_twice: 1, inside: 2, sold_not_taken: 1 })
    // Nothing changed by looking.
    assert.deepEqual([await bal('6', 'carton'), await bal('7', 'carton')], [2, 2])

    const applied = await applyCartonFixes(h.db, admin)
    assert.deepEqual([applied.movements, applied.boxes, applied.pairs.carton], [2, 2, -2])
    assert.deepEqual([await bal('6', 'carton'), await bal('7', 'carton'), await bal('6', 'scanned')], [1, 1, 1])
    assert.equal((await applyCartonFixes(h.db, admin)).movements, 0, 'applying twice changes nothing')
    assert.equal((await cartonListCheck(h.db)).totals.toFix, 0)

    await assert.rejects(voidCartonReceipt(h.db, admin, await receiptId(CARTON_A), 'wrong carton'), /Remove its list/)

    const removed = await removeCartonList(h.db, admin, `carton:${CARTON_A}`)
    assert.deepEqual(removed, { boxes: 4, movements: 2 })
    assert.deepEqual([await bal('6', 'carton'), await bal('7', 'carton')], [2, 2])
    assert.equal((await cartonListCheck(h.db)).cartons.length, 0)
  })

  test('sizes follow Relaxo when the pairs agree; a box already in another carton is kept there', async () => {
    assert.equal((await count(CARTON_S, [{ size: '6', pairs: 2 }, { size: '7', pairs: 2 }])).status, 'counted')
    const before6 = await bal('6', 'carton'), before7 = await bal('7', 'carton')
    await saveCartonList(h.db, admin, 'sizes.xlsx', list([[CARTON_S, box(6, 11)], [CARTON_S, box(7, 12)], [CARTON_S, box(7, 13)], [CARTON_S, box(7, 14)]]))
    const c = (await cartonListCheck(h.db)).cartons.find((x) => x.raw === CARTON_S)!
    assert.deepEqual(c.sizeRows, [{ size: '6', counted: 2, list: 1 }, { size: '7', counted: 2, list: 3 }])
    await applyCartonFixes(h.db, admin)
    assert.deepEqual([await bal('6', 'carton') - before6, await bal('7', 'carton') - before7], [-1, 1])

    const clash = await saveCartonList(h.db, admin, 'clash.xlsx', list([[CARTON_X, box(7, 12)]]))
    assert.equal(clash.added, 0)
    assert.equal(clash.conflicts.length, 1)
    assert.match(clash.conflicts[0].message, /another carton/)
  })
})
