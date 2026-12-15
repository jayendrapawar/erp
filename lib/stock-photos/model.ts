// WhatsApp stock photos (owner, 15 Dec 2026; docs/architecture/stock-photos.md). Pure: used by the
// server (list, office-PC runs), the phone screen and the tests.
//
// One photo = one article name + colour (as in the shop; its MAIN photo only), with a strip printed
// under it: name, colour, MRP, the sizes in stock, the sizes still to come on an open Relaxo bill
// ("Arriving") and stock still carrying an older, lower MRP ("Old MRP ₹299: 6 7"). Only article
// colours with a photo and with stock or pairs on order appear. Pairs on order only = "ARRIVING
// SOON". Extra discount (Master → Shop) = a red "EXTRA n% OFF".

export const SEGMENT_ORDER = ['Gents', 'Ladies', 'Kids', 'Baby']

/** One article code of the photo (its size range has its own MRP). */
export interface StockPhotoRange {
  code: string
  segment: string | null
  type: string | null
  /** Latest MRP (lib/shop/latest-mrp.ts). */
  mrp: number | null
  /** Sizes with pairs in stock, in size order. */
  inStock: string[]
  /** Sizes only on an open Relaxo bill (not in stock), in size order. */
  arriving: string[]
  /** Stock whose box / carton label shows an MRP below the latest one: per old MRP, its sizes. */
  oldMrp: Array<{ mrp: number; sizes: string[] }>
  /**
   * Pairs in stock per size (sizes with stock, in size order), split by the MRP printed on their
   * box / carton labels, highest first. pairs − the sum of byMrp = pairs with no label MRP (hand counts).
   */
  stock: Array<{ size: string; pairs: number; byMrp: Array<{ mrp: number; pairs: number }> }>
}

export interface StockPhotoItem {
  /** Article name + colour (lib/shop/store-model productKey). */
  key: string
  name: string
  color: string
  division: string | null
  photo: string
  photoW: number | null
  photoH: number | null
  ranges: StockPhotoRange[]
  discountPct: number | null
}

/**
 * What to send: one quick choice, narrowed by division / Gents-Ladies / type (empty = any), minus
 * photos left out by hand. Segment and type must hold for the same size range (Gents + Shoes = men's
 * shoes, not a ladies' shoe that also has a gents sandal code).
 */
export type PhotoShow = 'all' | 'discounted' | 'oldMrp' | 'arriving'
export interface PhotoPicks {
  show: PhotoShow
  divisions: string[]
  segments: string[]
  types: string[]
  /** Photo keys left out by hand. */
  exclude: string[]
}

export const SHOWS: Array<{ value: PhotoShow; label: string; hint: string }> = [
  { value: 'all', label: 'Everything', hint: 'in stock or arriving' },
  { value: 'discounted', label: 'Discounted', hint: 'extra discount in the shop' },
  { value: 'oldMrp', label: 'Old MRP', hint: 'stock at a lower, older MRP' },
  { value: 'arriving', label: 'Arriving soon', hint: 'only on Relaxo order' },
]

export const ALL_PICKS: PhotoPicks = { show: 'all', divisions: [], segments: [], types: [], exclude: [] }
/** Kept for callers of the first version: "nothing chosen" is now simply Everything. */
export const NO_PICKS = ALL_PICKS

export function cleanPicks(v: unknown): PhotoPicks {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const list = (a: unknown, max = 60) => (Array.isArray(a) ? [...new Set(a.map((s) => String(s ?? '').trim().slice(0, 200)).filter(Boolean))].slice(0, max) : [])
  const show = SHOWS.some((s) => s.value === x.show) ? (x.show as PhotoShow) : 'all'
  return { show, divisions: list(x.divisions), segments: list(x.segments), types: list(x.types), exclude: list(x.exclude, 2000) }
}

/** Something can be sent (the choice is never empty by itself; only leaving everything out empties it). */
export const hasPicks = (p: PhotoPicks) => Boolean(p)

