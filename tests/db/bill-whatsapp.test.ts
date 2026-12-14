// Bills on WhatsApp (migration 0041; lib/billing/bill-files.ts, lib/payments/whatsapp.ts): the bills
// with their mobile, unbilled bills refused, off = nothing queued, one queued message per bill, the PC's
// outbox marks it a bill, its PDF route finds the bill only while queued, and receipts are unchanged.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { BillFileError, billCaption, loadBillsForFile, loadFileSettings } from '../../lib/billing/bill-files'
import { billMessageOrder, queueBillWhatsApp, reportWhatsApp, whatsappOutbox } from '../../lib/payments/whatsapp'

describe('Bills on WhatsApp (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const token = process.env.WHATSAPP_SENDER_TOKEN
  let a = 0, b = 0, c = 0, packed = 0

  const order = async (no: string, retailerId: string | null, status: string, phone: string | null = null) => {
    const id = Number((await h.db.execute<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "shopkeeperPhone", "retailerId", status, "billNo", "billedAt")
      VALUES (${no}, ${retailerId ? 'Om Shoes' : 'Walk-in Ravi'}, ${phone}, ${retailerId}, ${status}, ${status === 'packed' ? null : `S${no}`}, ${status === 'packed' ? null : sql`now()`}) RETURNING id`)).rows[0].id)
    await h.db.execute(sql`INSERT INTO bill_lines ("orderId", "artNumber", mrp, qty, "lineDiscPct") VALUES (${id}, 'PUG183G', 299, 12, 30)`)
    return id
  }

  before(async () => {
    delete process.env.WHATSAPP_SENDER_TOKEN
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", phone, "shopPhone") VALUES
      ('W1', 'Om Shoes', 'untaxed', '0261 2345678', '97123 45678')`)
    a = await order('9101', 'W1', 'billed')
    b = await order('9102', 'W1', 'dispatched')
    c = await order('9103', null, 'billed', '+91 98250 12345')
    packed = await order('9104', 'W1', 'packed')
  })
  after(async () => {
    if (token === undefined) delete process.env.WHATSAPP_SENDER_TOKEN; else process.env.WHATSAPP_SENDER_TOKEN = token
    await h?.close()
  })

  test('the bills with their mobile: retailer shop phone when the phone is a landline; walk-in typed phone', async () => {
    const bills = await loadBillsForFile(h.db, [c, a, b])
    assert.deepEqual(bills.map((x) => [x.no, x.mobile, x.partyKey]), [['S9101', '9712345678', 'r:W1'], ['S9102', '9712345678', 'r:W1'], ['S9103', '9825012345', 'w:walk-in ravi']])
    assert.equal(bills[0].amounts.totalQty, 12)
    await assert.rejects(loadBillsForFile(h.db, [a, packed]), (e) => e instanceof BillFileError && /Not billed yet: 9104/.test(e.message))
    await assert.rejects(loadBillsForFile(h.db, [999999]), BillFileError)
  })

  test('WhatsApp off: nothing is queued', async () => {
    const r = await queueBillWhatsApp(h.db, [{ orderId: a, mobile: '9712345678', text: 'x' }], false)
    assert.deepEqual(r, { queued: [], waiting: [] })
    assert.deepEqual((await whatsappOutbox(h.db)).messages, [])
  })

  test('on: one message per bill, queued once; the outbox marks it a bill; its PDF only while queued', async () => {
    process.env.WHATSAPP_SENDER_TOKEN = 'tok'
    const { template } = await loadFileSettings(h.db)
    const [bill] = await loadBillsForFile(h.db, [a])
    const first = await queueBillWhatsApp(h.db, [{ orderId: a, mobile: bill.mobile, text: billCaption([bill], template) }, { orderId: c, mobile: '9825012345', text: 'walk-in' }], false)
    assert.deepEqual(first.queued.sort(), [a, c].sort())
    const again = await queueBillWhatsApp(h.db, [{ orderId: a, mobile: bill.mobile, text: 'again' }], false)
    assert.deepEqual(again, { queued: [], waiting: [a] }, 'pressed twice: still one message')

    const out = (await whatsappOutbox(h.db)).messages
    assert.equal(out.length, 2)
    assert.equal(out[0].bill, true)
    assert.equal(out[0].to, 'self', 'test mode: the shop\'s own chat')
    assert.match(out[0].text, /^\[TEST — would go to \+91 9712345678\]\n\nDear Om Shoes,\n\nYour bill from /)

    assert.equal(await billMessageOrder(h.db, out[0].id), a)
    assert.equal(await reportWhatsApp(h.db, { id: out[0].id, result: 'sent', sentTo: '919712345678' }), true)
    assert.equal(await billMessageOrder(h.db, out[0].id), null, 'sent: no PDF any more')
    // Sent: the same bill can be sent again later.
    assert.deepEqual((await queueBillWhatsApp(h.db, [{ orderId: a, mobile: bill.mobile, text: 'later' }], true)).queued, [a])
  })

  test('the table keeps a bill message to a bill and a receipt to a payment', async () => {
    await assert.rejects(h.db.execute(sql`INSERT INTO receipt_messages (kind, channel, body) VALUES ('bill', 'whatsapp', 'no order')`))
    await assert.rejects(h.db.execute(sql`INSERT INTO receipt_messages ("orderId", kind, channel, body) VALUES (${b}, 'bill', 'email', 'email bill')`))
    await assert.rejects(h.db.execute(sql`INSERT INTO receipt_messages ("orderId", kind, channel, body) VALUES (${b}, 'receipt', 'whatsapp', 'receipt without payment')`))
  })
})
