// Print preview for every printout (owner, 3 Dec 2026: "do the same wherever printing is required").
// Bills, payment receipts, statements, credit notes and slips open on the page first, exactly as they
// print, and are printed from there — like the bill preview and the order print preview. No pop-up
// window, so a pop-up blocker can no longer stop printing.
//
//   const preview = openPrintPreview('Bill SH-12')   // shows "Preparing…" at once, inside the click
//   preview.show(html)                               // the page as it prints (no auto-print script)
//   preview.fail('Could not load the bill.')         // or the reason it cannot be shown
//
// Shown by <PrintPreviewHost> (components/print-preview-host.tsx), mounted once in the app shell.
// Plain module (no React): lib/bill-html.ts and components/payments/print.ts call it.

export interface PrintPreviewState { id: number; title: string; html: string | null; error: string | null }

export const PRINT_PREVIEW_EVENT = 'shayona:print-preview'

let seq = 0
let current: PrintPreviewState | null = null

function emit(next: PrintPreviewState | null) {
  current = next
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<PrintPreviewState | null>(PRINT_PREVIEW_EVENT, { detail: next }))
}

export interface PrintPreviewHandle {
  show(html: string): void
  fail(message: string): void
  close(): void
  /** True once the person closed this preview (or another one replaced it). */
  readonly closed: boolean
}

export function openPrintPreview(title: string): PrintPreviewHandle {
  const id = ++seq
  emit({ id, title, html: null, error: null })
  const live = () => current?.id === id
  return {
    show(html) { if (live()) emit({ ...current!, html, error: null }) },
    fail(message) { if (live()) emit({ ...current!, html: null, error: message }) },
    close() { if (live()) emit(null) },
    get closed() { return !live() },
  }
}

export function closePrintPreview() { emit(null) }
export function currentPrintPreview(): PrintPreviewState | null { return current }

/**
 * Print the page in a preview frame. Chrome's "Save as PDF" names the file from the tab's title, not
 * the frame's, so the tab takes the page's title while the print dialog is open ("Om Shoes - Bill
 * S117.pdf"; owner, 15 Dec 2026) and gets its own back after.
 */
export function printFrame(w: Window) {
  const before = document.title
  let title = ''
  try { title = w.document.title } catch { /* another origin: keep the tab's title */ }
  let back = false
  const restore = () => { if (!back) { back = true; document.title = before } }
  if (title) {
    document.title = title
    w.addEventListener('afterprint', restore, { once: true })
    // print() waits for the dialog on a PC; a phone may return at once, so afterprint (or a minute) puts it back.
    setTimeout(restore, 60_000)
  }
  w.focus()
  w.print()
}
