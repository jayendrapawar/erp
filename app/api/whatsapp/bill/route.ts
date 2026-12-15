import { NextResponse } from 'next/server'
import { db, withDbRetry } from '@/lib/db'
import { BillFileError, billFileName, billPdfs, loadBillsForFile, loadFileSettings } from '@/lib/billing/bill-files'
import { attachmentHeader } from '@/lib/billing/bill-file-name'
import { billMessageOrder } from '@/lib/payments/whatsapp'
import { noStore, senderDenied } from '@/lib/payments/whatsapp-route'

// The office PC's WhatsApp sender fetches a queued bill's PDF (migration 0041; lib/payments/whatsapp.ts).
// No user session: `Authorization: Bearer <WHATSAPP_SENDER_TOKEN>`; WhatsApp off = 404.
//   GET /api/whatsapp/bill?id=<message id> → the bill's PDF (only while that message is queued)
// 1 query for the message, then the bill and the template in parallel (2).

export async function GET(req: Request) {
  const no = senderDenied(req)
  if (no) return no
  const id = Number(new URL(req.url).searchParams.get('id'))
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Send ?id=<message id>.' }, { status: 400 })
  try {
    const orderId = await withDbRetry(() => billMessageOrder(db, id))
    if (orderId == null) return NextResponse.json({ error: 'No queued bill with this id.' }, { status: 404, headers: noStore })
    const [bills, { template }] = await withDbRetry(() => Promise.all([loadBillsForFile(db, [orderId]), loadFileSettings(db)]))
    const [pdf] = await billPdfs(bills, template)
    return new NextResponse(Buffer.from(pdf), {
      headers: { ...noStore, 'Content-Type': 'application/pdf', 'Content-Disposition': attachmentHeader(billFileName(bills)) },
    })
  } catch (e) {
    // Cancelled or emptied since it was queued: the PC gives it up (410) instead of trying again.
    if (e instanceof BillFileError) return NextResponse.json({ error: e.message }, { status: 410, headers: noStore })
    console.error('[whatsapp] bill pdf', e)
    return NextResponse.json({ error: 'Could not make the PDF.' }, { status: 500 })
  }
}