const inStock = (i: StockPhotoItem) => i.ranges.some((r) => r.inStock.length > 0)

function showMatches(i: StockPhotoItem, show: PhotoShow): boolean {
  if (show === 'discounted') return Boolean(i.discountPct)
  if (show === 'oldMrp') return i.ranges.some((r) => r.oldMrp.length > 0)
  if (show === 'arriving') return !inStock(i)
  return true
}

function narrowMatches(i: StockPhotoItem, p: Pick<PhotoPicks, 'divisions' | 'segments' | 'types'>): boolean {
  if (p.divisions.length && !(i.division && p.divisions.includes(i.division))) return false
  if (!p.segments.length && !p.types.length) return true
  return i.ranges.some((r) => (!p.segments.length || (r.segment != null && p.segments.includes(r.segment)))
    && (!p.types.length || (r.type != null && p.types.includes(r.type))))
}

export function matchesPicks(item: StockPhotoItem, p: PhotoPicks): boolean {
  return showMatches(item, p.show) && narrowMatches(item, p) && !p.exclude.includes(item.key)
}

export const pickItems = (items: StockPhotoItem[], p: PhotoPicks) => {
  const out = new Set(p.exclude)
  return items.filter((i) => !out.has(i.key) && showMatches(i, p.show) && narrowMatches(i, p))
}

/** Short words for a choice: "Everything", "Old MRP · Sparx · Gents · Shoes (2 left out)". */
export function picksText(p: PhotoPicks): string {
  const parts = [SHOWS.find((s) => s.value === p.show)?.label ?? 'Everything', ...p.divisions, ...p.segments, ...p.types]
  return parts.join(' · ') + (p.exclude.length ? ` (${p.exclude.length} left out)` : '')
}

export interface Facet { name: string; count: number }
export interface PickMenu {
  /** Per quick choice: photos it gives with the current narrowing. */
  shows: Record<PhotoShow, number>
  /** Per chip: photos with that chip added (the other groups' chips kept). */
  divisions: Facet[]
  segments: Facet[]
  types: Facet[]
  /** Photos without a shop type (Master → Shop → Types): no Type chip reaches them. */
  noType: number
}

const segRank = (s: string) => (SEGMENT_ORDER.indexOf(s) + 1) || 99

/** The choices with live counts (faceted: each group counted as if its own chips were empty). */
export function pickMenu(items: StockPhotoItem[], p: PhotoPicks = ALL_PICKS): PickMenu {
  const shown = items.filter((i) => showMatches(i, p.show))
  const count = (list: StockPhotoItem[], over: Partial<PhotoPicks>) => list.filter((i) => narrowMatches(i, { ...p, ...over })).length
  const values = (f: (i: StockPhotoItem) => Array<string | null>) => [...new Set(items.flatMap((i) => f(i)).filter((v): v is string => !!v))]
  const facet = (names: string[], key: 'divisions' | 'segments' | 'types') =>
    names.map((name) => ({ name, count: count(shown, { [key]: [name] }) }))
  return {
    shows: Object.fromEntries(SHOWS.map((s) => [s.value, count(items.filter((i) => showMatches(i, s.value)), {})])) as Record<PhotoShow, number>,
    divisions: facet(values((i) => [i.division]).sort((a, b) => a.localeCompare(b)), 'divisions'),
    segments: facet(values((i) => i.ranges.map((r) => r.segment)).sort((a, b) => segRank(a) - segRank(b) || a.localeCompare(b)), 'segments'),
    types: facet(values((i) => i.ranges.map((r) => r.type)).sort((a, b) => a.localeCompare(b)), 'types'),
    noType: items.filter((i) => !i.ranges.some((r) => r.type)).length,
  }
}

// ── WhatsApp groups (the office PC reports the ones its number is in) ────────────

