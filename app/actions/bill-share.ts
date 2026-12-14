'use server'

// Bills on WhatsApp and as a PDF download (owner, 14 Dec 2026). Biller → Receipts → tick bills →
// WhatsApp / PDF, and the same buttons on a bill's preview (opened after a bill is edited).
//
//   getBillFile          the ticked bills as one PDF (+ the party, mobile and WhatsApp text):
//                        2 queries in parallel, no write. The phone shares the file into WhatsApp
//                        (the biller picks the chat and taps Send); a PC downloads it and opens the
//                        party's chat on WhatsApp Web.
//   sendBillsByWhatsApp  queue them for the office PC's WhatsApp (lib/payments/whatsapp.ts), which
//                        sends each bill's PDF by itself. Only when that sender is set up
//                        (WHATSAPP_SENDER_TOKEN). 2 queries in parallel + 1 insert + 1 audit (+ wake email).

import { after } from 'next/server'
import { db } from '@/lib/db'
import { AuthError, requireAnyRole } from '@/lib/authz'
import { audit } from '@/lib/audit'
import { BillFileError, billCaption, billFileName, billPdfs, loadBillsForFile, loadFileSettings, mergePdfs } from '@/lib/billing/bill-files'
import { queueBillWhatsApp, wakeWhatsAppSender, whatsappEnabled } from '@/lib/payments/whatsapp'

/** Production builds hide a thrown error's text, so problems come back as { ok: false, error }. */
type Result<T> = ({ ok: true } & T) | { ok: false; error: string }

function failure(error: unknown, fallback: string): { ok: false; error: string } {
  if (error instanceof AuthError) throw error
  if (error instanceof BillFileError) return { ok: false, error: error.message }
  console.error(fallback, error)
  return { ok: false, error: fallback }
}

export interface BillFile {
  fileName: string
  /** The PDF, base64 (one file for all the ticked bills). */
  pdfBase64: string
  /** How many parties the bills are for (WhatsApp needs one). */
  parties: number
  party: string
  /** 10-digit mobile ('' = none on the bill or the retailer). */
  mobile: string
  /** The text that goes with the file. */
  text: string
  /** The office PC's WhatsApp can send it by itself; toParties false = it goes to the shop's own chat (test). */
  auto: { on: boolean; toParties: boolean }
}

export async function getBillFile(orderIds: number[]): Promise<Result<BillFile>> {
  await requireAnyRole('biller', 'admin', 'accountant')
  try {
    const [bills, { template, messages }] = await Promise.all([loadBillsForFile(db, orderIds), loadFileSettings(db)])
    const pdf = await mergePdfs(await billPdfs(bills, template), `Bills ${bills.map((b) => b.no).join(', ')}`)
    return {
      ok: true,
      fileName: billFileName(bills),
      pdfBase64: Buffer.from(pdf).toString('base64'),
      parties: new Set(bills.map((b) => b.partyKey)).size,
      party: bills[0].party,
      mobile: bills.find((b) => b.mobile)?.mobile ?? '',
      text: billCaption(bills, template),
      auto: { on: whatsappEnabled(), toParties: messages.whatsappToParties },
    }
  } catch (e) {
    return failure(e, 'Could not make the PDF. Try again.')
  }
}

export async function sendBillsByWhatsApp(orderIds: number[]): Promise<Result<{ queued: string[]; waiting: string[]; noMobile: string[]; test: boolean }>> {
  const u = await requireAnyRole('biller', 'admin', 'accountant')
  if (!whatsappEnabled()) return { ok: false, error: 'The office WhatsApp is not set up. Use "Share" instead.' }
  try {
    const [bills, { template, messages }] = await Promise.all([loadBillsForFile(db, orderIds), loadFileSettings(db)])
    const test = !messages.whatsappToParties
    // Real parties need a mobile; while testing everything goes to the shop's own chat.
    const noMobile = test ? [] : bills.filter((b) => !b.mobile)
    const send = bills.filter((b) => !noMobile.includes(b))
    const r = await queueBillWhatsApp(db, send.map((b) => ({ orderId: b.id, mobile: b.mobile, text: billCaption([b], template) })), messages.whatsappToParties)
    const no = (ids: number[]) => send.filter((b) => ids.includes(b.id)).map((b) => b.no)
    if (r.queued.length) {
      await audit(db, {
        actor: { id: u.id, name: u.name }, action: 'bill.whatsapp_queued', entityType: 'order', entityId: r.queued.join(','),
        after: { bills: no(r.queued), test },
      })
      after(() => wakeWhatsAppSender(db))
    }
    return { ok: true, queued: no(r.queued), waiting: no(r.waiting), noMobile: noMobile.map((b) => `${b.no} (${b.party})`), test }
  } catch (e) {
    return failure(e, 'Not sent. Try again.')
  }
}
