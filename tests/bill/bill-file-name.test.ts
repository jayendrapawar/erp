// Bill PDF names and print titles (lib/billing/bill-file-name.ts): party name and bill no.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachmentHeader, billPdfName, billTitle, fileSafe } from '../../lib/billing/bill-file-name'
import { billsTitle } from '../../lib/bill-html'

test('one bill: "Party - Bill no"', () => {
  assert.equal(billPdfName([{ no: 'S117', party: 'Om Shoes' }]), 'Om Shoes - Bill S117.pdf')
  assert.equal(billTitle([{ no: '', party: 'Om Shoes' }]), 'Om Shoes - Bill')
  assert.equal(billTitle([{ no: 'S117', party: '  ' }]), 'Bill S117')
})

test('same party in any case counts as one party', () => {
  assert.equal(billTitle([{ no: 'S1', party: 'Om Shoes' }, { no: 'S2', party: 'OM SHOES ' }]), 'Om Shoes - Bills S1, S2')
})

test('characters a file name cannot have are dropped, long names cut', () => {
  assert.equal(fileSafe('  ..A\\B:C*D?"E"<F>|G\n  '), 'A-B C D E F G')
  assert.ok(billTitle([{ no: 'S1', party: 'X'.repeat(200) }]).length < 80)
})

test('print title (Save as PDF) uses the bill no., else the order no.', () => {
  assert.equal(billsTitle([{ vendor: { name: 'Om Shoes' }, order: { orderNumber: 'ORD-9', billNo: 'S117' } }]), 'Om Shoes - Bill S117')
  assert.equal(billsTitle([{ vendor: { name: 'Om Shoes' }, order: { orderNumber: 'ORD-9', billNo: null } }]), 'Om Shoes - Bill ORD-9')
})

test('download header: plain ASCII filename for the office WhatsApp, UTF-8 copy for browsers', () => {
  assert.equal(attachmentHeader('Om Shoes - Bill S117.pdf'), `attachment; filename="Om Shoes - Bill S117.pdf"; filename*=UTF-8''Om%20Shoes%20-%20Bill%20S117.pdf`)
  assert.match(attachmentHeader('राम - Bill S1.pdf'), /^attachment; filename="___ - Bill S1\.pdf"; filename\*=UTF-8''%E0/)
})