/**
 * Where the photos go: a WhatsApp group ("…@g.us", the shop number must be in it) or a person's chat
 * by mobile ("91XXXXXXXXXX@s.whatsapp.net"; owner, 15 Dec 2026: "any group or phone no.").
 */
export interface WaGroup { id: string; name: string }

const GROUP_ID = /^[\d-]{5,40}@g\.us$/
const PERSON_ID = /^91[6-9]\d{9}@s\.whatsapp\.net$/

export const isGroupId = (id: string) => GROUP_ID.test(id)

/** A typed Indian mobile ("+91 96625 81704", "09662581704") as a chat to send to, or null. */
export function phoneTarget(text: string): WaGroup | null {
  let d = String(text ?? '').replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (!/^[6-9]\d{9}$/.test(d)) return null
  return { id: `91${d}@s.whatsapp.net`, name: `+91 ${d.slice(0, 5)} ${d.slice(5)}` }
}

export function cleanGroups(v: unknown): WaGroup[] {
  if (!Array.isArray(v)) return []
  const out: WaGroup[] = []
  for (const g of v.slice(0, 300)) {
    const id = String((g as WaGroup)?.id ?? '').trim()
    if (!(GROUP_ID.test(id) || PERSON_ID.test(id)) || out.some((x) => x.id === id)) continue
    out.push({ id, name: String((g as WaGroup)?.name ?? '').trim().slice(0, 100) || id })
  }
  return out
}

// ── what was sent (new arrivals / back in stock) ────────────────────────────────

/** What a photo showed when it was last sent to the groups. */
export interface SentSig { s: string[]; o: string[]; m: number[] }

export function sigOf(item: StockPhotoItem): SentSig {
  const s = new Set<string>(), o = new Set<string>(), m = new Set<number>()
  for (const r of item.ranges) {
    r.inStock.forEach((x) => s.add(x))
    r.arriving.forEach((x) => o.add(x))
    if (r.mrp != null) m.add(r.mrp)
  }
  return { s: [...s].sort(), o: [...o].sort(), m: [...m].sort((a, b) => a - b) }
}

/**
 * Worth sending again as "new": never sent (or gone since), a size came into stock, a size newly on
 * order, or the MRP changed. A size selling out is not news.
 */
export function isNewOrChanged(item: StockPhotoItem, before: SentSig | undefined): boolean {
  if (!before) return true
  const now = sigOf(item)
  const had = new Set(before.s)
  const known = new Set([...before.s, ...before.o])
  if (now.s.some((x) => !had.has(x))) return true
  if (now.o.some((x) => !known.has(x))) return true
  return now.m.join(',') !== (before.m ?? []).join(',')
}

// ── the photo with its strip ────────────────────────────────────────────────────

export interface CardText { text: string; x: number; y: number; size: number; bold: boolean; color: string; anchor: 'start' | 'middle' | 'end' }
export interface CardBox { x: number; y: number; w: number; h: number; color: string; r: number }
export interface CardLayout {
  width: number
  height: number
  /** The photo is fitted ("contain") into this box on white. */
  photo: { x: number; y: number; w: number; h: number }
  boxes: CardBox[]
  texts: CardText[]
}

export const CARD_WIDTH = 1080
const PAD = 40
const INK = '#111827', MUTED = '#4b5563', ARRIVE = '#b45309', OLD = '#047857', RED = '#dc2626', BAND = '#f3f4f6'

