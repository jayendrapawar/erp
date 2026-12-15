import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sameBillLines } from '../../lib/billing/bill-repeat'

// Audit BIZ-01 (15 Dec 2026): a repeated bill request is recognised by its lines.
const a = [
  { artNumber: 'SX0375G', mrp: 899, qty: 6, disc: 30 },
  { artNumber: 'FL-20', mrp: '239.50', qty: 4, disc: '30.00' },
]

test('the same lines in another order, case or number format are the same bill', () => {
  assert.equal(sameBillLines(a, [
    { artNumber: ' fl-20 ', mrp: 239.5, qty: 4, disc: 30 },
    { artNumber: 'sx0375g', mrp: '899.00', qty: 6, disc: '30' },
  ]), true)
})

test('one article split over two rows counts as the same pairs', () => {
  assert.equal(sameBillLines(a, [
    { artNumber: 'SX0375G', mrp: 899, qty: 2, disc: 30 },
    { artNumber: 'SX0375G', mrp: 899, qty: 4, disc: 30 },
    { artNumber: 'FL-20', mrp: 239.5, qty: 4, disc: 30 },
  ]), true)
})

test('a different quantity, MRP, discount or article is a different bill', () => {
  assert.equal(sameBillLines(a, [{ ...a[0], qty: 5 }, a[1]]), false)
  assert.equal(sameBillLines(a, [{ ...a[0], mrp: 999 }, a[1]]), false)
  assert.equal(sameBillLines(a, [{ ...a[0], disc: 25 }, a[1]]), false)
  assert.equal(sameBillLines(a, [a[0]]), false)
  assert.equal(sameBillLines(a, [...a, { artNumber: 'X', mrp: 100, qty: 1, disc: 30 }]), false)
})
