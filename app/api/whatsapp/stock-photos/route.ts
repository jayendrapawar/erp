import { NextResponse } from 'next/server'
import { db, withDbRetry } from '@/lib/db'
import { noStore, senderDenied } from '@/lib/payments/whatsapp-route'
import { finishPhotoRun, markPhotoRequestPicked, photoRun } from '@/lib/stock-photos/settings'
import type { SentSig } from '@/lib/stock-photos/model'

// The office PC's stock photos for the WhatsApp groups (owner, 15 Dec 2026; lib/stock-photos/settings.ts).
// No user session: `Authorization: Bearer <WHATSAPP_SENDER_TOKEN>`; WhatsApp off = 404.
//   GET  /api/whatsapp/stock-photos?id=<run id from the outbox>
//        → { id, kind, groups, perDay, items: [{ key, sig, photo, layout }] }   3 queries (2 in parallel)
//        410 = that run is no longer due (sent already, or "Send now" taken back)
//   POST /api/whatsapp/stock-photos { id, sent: [{ key, sig }] } → { ok }       3 queries + 1 transaction
// Asked only when the outbox (which the PC reads anyway) says a run is due — never on a timer.

const runId = (v: unknown) => String(v ?? '').slice(0, 80)

export async function GET(req: Request) {
  const no = senderDenied(req)
  if (no) return no
  const id = runId(new URL(req.url).searchParams.get('id'))
  if (!id) return NextResponse.json({ error: 'Send ?id=<run id>.' }, { status: 400 })
  try {
    const run = await withDbRetry(() => photoRun(db, id))
    if (!run) return NextResponse.json({ error: 'This run is no longer due.' }, { status: 410, headers: noStore })
    // The screen then says "the office PC is sending them" (a no-op on a resumed run).
    if (run.kind === 'manual') await markPhotoRequestPicked(db, run.id).catch((e) => console.error('[whatsapp] stock photos picked', e))
    return NextResponse.json(run, { headers: noStore })
  } catch (e) {
    console.error('[whatsapp] stock photos', e)
    return NextResponse.json({ error: 'Could not load.' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const no = senderDenied(req)
  if (no) return no
  const b = (await req.json().catch(() => null)) as { id?: unknown; sent?: unknown } | null
  const id = runId(b?.id)
  if (!id || !Array.isArray(b?.sent)) return NextResponse.json({ error: 'Send { id, sent: [] }.' }, { status: 400 })
  const sent = (b.sent as Array<{ key?: unknown; sig?: SentSig }>)
    .filter((s) => typeof s?.key === 'string' && s.sig && typeof s.sig === 'object')
    .map((s) => ({ key: String(s.key).slice(0, 200), sig: s.sig as SentSig }))
  try {
    const ok = await finishPhotoRun(db, id, sent)
    return NextResponse.json({ ok }, { headers: noStore })
  } catch (e) {
    console.error('[whatsapp] stock photos done', e)
    return NextResponse.json({ error: 'Not saved.' }, { status: 500 })
  }
}
