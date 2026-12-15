'use client'

// Inventory → Stock photos (owner, 15 Dec 2026; docs/architecture/stock-photos.md).
// Pick what to send: one quick choice (Everything, Discounted, Old MRP, Arriving soon), narrowed by
// division / Gents-Ladies / type if wanted, and tap a photo below to leave it out. The photos get
// their strip (name, colour, MRP, sizes, arriving, old MRP) drawn on this phone, then go to WhatsApp
// through the share sheet in parts of 30. An admin also sets the office PC to post to the groups by
// itself. One request to load; every choice filters here with no more queries.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, Circle, Clock, Download, Loader2, MonitorSmartphone, RefreshCw, Send, Share2, WifiOff, X } from 'lucide-react'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import { card, inputCls, n } from '@/components/reports/shared'
import { useOnline } from '@/lib/use-online'
import { cancelPhotosNowAction, getPhotoPanelAction, getStockPhotos, savePhotoSettingsAction, sendPhotosNowAction, type StockPhotosData } from '@/app/actions/stock-photos'
import { ALL_PICKS, SHOWS, hasPicks, isGroupId, phoneTarget, pickItems, pickMenu, picksText, type Facet, type PhotoPicks, type StockPhotoItem } from '@/lib/stock-photos/model'
import type { PhotoPanel, PhotoSettings } from '@/lib/stock-photos/settings'
import { drawCard } from './draw-card'
import { WhatsAppLinkPopup } from '@/components/whatsapp-link-popup'
import { DialogKeys } from '@/components/dialog-keys'

const PART = 30
const btn = 'flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50'
const primary = 'flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never')

