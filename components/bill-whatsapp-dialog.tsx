'use client'

// Bills on WhatsApp (owner, 14 Dec 2026): Biller → Receipts → tick bills → WhatsApp, or a bill's
// preview → WhatsApp. The PDF is made once when this opens (1 server call), so the buttons act at
// once (a phone only lets a page open the share sheet straight after a tap).
//   Phone: Share → the phone's share sheet → WhatsApp → pick the party's chat → Send.
//   PC:    the PDF is downloaded and the party's chat opens (WhatsApp Web / app) with the text; attach it there.
//   Send from office WhatsApp (only when the office PC's sender is set up): the PC sends each bill by itself.
// Another number (owner, 15 Dec 2026): for one party's bills the biller may type a different mobile
// (wrong or missing number, or someone else asked for it). Used for this send only; the party's saved
// number does not change. A phone cannot pick an unsaved number in its share sheet, so with another
// number a phone also downloads the PDF and opens that number's chat, as a PC does.
// Also: downloadBillPdf for the PDF buttons.

import { useEffect, useState, useTransition } from 'react'
import { Download, MessageCircle, Send, Share2, X } from 'lucide-react'
import { getBillFile, sendBillsByWhatsApp, type BillFile } from '@/app/actions/bill-share'
import { indianMobile } from '@/lib/payments/mobile'
import { DialogKeys } from '@/components/dialog-keys'
import { WhatsAppLinkPopup } from '@/components/whatsapp-link-popup'

const NET_ERROR = 'Could not reach the server. Check the connection and try again.'

function pdfFile(f: Pick<BillFile, 'pdfBase64' | 'fileName'>): File {
  const bin = atob(f.pdfBase64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], f.fileName, { type: 'application/pdf' })
}

