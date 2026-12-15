import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { huNumber, readCartonList, type ListSheet } from '../../lib/inventory/carton-list-read'
import { boxNeed, guardNegative, planCartonFixes, type PlanBox, type PlanCarton } from '../../lib/inventory/carton-fix-plan'

const CARTON_A = 'PUG105GBRBR0610A339.500109202610101000000011'
const CARTON_B = 'PUG105GBRBR0610A339.500109202610101000000012'
const box = (size: number, serial: number) => `A1PUG105G-BRBR${String(size).padStart(4, '0')}-0726R10MA0-339.50-1010-Z76BB-${1006100000 + serial}`
const cells = (...texts: string[]) => texts.map((t) => [t])
const sheet = (rows: string[][][], name = 'Sheet1'): ListSheet => ({ name, rows })

describe('reading a Relaxo carton list', () => {
  test('carton and box on the same row; headers and other text ignored', () => {
    const r = readCartonList([sheet([cells('Carton QR', 'Box QR'), cells(CARTON_A, box(6, 1)), cells(CARTON_A, box(7, 2)), cells(CARTON_B, `https://${box(8, 3).toLowerCase()}/`)])])
    assert.equal(r.links.length, 3)
    assert.equal(r.cartons, 2)
    assert.deepEqual(r.problems, [])
    const l = r.links[2]
    assert.equal(l.cartonKey, `carton:${CARTON_B}`)
    assert.equal(l.boxKey, `box:${box(8, 3)}`, 'a link to a box gives the same key as the plain label')
    assert.equal(l.sizeLabel, '8')
    assert.equal(l.articleCode, 'PUG105G')
    assert.equal(l.colourCode, 'BRBR')
  })

  test('carton row followed by its box rows, several boxes in one cell', () => {
    const r = readCartonList([sheet([cells(CARTON_A), cells('', box(6, 1)), [[`${box(7, 2)}\n${box(7, 3)}`]], cells(CARTON_B), cells(box(9, 4))])])
    assert.deepEqual(r.links.map((l) => [l.cartonKey.slice(-2), l.sizeLabel]), [['11', '6'], ['11', '7'], ['11', '7'], ['12', '9']])
  })

  test('a box with no carton above it, or a box under two cartons, is reported and left out', () => {
    const r = readCartonList([
      sheet([cells(box(6, 1))], 'First'),
      sheet([cells(CARTON_A, box(6, 2)), cells(CARTON_B, box(6, 2)), cells(CARTON_A, box(6, 5)), cells(CARTON_A, box(6, 5))], 'Second'),
    ])
    assert.deepEqual(r.links.map((l) => l.boxKey), [`box:${box(6, 5)}`])
    assert.equal(r.repeats, 1)
    assert.equal(r.problems.length, 2)
    assert.match(r.problems[0].message, /No carton label/)
    assert.equal(r.problems[0].where, 'First row 1')
    assert.match(r.problems[1].message, /two different cartons/)
  })

  test('the hyperlink of a cell is read when its text is not a label', () => {
    const r = readCartonList([sheet([[[CARTON_A], [`https://${box(6, 1)}/`, 'Box 1']]])])
    assert.equal(r.links.length, 1)
  })
})

