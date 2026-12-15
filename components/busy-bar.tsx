'use client'

// A thin bar at the top while something the user started is waiting for the server (owner, 15 Dec 2026:
// "when I click a button and it's loading there is no way to know, feels like the button wasn't clicked").
//
// Next.js can only show a page's loading screen once the server starts answering; on a cold start
// (Vercel starting, Neon waking) that is 1–3 s of nothing. Saves, bills and other server actions had
// the same gap wherever a screen has no "Saving…" text of its own.
//
// How: every request to our own server for a page change (RSC) or a server action (Next-Action) that
// starts within 2 s of a tap / key press counts as "busy"; the bar shows after 120 ms (no flicker on fast
// answers) and hides when the last one ends. Background work (the 60 s list refresh, outbox, polling)
// starts without a tap and never shows it. A link that reloads the whole page shows it until the next
// page appears. No server or database cost.

import { useEffect, useState } from 'react'

const SHOW_AFTER_MS = 120
const TAP_WINDOW_MS = 2_000
const GIVE_UP_MS = 60_000 // never stay on if a request hangs forever

/** True for a request that changes page or runs a server action on our own server. Pure, for tests. */
export function isAppWork(url: string, headers: Headers, origin: string): boolean {
  try {
    if (new URL(url, origin).origin !== origin) return false
  } catch { return false }
  return headers.has('next-action') || headers.has('rsc')
}

export function BusyBar() {
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let lastTap = 0
    let open = 0
    let showTimer: ReturnType<typeof setTimeout> | null = null
    let giveUp: ReturnType<typeof setTimeout> | null = null
    const update = () => {
      if (open > 0) {
        if (!showTimer) showTimer = setTimeout(() => setBusy(true), SHOW_AFTER_MS)
        if (giveUp) clearTimeout(giveUp)
        giveUp = setTimeout(() => { open = 0; update() }, GIVE_UP_MS)
      } else {
        if (showTimer) { clearTimeout(showTimer); showTimer = null }
        if (giveUp) { clearTimeout(giveUp); giveUp = null }
        setBusy(false)
      }
    }
    const tapped = () => { lastTap = Date.now() }
    const events = ['pointerdown', 'keydown', 'submit'] as const
    for (const e of events) window.addEventListener(e, tapped, { capture: true, passive: true })

    // A plain link that loads a whole new page (no client navigation): busy until the page goes away.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return
      const url = new URL(a.href, location.href)
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return
      // Next's <Link> handles it on the client (its request is counted below); only full reloads land here.
      setTimeout(() => { if (!e.defaultPrevented) { open++; update() } }, 0)
    }
    window.addEventListener('click', onClick)
    const onPageShow = () => { open = 0; update() } // back to a page from the browser's cache
    window.addEventListener('pageshow', onPageShow)

    const original = window.fetch
    const wrapped: typeof fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      let counted = false
      try {
        if (Date.now() - lastTap < TAP_WINDOW_MS) {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
          if (isAppWork(url, headers, location.origin)) { counted = true; open++; update() }
        }
      } catch { /* never let the bar break a request */ }
      const p = original.call(this, input, init)
      if (counted) p.finally(() => { open = Math.max(0, open - 1); update() }).catch(() => {})
      return p
    }
    window.fetch = wrapped
    return () => {
      if (window.fetch === wrapped) window.fetch = original
      for (const e of events) window.removeEventListener(e, tapped, { capture: true })
      window.removeEventListener('click', onClick)
      window.removeEventListener('pageshow', onPageShow)
      if (showTimer) clearTimeout(showTimer)
      if (giveUp) clearTimeout(giveUp)
    }
  }, [])

  return (
    <div
      role="progressbar"
      aria-label="Loading"
      aria-hidden={!busy}
      data-busy={busy ? '' : undefined}
      className={`pointer-events-none fixed inset-x-0 z-[100] h-[3px] overflow-hidden transition-opacity duration-150 ${busy ? 'opacity-100' : 'opacity-0'}`}
      style={{ top: 'env(safe-area-inset-top, 0px)' }}
    >
      <div className="busy-bar-runner h-full w-1/3 rounded-full bg-primary" />
    </div>
  )
}
