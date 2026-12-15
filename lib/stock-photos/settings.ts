// Stock photos to WhatsApp groups from the office PC (owner, 15 Dec 2026; docs/architecture/stock-photos.md).
// Server only. Kept in app_settings (migration 0009), so no new table:
//
//   stockPhotos.settings  { groups, auto, everyDays, autoPicks, newArrivals, perDay } — admin
//   stockPhotos.request   { id, picks, byName, pickedAt }: "Send to groups now" pressed; pickedAt = the
//                         PC fetched its photos (it is sending); gone once sent
//   stockPhotos.runs      { fullAt, newAt }: when the PC last finished the full list / new arrivals
//   stockPhotos.last      { at, kind, photos, groups, byName }: what the PC last finished (the screen shows it)
//   stockPhotos.snapshot  { items: key → what that photo showed when sent } (new arrivals compare to it)
//
// The PC learns what is due inside the outbox call it already makes (lib/payments/whatsapp.ts), so
// nothing polls: it looks at start, at the start of sending hours, at 15:00 and on a wake email.

import { sql } from 'drizzle-orm'
import type { Actor, Db, DbOrTx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { SETTING_MESSAGES, SETTING_WA_STATUS, normalizeMessageSettings } from '@/lib/settings/messages'
import { buildStockPhotoList } from './list'
export type { WaGroup } from './model'
import {
  ALL_PICKS, cardLayout, cleanGroups, cleanPicks, hasPicks, isNewOrChanged, matchesPicks, sigOf,
  type CardLayout, type PhotoPicks, type SentSig, type StockPhotoItem, type WaGroup,
} from './model'

export const SETTING_PHOTOS = 'stockPhotos.settings'
export const SETTING_PHOTOS_REQUEST = 'stockPhotos.request'
export const SETTING_PHOTOS_RUNS = 'stockPhotos.runs'
export const SETTING_PHOTOS_SNAPSHOT = 'stockPhotos.snapshot'
export const SETTING_PHOTOS_LAST = 'stockPhotos.last'

/** New arrivals are looked for at most this often (the PC looks at 9:00, 15:00 and on wake emails). */
export const NEW_CHECK_GAP_HOURS = 3
export const PER_DAY_MAX = 3000

export interface PhotoSettings {
  /** The WhatsApp groups that get the photos (the shop number must be in them). */
  groups: WaGroup[]
  /** Send the full list (autoPicks) every `everyDays` days. */
  auto: boolean
  everyDays: number
  autoPicks: PhotoPicks
  /** Between full lists: send only new arrivals and items back in stock. */
  newArrivals: boolean
  /** At most this many photo messages a day (each group counts); the rest go the next day. */
  perDay: number
}

export function defaultPhotoSettings(): PhotoSettings {
  return { groups: [], auto: false, everyDays: 3, autoPicks: ALL_PICKS, newArrivals: false, perDay: 800 }
}

export function normalizePhotoSettings(v: unknown): PhotoSettings {
  const d = defaultPhotoSettings()
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const every = Number(x.everyDays), per = Number(x.perDay)
  return {
    groups: cleanGroups(x.groups).slice(0, 10),
    auto: x.auto === true,
    everyDays: Number.isInteger(every) && every >= 1 && every <= 30 ? every : d.everyDays,
    autoPicks: x.autoPicks ? cleanPicks(x.autoPicks) : d.autoPicks,
    newArrivals: x.newArrivals === true,
    perDay: Number.isInteger(per) && per >= 10 && per <= PER_DAY_MAX ? per : d.perDay,
  }
}

/** What an admin chose, checked. Throws a plain message. */
export function cleanPhotoSettings(raw: unknown): PhotoSettings {
  const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const s = normalizePhotoSettings(raw)
  const every = Number(x.everyDays), per = Number(x.perDay)
  if (!Number.isInteger(every) || every < 1 || every > 30) throw new Error('"Every … days" must be 1 to 30.')
  if (!Number.isInteger(per) || per < 10 || per > PER_DAY_MAX) throw new Error(`Photos a day must be 10 to ${PER_DAY_MAX}.`)
  if (cleanGroups(x.groups).length > 10) throw new Error('Choose at most 10 groups or numbers.')
  if ((s.auto || s.newArrivals) && s.groups.length === 0) throw new Error('Choose the WhatsApp groups or numbers first.')
  if (s.auto && !hasPicks(s.autoPicks)) throw new Error('Tick what the automatic list sends.')
  return s
}

/** pickedAt: when the office PC fetched the photos of this request (it is sending them). */
export interface PhotoRequest { id: string; picks: PhotoPicks; byName: string; pickedAt?: string | null }
export interface PhotoRuns { fullAt: string | null; newAt: string | null }
/** The run the office PC finished last: when, which kind, how many photos, to whom, asked by whom. */
export interface PhotoLast { at: string; kind: DueKind; photos: number; groups: string[]; byName: string | null }

export type DueKind = 'manual' | 'full' | 'new'
export interface PhotoDue { kind: DueKind; id: string; perDay: number }

/**
 * Every run due now, most urgent first: a pressed "Send now", then the full list when `everyDays`
 * have passed, else new arrivals at most every NEW_CHECK_GAP_HOURS. A run keeps its id until it is
 * finished, so the PC can stop (daily limit, end of sending hours) and carry on the next day.
 */
export function photoDues(s: PhotoSettings, runs: PhotoRuns, request: PhotoRequest | null, now = Date.now()): PhotoDue[] {
  if (s.groups.length === 0) return []
  const out: PhotoDue[] = []
  if (request?.id) out.push({ kind: 'manual', id: `manual:${request.id}`, perDay: s.perDay })
  const ms = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0)
  // An hour of slack, so "every 3 days" at 9:00 is not pushed to the next morning by a late finish.
  const full = s.auto && hasPicks(s.autoPicks) && now - ms(runs.fullAt) >= s.everyDays * 86_400_000 - 3_600_000
  if (full) out.push({ kind: 'full', id: `full:${runs.fullAt ?? 'first'}`, perDay: s.perDay })
  const last = Math.max(ms(runs.fullAt), ms(runs.newAt))
  if (!full && s.newArrivals && now - last >= NEW_CHECK_GAP_HOURS * 3_600_000) {
    out.push({ kind: 'new', id: `new:${runs.newAt ?? runs.fullAt ?? 'first'}`, perDay: s.perDay })
  }
  return out
}