/** A narrowing chip: on / off, with how many photos it gives. */
function Chip({ on, label, count, onClick }: { on: boolean; label: string; count: number; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} disabled={!on && count === 0}
      className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors disabled:opacity-40 ${on ? 'border-primary bg-primary text-primary-foreground font-semibold' : 'border-border hover:bg-muted'}`}>
      {label}<span className={`text-xs ${on ? 'opacity-80' : 'text-muted-foreground'}`}>{n(count)}</span>
    </button>
  )
}

const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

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

function FacetRow({ title, facets, chosen, onFlip }: { title: string; facets: Facet[]; chosen: string[]; onFlip: (v: string) => void }) {
  if (facets.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-16 shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</span>
      {facets.map((f) => <Chip key={f.name} label={f.name} count={f.count} on={chosen.includes(f.name)} onClick={() => onFlip(f.name)} />)}
    </div>
  )
}

export function StockPhotosPage({ canGroups }: { canGroups: boolean }) {
  const online = useOnline()
  const [data, setData] = useState<StockPhotosData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [picks, setPicks] = useState<PhotoPicks>(ALL_PICKS)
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
  const menu = useMemo(() => pickMenu(items, picks), [items, picks])
  const chosen = useMemo(() => pickItems(items, picks), [items, picks])
  // The preview shows left-out photos too (dimmed), so they can be put back.
  const candidates = useMemo(() => pickItems(items, { ...picks, exclude: [] }), [items, picks])
  const narrowed = picks.divisions.length + picks.segments.length + picks.types.length > 0
  const set = (p: Partial<PhotoPicks>) => setPicks((x) => ({ ...x, ...p }))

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
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="What to send">
              {SHOWS.map((s) => {
                const on = picks.show === s.value
                return (
                  <button key={s.value} type="button" role="radio" aria-checked={on} onClick={() => set({ show: s.value })}
                    className={`rounded-xl border p-3 text-left transition-colors ${on ? 'border-primary bg-primary/10 ring-2 ring-primary' : 'border-border hover:bg-muted'}`}>
                    <span className="block text-2xl font-bold leading-none">{n(menu.shows[s.value])}</span>
                    <span className="mt-1 block text-sm font-semibold">{s.label}</span>
                    <span className="block text-xs text-muted-foreground">{s.hint}</span>
                  </button>
                )
              })}
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">Narrow down (optional)</p>
                {narrowed && <button type="button" className="flex items-center gap-1 text-xs font-semibold text-primary" onClick={() => set({ divisions: [], segments: [], types: [] })}><X className="h-3 w-3" />Clear</button>}
              </div>
              <FacetRow title="Division" facets={menu.divisions} chosen={picks.divisions} onFlip={(v) => set({ divisions: flip(picks.divisions, v) })} />
              <FacetRow title="For" facets={menu.segments} chosen={picks.segments} onFlip={(v) => set({ segments: flip(picks.segments, v) })} />
              <FacetRow title="Type" facets={menu.types} chosen={picks.types} onFlip={(v) => set({ types: flip(picks.types, v) })} />
              {menu.types.length === 0
                ? <p className="text-xs text-muted-foreground">No article has a type (Shoes, Sandal, Slipper …) yet. Set them in <Link href="/master/shop#types" className="underline">Master → Shop → Types</Link> to send, say, only Gents shoes.</p>
                : menu.noType > 0 && <p className="text-xs text-muted-foreground">{n(menu.noType)} photo{menu.noType === 1 ? ' has' : 's have'} no type yet (<Link href="/master/shop#types" className="underline">Master → Shop → Types</Link>); choosing a Type leaves {menu.noType === 1 ? 'it' : 'them'} out.</p>}
            </div>
            {items.length === 0 && <p className="text-sm text-muted-foreground">No article with a photo is in stock or on an open Relaxo bill.</p>}
          </section>

          <div className="sticky top-0 z-10 -mx-3 flex items-center gap-2 border-b border-border bg-background/95 px-3 py-2 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
            <p className="min-w-0 flex-1 truncate text-sm"><b>{n(chosen.length)}</b> photo{chosen.length === 1 ? '' : 's'} · {picksText(picks)}</p>
            {picks.exclude.length > 0 && <button type="button" className="shrink-0 text-xs font-semibold text-primary" onClick={() => set({ exclude: [] })}>Put back {picks.exclude.length}</button>}
            <a href="#send" className={`${primary} shrink-0`}><Send className="h-4 w-4" />Send</a>
          </div>

          <div id="send" className="scroll-mt-16 space-y-4">
            <PhoneSend key={`${version}:${JSON.stringify(picks)}`} items={chosen} picksLabel={picksText(picks)} />
            {canGroups && <OfficePanel initial={data.panel} picks={picks} countOf={(p) => pickItems(items, p).length} />}
          </div>

          {candidates.length > 0 && (
            <Preview items={candidates} excluded={picks.exclude}
              onToggle={(key) => set({ exclude: flip(picks.exclude, key) })}
              onAll={(on) => {
                const keys = new Set(candidates.map((i) => i.key))
                set({ exclude: on ? picks.exclude.filter((k) => !keys.has(k)) : [...new Set([...picks.exclude, ...keys])] })
              }} />
          )}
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
  /** The part on screen: the one chosen, else the first not shared yet. */
  const [picked, setPicked] = useState<number | null>(null)
  const firstOpen = Array.from({ length: parts }, (_, p) => p).find((p) => state[p] !== 'shared') ?? 0
  const active = picked ?? firstOpen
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
        setPicked(null)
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
    return <section className={`${card} p-3 text-sm text-muted-foreground`}>Nothing to send with this choice.</section>
  }
  return (
    <section className={`${card} space-y-3 p-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><MonitorSmartphone className="h-4 w-4" />Send from this {share ? 'phone' : 'computer'}</h2>
        <p className="text-sm"><b>{n(items.length)}</b> photo{items.length === 1 ? '' : 's'} · {picksLabel}{parts > 1 ? ` · ${parts} parts of up to ${PART}` : ''}</p>
      </div>
      <p className="text-xs text-muted-foreground">
        {share
          ? 'Tap Make, then Share: WhatsApp opens, choose the group and send. The next part is made while you send, and opens here.'
          : 'This browser cannot share photos straight to WhatsApp: Download saves them, then drag them into the group on WhatsApp Web or Desktop.'}
      </p>
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'border border-emerald-500/40 bg-emerald-500/10' : 'bg-destructive/15 text-destructive'}`}>{msg.text}</p>}
      {parts > 1 && (
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Parts">
          {Array.from({ length: parts }, (_, p) => {
            const st = state[p]
            const on = p === active
            return (
              <button key={p} type="button" role="tab" aria-selected={on} onClick={() => setPicked(p)}
                className={`flex h-8 items-center gap-1 rounded-full border px-3 text-xs font-semibold ${on ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted'}`}>
                {st === 'shared' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                {st === 'making' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Part {p + 1}
              </button>
            )
          })}
        </div>
      )}
      {(() => {
        const p = active
        const st = state[p]
        const from = p * PART + 1, to = Math.min(items.length, (p + 1) * PART)
        const ready = st && typeof st === 'object'
        return (
          <div className="space-y-2 rounded-lg border border-border p-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">{parts > 1 ? `Part ${p + 1} of ${parts}` : 'All photos'}</span>
              <span className="text-xs text-muted-foreground">photos {from}–{to}</span>
              <span className="ml-auto flex items-center gap-2">
                {st === 'shared' && <span className="flex items-center gap-1 text-sm text-emerald-600"><CheckCircle2 className="h-4 w-4" />{share ? 'Shared' : 'Downloaded'}</span>}
                {st === 'making' && <span className="flex items-center gap-1 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Making {progress.part === p ? progress.done + 1 : ''}/{to - from + 1}…</span>}
                {(!st || st === 'shared') && (
                  <button type="button" className={st === 'shared' ? btn : primary} onClick={() => void make(p)}>{st === 'shared' ? 'Make again' : `Make ${to - from + 1} photos`}</button>
                )}
                {ready && (
                  <button type="button" className={primary} onClick={() => void send(p)}>
                    {share ? <Share2 className="h-4 w-4" /> : <Download className="h-4 w-4" />}{share ? `Share ${st.files.length} to WhatsApp` : `Download ${st.files.length}`}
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
          </div>
        )
      })()}
    </section>
  )
}

// ── the office PC: post to the WhatsApp groups by itself ─────────────────────────

function OfficePanel({ initial, picks, countOf }: { initial: PhotoPanel | null; picks: PhotoPicks; countOf: (p: PhotoPicks) => number }) {
  // The status is refreshed on its own (1 small query), never the whole photo list.
  const [panel, setPanel] = useState<PhotoPanel | null>(initial)
  useEffect(() => { setPanel(initial) }, [initial])
  const refresh = useCallback(async () => {
    try { const r = await getPhotoPanelAction(); if (r.ok) setPanel(r.panel) } catch { /* offline: keep what is shown */ }
  }, [])
  const onChanged = () => { void refresh() }
  // While a "Send now" is on its way: look again every 20 s (page on screen only, for 10 minutes)
  // and whenever the page comes back on screen. Nothing runs when nothing is waiting.
  const waitingId = panel?.request?.id ?? null
  useEffect(() => {
    if (!waitingId) return
    const until = Date.now() + 10 * 60_000
    const tick = () => { if (document.visibilityState === 'visible' && Date.now() < until) void refresh() }
    const t = setInterval(tick, 20_000)
    const onShow = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onShow) }
  }, [waitingId, refresh])
  const [form, setForm] = useState<PhotoSettings | null>(panel?.settings ?? null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [groupQuery, setGroupQuery] = useState('')
  // The office WhatsApp is logged out: its QR pops up (owner, 15 Dec 2026) on "Send now", or from the status.
  const [linkPopup, setLinkPopup] = useState(false)
  useEffect(() => { setForm(panel?.settings ?? null) }, [panel?.settings])

  if (!panel || !form) {
    return (
      <section className={`${card} space-y-1 p-3`}>
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Send className="h-4 w-4" />Office PC → WhatsApp</h2>
        <p className="text-sm text-muted-foreground">The office PC WhatsApp sender is not set up on this site yet, so photos can only be sent from a phone for now.</p>
      </section>
    )
  }
  const set = (p: Partial<PhotoSettings>) => setForm({ ...form, ...p })
  const q = groupQuery.trim().toLowerCase()
  const chosenIds = new Set(form.groups.map((g) => g.id))
  // A typed mobile number is offered as a chat of its own; group names are searched in what the PC reported.
  const phone = phoneTarget(groupQuery)
  const matches = [
    ...(phone && !chosenIds.has(phone.id) ? [phone] : []),
    ...(q ? panel.available.filter((g) => g.name.toLowerCase().includes(q) && !chosenIds.has(g.id)).slice(0, 8) : []),
  ]
  const add = (g: { id: string; name: string }) => { set({ groups: [...form.groups, g] }); setGroupQuery('') }

  async function run(what: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setBusy(what)
    setMsg(null)
    try {
      const r = await fn()
      if (r.ok) { setMsg(done ? { ok: true, text: done } : null); onChanged() } else setMsg({ ok: false, text: r.error ?? 'Not saved.' })
    } catch {
      setMsg({ ok: false, text: 'Not saved. Check the connection.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className={`${card} space-y-3 p-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Send className="h-4 w-4" />Office PC → WhatsApp</h2>
        <p className="text-xs text-muted-foreground">
          WhatsApp on the office PC: {panel.connected
            ? <b className="text-emerald-600">connected</b>
            : <button type="button" onClick={() => setLinkPopup(true)} className="font-bold text-amber-600 underline underline-offset-2">not connected — link it</button>}
          {panel.heardAt ? ` (as of ${when(panel.heardAt)})` : ''}
          {' · '}last full list {when(panel.runs.fullAt)} · last new arrivals {when(panel.runs.newAt)}
        </p>
      </div>
      {!panel.live && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span><b>This is the test site.</b> The office PC sends only what is asked on the live site (shayona-footwear.vercel.app), so nothing pressed here goes to WhatsApp.</span>
        </p>
      )}
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'border border-emerald-500/40 bg-emerald-500/10' : 'bg-destructive/15 text-destructive'}`}>{msg.text}</p>}

      <div className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Send to these groups or numbers</p>
        <div className="flex flex-wrap gap-2">
          {form.groups.map((g) => (
            <span key={g.id} className="flex h-9 items-center gap-1.5 rounded-full border border-primary bg-primary/10 pl-3 pr-1 text-sm font-semibold">
              <span className="text-xs font-normal text-muted-foreground">{isGroupId(g.id) ? 'Group' : 'Number'}</span>
              {g.name}
              <button type="button" aria-label={`Remove ${g.name}`} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-muted" onClick={() => set({ groups: form.groups.filter((x) => x.id !== g.id) })}><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
          {form.groups.length === 0 && <span className="text-sm text-muted-foreground">None chosen yet.</span>}
        </div>
        <div className="relative max-w-md">
          <input className={`${inputCls} w-full`} inputMode="text" value={groupQuery} onChange={(e) => setGroupQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) { e.preventDefault(); add(matches[0]) } }}
            placeholder={panel.available.length ? `Type a group name (${panel.available.length} on this number) or a mobile number…` : 'Type a mobile number…'} />
          {matches.length > 0 && (
            <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-border bg-card shadow-lg">
              {matches.map((g) => (
                <li key={g.id}>
                  <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => add(g)}>
                    <span className="w-14 shrink-0 text-xs text-muted-foreground">{isGroupId(g.id) ? 'Group' : 'Number'}</span>{g.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {q && matches.length === 0 && <p className="mt-1 text-xs text-muted-foreground">No group with that name on the shop&apos;s WhatsApp. For a person, type their 10-digit mobile number.</p>}
          <p className="mt-1 text-xs text-muted-foreground">A group must have the shop&apos;s WhatsApp number in it. A number gets the photos in its own chat.</p>
        </div>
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
            Use the current choice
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
          onClick={() => void run('save', () => savePhotoSettingsAction(form), panel.live ? 'Saved. The office PC follows it from its next look.' : 'Saved on the test site only: the office PC does not read it.')}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </button>
      </div>

      <SendStatus panel={panel} picks={picks} countOf={countOf} busy={busy}
        onSend={() => void run('now', async () => {
          const r = await sendPhotosNowAction(picks)
          if (r.ok && !panel.connected) setLinkPopup(true)
          return r
        }, '')}
        onCancel={() => void run('cancel', cancelPhotosNowAction, 'Taken back. Nothing more will be sent for it.')}
        onLink={() => setLinkPopup(true)}
        onCheck={() => void refresh()} />
      {linkPopup && <WhatsAppLinkPopup what="The photos" onClose={() => { setLinkPopup(false); onChanged() }} />}
    </section>
  )
}

// ── "Send now" and what became of it ─────────────────────────────────────────────

const timeOnly = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
const hourText = (h: number) => `${h}:00`
/** The hour now in India (sending hours are India time). */
const indiaHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
const KIND_TEXT = { manual: 'Send now', full: 'automatic full list', new: 'new arrivals' } as const

type StepState = 'done' | 'busy' | 'wait' | 'bad' | 'todo'
function Step({ state, title, children }: { state: StepState; title: string; children?: React.ReactNode }) {
  const icon = {
    done: <CheckCircle2 className="h-5 w-5 text-emerald-600" />,
    busy: <Loader2 className="h-5 w-5 animate-spin text-primary" />,
    wait: <Clock className="h-5 w-5 text-amber-600" />,
    bad: <AlertTriangle className="h-5 w-5 text-destructive" />,
    todo: <Circle className="h-5 w-5 text-muted-foreground/50" />,
  }[state]
  return (
    <li className="flex gap-2.5">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className={`text-sm font-semibold ${state === 'todo' ? 'text-muted-foreground' : ''}`}>{title}</p>
        {children && <div className="text-sm text-muted-foreground">{children}</div>}
      </div>
    </li>
  )
}

/**
 * Says plainly whether photos went (owner, 15 Dec 2026: "I don't know if photos sent or not"):
 * a waiting "Send now" as 3 steps (asked → office PC sending → sent), else the last finished run.
 */
function SendStatus({ panel, picks, countOf, busy, onSend, onCancel, onLink, onCheck }: {
  panel: PhotoPanel; picks: PhotoPicks; countOf: (p: PhotoPicks) => number; busy: string | null
  onSend: () => void; onCancel: () => void; onLink: () => void; onCheck: () => void
}) {
  const { request: req, last, hours } = panel
  const to = panel.settings.groups.map((g) => g.name).join(', ')
  const h = indiaHour()
  const inHours = h >= hours.from && h < hours.to
  const later = h < hours.from ? `today at ${hourText(hours.from)}` : `tomorrow at ${hourText(hours.from)}`

  if (req) {
    const n = countOf(req.picks)
    let step2: React.ReactNode
    if (req.pickedAt) {
      step2 = <Step state="busy" title={`The office PC is sending them (since ${timeOnly(req.pickedAt)})`}>One photo every few seconds, so {n} photo{n === 1 ? '' : 's'} take about {Math.max(1, Math.round((n * panel.settings.groups.length * 8) / 60))} min. They appear in WhatsApp one by one.</Step>
    } else if (!panel.live) {
      step2 = <Step state="bad" title="Will not be sent: this is the test site">The office PC reads only the live site. Take this back and press Send on shayona-footwear.vercel.app.</Step>
    } else if (!panel.connected) {
      step2 = <Step state="bad" title="The office PC's WhatsApp is not connected"><button type="button" onClick={onLink} className="font-semibold text-primary underline underline-offset-2">Link it</button>; the photos go as soon as it is connected{inHours ? '' : ` and it is sending hours (${hourText(hours.from)}–${hourText(hours.to)})`}.</Step>
    } else if (!inHours) {
      step2 = <Step state="wait" title={`Waiting for sending hours: starts ${later}`}>The office PC sends only between {hourText(hours.from)} and {hourText(hours.to)} (Master → Settings). Nothing has gone yet.</Step>
    } else {
      step2 = <Step state="wait" title="Waiting for the office PC to start">Usually within a minute. If nothing changes in 5 minutes, check that the office PC is on and the sender window is open.</Step>
    }
    return (
      <div className="space-y-3 rounded-lg border-2 border-primary/40 bg-primary/5 p-3">
        <ol className="space-y-3">
          <Step state="done" title={`Asked at ${timeOnly(req.id)} by ${req.byName || 'someone'}`}>{n} photo{n === 1 ? '' : 's'} ({picksText(req.picks)}) to {to || 'no one chosen'}</Step>
          {step2}
          <Step state="todo" title="Sent">Shows here, with the time, when every photo has gone.</Step>
        </ol>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={onCheck}><RefreshCw className="h-4 w-4" />Check again</button>
          {!req.pickedAt && <button type="button" className={btn} disabled={busy != null} onClick={onCancel}>{busy === 'cancel' ? 'Taking back…' : 'Take back'}</button>}
        </div>
      </div>
    )
  }

  const n = countOf(picks)
  const noGroups = panel.settings.groups.length === 0
  return (
    <div className="space-y-3">
      {last
        ? <p className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <span><b>Last sent {when(last.at)}:</b> {last.photos} photo{last.photos === 1 ? '' : 's'} to {last.groups.join(', ') || '—'} ({KIND_TEXT[last.kind]}{last.byName ? `, asked by ${last.byName}` : ''}).</span>
          </p>
        : <p className="text-sm text-muted-foreground">Nothing has been sent from the office PC{panel.live ? '' : ' on this test site'} yet.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={primary} disabled={busy != null || n === 0 || !hasPicks(picks) || noGroups} onClick={onSend}>
          <Send className="h-4 w-4" />{busy === 'now' ? 'Asking…' : `Send ${n} photo${n === 1 ? '' : 's'} to ${noGroups ? 'the groups' : to} now`}
        </button>
        {noGroups && <span className="text-xs text-muted-foreground">Choose and save the groups or numbers first.</span>}
        {!noGroups && !inHours && <span className="text-xs text-muted-foreground">Outside sending hours ({hourText(hours.from)}–{hourText(hours.to)}): they will go {later}.</span>}
      </div>
    </div>
  )
}

// ── what will go: tick to choose, tap for the details ──────────────────────────

const rs = (v: number) => `₹${Math.round(v).toLocaleString('en-IN')}`

function Preview({ items, excluded, onToggle, onAll }: {
  items: StockPhotoItem[]; excluded: string[]; onToggle: (key: string) => void; onAll: (on: boolean) => void
}) {
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<StockPhotoItem | null>(null)
  const shown = all ? items : items.slice(0, 48)
  const out = new Set(excluded)
  const chosen = items.filter((i) => !out.has(i.key)).length
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Photos</h2>
        <span className="text-sm text-muted-foreground">{n(chosen)} of {n(items.length)} selected</span>
        <span className="ml-auto flex gap-2">
          <button type="button" className={btn} disabled={chosen === items.length} onClick={() => onAll(true)}><CheckCircle2 className="h-4 w-4" />Select all</button>
          <button type="button" className={btn} disabled={chosen === 0} onClick={() => onAll(false)}>Unselect all</button>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">Tap a photo for its stock by size and MRP. The tick chooses whether it is sent. Select all / Unselect all work on the photos shown by the choice above. Only the main photo of each article colour is sent.</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {shown.map((i) => {
          const r = i.ranges
          const sizes = [...new Set(r.flatMap((x) => x.inStock))]
          const arriving = [...new Set(r.flatMap((x) => x.arriving))]
          const mrps = [...new Set(r.map((x) => x.mrp).filter((m): m is number => m != null))]
          const old = r.flatMap((x) => x.oldMrp)
          const pairs = r.reduce((t, x) => t + x.stock.reduce((u, y) => u + y.pairs, 0), 0)
          const on = !out.has(i.key)
          return (
            <div key={i.key} className={`${card} relative overflow-hidden transition ${on ? 'ring-2 ring-primary' : 'opacity-60'}`}>
              <button type="button" role="checkbox" aria-checked={on} aria-label={`${on ? 'Unselect' : 'Select'} ${i.name} ${i.color}`} onClick={() => onToggle(i.key)}
                className={`absolute right-1.5 top-1.5 z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 shadow ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-white bg-black/30 text-transparent'}`}>
                <Check className="h-4 w-4" strokeWidth={3} />
              </button>
              {i.discountPct ? <span className="absolute left-1.5 top-1.5 z-10 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">{i.discountPct}% off</span> : null}
              <button type="button" className="block w-full text-left" onClick={() => setOpen(i)} aria-label={`Details of ${i.name} ${i.color}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={i.photo} alt="" loading="lazy" className="aspect-square w-full bg-white object-contain" />
                <div className="space-y-0.5 p-2 text-xs">
                  <p className="truncate font-semibold">{i.name}</p>
                  <p className="truncate text-muted-foreground">{i.color}</p>
                  <p>{mrps.length ? mrps.map((m) => rs(m)).join(' / ') : 'MRP on request'}{pairs ? <span className="text-muted-foreground"> · {n(pairs)} pairs</span> : null}</p>
                  {sizes.length > 0 && <p className="truncate">Sizes {sizes.join(' ')}</p>}
                  {arriving.length > 0 && <p className="truncate font-semibold text-amber-700">{sizes.length ? 'Arriving' : 'Arriving soon'} {arriving.join(' ')}</p>}
                  {old.map((o) => <p key={o.mrp} className="truncate font-semibold text-emerald-700">Old MRP {rs(o.mrp)}: {o.sizes.join(' ')}</p>)}
                </div>
              </button>
            </div>
          )
        })}
      </div>
      {!all && items.length > shown.length && <button type="button" className={btn} onClick={() => setAll(true)}>Show all {n(items.length)}</button>}
      {open && <Details item={open} on={!out.has(open.key)} onToggle={() => onToggle(open.key)} onClose={() => setOpen(null)} />}
    </section>
  )
}

/** One article colour: per code, pairs per size split by the MRP on their labels; arriving sizes. */
function Details({ item, on, onToggle, onClose }: { item: StockPhotoItem; on: boolean; onToggle: () => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <DialogKeys onClose={onClose} />
      <section role="dialog" aria-modal="true" aria-labelledby="sp-detail-h" onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-border bg-card shadow-2xl sm:rounded-2xl">
        <div className="relative bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.photo} alt={`${item.name} ${item.color}`} className="mx-auto max-h-72 w-full object-contain" />
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white"><X className="h-4 w-4" /></button>
          {item.discountPct ? <span className="absolute left-2 top-2 rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white">Extra {item.discountPct}% off</span> : null}
        </div>
        <div className="space-y-4 p-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 id="sp-detail-h" className="text-lg font-bold">{item.name}</h2>
              <p className="text-sm text-muted-foreground">{item.color}{item.division ? ` · ${item.division}` : ''}</p>
            </div>
            <button type="button" onClick={onToggle} className={on ? primary : btn}><Check className="h-4 w-4" />{on ? 'Selected' : 'Select'}</button>
          </div>
          {item.ranges.map((r) => <RangeStock key={r.code} r={r} />)}
        </div>
      </section>
    </div>
  )
}

function RangeStock({ r }: { r: StockPhotoItem['ranges'][number] }) {
  const latest = r.mrp
  // Columns: every label MRP seen in this code's stock, highest first; then pairs without a label MRP.
  const mrps = [...new Set(r.stock.flatMap((s) => s.byMrp.map((b) => b.mrp)))].sort((a, b) => b - a)
  const unknown = (s: StockPhotoItem['ranges'][number]['stock'][number]) => s.pairs - s.byMrp.reduce((t, b) => t + b.pairs, 0)
  const anyUnknown = r.stock.some((s) => unknown(s) > 0)
  const total = r.stock.reduce((t, s) => t + s.pairs, 0)
  const col = (m: number) => r.stock.reduce((t, s) => t + (s.byMrp.find((b) => b.mrp === m)?.pairs ?? 0), 0)
  const label = (m: number) => (latest != null && m < latest - 0.5 ? 'Old ' : latest != null && Math.abs(m - latest) <= 0.5 ? 'New ' : '') + rs(m)
  return (
    <div className="space-y-2 rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-semibold">{r.code}{r.segment ? <span className="font-normal text-muted-foreground"> · {r.segment}{r.type ? ` ${r.type}` : ''}</span> : null}</span>
        <span>Current MRP <b>{latest != null ? rs(latest) : 'not known'}</b></span>
      </div>
      {r.stock.length === 0
        ? <p className="text-sm text-muted-foreground">Nothing in stock.</p>
        : <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-1 pr-2 text-left font-medium">Size</th>
                  {mrps.map((m) => <th key={m} className={`px-2 py-1 text-right font-medium ${latest != null && m < latest - 0.5 ? 'text-emerald-600' : ''}`}>{label(m)}</th>)}
                  {anyUnknown && <th className="px-2 py-1 text-right font-medium" title="Hand-counted pairs: no label, so no MRP known">No label</th>}
                  <th className="py-1 pl-2 text-right font-medium">Pairs</th>
                </tr>
              </thead>
              <tbody>
                {r.stock.map((s) => (
                  <tr key={s.size} className="border-b border-border/50">
                    <td className="py-1 pr-2 font-semibold">{s.size}</td>
                    {mrps.map((m) => { const v = s.byMrp.find((b) => b.mrp === m)?.pairs ?? 0; return <td key={m} className={`px-2 py-1 text-right ${v && latest != null && m < latest - 0.5 ? 'font-semibold text-emerald-600' : ''}`}>{v || '·'}</td> })}
                    {anyUnknown && <td className="px-2 py-1 text-right text-muted-foreground">{unknown(s) || '·'}</td>}
                    <td className="py-1 pl-2 text-right font-semibold">{s.pairs}</td>
                  </tr>
                ))}
                <tr className="text-xs font-semibold">
                  <td className="py-1 pr-2">Total</td>
                  {mrps.map((m) => <td key={m} className="px-2 py-1 text-right">{col(m)}</td>)}
                  {anyUnknown && <td className="px-2 py-1 text-right">{r.stock.reduce((t, s) => t + unknown(s), 0)}</td>}
                  <td className="py-1 pl-2 text-right">{total}</td>
                </tr>
              </tbody>
            </table>
          </div>}
      {r.arriving.length > 0 && <p className="text-sm font-semibold text-amber-700">Arriving from Relaxo: {r.arriving.join('  ')}</p>}
    </div>
  )
}