function saveFile(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** PDF button: the bills as one PDF file, downloaded. Returns an error to show, or null. */
export async function downloadBillPdf(orderIds: number[]): Promise<string | null> {
  try {
    const r = await getBillFile(orderIds)
    if (!r.ok) return r.error
    saveFile(pdfFile(r))
    return null
  } catch {
    return NET_ERROR
  }
}

/** A phone (touch screen) shares the file; a PC opens the chat instead. */
function isPhone(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
}

export function BillWhatsAppDialog({ orderIds, onClose }: { orderIds: number[]; onClose: () => void }) {
  const [f, setF] = useState<BillFile | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  const [phone] = useState(isPhone)
  const [linkPopup, setLinkPopup] = useState(false)
  const [otherOpen, setOtherOpen] = useState(false)
  const [otherTyped, setOtherTyped] = useState('')
  // Only while the box is open: closing it goes back to the party's own number.
  const other = otherOpen ? indianMobile(otherTyped) : ''
  const otherBad = otherOpen && otherTyped.trim() !== '' && !other
  const otherMissing = otherOpen && !other

  // Keyed by the ids, not the array: a parent's new [id] on each render must not make the PDF again.
  const key = orderIds.join(',')
  useEffect(() => {
    let live = true
    getBillFile(key.split(',').map(Number))
      .then((r) => {
        if (!live) return
        if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
        setF(r)
        setFile(pdfFile(r))
      })
      .catch(() => { if (live) setMsg({ ok: false, text: NET_ERROR }) })
    return () => { live = false }
  }, [key])

  const n = orderIds.length
  const oneParty = f?.parties === 1
  const canShareFile = !other && Boolean(file && phone && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] }))

  async function share() {
    if (!f || !file) return
    setMsg(null)
    if (canShareFile) {
      try {
        await navigator.share({ files: [file], text: f.text })
        setMsg({ ok: true, text: 'Shared. Check it was sent in WhatsApp.' })
      } catch (e) {
        if ((e as Error)?.name !== 'AbortError') setMsg({ ok: false, text: 'This phone could not share the file. Use "Download PDF" and attach it in WhatsApp.' })
      }
      return
    }
    // PC (or a phone that cannot share files): download, then open the party's chat with the text.
    saveFile(file)
    const mobile = other || f.mobile
    const to = mobile ? `91${mobile}` : ''
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(f.text)}`, '_blank', 'noopener')
    setMsg({ ok: true, text: `${file.name} is downloaded. In the WhatsApp chat, attach it (📎 → Document) and send.` })
  }

  function sendFromOffice() {
    start(async () => {
      setMsg(null)
      try {
        const r = await sendBillsByWhatsApp(orderIds, other || null)
        if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
        const parts = [
          r.queued.length ? `${r.queued.length} bill${r.queued.length === 1 ? '' : 's'} queued for the office WhatsApp${other ? ` to +91 ${other}` : ''}${r.test ? " (test: they go to the shop's own chat)" : ''}.` : '',
          r.waiting.length ? `Already waiting to go: ${r.waiting.join(', ')}.` : '',
          r.noMobile.length ? `No mobile number, not sent: ${r.noMobile.join(', ')}.` : '',
        ].filter(Boolean)
        setMsg({ ok: r.queued.length > 0 || r.waiting.length > 0, text: parts.join(' ') || 'Nothing to send.' })
        // The office WhatsApp is logged out: show its QR now (owner, 15 Dec 2026). The bills wait in the queue.
        if (!r.linked && (r.queued.length > 0 || r.waiting.length > 0)) setLinkPopup(true)
      } catch { setMsg({ ok: false, text: NET_ERROR }) }
    })
  }

  return (
    <>
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => !busy && !linkPopup && onClose()}>
      <DialogKeys onClose={() => !busy && onClose()} />
      <section role="dialog" aria-modal="true" aria-labelledby="wa-h" onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-4 rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"><MessageCircle className="h-4 w-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <h2 id="wa-h" className="text-base font-bold">{`WhatsApp ${n} bill${n === 1 ? '' : 's'}`}</h2>
            <p className="truncate text-xs text-muted-foreground">{f ? `${f.fileName} · PDF` : msg ? 'Not ready' : 'Making the PDF…'}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted disabled:opacity-50"><X className="h-4 w-4" aria-hidden /></button>
        </div>

        {f && (
          <div className="space-y-1 text-sm">
            {oneParty ? (
              <>
                <p><span className="font-semibold" data-no-translate>{f.party}</span>
                  <span className={`text-muted-foreground ${otherOpen ? 'line-through' : ''}`}>{f.mobile ? ` · +91 ${f.mobile}` : ' · no mobile number saved'}</span>
                  <button type="button" onClick={() => { setOtherOpen((o) => !o); setMsg(null) }} disabled={busy}
                    className="ml-2 text-xs font-semibold text-emerald-700 underline underline-offset-2 disabled:opacity-50 dark:text-emerald-300">
                    {otherOpen ? 'Use the saved number' : 'Send to another number'}
                  </button></p>
                {otherOpen && (
                  <div className="space-y-1">
                    <label htmlFor="wa-other" className="text-xs font-medium">Another mobile number (this time only)</label>
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-muted-foreground">+91</span>
                      <input id="wa-other" autoFocus inputMode="tel" autoComplete="off" value={otherTyped} disabled={busy}
                        onChange={(e) => setOtherTyped(e.target.value.replace(/[^\d+\s-]/g, '').slice(0, 16))}
                        placeholder="10-digit mobile" aria-invalid={otherBad}
                        className={`h-10 w-full rounded-lg border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring ${otherBad ? 'border-red-500' : 'border-border'}`} />
                    </div>
                    <p className={`text-xs ${otherBad ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}>
                      {otherBad ? 'Enter a 10-digit mobile number (starting 6, 7, 8 or 9).' : 'The party\'s saved number does not change.'}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <p className="rounded-lg bg-amber-500/15 px-3 py-2 text-amber-800 dark:text-amber-200">{`These bills are for ${f.parties} parties. To share, tick one party's bills.${f.auto.on ? ' "Send from office WhatsApp" sends each bill to its own party.' : ''}`}</p>
            )}
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2 font-sans text-xs text-muted-foreground" data-no-translate>{f.text}</pre>
          </div>
        )}

        {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>{msg.text}</p>}

        <div className="space-y-2">
          <button data-primary type="button" onClick={share} disabled={!file || !oneParty || busy || otherMissing}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            <Share2 className="h-4 w-4" aria-hidden />{phone && !other ? 'Share on WhatsApp' : other ? `Open chat with +91 ${other}` : 'Open WhatsApp chat'}
          </button>
          {f?.auto.on && (
            <button type="button" onClick={sendFromOffice} disabled={busy || otherMissing}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-emerald-600/50 text-sm font-bold text-emerald-700 hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-300">
              <Send className="h-4 w-4" aria-hidden />{busy ? 'Queuing…' : `Send from office WhatsApp${f.auto.toParties ? '' : ' (test)'}`}
            </button>
          )}
          <button type="button" onClick={() => file && saveFile(file)} disabled={!file}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-sm font-semibold hover:bg-muted disabled:opacity-50">
            <Download className="h-4 w-4" aria-hidden />Download PDF
          </button>
        </div>
        {f && !phone && oneParty && <p className="text-xs text-muted-foreground">On a PC the PDF is downloaded and the chat opens; attach the PDF there. On a phone, Share puts the PDF straight into WhatsApp.</p>}
      </section>
    </div>
    {/* Beside the dialog, not inside it: a tap outside the popup must not close the dialog too. */}
    {linkPopup && <WhatsAppLinkPopup what="The bills" onClose={() => setLinkPopup(false)} />}
    </>
  )
}
