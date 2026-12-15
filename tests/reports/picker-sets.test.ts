// Picker sets and cut size (lib/reports/pickers.ts: setCount, pickedKinds; owner, 13 Dec 2026).
// A set with a size swapped for a short size (size 8 short → 7 or 9 doubled) still counts as a set.

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { pickedKinds, setCount } from '../../lib/reports/pickers'
import type { PrintSet } from '../../lib/orders/pick-list-print'

const sets: PrintSet[] = [
  { name: '6x10', quantities: { 6: 1, 7: 1, 8: 2, 9: 1, 10: 1 } }, // 6 pairs
  { name: '6x9', quantities: { 6: 1, 7: 2, 8: 2, 9: 1 } }, // 6 pairs
]
const g = (o: Record<string, number>) => new Map(Object.entries(o))
const boxes = (code: string, colour: string, o: Record<string, number>) => Object.entries(o).map(([size, n]) => ({ code, colour, size, n }))

describe('setCount', () => {
  test('exactly a set, or a whole multiple of it', () => {
    assert.equal(setCount(g({ 6: 1, 7: 1, 8: 2, 9: 1, 10: 1 }), sets), 1)
    assert.equal(setCount(g({ 6: 2, 7: 2, 8: 4, 9: 2, 10: 2 }), sets), 2)
  })
  test('size 8 short: 7 or 9 doubled instead is still a set', () => {
    assert.equal(setCount(g({ 6: 1, 7: 2, 8: 1, 9: 1, 10: 1 }), sets), 1)
    assert.equal(setCount(g({ 6: 1, 7: 1, 8: 1, 9: 2, 10: 1 }), sets), 1)
    assert.equal(setCount(g({ 6: 2, 7: 3, 8: 2, 9: 3, 10: 2 }), sets), 2)
  })
  test('a size of the set missing is not a set', () => {
    assert.equal(setCount(g({ 6: 1, 7: 2, 8: 2, 9: 1 }), [sets[0]]), 0) // no 10, only the 6x10 set known
    // No 10, but 6 pairs over 6–9 with every size present: a 6x9 set with 7 picked for an 8.
    assert.equal(setCount(g({ 6: 1, 7: 3, 8: 1, 9: 1 }), sets), 1)
  })
  test('two sets need every size at least twice', () => {
    assert.equal(setCount(g({ 6: 1, 7: 3, 8: 4, 9: 2, 10: 2 }), sets), 0)
  })
  test('a size outside the set, or pairs that are not whole sets', () => {
    assert.equal(setCount(g({ 6: 1, 7: 1, 8: 1, 9: 1, 10: 1, 11: 1 }), sets), 0)
    assert.equal(setCount(g({ 6: 1, 7: 1, 8: 1, 9: 1, 10: 1 }), sets), 0) // 5 pairs
    assert.equal(setCount(g({ 8: 2 }), sets), 0)
  })
})

describe('pickedKinds', () => {
  test('sets per article + colour; everything else is cut size (pairs + lines)', () => {
    const k = pickedKinds([
      ...boxes('SF0183G', 'BKBK', { 6: 1, 7: 2, 8: 1, 9: 1, 10: 1 }), // set, 8 swapped
      ...boxes('SF0183G', 'NBRD', { 7: 2, 8: 3 }), // cut size, 5 pairs
      ...boxes('PUG183', 'BRBR', { 6: 1, 9: 1 }), // cut size, 2 pairs
    ], sets)
    assert.deepEqual(k, { sets: 1, cutPairs: 7, cutLines: 2 })
  })
  test('the same article in two colours is two lines', () => {
    assert.deepEqual(pickedKinds([...boxes('A', 'X', { 7: 1 }), ...boxes('A', 'Y', { 7: 1 })], sets), { sets: 0, cutPairs: 2, cutLines: 2 })
  })
  test('nothing scanned', () => {
    assert.deepEqual(pickedKinds([], sets), { sets: 0, cutPairs: 0, cutLines: 0 })
  })
})
