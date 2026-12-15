'use client'

// WhatsApp QR popup (owner, 15 Dec 2026): wherever the office PC's WhatsApp is asked to send (bills
// "Send from office WhatsApp", Stock photos "Send now") and it is not connected, this pops up at once
// with the QR to scan on the shop phone. What was queued waits and goes out as soon as it is linked.
//   Open: asks the PC for a new QR if WhatsApp is logged out or the QR expired (never logs out a
//   connected WhatsApp), then reads the state every 5 s for at most 3 minutes while open.
//   Connected: says so and closes by itself.

import { useCallback, useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { MessageCircle, X } from 'lucide-react'
import { getWhatsAppLinkAction, startWhatsAppLinkAction } from '@/app/actions/whatsapp-link'
import type { WhatsAppLink } from '@/lib/settings/messages'
import { DialogKeys } from '@/components/dialog-keys'

const POLL_MS = 5_000
const POLL_FOR_MS = 3 * 60_000
/** The PC normally answers within seconds (wake email); after this, say it may be off. */
const NO_ANSWER_MS = 60_000

const phoneText = (digits: string) => (digits.startsWith('91') && digits.length === 12 ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : digits ? `+${digits}` : '')

export function WhatsAppLinkPopup({ what = 'They', onClose }: { what?: string; onClose: () => void }) {
  const [link, setLink] = useState<WhatsAppLink | null>(null)
  const [err, setErr] = useState('')
  const [qrImg, setQrImg] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [askedAt, setAskedAt] = useState(() => Date.now())

  const ask = useCallback(async () => {
    setErr('')
    setAskedAt(Date.now())
    try {
      const r = await startWhatsAppLinkAction()
      if (!r.ok) { setErr(r.error); return }
      setLink(r)
    } catch { setErr('Could not reach the server. Check the connection and try again.') }
  }, [])

  useEffect(() => { void ask() }, [ask])

  const st = link?.status ?? null
  const connected = st?.state === 'connected'
  const linking = st?.state === 'linking'
  // Asked for a QR, and the PC has not said anything since.
  const awaitingPc = Boolean(link?.linkRequestedAt && (!st || (st.linkRequestedAt !== link.linkRequestedAt && (!st.at || st.at < link.linkRequestedAt))))

  useEffect(() => {
    if (connected) { const t = setTimeout(onClose, 2_500); return () => clearTimeout(t) }
    const t = setInterval(() => {
      setNow(Date.now())
      if (Date.now() > askedAt + POLL_FOR_MS) return
      getWhatsAppLinkAction().then(setLink).catch(() => undefined)
    }, POLL_MS)
    return () => clearInterval(t)
  }, [connected, onClose, askedAt])

  useEffect(() => {
    if (!linking || !st?.qr) { setQrImg(''); return }
    QRCode.toDataURL(st.qr, { width: 280, margin: 1 }).then(setQrImg).catch(() => setQrImg(''))
  }, [linking, st?.qr])

  const timedOut = now > askedAt + POLL_FOR_MS
  const noAnswer = awaitingPc && now - askedAt > NO_ANSWER_MS
  const expired = !connected && !linking && !awaitingPc && Boolean(link) && (st?.state === 'link_expired' || st?.state === 'logged_out' || timedOut)

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 sm:items-center sm:p-4" onClick={onClose}>
      <DialogKeys onClose={onClose} />
      <section role="dialog" aria-modal="true" aria-labelledby="wa-link-h" onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm space-y-4 rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"><MessageCircle className="h-4 w-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <h2 id="wa-link-h" className="text-base font-bold">{connected ? 'Office WhatsApp connected' : 'Link the office WhatsApp'}</h2>
            <p className="text-xs text-muted-foreground">{connected ? `${what} go out now.` : `${what} are queued and go out as soon as it is linked.`}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"><X className="h-4 w-4" aria-hidden /></button>
        </div>

        {err && <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}

        {connected && (
          <p role="status" className="rounded-lg bg-emerald-500/15 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">{`Connected as ${phoneText(st.phone)}.`}</p>
        )}

        {linking && (
          <div className="space-y-2 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element -- a QR drawn here as a data: URL; nothing to optimise */}
            {qrImg ? <img src={qrImg} alt="WhatsApp link QR code" width={280} height={280} className="mx-auto rounded bg-white p-2" /> : <p className="text-sm">Loading the QR…</p>}
            <p className="text-sm">On the <b>shop phone</b>: WhatsApp → ⋮ → <b>Linked devices</b> → <b>Link a device</b>, then scan this.</p>
            <p className="text-xs text-muted-foreground">Use the shop phone only: whichever phone scans it sends the messages. The QR changes every 20 seconds; scan the one on show.</p>
          </div>
        )}

        {!connected && !linking && !expired && !err && (
          <p className="text-sm text-muted-foreground">{noAnswer
            ? 'The office PC is not answering. Check that the WhatsApp sender window is open on the office PC (in tools/whatsapp-sender: npm start); the QR shows here when it starts.'
            : 'Asking the office PC for a QR…'}</p>
        )}

        {expired && (
          <div className="space-y-2">
            <p className="text-sm">{st?.state === 'link_expired' ? 'The QR was not scanned in time.' : 'WhatsApp on the office PC is logged out.'}</p>
            <button type="button" data-primary onClick={() => void ask()}
              className="flex h-11 w-full items-center justify-center rounded-xl bg-emerald-600 text-sm font-bold text-white hover:bg-emerald-700">Show a new QR</button>
          </div>
        )}
      </section>
    </div>
  )
}