/** What the PC should send next (null = nothing). */
export const photoDue = (s: PhotoSettings, runs: PhotoRuns, request: PhotoRequest | null, now = Date.now()): PhotoDue | null =>
  photoDues(s, runs, request, now)[0] ?? null

/** The SQL bits the outbox query adds (3 small sub-selects, no extra query). */
export const PHOTO_DUE_COLUMNS = sql`
  (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS}) AS "photoSettings",
  (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_RUNS}) AS "photoRuns",
  (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_REQUEST}) AS "photoRequest"`

export function cleanRuns(v: unknown): PhotoRuns {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const iso = (t: unknown) => (typeof t === 'string' && !Number.isNaN(Date.parse(t)) ? t : null)
  return { fullAt: iso(x.fullAt), newAt: iso(x.newAt) }
}

export function cleanRequest(v: unknown): PhotoRequest | null {
  const x = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null
  if (!x?.id) return null
  const picked = typeof x.pickedAt === 'string' && !Number.isNaN(Date.parse(x.pickedAt)) ? x.pickedAt : null
  return { id: String(x.id).slice(0, 40), picks: cleanPicks(x.picks), byName: String(x.byName ?? '').slice(0, 80), pickedAt: picked }
}

export function cleanLast(v: unknown): PhotoLast | null {
  const x = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null
  if (!x || typeof x.at !== 'string' || Number.isNaN(Date.parse(x.at))) return null
  const kind = (['manual', 'full', 'new'] as const).find((k) => k === x.kind) ?? 'manual'
  return {
    at: x.at, kind, photos: Math.max(0, Math.floor(Number(x.photos) || 0)),
    groups: Array.isArray(x.groups) ? x.groups.slice(0, 10).map((g) => String(g).slice(0, 80)) : [],
    byName: typeof x.byName === 'string' ? x.byName.slice(0, 80) : null,
  }
}

// ── the screen ──────────────────────────────────────────────────────────────────

export interface PhotoPanel {
  settings: PhotoSettings
  /** Groups the office PC's WhatsApp is in (it reports them when it connects). */
  available: WaGroup[]
  connected: boolean
  /** When the office PC last reported its WhatsApp state to this site (null = never). */
  heardAt: string | null
  /** The PC's sending hours, India time (Master → Settings): from:00 up to to:00. */
  hours: { from: number; to: number }
  runs: PhotoRuns
  request: PhotoRequest | null
  /** What the PC finished last (null = nothing yet on this site). */
  last: PhotoLast | null
  savedByName: string | null
  savedAt: string | null
  /** This site uses the LIVE database (the only one the office PC reads). Set by the action. */
  live: boolean
}