const sizesText = (s: string[]) => s.join('  ')
const rupees = (v: number) => `₹${Math.round(v).toLocaleString('en-IN')}`
/** Text longer than the strip is cut (the strip has no room to wrap). */
const fit = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1)}…` : t)

/**
 * Where everything goes. Drawn the same way by the phone (canvas) and the office PC (SVG), so a
 * photo looks the same whichever sends it. Sizes in pixels on a 1080-wide image.
 */
export function cardLayout(item: StockPhotoItem): CardLayout {
  const ratio = item.photoW && item.photoH ? item.photoH / item.photoW : 0.75
  const photoH = Math.round(Math.min(1080, Math.max(560, CARD_WIDTH * ratio)))
  const texts: CardText[] = []
  const boxes: CardBox[] = []
  let y = photoH + 22
  const line = (h: number) => { y += h; return y }

  texts.push({ text: fit(item.name, 30), x: PAD, y: line(62), size: 58, bold: true, color: INK, anchor: 'start' })
  texts.push({ text: fit(item.color, 44), x: PAD, y: line(54), size: 42, bold: false, color: MUTED, anchor: 'start' })
  const ranges = item.ranges.filter((r) => r.inStock.length || r.arriving.length)
  const severalMrps = new Set(ranges.map((r) => r.mrp ?? -1)).size > 1
  ranges.forEach((r, i) => {
    if (i === 0 || severalMrps) {
      texts.push({ text: r.mrp != null ? `MRP ${rupees(r.mrp)}` : 'MRP on request', x: PAD, y: line(i === 0 ? 70 : 62), size: 50, bold: true, color: INK, anchor: 'start' })
    }
    if (r.inStock.length) texts.push({ text: fit(`Sizes: ${sizesText(r.inStock)}`, 46), x: PAD, y: line(54), size: 42, bold: false, color: INK, anchor: 'start' })
    if (r.arriving.length) texts.push({ text: fit(`Arriving: ${sizesText(r.arriving)}`, 46), x: PAD, y: line(54), size: 42, bold: true, color: ARRIVE, anchor: 'start' })
    for (const o of r.oldMrp) texts.push({ text: fit(`Old MRP ${rupees(o.mrp)}: ${sizesText(o.sizes)}`, 46), x: PAD, y: line(54), size: 42, bold: true, color: OLD, anchor: 'start' })
  })
  const height = y + 34
  boxes.push({ x: 0, y: photoH, w: CARD_WIDTH, h: height - photoH, color: BAND, r: 0 })

  // Badges on the photo.
  if (ranges.length > 0 && ranges.every((r) => r.inStock.length === 0)) {
    boxes.push({ x: 24, y: 24, w: 420, h: 76, color: ARRIVE, r: 38 })
    texts.push({ text: 'ARRIVING SOON', x: 234, y: 76, size: 40, bold: true, color: '#ffffff', anchor: 'middle' })
  }
  if (item.discountPct) {
    const label = `EXTRA ${Math.round(item.discountPct * 10) / 10}% OFF`
    const w = 60 + label.length * 25
    boxes.push({ x: CARD_WIDTH - 24 - w, y: 24, w, h: 76, color: RED, r: 38 })
    texts.push({ text: label, x: CARD_WIDTH - 24 - w / 2, y: 76, size: 40, bold: true, color: '#ffffff', anchor: 'middle' })
  }
  return { width: CARD_WIDTH, height, photo: { x: 0, y: 0, w: CARD_WIDTH, h: photoH }, boxes, texts }
}

/** The order photos go in: division, Gents / Ladies / Kids, type, name, colour. */
export function sortItems(items: StockPhotoItem[]): StockPhotoItem[] {
  const segRank = (i: StockPhotoItem) => Math.min(...i.ranges.map((r) => (r.segment ? (SEGMENT_ORDER.indexOf(r.segment) + 1) || 98 : 99)))
  // Blank division / type last (localeCompare would put '~' first).
  const last = (x: string | null | undefined, y: string | null | undefined) => (x ? (y ? x.localeCompare(y) : -1) : y ? 1 : 0)
  const type = (i: StockPhotoItem) => i.ranges.find((r) => r.type)?.type
  return [...items].sort((a, b) =>
    last(a.division, b.division) || segRank(a) - segRank(b) || last(type(a), type(b))
    || a.name.localeCompare(b.name, undefined, { numeric: true }) || a.color.localeCompare(b.color))
}
