'use client'

// Inventory → Stock photos (owner, 15 Dec 2026; docs/architecture/stock-photos.md).
// Tick what to send (everything, divisions, Gents / Ladies types, discounted). The photos get their
// strip (name, colour, MRP, sizes in stock, sizes arriving) drawn on this phone, then go to WhatsApp
// through the share sheet in parts of 30. An admin also sets the office PC to post to the groups by
// itself. One request to load; the ticks filter here with no more queries.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, CheckCircle2, Download, Loader2, MonitorSmartphone, RefreshCw, Send, Share2, WifiOff } from 'lucide-react'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import { card, inputCls, n } from '@/components/reports/shared'
import { useOnline } from '@/lib/use-online'
import { cancelPhotosNowAction, getStockPhotos, savePhotoSettingsAction, sendPhotosNowAction, type StockPhotosData } from '@/app/actions/stock-photos'
import { NO_PICKS, hasPicks, kindKey, pickItems, pickMenu, picksText, type PhotoPicks, type StockPhotoItem } from '@/lib/stock-photos/model'
import type { PhotoPanel, PhotoSettings } from '@/lib/stock-photos/settings'
import { drawCard } from './draw-card'

const PART = 30
const btn = 'flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50'
const primary = 'flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never')

function Tick({ on, label, count, onChange, disabled }: { on: boolean; label: string; count?: number; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-primary bg-primary/10 font-semibold' : 'border-border hover:bg-muted'} ${disabled ? 'opacity-50' : ''}`}>
      <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
      {count != null && <span className="text-xs text-muted-foreground">{n(count)}</span>}
    </label>
  )
}

const toggle = (list: string[], v: string, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v))

