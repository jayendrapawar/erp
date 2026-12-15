'use client'

// Carton lists from Relaxo (owner, 14 Dec 2026; docs/architecture/carton-box-links.md).
// 1. Download our cartons for Relaxo. 2. Upload Relaxo's Excel (read first, then saved; no stock
// change). 3. The check: every listed box vs stock. 4. Admin applies the fixes, or removes a list.
// One request per action, no polling: the check reloads after a save / apply / remove or on Refresh.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, Download, RefreshCw, Upload, WifiOff } from 'lucide-react'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import { card, getJson, n } from '@/components/reports/shared'
import type { CartonListCheck, CheckCarton } from '@/lib/inventory/carton-lists'
import type { BoxState, Vec } from '@/lib/inventory/carton-fix-plan'
import type { ListProblem } from '@/lib/inventory/carton-list-read'
import { useOnline } from '@/lib/use-online'

const STATE_TEXT: Record<BoxState, string> = {
  inside: 'Inside',
  counted_twice: 'Counted twice (carton + box scan)',
  sold: 'Sold from carton stock',
  sold_hand: 'Sold — took hand-counted stock',
  sold_not_taken: 'Sold — stock not reduced',
  sold_counted_twice: 'Counted twice, then sold',
  received_twice: 'Also received on its own',
  on_bill: 'On a bill being made',
  not_in_master: 'Not in the article master',
}
const PROBLEM_STATES: BoxState[] = ['counted_twice', 'sold_hand', 'sold_not_taken', 'sold_counted_twice', 'received_twice', 'not_in_master']

type Filter = 'fix' | 'held' | 'notCounted' | 'fine' | 'all'

interface ReadSummary { boxes: number; cartons: number; repeats: number; problems: ListProblem[]; problemCount: number }
interface SaveResult { added: number; already: number; conflicts: Array<{ boxRaw: string; message: string }>; cartons: number }

const btn = 'flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50'
const primary = 'flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50'

const sign = (q: number) => (q > 0 ? `+${q}` : `−${Math.abs(q)}`)
function vecText(v: Vec): string {
  return [v.carton && `carton ${sign(v.carton)}`, v.scanned && `scanned ${sign(v.scanned)}`, v.unscanned && `hand-counted ${sign(v.unscanned)}`].filter(Boolean).join(', ')
}
const hasFix = (v: Vec) => Boolean(v.carton || v.scanned || v.unscanned)
const dayText = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }) : '')
const shortLabel = (raw: string) => raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '')

function kindOf(c: CheckCarton): Exclude<Filter, 'all'> {
  if (hasFix(c.pending)) return 'fix'
  if (!c.how) return 'notCounted'
  if (c.held || c.stockTooLow) return 'held'
  return 'fine'
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((j as { error?: string }).error || 'Could not save. Check the connection.')
  return j as T
}