describe("reading Relaxo's own carton → pairs sheet (their reply, 15 Dec 2026)", () => {
  const head = cells('basketErpId', 'basketName', 'basketHuCode', 'productErpId', 'productHuCode', 'mrp', 'ptd', 'Invoice_No', 'Carton_batch')
  const row = (basket: string, hu: string, product: string, boxHu: string, mrp = '949.00') => cells(basket, basket, hu, product, boxHu, mrp, '632.65', 'RV0626413561', '0926R06MA0')

  test('carton and box numbers (leading zeros dropped), article, colour, size and MRP; our own Cartons sheet is ignored', () => {
    const r = readCartonList([
      sheet([cells('Carton QR', 'Article'), cells(CARTON_A, 'PUG105G')], 'Cartons'),
      sheet([head, row('SD1045G-IVIV0610', '0981092946', 'A1SD1045G-IVIV0008', '1010183633'), row('SD1045G-IVIV0610', '0981092946', 'A1SD1045G-IVIV0010', '0010183634')], 'CartonsToPairsDetails'),
    ])
    assert.deepEqual(r.problems, [])
    assert.equal(r.cartons, 1)
    assert.deepEqual(r.links.map((l) => [l.cartonKey, l.boxKey, l.articleCode, l.colourCode, l.sizeLabel, l.mrp]), [
      ['carton-serial:981092946', 'box-serial:1010183633', 'SD1045G', 'IVIV', '8', 949],
      ['carton-serial:981092946', 'box-serial:10183634', 'SD1045G', 'IVIV', '10', 949],
    ])
  })

  test('unreadable rows are reported; the same box twice is counted once', () => {
    const r = readCartonList([sheet([head, row('X', '0981092946', 'SD1045G-IVIV0008', '1'), row('X', '0981092946', 'A1SD1045G-IVIV0008', '1010183633'), row('X', '0981092946', 'A1SD1045G-IVIV0008', '1010183633')], 'Details')])
    assert.equal(r.links.length, 1)
    assert.equal(r.repeats, 1)
    assert.equal(r.problems.length, 1)
    assert.match(r.problems[0].message, /missing or not readable/)
  })

  test('huNumber: digits only, leading zeros dropped', () => {
    assert.equal(huNumber('0981092946'), '981092946')
    assert.equal(huNumber('981092946'), '981092946')
    assert.equal(huNumber('19980957147'), '9980957147', 'an 11-digit QR number: its last 10 digits')
    assert.equal(huNumber('12AB'), '')
    assert.equal(huNumber(''), '')
  })
})

const ZERO = { carton: 0, scanned: 0, unscanned: 0 }
const mkBox = (id: number, sku: number | null, o: Partial<PlanBox> = {}): PlanBox => ({
  id, cartonKey: 'c1', boxRaw: `b${id}`, sizeLabel: String(sku), sku, scanned: false, received: false, sold: null, onDraft: false, applied: ZERO, seq: 0, ...o,
})
const carton = (counted: Record<number, number>, o: Partial<PlanCarton> = {}): PlanCarton => ({ cartonKey: 'c1', receiptId: 9, posted: true, counted, sizeFixed: {}, ...o })

describe('what each box needs', () => {
  test('box states and fixes', () => {
    assert.deepEqual(boxNeed({ scanned: false, received: false, sold: null }), { state: 'inside', need: ZERO })
    assert.deepEqual(boxNeed({ scanned: true, received: false, sold: null }), { state: 'counted_twice', need: { carton: -1, scanned: 0, unscanned: 0 } })
    assert.deepEqual(boxNeed({ scanned: false, received: false, sold: 'carton' }), { state: 'sold', need: ZERO })
    assert.deepEqual(boxNeed({ scanned: false, received: false, sold: 'unscanned' }), { state: 'sold_hand', need: { carton: -1, scanned: 0, unscanned: 1 } })
    assert.deepEqual(boxNeed({ scanned: false, received: false, sold: 'unscanned_dispatch' }), { state: 'sold_not_taken', need: { carton: -1, scanned: 0, unscanned: 0 } })
    assert.deepEqual(boxNeed({ scanned: true, received: false, sold: 'scanned' }), { state: 'sold_counted_twice', need: { carton: -1, scanned: 0, unscanned: 0 } })
    assert.deepEqual(boxNeed({ scanned: true, received: false, sold: 'carton' }), { state: 'sold_counted_twice', need: { carton: 0, scanned: -1, unscanned: 0 } })
    assert.deepEqual(boxNeed({ scanned: false, received: true, sold: null }), { state: 'received_twice', need: { carton: -1, scanned: 0, unscanned: 0 } })
  })
})