/** Can this browser hand image files to the share sheet (phones: yes; most computers: no)? */
let shareKnown: boolean | undefined
function canShareFiles(): boolean {
  if (shareKnown !== undefined) return shareKnown
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return (shareKnown = false)
  try { shareKnown = navigator.canShare({ files: [new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' })] }) } catch { shareKnown = false }
  return shareKnown
}

const noSubscribe = () => () => {}

function saveFile(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function StockPhotosPage({ canGroups }: { canGroups: boolean }) {
  const online = useOnline()
  const [data, setData] = useState<StockPhotosData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [picks, setPicks] = useState<PhotoPicks>(NO_PICKS)
  /** Bumped on each load: photos already made belong to the old list. */
  const [version, setVersion] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const r = await getStockPhotos()
      if (r.ok) { setData({ items: r.items, panel: r.panel }); setVersion((v) => v + 1) }
      else setError(r.error)
    } catch {
      setError('Could not load. Check the connection.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const items = useMemo(() => data?.items ?? [], [data])
  const menu = useMemo(() => pickMenu(items), [items])
  const chosen = useMemo(() => pickItems(items, picks), [items, picks])

  return (
    <div className="mx-auto max-w-5xl space-y-4 px-3 py-4 pb-28 sm:px-4 sm:py-6 md:pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link href="/inventory" aria-label="Back to Inventory" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border hover:bg-muted">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <PageHeader title="Stock photos" subtitle="Photos of articles in stock or arriving from Relaxo, with name, colour, MRP and sizes, for the WhatsApp groups." />
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} disabled={loading || !online} aria-label="Refresh" className={btn}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /><span className="hidden sm:inline">Refresh</span>
          </button>
          <PageNav />
        </div>
      </div>

      {!online && <p className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"><WifiOff className="h-4 w-4 shrink-0" />No internet.</p>}
      {error && <p role="alert" className="rounded-lg bg-destructive/15 px-3 py-2 text-sm text-destructive">{error}</p>}
      {loading && !data && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading the stock…</p>}

      {data && (
        <>
          <section className={`${card} space-y-3 p-3`}>
            <h2 className="text-sm font-semibold">What to send</h2>
            <div className="flex flex-wrap gap-2">
              <Tick on={picks.all} label="Everything" count={menu.total} onChange={(v) => setPicks({ ...picks, all: v })} />
              <Tick on={picks.discounted} label="Discounted articles" count={menu.discounted} disabled={picks.all || menu.discounted === 0} onChange={(v) => setPicks({ ...picks, discounted: v })} />
            </div>
            {menu.divisions.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Division</p>
                <div className="flex flex-wrap gap-2">
                  {menu.divisions.map((d) => (
                    <Tick key={d.name} on={picks.all || picks.divisions.includes(d.name)} disabled={picks.all} label={d.name} count={d.count}
                      onChange={(v) => setPicks({ ...picks, divisions: toggle(picks.divisions, d.name, v) })} />
                  ))}
                </div>
              </div>
            )}
            {menu.segments.map((s) => (
              <div key={s.segment} className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{s.segment}</p>
                <div className="flex flex-wrap gap-2">
                  {s.types.map((t) => {
                    const k = kindKey(s.segment, t.type)
                    return <Tick key={k} on={picks.all || picks.kinds.includes(k)} disabled={picks.all} label={t.type} count={t.count}
                      onChange={(v) => setPicks({ ...picks, kinds: toggle(picks.kinds, k, v) })} />
                  })}
                </div>
              </div>
            ))}
            {menu.noType > 0 && (
              <p className="text-xs text-muted-foreground">
                {n(menu.noType)} photo{menu.noType === 1 ? ' has' : 's have'} no type (Sandal, Slipper …) yet, so no Gents / Ladies tick reaches {menu.noType === 1 ? 'it' : 'them'}.
                Set types in <Link href="/master/shop#types" className="underline">Master → Shop → Types</Link>; Everything and Division still include {menu.noType === 1 ? 'it' : 'them'}.
              </p>
            )}
            {items.length === 0 && <p className="text-sm text-muted-foreground">No article with a photo is in stock or on an open Relaxo bill.</p>}
          </section>

          <PhoneSend key={`${version}:${JSON.stringify(picks)}`} items={chosen} picksLabel={picksText(picks)} />

          {canGroups && <OfficePanel panel={data.panel} picks={picks} onChanged={load} />}

          {chosen.length > 0 && <Preview items={chosen} />}
        </>
      )}
    </div>
  )
}

// ── this phone: make the photos, share them in parts ─────────────────────────────

type PartState = { files: File[]; urls: string[] } | 'making' | 'shared' | null

function PhoneSend({ items, picksLabel }: { items: StockPhotoItem[]; picksLabel: string }) {
  const parts = Math.ceil(items.length / PART)
  const [state, setState] = useState<Record<number, PartState>>({})
  const [progress, setProgress] = useState({ part: -1, done: 0 })
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // false while rendering on the server, then what this browser can do (no hydration mismatch).
  const share = useSyncExternalStore(noSubscribe, canShareFiles, () => false)
  const urls = useRef<string[]>([])
  useEffect(() => () => { urls.current.forEach((u) => URL.revokeObjectURL(u)) }, [])

  async function make(part: number) {
    setMsg(null)
    setState((s) => ({ ...s, [part]: 'making' }))
    const list = items.slice(part * PART, part * PART + PART)
    const files: File[] = []
    let failed = 0
    for (let i = 0; i < list.length; i++) {
      setProgress({ part, done: i })
      try { files.push(await drawCard(list[i])) } catch { failed++ }
    }
    setProgress({ part: -1, done: 0 })
    const made = files.map((f) => URL.createObjectURL(f))
    urls.current.push(...made)
    setState((s) => ({ ...s, [part]: { files, urls: made } }))
    if (failed) setMsg({ ok: false, text: `${failed} photo${failed === 1 ? '' : 's'} could not be loaded and ${failed === 1 ? 'was' : 'were'} left out.` })
  }

  async function send(part: number) {
    const st = state[part]
    if (!st || typeof st === 'string') return
    setMsg(null)
    if (share) {
      try {
        await navigator.share({ files: st.files })
        setState((s) => ({ ...s, [part]: 'shared' }))
        setMsg({ ok: true, text: `Part ${part + 1} shared. Check it was sent in WhatsApp.` })
        if (part + 1 < parts && !state[part + 1]) void make(part + 1)
      } catch (e) {
        if ((e as Error)?.name !== 'AbortError') setMsg({ ok: false, text: 'This phone could not share the photos. Use Download and attach them in WhatsApp.' })
      }
      return
    }
    for (const f of st.files) saveFile(f)
    setState((s) => ({ ...s, [part]: 'shared' }))
    setMsg({ ok: true, text: `Part ${part + 1} downloaded (${st.files.length} photos). Drag them into the WhatsApp group.` })
  }

  if (items.length === 0) {
    return <section className={`${card} p-3 text-sm text-muted-foreground`}>Tick what to send above.</section>
  }
  return (
    <section className={`${card} space-y-3 p-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><MonitorSmartphone className="h-4 w-4" />Send from this {share ? 'phone' : 'computer'}</h2>
        <p className="text-sm"><b>{n(items.length)}</b> photo{items.length === 1 ? '' : 's'} · {picksLabel}{parts > 1 ? ` · ${parts} parts of up to ${PART}` : ''}</p>
      </div>
      <p className="text-xs text-muted-foreground">
        {share
          ? 'Tap Make, then Share: WhatsApp opens, choose the group and send. The next part is made while you send.'
          : 'This browser cannot share photos straight to WhatsApp: Download saves them, then drag them into the group on WhatsApp Web or Desktop.'}
      </p>
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'border border-emerald-500/40 bg-emerald-500/10' : 'bg-destructive/15 text-destructive'}`}>{msg.text}</p>}
      <ul className="space-y-2">
        {Array.from({ length: parts }, (_, p) => {
          const st = state[p]
          const from = p * PART + 1, to = Math.min(items.length, (p + 1) * PART)
          const ready = st && typeof st === 'object'
          return (
            <li key={p} className="space-y-2 rounded-lg border border-border p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">Part {p + 1}</span>
                <span className="text-xs text-muted-foreground">photos {from}–{to}</span>
                <span className="ml-auto flex items-center gap-2">
                  {st === 'shared' && <span className="flex items-center gap-1 text-sm text-emerald-600"><CheckCircle2 className="h-4 w-4" />{share ? 'Shared' : 'Downloaded'}</span>}
                  {st === 'making' && <span className="flex items-center gap-1 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Making {progress.part === p ? progress.done + 1 : ''}/{to - from + 1}…</span>}
                  {(!st || st === 'shared') && (
                    <button type="button" className={st === 'shared' ? btn : primary} onClick={() => void make(p)}>{st === 'shared' ? 'Make again' : 'Make'}</button>
                  )}
                  {ready && (
                    <button type="button" className={primary} onClick={() => void send(p)}>
                      {share ? <Share2 className="h-4 w-4" /> : <Download className="h-4 w-4" />}{share ? `Share ${st.files.length}` : `Download ${st.files.length}`}
                    </button>
                  )}
                </span>
              </div>
              {ready && (
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  {st.urls.map((u, i) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={u} src={u} alt={`Photo ${from + i}`} className="h-28 w-auto shrink-0 rounded border border-border" />
                  ))}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// ── the office PC: post to the WhatsApp groups by itself ─────────────────────────

function OfficePanel({ panel, picks, onChanged }: { panel: PhotoPanel | null; picks: PhotoPicks; onChanged: () => void }) {
  const [form, setForm] = useState<PhotoSettings | null>(panel?.settings ?? null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => { setForm(panel?.settings ?? null) }, [panel])

  if (!panel || !form) {
    return (
      <section className={`${card} space-y-1 p-3`}>
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Send className="h-4 w-4" />Office PC → WhatsApp groups</h2>
        <p className="text-sm text-muted-foreground">The office PC WhatsApp sender is not set up on this site yet, so photos can only be sent from a phone for now.</p>
      </section>
    )
  }
  const groups = [...panel.available, ...form.groups.filter((g) => !panel.available.some((a) => a.id === g.id))]
  const set = (p: Partial<PhotoSettings>) => setForm({ ...form, ...p })

  async function run(what: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setBusy(what)
    setMsg(null)
    try {
      const r = await fn()
      if (r.ok) { setMsg({ ok: true, text: done }); onChanged() } else setMsg({ ok: false, text: r.error ?? 'Not saved.' })
    } catch {
      setMsg({ ok: false, text: 'Not saved. Check the connection.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className={`${card} space-y-3 p-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Send className="h-4 w-4" />Office PC → WhatsApp groups</h2>
        <p className="text-xs text-muted-foreground">
          WhatsApp on the office PC: <b className={panel.connected ? 'text-emerald-600' : 'text-amber-600'}>{panel.connected ? 'connected' : 'not connected'}</b>
          {' · '}last full list {when(panel.runs.fullAt)} · last new arrivals {when(panel.runs.newAt)}
        </p>
      </div>
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'border border-emerald-500/40 bg-emerald-500/10' : 'bg-destructive/15 text-destructive'}`}>{msg.text}</p>}

      <div className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Groups</p>
        {groups.length === 0
          ? <p className="text-sm text-muted-foreground">No groups yet. Add the shop&apos;s WhatsApp number to the retailer groups; they show here once the office PC is connected.</p>
          : <div className="flex flex-wrap gap-2">
              {groups.map((g) => (
                <Tick key={g.id} label={g.name} on={form.groups.some((x) => x.id === g.id)}
                  onChange={(v) => set({ groups: v ? [...form.groups, g] : form.groups.filter((x) => x.id !== g.id) })} />
              ))}
            </div>}
      </div>

      <div className="space-y-2 rounded-lg border border-border p-2">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={form.auto} onChange={(e) => set({ auto: e.target.checked })} />
          <span>Send the full list every</span>
          <select className={inputCls} value={form.everyDays} onChange={(e) => set({ everyDays: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 7].map((d) => <option key={d} value={d}>{d} day{d === 1 ? '' : 's'}</option>)}
          </select>
        </label>
        <p className="flex flex-wrap items-center gap-2 pl-6 text-xs text-muted-foreground">
          Full list: <b className="text-foreground">{picksText(form.autoPicks)}</b>
          <button type="button" className="rounded border border-border px-2 py-0.5 font-semibold hover:bg-muted disabled:opacity-50" disabled={!hasPicks(picks)} onClick={() => set({ autoPicks: picks })}>
            Use the ticks above
          </button>
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={form.newArrivals} onChange={(e) => set({ newArrivals: e.target.checked })} />
          <span>In between, send new arrivals and items back in stock (looked for at 9:00 and 15:00)</span>
        </label>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span>At most</span>
          <input type="number" min={10} max={3000} className={`${inputCls} w-24`} value={form.perDay} onChange={(e) => set({ perDay: Number(e.target.value) })} />
          <span>photos a day (each group counts); the rest go the next day.</span>
        </label>
        <button type="button" className={primary} disabled={busy != null}
          onClick={() => void run('save', () => savePhotoSettingsAction(form), 'Saved. The office PC follows it from its next look.')}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {panel.request
          ? <>
              <p className="text-sm">Waiting for the office PC: <b>{picksText(panel.request.picks)}</b> (asked by {panel.request.byName} {when(panel.request.id)}).</p>
              <button type="button" className={btn} disabled={busy != null} onClick={() => void run('cancel', cancelPhotosNowAction, 'Taken back.')}>Take back</button>
            </>
          : <button type="button" className={btn} disabled={busy != null || !hasPicks(picks) || panel.settings.groups.length === 0}
              onClick={() => void run('now', () => sendPhotosNowAction(picks), 'Sent to the office PC. It posts them to the groups in sending hours, a few seconds apart.')}>
              <Send className="h-4 w-4" />Send the ticked photos to the groups now
            </button>}
        {panel.settings.groups.length === 0 && !panel.request && <span className="text-xs text-muted-foreground">Choose and save the groups first.</span>}
      </div>
    </section>
  )
}

// ── what will go ─────────────────────────────────────────────────────────────────

function Preview({ items }: { items: StockPhotoItem[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, 24)
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">What will go ({n(items.length)})</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {shown.map((i) => {
          const r = i.ranges
          const sizes = [...new Set(r.flatMap((x) => x.inStock))]
          const arriving = [...new Set(r.flatMap((x) => x.arriving))]
          const mrps = [...new Set(r.map((x) => x.mrp).filter((m): m is number => m != null))]
          return (
            <div key={i.key} className={`${card} overflow-hidden`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={i.photo} alt={`${i.name} ${i.color}`} loading="lazy" className="aspect-[4/3] w-full bg-white object-contain" />
              <div className="space-y-0.5 p-2 text-xs">
                <p className="truncate font-semibold">{i.name}</p>
                <p className="truncate text-muted-foreground">{i.color}</p>
                <p>{mrps.length ? mrps.map((m) => `₹${m}`).join(' / ') : 'MRP on request'}{i.discountPct ? <b className="text-red-600"> · {i.discountPct}% off</b> : null}</p>
                {sizes.length > 0 && <p className="truncate">Sizes {sizes.join(' ')}</p>}
                {arriving.length > 0 && <p className="truncate font-semibold text-amber-700">{sizes.length ? 'Arriving' : 'Arriving soon'} {arriving.join(' ')}</p>}
              </div>
            </div>
          )
        })}
      </div>
      {!all && items.length > shown.length && <button type="button" className={btn} onClick={() => setAll(true)}>Show all {n(items.length)}</button>}
    </section>
  )
}