export function CartonListsPage({ canFix }: { canFix: boolean }) {
  const online = useOnline()
  const [check, setCheck] = useState<CartonListCheck | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<Filter>('fix')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ReadSummary | null>(null)
  const [saved, setSaved] = useState<SaveResult | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const filterTouched = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const c = await getJson<CartonListCheck>('/api/carton-lists')
      setCheck(c)
      // Open on the first group that has something in it, unless the user chose one.
      if (!filterTouched.current) {
        const k = new Set(c.cartons.map(kindOf))
        setFilter(k.has('fix') ? 'fix' : k.has('held') ? 'held' : k.has('notCounted') ? 'notCounted' : 'all')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const counts = useMemo(() => {
    const m: Record<Filter, number> = { fix: 0, held: 0, notCounted: 0, fine: 0, all: 0 }
    for (const c of check?.cartons ?? []) { m[kindOf(c)]++; m.all++ }
    return m
  }, [check])
  const shown = useMemo(() => (check?.cartons ?? []).filter((c) => filter === 'all' || kindOf(c) === filter), [check, filter])

  async function readFile(f: File, save: boolean) {
    setBusy(save ? 'save' : 'read')
    setError('')
    setNotice('')
    try {
      const fd = new FormData()
      fd.set('file', f)
      fd.set('save', save ? '1' : '0')
      const res = await fetch('/api/carton-lists', { method: 'POST', body: fd })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((j as { error?: string }).error || 'Upload failed.')
      const r = j as { read: ReadSummary; saved: SaveResult | null }
      setPreview(r.read)
      if (save && r.saved) {
        setSaved(r.saved)
        setFile(null)
        setPreview(null)
        if (fileRef.current) fileRef.current.value = ''
        filterTouched.current = false
        await load()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed.')
    } finally {
      setBusy(null)
    }
  }

  async function apply() {
    if (!check) return
    const t = check.totals.pending
    if (!window.confirm(`Apply the fixes of ${check.totals.toFix} carton${check.totals.toFix === 1 ? '' : 's'} to stock?\n\n${vecText(t)} pairs.\n\nEach can be undone later with Remove list.`)) return
    setBusy('apply')
    setError('')
    try {
      const r = await postJson<{ movements: number; pairs: Vec; boxes: number; heldSkus: number }>('/api/carton-lists/fix', { action: 'apply' })
      setNotice(r.movements ? `Fixed: ${vecText(r.pairs)} pairs.${r.heldSkus ? ` ${r.heldSkus} size${r.heldSkus === 1 ? ' was' : 's were'} left out (stock too low) — check by hand.` : ''}` : 'Nothing to fix.')
      filterTouched.current = false
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply.')
    } finally {
      setBusy(null)
    }
  }

  async function remove(c: CheckCarton) {
    if (!window.confirm(`Remove Relaxo's box list of ${c.articleCode} ${c.colourCode} ${c.sizes}?\n\nIts ${c.listPairs} boxes are forgotten and any stock fix made from it is reversed. Upload the list again to bring it back.`)) return
    setBusy(`remove:${c.key}`)
    setError('')
    try {
      const r = await postJson<{ boxes: number; movements: number }>('/api/carton-lists/fix', { action: 'remove', cartonKey: c.key })
      setNotice(`List removed (${r.boxes} boxes${r.movements ? `, ${r.movements} stock fix${r.movements === 1 ? '' : 'es'} reversed` : ''}).`)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove.')
    } finally {
      setBusy(null)
    }
  }

  const t = check?.totals

  return (
    <div className="mx-auto max-w-5xl space-y-4 px-3 py-4 pb-28 sm:px-4 sm:py-6 md:pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link href="/dashboard" aria-label="Back to Stocktake report" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border hover:bg-muted">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <PageHeader title="Carton lists" subtitle="Relaxo's box list for each carton, compared with stock: boxes counted twice, sold boxes, wrong sizes." />
        </div>
        <PageNav />
      </div>

      {!online && <p className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"><WifiOff className="h-4 w-4 shrink-0" />No internet.</p>}
      {error && <p role="alert" className="rounded-lg bg-destructive/15 px-3 py-2 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm"><CheckCircle2 className="h-4 w-4 shrink-0" />{notice}</p>}

      <div className="grid gap-3 md:grid-cols-2">
        <section className={`${card} space-y-2 p-3`}>
          <h2 className="text-sm font-semibold">1. Send our cartons to Relaxo</h2>
          <p className="text-xs text-muted-foreground">Every carton counted in Stocktake or received, with its QR text. Relaxo fills in the boxes of each.</p>
          <div className="flex flex-wrap gap-2">
            <a href="/api/carton-lists?cartons=1&new=1" className={`${btn} ${online ? '' : 'pointer-events-none opacity-50'}`}><Download className="h-4 w-4" />Cartons without a list</a>
            <a href="/api/carton-lists?cartons=1" className={`${btn} ${online ? '' : 'pointer-events-none opacity-50'}`}><Download className="h-4 w-4" />All cartons</a>
          </div>
        </section>

        <section className={`${card} space-y-2 p-3`}>
          <h2 className="text-sm font-semibold">2. Upload Relaxo&apos;s file</h2>
          <p className="text-xs text-muted-foreground">Excel or CSV. It is read first; nothing is saved until you tap Save. Saving changes no stock.</p>
          <input ref={fileRef} type="file" accept=".xlsx,.csv,.txt,.xls" className="block w-full text-sm file:mr-2 file:rounded-lg file:border file:border-border file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-semibold"
            onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setPreview(null); setSaved(null); if (f) void readFile(f, false) }} />
          {busy === 'read' && <p className="text-sm text-muted-foreground">Reading…</p>}
          {preview && file && (
            <div className="space-y-2 rounded-lg border border-border p-2 text-sm">
              <p><b>{n(preview.boxes)}</b> boxes in <b>{n(preview.cartons)}</b> cartons{preview.repeats ? ` (${n(preview.repeats)} repeated rows ignored)` : ''}.</p>
              {preview.problemCount > 0 && <Problems title={`${n(preview.problemCount)} not used`} rows={preview.problems.map((p) => ({ a: p.where, b: shortLabel(p.text), c: p.message }))} />}
              <div className="flex gap-2">
                <button type="button" className={primary} disabled={!preview.boxes || busy != null || !online} onClick={() => void readFile(file, true)}>
                  <Upload className="h-4 w-4" />{busy === 'save' ? 'Saving…' : `Save ${n(preview.boxes)} boxes`}
                </button>
                <button type="button" className={btn} disabled={busy != null} onClick={() => { setFile(null); setPreview(null); if (fileRef.current) fileRef.current.value = '' }}>Cancel</button>
              </div>
            </div>
          )}
          {saved && (
            <div className="space-y-1 text-sm">
              <p>Saved {n(saved.added)} boxes of {n(saved.cartons)} cartons{saved.already ? `; ${n(saved.already)} were already saved` : ''}.</p>
              {saved.conflicts.length > 0 && <Problems title={`${n(saved.conflicts.length)} boxes already in another carton`} rows={saved.conflicts.map((c) => ({ a: shortLabel(c.boxRaw), b: '', c: c.message }))} />}
            </div>
          )}
        </section>
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">3. Check</h2>
          <button type="button" onClick={() => void load()} disabled={loading || !online} aria-label="Refresh" className={`${btn} ml-auto`}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /><span className="hidden sm:inline">Refresh</span>
          </button>
        </div>

        {t && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="Cartons with a list" value={n(t.cartons)} hint={`${n(t.boxes)} boxes`} />
            <Tile label="To fix" value={n(t.toFix)} tone={t.toFix ? 'amber' : undefined} hint={hasFix(t.pending) ? vecText(t.pending) : 'nothing'} />
            <Tile label="Check by hand" value={n(t.held)} tone={t.held ? 'red' : undefined} />
            <Tile label="Not counted" value={n(t.notCounted)} hint="list, but no carton in stock" />
          </div>
        )}

        {t && hasFix(t.pending) && (
          <div className={`${card} flex flex-wrap items-center gap-3 border-amber-500/40 p-3`}>
            <p className="min-w-0 flex-1 text-sm">
              <b>{n(t.toFix)}</b> carton{t.toFix === 1 ? '' : 's'} to fix: <b>{vecText(t.pending)}</b> pairs.
              {!canFix && <span className="text-muted-foreground"> Only an admin can apply.</span>}
            </p>
            {canFix && <button type="button" className={primary} disabled={busy != null || !online} onClick={() => void apply()}>{busy === 'apply' ? 'Applying…' : 'Apply fixes'}</button>}
          </div>
        )}

        {check && check.cartons.length > 0 && (
          <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
            {([['fix', 'To fix'], ['held', 'Check by hand'], ['notCounted', 'Not counted'], ['fine', 'All right'], ['all', 'All']] as const).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => { filterTouched.current = true; setFilter(k) }}
                className={`h-9 rounded-full border px-3 text-sm ${filter === k ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border bg-card hover:bg-muted'}`}>
                {label} <span className="text-muted-foreground">{counts[k]}</span>
              </button>
            ))}
          </div>
        )}

        {loading && !check && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
        {check && check.cartons.length === 0 && <p className={`${card} p-6 text-center text-sm text-muted-foreground`}>No lists yet. Send the cartons to Relaxo, then upload the file they send back.</p>}
        {check && check.cartons.length > 0 && shown.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Nothing here.</p>}

        <ul className="space-y-2">
          {shown.map((c) => (
            <CartonCard key={c.key} c={c} canFix={canFix} busy={busy === `remove:${c.key}`} disabled={busy != null || !online} onRemove={() => void remove(c)} />
          ))}
        </ul>
      </section>
    </div>
  )
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'amber' | 'red' }) {
  const color = tone === 'amber' ? 'text-amber-500' : tone === 'red' ? 'text-red-500' : ''
  return (
    <div className={`${card} p-3`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-xl font-semibold tabular-nums ${color}`}>{value}</p>
      {hint && <p className="truncate text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Problems({ title, rows }: { title: string; rows: Array<{ a: string; b: string; c: string }> }) {
  return (
    <details className="rounded-lg border border-amber-500/40 bg-amber-500/5">
      <summary className="cursor-pointer px-2 py-1.5 text-sm font-semibold">{title}</summary>
      <ul className="max-h-64 divide-y divide-border overflow-auto text-xs">
        {rows.map((r, i) => (
          <li key={i} className="px-2 py-1.5">
            <span className="font-semibold">{r.a}</span>{r.b && <span className="break-all font-mono text-muted-foreground" data-no-translate> {r.b}</span>}
            <span className="block">{r.c}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function CartonCard({ c, canFix, busy, disabled, onRemove }: { c: CheckCarton; canFix: boolean; busy: boolean; disabled: boolean; onRemove: () => void }) {
  const [open, setOpen] = useState(false)
  const kind = kindOf(c)
  const border = kind === 'fix' ? 'border-amber-500/50' : kind === 'held' ? 'border-red-500/50' : ''
  const stateLine = (Object.entries(c.states) as Array<[BoxState, number]>)
    .sort(([a], [b]) => Number(PROBLEM_STATES.includes(b)) - Number(PROBLEM_STATES.includes(a)))
    .map(([s, q]) => `${q} ${STATE_TEXT[s].toLowerCase()}`).join(' · ')
  return (
    <li className={`${card} ${border} p-3`}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-semibold" data-no-translate>
            {c.articleCode} {c.colourCode} {c.sizes && <span className="text-muted-foreground">· {c.sizes}</span>}
            {c.articleName && <span className="ml-1 text-sm font-normal text-muted-foreground">{c.articleName}</span>}
          </p>
          <p className="text-xs text-muted-foreground">
            {c.how ? `${c.how === 'stocktake' ? 'Stocktake' : 'Received'} ${dayText(c.at)} · ${c.by || '—'} · counted ${c.countedPairs} pairs` : 'This carton was never counted or received'}
            {' · '}Relaxo: {c.listPairs} boxes
          </p>
          <p className="mt-1 text-sm">{stateLine}</p>
          {c.held && c.how && <p className="mt-1 flex items-start gap-1.5 text-sm text-red-500"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{c.held}</p>}
          {c.stockTooLow && <p className="mt-1 flex items-start gap-1.5 text-sm text-red-500"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Stock of a size is already too low for this fix: left out. Check by hand.</p>}
          {hasFix(c.pending) && <p className="mt-1 text-sm font-semibold text-amber-500">Fix: {vecText(c.pending)}</p>}
          {c.sizeRows.length > 0 && (
            <p className="mt-1 text-sm">Sizes — {c.sizeRows.map((s) => `size ${s.size}: counted ${s.counted}, Relaxo ${s.list}`).join(' · ')}</p>
          )}
        </div>
        <div className="flex gap-1.5">
          {c.boxes.length > 0 && (
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={btn}>
              Boxes <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          )}
          {canFix && <button type="button" onClick={onRemove} disabled={disabled} className={btn}>{busy ? 'Removing…' : 'Remove list'}</button>}
        </div>
      </div>
      {open && (
        <ul className="mt-2 divide-y divide-border rounded-lg border border-border text-xs">
          {c.boxes.map((b) => (
            <li key={b.raw} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 py-1.5">
              <span className="font-semibold">Size {b.size}</span>
              <span>{STATE_TEXT[b.state]}</span>
              {hasFix(b.pending) && <span className="text-amber-500">fix {vecText(b.pending)}</span>}
              <span className="w-full break-all font-mono text-muted-foreground" data-no-translate>{shortLabel(b.raw)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}