/** The office-PC part of the Stock photos screen. 1 query. */
export async function loadPhotoPanel(db: DbOrTx): Promise<Omit<PhotoPanel, 'live'>> {
  const r = (await db.execute<{ settings: unknown; savedByName: string | null; savedAt: string | null; status: unknown; runs: unknown; request: unknown; last: unknown; messages: unknown }>(sql`
    SELECT s.value AS settings, s."updatedByName" AS "savedByName", s."updatedAt" AS "savedAt",
           (SELECT value FROM app_settings WHERE key = ${SETTING_WA_STATUS}) AS status,
           (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_RUNS}) AS runs,
           (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_REQUEST}) AS request,
           (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_LAST}) AS last,
           (SELECT value FROM app_settings WHERE key = ${SETTING_MESSAGES}) AS messages
    FROM (SELECT 1) one LEFT JOIN app_settings s ON s.key = ${SETTING_PHOTOS}`)).rows[0]
  const st = (r.status ?? {}) as { state?: string; groups?: unknown; at?: unknown }
  const m = normalizeMessageSettings(r.messages)
  return {
    settings: normalizePhotoSettings(r.settings),
    available: cleanGroups(st.groups),
    connected: st.state === 'connected',
    heardAt: typeof st.at === 'string' && !Number.isNaN(Date.parse(st.at)) ? new Date(st.at).toISOString() : null,
    hours: { from: m.sendFrom, to: m.sendTo },
    runs: cleanRuns(r.runs),
    request: cleanRequest(r.request),
    last: cleanLast(r.last),
    savedByName: r.savedByName,
    savedAt: r.savedAt ? new Date(r.savedAt).toISOString() : null,
  }
}

/** The PC fetched the photos of a "Send now": note when (once), so the screen can say it is sending. 1 statement. */
export async function markPhotoRequestPicked(db: DbOrTx, runId: string): Promise<void> {
  if (!runId.startsWith('manual:')) return
  await db.execute(sql`
    UPDATE app_settings SET value = value || jsonb_build_object('pickedAt', now())
    WHERE key = ${SETTING_PHOTOS_REQUEST} AND value->>'id' = ${runId.slice('manual:'.length)} AND NOT (value ? 'pickedAt')`)
}

async function put(tx: DbOrTx, key: string, value: unknown, actor: Actor | null) {
  await tx.execute(sql`
    INSERT INTO app_settings (key, value, "updatedBy", "updatedByName", "updatedAt")
    VALUES (${key}, ${JSON.stringify(value)}::jsonb, ${actor?.id ?? null}, ${actor?.name ?? 'Office PC'}, now())
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedBy" = excluded."updatedBy", "updatedByName" = excluded."updatedByName", "updatedAt" = now()`)
}

/** Save the office-PC settings. 1 transaction (lock, write, audit). */
export async function savePhotoSettings(db: Db, actor: Actor, raw: unknown): Promise<PhotoSettings> {
  const next = cleanPhotoSettings(raw)
  await db.transaction(async (tx) => {
    const before = (await tx.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS} FOR UPDATE`)).rows[0]?.value ?? null
    await put(tx, SETTING_PHOTOS, next, actor)
    await audit(tx, { actor, action: 'setting.changed', entityType: 'app_setting', entityId: SETTING_PHOTOS, before: before as Record<string, unknown> | null, after: { ...next } })
  })
  return next
}

/** "Send to groups now": the PC sends these ticks next. A newer press replaces a waiting one. 1 transaction. */
export async function requestPhotoSend(db: Db, actor: Actor, rawPicks: unknown): Promise<PhotoRequest> {
  const picks = cleanPicks(rawPicks)
  if (!hasPicks(picks)) throw new Error('Tick what to send.')
  const req: PhotoRequest = { id: new Date().toISOString(), picks, byName: actor.name }
  await db.transaction(async (tx) => {
    const s = normalizePhotoSettings((await tx.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS}`)).rows[0]?.value)
    if (s.groups.length === 0) throw new Error('Choose the WhatsApp groups or numbers first (Office PC below).')
    await put(tx, SETTING_PHOTOS_REQUEST, req, actor)
    await audit(tx, { actor, action: 'stock_photos.requested', entityType: 'app_setting', entityId: SETTING_PHOTOS_REQUEST, after: { ...req } })
  })
  return req
}

