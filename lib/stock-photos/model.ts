// WhatsApp stock photos (owner, 15 Dec 2026; docs/architecture/stock-photos.md). Pure: used by the
// server (list, office-PC runs), the phone screen and the tests.
//
// One photo = one article name + colour (as in the shop), with a strip printed under it: name,
// colour, MRP, the sizes in stock and the sizes still to come on an open Relaxo bill ("Arriving").
// Only article colours with a photo and with stock or pairs on order appear. Pairs on order only =
// "ARRIVING SOON". Extra discount (Master → Shop) = a red "EXTRA n% OFF".

export const SEGMENT_ORDER = ['Gents', 'Ladies', 'Kids', 'Baby']

/** One article code of the photo (its size range has its own MRP). */
export interface StockPhotoRange {
  code: string
  segment: string | null
  type: string | null
  mrp: number | null
  /** Sizes with pairs in stock, in size order. */
  inStock: string[]
  /** Sizes only on an open Relaxo bill (not in stock), in size order. */
  arriving: string[]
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

/** The ticks. A photo goes when ANY tick matches it; the same photo is never sent twice. */
export interface PhotoPicks {
  all: boolean
  divisions: string[]
  /** "Gents|Sandal" = segment + shop type. */
  kinds: string[]
  discounted: boolean
}

export const NO_PICKS: PhotoPicks = { all: false, divisions: [], kinds: [], discounted: false }

export const kindKey = (segment: string, type: string) => `${segment}|${type}`

export function cleanPicks(v: unknown): PhotoPicks {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const list = (a: unknown) => (Array.isArray(a) ? [...new Set(a.map((s) => String(s ?? '').trim().slice(0, 60)).filter(Boolean))].slice(0, 60) : [])
  return { all: x.all === true, divisions: list(x.divisions), kinds: list(x.kinds).filter((k) => k.includes('|')), discounted: x.discounted === true }
}

export const hasPicks = (p: PhotoPicks) => p.all || p.divisions.length > 0 || p.kinds.length > 0 || p.discounted

export function matchesPicks(item: StockPhotoItem, p: PhotoPicks): boolean {
  if (p.all) return true
  if (p.discounted && item.discountPct) return true
  if (item.division && p.divisions.includes(item.division)) return true
  return item.ranges.some((r) => r.segment && r.type && p.kinds.includes(kindKey(r.segment, r.type)))
}

export const pickItems = (items: StockPhotoItem[], p: PhotoPicks) => items.filter((i) => matchesPicks(i, p))

/** Short words for the ticks: "Everything", "Sparx, Gents · Sandal, Discounted". */
export function picksText(p: PhotoPicks): string {
  if (p.all) return 'Everything'
  const parts = [...p.divisions, ...p.kinds.map((k) => k.replace('|', ' · ')), ...(p.discounted ? ['Discounted'] : [])]
  return parts.length ? parts.join(', ') : 'Nothing ticked'
}

export interface PickMenu {
  total: number
  divisions: Array<{ name: string; count: number }>
  /** Per segment (Gents, Ladies …) its shop types. */
  segments: Array<{ segment: string; types: Array<{ type: string; count: number }> }>
  discounted: number
  /** Photos without a shop type (Master → Shop → Types) — no Gents / Ladies tick reaches them. */
  noType: number
}

/** What the tick menu offers, with counts. */
export function pickMenu(items: StockPhotoItem[]): PickMenu {
  const div = new Map<string, number>()
  const seg = new Map<string, Map<string, number>>()
  let discounted = 0, noType = 0
  for (const i of items) {
    if (i.division) div.set(i.division, (div.get(i.division) ?? 0) + 1)
    if (i.discountPct) discounted++
    const kinds = new Set(i.ranges.filter((r) => r.segment && r.type).map((r) => kindKey(r.segment!, r.type!)))
    if (kinds.size === 0) noType++
    for (const k of kinds) {
      const [s, t] = k.split('|')
      const m = seg.get(s) ?? new Map<string, number>()
      m.set(t, (m.get(t) ?? 0) + 1)
      seg.set(s, m)
    }
  }
  const segRank = (s: string) => (SEGMENT_ORDER.indexOf(s) + 1) || 99
  return {
    total: items.length,
    divisions: [...div].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)),
    segments: [...seg].sort((a, b) => segRank(a[0]) - segRank(b[0]) || a[0].localeCompare(b[0]))
      .map(([segment, m]) => ({ segment, types: [...m].map(([type, count]) => ({ type, count })).sort((a, b) => a.type.localeCompare(b.type)) })),
    discounted,
    noType,
  }
}

// ── WhatsApp groups (the office PC reports the ones its number is in) ────────────

export interface WaGroup { id: string; name: string }

const GROUP_ID = /^[\d-]{5,40}@g\.us$/

export function cleanGroups(v: unknown): WaGroup[] {
  if (!Array.isArray(v)) return []
  const out: WaGroup[] = []
  for (const g of v.slice(0, 300)) {
    const id = String((g as WaGroup)?.id ?? '').trim()
    if (!GROUP_ID.test(id) || out.some((x) => x.id === id)) continue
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
const INK = '#111827', MUTED = '#4b5563', ARRIVE = '#b45309', RED = '#dc2626', BAND = '#f3f4f6'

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
