import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { checkStocktakeCarton, countStocktakeCarton } from '../../lib/inventory/stocktake-carton'
import { recordBoxScan, voidScanEvent } from '../../lib/inventory/scan-service'
import { readCartonList } from '../../lib/inventory/carton-list-read'
import { applyCartonFixes, cartonListCheck, cartonsForRelaxo, removeCartonList, saveCartonList } from '../../lib/inventory/carton-lists'
import { voidCartonReceipt } from '../../lib/purchases/store'
import type { Actor } from '../../lib/db/types'

// Two-size cartons (6–7) of PUG105G BRBR, and box labels with their own serials.
const CARTON_A = 'PUG105GBRBR0607A339.500109202610101000000071'
const CARTON_S = 'PUG105GBRBR0607A339.500109202610101000000072'
const CARTON_X = 'PUG105GBRBR0607A339.500109202610101000000073'
const CARTON_L = 'PUG105GBRBR0607A339.500109202610101000000074'
const CARTON_U = 'PUG105GBRBR0607A339.500109202610101000000075'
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

  test('scanner: a carton counted from Relaxo\'s list; its boxes move out of carton stock when scanned', async () => {
    const before6 = await bal('6', 'carton'), before7 = await bal('7', 'carton'), scanned6 = await bal('6', 'scanned'), scanned7 = await bal('7', 'scanned')
    await saveCartonList(h.db, admin, 'l.xlsx', list([[CARTON_L, box(6, 21)], [CARTON_L, box(7, 22)], [CARTON_L, box(7, 23)], [CARTON_U, box(6, 31)]]))
    // Box 6/21 scanned loose before anyone counted its carton.
    assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(6, 21) })).status, 'saved')

    const ask = await checkStocktakeCarton(h.db, CARTON_L)
    assert.equal(ask.status, 'confirm')
    if (ask.status !== 'confirm') return
    assert.deepEqual(ask.relaxo, { sizes: [{ size: '6', pairs: 1 }, { size: '7', pairs: 2 }], pairs: 3, out: 1, usable: true, note: null })

    const c = await countStocktakeCarton(h.db, admin, { rawInput: CARTON_L, clientEventId: randomUUID(), flag: null, answer: { fromList: true } })
    assert.ok(c.status === 'counted' && c.pairs === 3 && c.alreadyOut === 1)
    assert.deepEqual([await bal('6', 'carton') - before6, await bal('7', 'carton') - before7], [0, 2], 'the loose box is not counted again')

    // A box of it scanned now: moved carton → scanned, total unchanged.
    const s = await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(7, 22) })
    assert.ok(s.status === 'saved' && s.fromCarton === true)
    assert.deepEqual([await bal('7', 'carton') - before7, await bal('7', 'scanned') - scanned7], [1, 1])
    // Undone: back into the carton.
    assert.equal((await voidScanEvent(h.db, admin, { eventId: s.status === 'saved' ? s.event.id : 0, reason: 'test', canVoidAny: true })).ok, true)
    assert.deepEqual([await bal('7', 'carton') - before7, await bal('7', 'scanned') - scanned7], [2, 0])

    // A box of a carton nobody counted is just a loose pair.
    const u = await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(6, 31) })
    assert.ok(u.status === 'saved' && !u.fromCarton)
    assert.equal(await bal('6', 'scanned') - scanned6, 2)
    assert.equal((await cartonListCheck(h.db)).cartons.find((x) => x.raw === CARTON_L)?.pending.carton, 0)
  })

  test('scanner: a box scan settles only its own box; other fixes of the carton wait for Apply', async () => {
    const CARTON_P = 'PUG105GBRBR0607A339.500109202610101000000076'
    await count(CARTON_P, [{ size: '6', pairs: 1 }, { size: '7', pairs: 1 }])
    await saveCartonList(h.db, admin, 'p.xlsx', list([[CARTON_P, box(6, 41)], [CARTON_P, box(7, 42)]]))
    await h.db.execute(sql`INSERT INTO bill_scans ("clientEventId", "rawInput", "dedupeKey", "articleCode", "colourCode", "sizeLabel", "stockSource", status, "postedAt")
      VALUES (${randomUUID()}, ${box(7, 42)}, ${`box:${box(7, 42)}`}, 'PUG105G', 'BRBR', '7', 'unscanned_dispatch', 'active', now())`)
    const s = await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(6, 41) })
    assert.ok(s.status === 'saved' && s.fromCarton === true)
    const c = (await cartonListCheck(h.db)).cartons.find((x) => x.raw === CARTON_P)!
    assert.deepEqual(c.pending, { carton: -1, scanned: 0, unscanned: 0 }, 'the sold box still waits for an admin')
  })

  test("Relaxo's own file: by carton and box numbers (9-digit carton QR number, leading zeros); counted twice; box scan moves; carton counted later", async () => {
    // Carton QRs ending in a 9-digit number; Relaxo writes 10 digits with a leading 0.
    const CARTON_9 = 'PUG105GBRBR0607A339.50010920261010981092946'
    const CARTON_LATER = 'PUG105GBRBR0607A339.50010920261010981092947'
    const head = ['basketErpId', 'basketName', 'basketHuCode', 'productErpId', 'productHuCode', 'mrp'].map((x) => [x])
    const r = (hu: string, size: number, boxHu: string) => ['PUG105G-BRBR0607', 'PUG105G-BRBR0607', hu, `A1PUG105G-BRBR${String(size).padStart(4, '0')}`, boxHu, '339.50'].map((x) => [x])
    const relaxo = (rows: string[][][]) => readCartonList([{ name: 'CartonsToPairsDetails', rows: [head, ...rows] }])

    assert.equal((await count(CARTON_9, [{ size: '6', pairs: 1 }, { size: '7', pairs: 1 }])).status, 'counted')
    // Box 6/91 scanned loose before the list came (its QR serial = Relaxo's box number).
    assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(6, 91) })).status, 'saved')
    const before6 = await bal('6', 'carton')

    const saved = await saveCartonList(h.db, admin, 'relaxo.xlsx', relaxo([r('0981092946', 6, '1006100091'), r('0981092946', 7, '1006100092'), r('0981092947', 6, '1006100093')]))
    assert.deepEqual([saved.added, saved.cartons], [3, 2])
    const keys = (await h.db.execute<{ k: string }>(sql`SELECT DISTINCT "cartonKey" k FROM carton_boxes WHERE "boxKey" LIKE 'box-serial:%' ORDER BY 1`)).rows.map((x) => x.k)
    assert.deepEqual(keys, ['carton-serial:981092947', `carton:${CARTON_9}`], 'the counted carton is found by its number; the other waits under its number')

    const c = (await cartonListCheck(h.db)).cartons.find((x) => x.raw === CARTON_9)!
    assert.deepEqual(c.states, { counted_twice: 1, inside: 1 })
    assert.deepEqual(c.pending, { carton: -1, scanned: 0, unscanned: 0 })
    await applyCartonFixes(h.db, admin) // (also applies fixes earlier tests left waiting: size 7 is read after it)
    assert.equal(await bal('6', 'carton') - before6, -1)
    const before7 = await bal('7', 'carton'), scanned7 = await bal('7', 'scanned')

    // A box of it scanned now: found by its number, moves out of the carton.
    const s7 = await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: box(7, 92) })
    assert.ok(s7.status === 'saved' && s7.fromCarton === true)
    assert.deepEqual([await bal('7', 'carton') - before7, await bal('7', 'scanned') - scanned7], [-1, 1])

    // The other carton counted later: the card shows Relaxo's list (found by number) and counting takes it over.
    const ask = await checkStocktakeCarton(h.db, CARTON_LATER)
    assert.ok(ask.status === 'confirm' && ask.relaxo?.usable && ask.relaxo.pairs === 1)
    const later = await countStocktakeCarton(h.db, admin, { rawInput: CARTON_LATER, clientEventId: randomUUID(), flag: null, answer: { fromList: true } })
    assert.ok(later.status === 'counted' && later.pairs === 1)
    const moved = (await h.db.execute<{ k: string }>(sql`SELECT "cartonKey" k FROM carton_boxes WHERE "boxKey" = 'box-serial:1006100093'`)).rows[0].k
    assert.equal(moved, `carton:${CARTON_LATER}`)
    const cl = (await cartonListCheck(h.db)).cartons.find((x) => x.raw === CARTON_LATER)!
    assert.deepEqual([cl.how, cl.held, cl.states], ['stocktake', null, { inside: 1 }])
  })
})