/** Take back a waiting "Send now" (not what the PC already sent). 1 statement. */
export async function cancelPhotoRequest(db: Db, actor: Actor): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM app_settings WHERE key = ${SETTING_PHOTOS_REQUEST}`)
    await audit(tx, { actor, action: 'stock_photos.request_cancelled', entityType: 'app_setting', entityId: SETTING_PHOTOS_REQUEST })
  })
}

// ── the office PC ───────────────────────────────────────────────────────────────

export interface PhotoRunItem { key: string; sig: SentSig; photo: string; layout: CardLayout }
export interface PhotoRun { id: string; kind: DueKind; groups: WaGroup[]; items: PhotoRunItem[]; perDay: number }

async function loadAll(db: DbOrTx) {
  const r = (await db.execute<{ settings: unknown; runs: unknown; request: unknown; snapshot: unknown }>(sql`
    SELECT (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS}) AS settings,
           (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_RUNS}) AS runs,
           (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_REQUEST}) AS request,
           (SELECT value FROM app_settings WHERE key = ${SETTING_PHOTOS_SNAPSHOT}) AS snapshot`)).rows[0]
  const snap = ((r.snapshot as { items?: Record<string, SentSig> } | null)?.items ?? null)
  return { settings: normalizePhotoSettings(r.settings), runs: cleanRuns(r.runs), request: cleanRequest(r.request), snapshot: snap }
}

/**
 * The photos of what is due now (null = nothing due, or a different run than the PC asked for).
 * New arrivals with no snapshot yet send nothing: the first look only notes what is there
 * (baseline), so the groups are not flooded. 3 queries (settings; list + discounts in parallel).
 */
export async function photoRun(db: DbOrTx, askedId: string): Promise<PhotoRun | null> {
  const [all, items] = await Promise.all([loadAll(db), buildStockPhotoList(db)])
  const due = photoDues(all.settings, all.runs, all.request).find((d) => d.id === askedId)
  if (!due) return null
  let chosen: StockPhotoItem[]
  if (due.kind === 'manual') chosen = items.filter((i) => matchesPicks(i, all.request!.picks))
  else if (due.kind === 'full') chosen = items.filter((i) => matchesPicks(i, all.settings.autoPicks))
  else if (!all.snapshot) chosen = []
  else {
    const scope = all.settings.auto ? all.settings.autoPicks : ALL_PICKS
    chosen = items.filter((i) => matchesPicks(i, scope) && isNewOrChanged(i, all.snapshot![i.key]))
  }
  return {
    id: due.id, kind: due.kind, groups: all.settings.groups, perDay: due.perDay,
    items: chosen.map((i) => ({ key: i.key, sig: sigOf(i), photo: i.photo, layout: cardLayout(i) })),
  }
}

/**
 * The PC finished a run: remember what each sent photo showed, forget photos no longer in stock or
 * on order (so they count as new when they come back), mark the time, clear a "Send now". Only the
 * run that is still due counts (a second answer changes nothing). 1 query + 1 transaction.
 */
export async function finishPhotoRun(db: Db, askedId: string, sent: Array<{ key: string; sig: SentSig }>): Promise<boolean> {
  const [all, items] = await Promise.all([loadAll(db), buildStockPhotoList(db)])
  const due = photoDues(all.settings, all.runs, all.request).find((x) => x.id === askedId)
  if (!due) return false
  const now = new Date().toISOString()
  const present = new Set(items.map((i) => i.key))
  const snap: Record<string, SentSig> = {}
  for (const [k, v] of Object.entries(all.snapshot ?? {})) if (present.has(k)) snap[k] = v
  if (due.kind === 'new' && !all.snapshot) for (const i of items) snap[i.key] = sigOf(i) // baseline
  for (const s of sent.slice(0, 20_000)) {
    if (!present.has(s.key)) continue
    const arr = (v: unknown) => (Array.isArray(v) ? v.slice(0, 60) : [])
    snap[s.key] = { s: arr(s.sig?.s).map(String), o: arr(s.sig?.o).map(String), m: arr(s.sig?.m).map(Number).filter(Number.isFinite) }
  }
  const runs: PhotoRuns = { ...all.runs, ...(due.kind === 'full' ? { fullAt: now } : due.kind === 'new' ? { newAt: now } : {}) }
  await db.transaction(async (tx) => {
    await put(tx, SETTING_PHOTOS_SNAPSHOT, { items: snap }, null)
    await put(tx, SETTING_PHOTOS_RUNS, runs, null)
    if (due.kind === 'manual') await tx.execute(sql`DELETE FROM app_settings WHERE key = ${SETTING_PHOTOS_REQUEST} AND value->>'id' = ${all.request!.id}`)
    // What the screen shows as "Last sent" (a new-arrivals look that found nothing keeps the earlier one).
    if (due.kind === 'manual' || sent.length) {
      const last: PhotoLast = { at: now, kind: due.kind, photos: sent.length, groups: all.settings.groups.map((g) => g.name), byName: due.kind === 'manual' ? all.request!.byName : null }
      await put(tx, SETTING_PHOTOS_LAST, last, null)
    }
    if (sent.length) await audit(tx, { actor: null, action: 'stock_photos.sent', entityType: 'app_setting', entityId: SETTING_PHOTOS_RUNS, after: { kind: due.kind, photos: sent.length, groups: all.settings.groups.map((g) => g.name) } })
  })
  return true
}