describe('planning the fixes of a carton', () => {
  test('counted twice and sold-from-hand boxes; already applied fixes are not posted again', () => {
    const boxes = [mkBox(1, 6), mkBox(2, 6, { scanned: true }), mkBox(3, 7, { sold: 'unscanned' }), mkBox(4, 7, { scanned: true, applied: { carton: -1, scanned: 0, unscanned: 0 }, seq: 1 })]
    const p = planCartonFixes([carton({ 6: 2, 7: 2 })], boxes)
    assert.equal(p.cartons[0].held, null)
    assert.deepEqual(p.moves.map((m) => [m.boxId, m.provenance, m.qty, m.key]), [
      [2, 'carton', -1, 'carton_box:2:1:carton'],
      [3, 'carton', -1, 'carton_box:3:1:carton'],
      [3, 'unscanned', 1, 'carton_box:3:1:unscanned'],
    ])
    assert.deepEqual(p.cartons[0].sizes, [])
  })

  test('sizes are corrected to Relaxo when the pair count agrees', () => {
    const p = planCartonFixes([carton({ 6: 2, 7: 2 })], [mkBox(1, 6), mkBox(2, 7), mkBox(3, 7), mkBox(4, 7)])
    assert.deepEqual(p.moves.map((m) => [m.sku, m.qty, m.key]), [[6, -1, 'carton_list:9:6:1'], [7, 1, 'carton_list:9:7:1']])
    // Once applied, nothing more.
    const again = planCartonFixes([carton({ 6: 2, 7: 2 }, { sizeFixed: { 6: { qty: -1, n: 1 }, 7: { qty: 1, n: 1 } } })], [mkBox(1, 6), mkBox(2, 7), mkBox(3, 7), mkBox(4, 7)])
    assert.deepEqual(again.moves, [])
    assert.equal(again.cartons[0].sizes.length, 2, 'the difference is still shown')
  })

  test('a carton is held when counts differ, it waits for the master, or a box is not in the master', () => {
    assert.match(planCartonFixes([carton({ 6: 3 })], [mkBox(1, 6, { scanned: true })]).cartons[0].held ?? '', /Relaxo lists 1 pairs, the carton was counted as 3/)
    assert.match(planCartonFixes([carton({}, { posted: false })], [mkBox(1, 6)]).cartons[0].held ?? '', /waiting/)
    assert.match(planCartonFixes([carton({ 6: 2 })], [mkBox(1, 6), mkBox(2, null)]).cartons[0].held ?? '', /not in the article master/)
    assert.match(planCartonFixes([], [mkBox(1, 6, { scanned: true })]).cartons[0].held ?? '', /not counted/)
    for (const p of [planCartonFixes([carton({ 6: 3 })], [mkBox(1, 6, { scanned: true })]), planCartonFixes([], [mkBox(1, 6, { scanned: true })])]) assert.deepEqual(p.moves, [])
  })

  test('a scan undone after its fix was applied gives the pair back to the carton', () => {
    const p = planCartonFixes([carton({ 6: 1 })], [mkBox(1, 6, { scanned: false, applied: { carton: -1, scanned: 0, unscanned: 0 }, seq: 1 })])
    assert.deepEqual(p.moves.map((m) => [m.provenance, m.qty, m.key]), [['carton', 1, 'carton_box:1:2:carton']])
  })

  test('never below zero: every move of a size whose stock would go negative is held back', () => {
    const p = planCartonFixes([carton({ 6: 1, 7: 1 })], [mkBox(1, 6, { scanned: true }), mkBox(2, 7, { scanned: true })])
    const g = guardNegative(p.moves, (sku) => (sku === 6 ? 0 : 5))
    assert.deepEqual([...g.heldSkus], [6])
    assert.deepEqual(g.ok.map((m) => m.sku), [7])
  })
})
