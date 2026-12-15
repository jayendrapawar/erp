'use client'

import { createContext, useContext, useEffect, useCallback, useRef } from 'react'

/**
 * A screen that loads its data itself (the admin Orders hub loads one tab at a time) provides its own
 * refresh here, so embedded dashboards refresh that data instead of loading their own.
 */
export const AutoRefreshContext = createContext<(() => void) | null>(null)

/**
 * Keeping a list live without costing the database (audit PERF-01, owner 15 Dec 2026).
 *
 * Before: `router.refresh()` every 30 s re-ran the whole page on the server — on the salesman Orders
 * screen that re-read the full catalogue (~2 MB from Neon, 248 KB to the phone) twice a minute and
 * kept the Neon Free database from ever going to sleep.
 *
 * Now the screen passes a small `load` (e.g. only its order list) and it runs:
 *   - when the list is shown (`enabled` turns true) or the phone/tab comes back into view,
 *   - every `intervalMs` (default 60 s) while the list is visible,
 *   - never while nobody has touched the screen for `idleMs` (default 10 min): a phone left on the
 *     desk lets the database sleep; the next tap refreshes at once,
 *   - at most once per `minGapMs` (default 15 s) for the automatic triggers; the Refresh button
 *     always runs.
 * The page's own data (from the server) is used until the first load, so opening the screen costs
 * nothing extra.
 */
export interface LiveTiming { intervalMs: number; idleMs: number; minGapMs: number }
export const LIVE_TIMING: LiveTiming = { intervalMs: 60_000, idleMs: 10 * 60_000, minGapMs: 15_000 }

export type LiveTrigger = 'tick' | 'shown' | 'visible' | 'active-again' | 'manual'

/** Whether a refresh should run now. Pure, for tests. */
export function liveRefreshDue(
  t: { trigger: LiveTrigger; now: number; lastRun: number; lastActivity: number; hidden: boolean; enabled: boolean; busy: boolean },
  timing: LiveTiming = LIVE_TIMING,
): boolean {
  if (t.busy) return false
  if (t.trigger === 'manual') return true
  if (!t.enabled || t.hidden) return false
  if (t.trigger === 'tick' && t.now - t.lastActivity >= timing.idleMs) return false
  return t.now - t.lastRun >= (t.trigger === 'tick' ? timing.intervalMs - 1_000 : timing.minGapMs)
}

export function useAutoRefresh(
  load: () => void | Promise<unknown>,
  opts: { enabled?: boolean; timing?: Partial<LiveTiming> } = {},
): { refresh: () => void } {
  const override = useContext(AutoRefreshContext)
  const timing: LiveTiming = { ...LIVE_TIMING, ...opts.timing }
  const enabled = opts.enabled ?? true
  const loadRef = useRef(load)
  const enabledRef = useRef(enabled)
  const timingRef = useRef(timing)
  const { intervalMs, idleMs, minGapMs } = timing
  useEffect(() => {
    loadRef.current = override ?? load
    enabledRef.current = enabled
    timingRef.current = { intervalMs, idleMs, minGapMs }
  }, [override, load, enabled, intervalMs, idleMs, minGapMs])
  // The server just gave this screen its data: no load until something is due.
  const lastRun = useRef(0)
  const lastActivity = useRef(0)
  const busy = useRef(false)
  useEffect(() => { const now = Date.now(); lastRun.current = now; lastActivity.current = now }, [])

  const run = useCallback((trigger: LiveTrigger) => {
    const now = Date.now()
    if (!liveRefreshDue({ trigger, now, lastRun: lastRun.current, lastActivity: lastActivity.current, hidden: document.hidden, enabled: enabledRef.current, busy: busy.current }, timingRef.current)) return
    lastRun.current = now
    busy.current = true
    Promise.resolve()
      .then(() => loadRef.current())
      .catch(() => { /* no signal / database waking: the next trigger tries again */ })
      .finally(() => { busy.current = false })
  }, [])

  // The list was opened again (e.g. New order → All orders).
  useEffect(() => { if (enabled) run('shown') }, [enabled, run])

  useEffect(() => {
    const timer = setInterval(() => run('tick'), timingRef.current.intervalMs)
    const onVisibility = () => { if (!document.hidden) run('visible') }
    const onActivity = () => {
      const now = Date.now()
      const wasIdle = now - lastActivity.current >= timingRef.current.idleMs
      lastActivity.current = now
      if (wasIdle) run('active-again')
    }
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const
    document.addEventListener('visibilitychange', onVisibility)
    for (const e of events) window.addEventListener(e, onActivity, { passive: true })
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      for (const e of events) window.removeEventListener(e, onActivity)
    }
  }, [run])

  const refresh = useCallback(() => run('manual'), [run])
  return { refresh }
}
