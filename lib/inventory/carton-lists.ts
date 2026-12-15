// Carton ↔ box lists from Relaxo (server only). Owner, 14 Dec 2026; docs/architecture/carton-box-links.md.
//
//   cartonsForRelaxo   the cartons we counted or received, to send to Relaxo (1 statement)
//   saveCartonList     store the boxes of an uploaded list; no stock change (1 transaction, 3–4 statements)
//   cartonListCheck    compare every listed box with stock; nothing written (3 statements, 2 round trips)
//   applyCartonFixes   post the fixes (admin; 1 transaction, ~10 statements whatever the number of boxes)
//   removeCartonList   reverse a carton's fixes and forget its list (admin; 1 transaction)
//
// The plan itself (what is wrong, what to post) is pure: lib/inventory/carton-fix-plan.ts.

import ExcelJS from 'exceljs'
import { sql } from 'drizzle-orm'
import type { Actor, Db, DbOrTx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { mainLocationId } from './ledger'
import { huNumber, type ListLink, type ListReadResult, type ListSheet } from './carton-list-read'
import { parseQr } from '@/lib/qr/parser'
import { guardNegative, planCartonFixes, type BoxState, type PlannedMove, type Vec } from './carton-fix-plan'
import { balancesAndSizes, loadAll, lockSkus, postMoves, settleFixes, skusOf, type Loaded } from './carton-list-settle'

const J = (v: unknown) => JSON.stringify(v)
/** One Apply / Remove at a time (stock per size is locked with 7301, as billing and corrections do). */
const LIST_LOCK = 7302
/** A carton row in carton_receipts (not a single box received on its own). */
const CARTON_ROW = sql`(c."dedupeKey" LIKE 'carton:%' OR (c."dedupeKey" LIKE 'raw:%' AND c."dedupeKey" NOT LIKE 'raw:%:%'))`

export class CartonListError extends Error {}

// ── Reading the uploaded file ───────────────────────────────────────────────────

const MAX_ROWS = 50_000

function cellTexts(cell: ExcelJS.Cell): string[] {
  const out: string[] = []
  const v = cell.value as unknown
  if (v && typeof v === 'object' && 'hyperlink' in (v as object)) {
    const h = v as { text?: unknown; hyperlink?: unknown }
    if (typeof h.hyperlink === 'string') out.push(h.hyperlink)
    if (typeof h.text === 'string') out.push(h.text)
    else if (h.text && typeof h.text === 'object' && 'richText' in (h.text as object)) out.push(cell.text)
  } else if (v != null) {
    out.push(cell.text)
  }
  return out
}

/** Excel (.xlsx) or CSV → sheets of cells. Old .xls files can't be read: Excel → Save As .xlsx. */
export async function sheetsFromFile(name: string, bytes: Uint8Array): Promise<ListSheet[]> {
  const lower = name.toLowerCase()
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const text = new TextDecoder().decode(bytes)
    const rows = text.split(/\r?\n/).slice(0, MAX_ROWS).map((line) => line.split(/[,\t]/).map((c) => [c.replace(/^"|"$/g, '')]))
    return [{ name: 'CSV', rows }]
  }
  if (lower.endsWith('.xls')) throw new CartonListError('This is an old Excel file (.xls). Open it in Excel, Save As .xlsx, and upload that.')
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
  } catch {
    throw new CartonListError('Could not read this file. Upload the Excel file (.xlsx) or a CSV.')
  }
  const sheets: ListSheet[] = []
  let total = 0
  wb.eachSheet((ws) => {
    const rows: ListSheet['rows'] = []
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      if (total >= MAX_ROWS) return
      total++
      const cells: string[][] = []
      row.eachCell({ includeEmpty: false }, (cell) => { const t = cellTexts(cell); if (t.length) cells.push(t) })
      rows[n - 1] = cells
    })
    sheets.push({ name: ws.name, rows: Array.from(rows, (r) => r ?? []) })
  })
  return sheets
}

// ── Saving a list ───────────────────────────────────────────────────────────────

export interface SaveResult {
  added: number
  /** Already stored under the same carton (an earlier upload). */
  already: number
  /** Already stored under a different carton: kept as it was. */
  conflicts: Array<{ boxRaw: string; message: string }>
  cartons: number
}

/**
 * Relaxo's own file gives carton numbers, not QR text ("carton-serial:<n>"): each becomes the counted
 * carton's key, found by the number at the end of its QR (leading zeros ignored). A carton not counted
 * yet keeps "carton-serial:<n>"; counting it later re-keys its boxes (stocktake-carton.ts). 1 read.
 */
async function resolveCartonNumbers(tx: DbOrTx, links: ListLink[]): Promise<ListLink[]> {
  if (!links.some((l) => l.cartonKey.startsWith('carton-serial:'))) return links
  const rows = (await tx.execute<{ raw: string; key: string }>(sql`
    SELECT c."rawInput" AS raw, c."dedupeKey" AS key FROM carton_receipts c WHERE c.status = 'active' AND ${CARTON_ROW}`)).rows
  const byNumber = new Map<string, { raw: string; key: string }>()
  for (const r of rows) {
    const n = huNumber(String(parseQr(r.raw).fields.serial?.value ?? ''))
    if (n) byNumber.set(n, r)
  }
  return links.map((l) => {
    if (!l.cartonKey.startsWith('carton-serial:')) return l
    const c = byNumber.get(l.cartonKey.slice('carton-serial:'.length))
    return c ? { ...l, cartonKey: c.key, cartonRaw: c.raw.trim() } : l
  })
}

export async function saveCartonList(db: Db, actor: Actor, fileName: string, readIn: ListReadResult): Promise<SaveResult> {
  if (!readIn.links.length) return { added: 0, already: 0, conflicts: [], cartons: 0 }
  return db.transaction(async (tx) => {
    const read = { ...readIn, links: await resolveCartonNumbers(tx, readIn.links) }
    const imp = await tx.execute<{ id: number }>(sql`
      INSERT INTO carton_box_imports ("fileName", "userId", "userName") VALUES (${fileName.slice(0, 200)}, ${actor.id}, ${actor.name}) RETURNING id`)
    const importId = Number(imp.rows[0].id)
    const ins = await tx.execute<{ boxKey: string }>(sql`
      INSERT INTO carton_boxes ("importId", "cartonKey", "cartonRaw", "boxKey", "boxRaw", "articleCode", "colourCode", "sizeLabel", mrp)
      SELECT ${importId}, x."cartonKey", x."cartonRaw", x."boxKey", x."boxRaw", x."articleCode", x."colourCode", x."sizeLabel", x.mrp
      FROM json_to_recordset(${J(read.links)}::json)
        AS x("cartonKey" text, "cartonRaw" text, "boxKey" text, "boxRaw" text, "articleCode" text, "colourCode" text, "sizeLabel" text, mrp numeric)
      ON CONFLICT ("boxKey") DO NOTHING
      RETURNING "boxKey"`)
    const added = new Set(ins.rows.map((r) => r.boxKey))
    const skipped = read.links.filter((l) => !added.has(l.boxKey))
    let already = 0
    const conflicts: SaveResult['conflicts'] = []
    if (skipped.length) {
      const had = await tx.execute<{ boxKey: string; cartonKey: string; cartonRaw: string }>(sql`
        SELECT "boxKey", "cartonKey", "cartonRaw" FROM carton_boxes WHERE "boxKey" IN (SELECT json_array_elements_text(${J(skipped.map((l) => l.boxKey))}::json))`)
      const where = new Map(had.rows.map((r) => [r.boxKey, r]))
      for (const l of skipped) {
        const h = where.get(l.boxKey)
        if (h && h.cartonKey === l.cartonKey) already++
        else conflicts.push({ boxRaw: l.boxRaw, message: `Already listed in another carton (${h?.cartonRaw ?? '?'}): kept there.` })
      }
    }
    const addedLinks = read.links.filter((l) => added.has(l.boxKey))
    const cartons = new Set(addedLinks.map((l) => l.cartonKey)).size
    await tx.execute(sql`UPDATE carton_box_imports SET boxes = ${added.size}, cartons = ${cartons} WHERE id = ${importId}`)
    await audit(tx, { actor, action: 'carton_list.uploaded', entityType: 'carton_box_import', entityId: importId, after: { fileName, added: added.size, already, conflicts: conflicts.length, cartons, problems: read.problems.length } })
    return { added: added.size, already, conflicts, cartons }
  })
}

// ── The check (what the screen shows) ───────────────────────────────────────────

export interface CheckBox { raw: string; size: string; state: BoxState; pending: Vec }
export interface CheckCarton {
  key: string
  raw: string
  articleCode: string
  colourCode: string
  articleName: string | null
  sizes: string
  how: 'stocktake' | 'receive' | null
  at: string | null
  by: string | null
  listPairs: number
  countedPairs: number
  /** Why nothing is fixed for this carton (a person checks it), or null. */
  held: string | null
  /** Per state: how many boxes. */
  states: Partial<Record<BoxState, number>>
  /** Fixes waiting to be applied (pairs per stock kind), after the never-below-zero rule. */
  pending: Vec
  /** Some fixes left out: a size's stock is already too low. */
  stockTooLow: boolean
  sizeRows: Array<{ size: string; counted: number; list: number }>
  /** Boxes that are not simply inside the carton (sold, counted twice …). */
  boxes: CheckBox[]
}

export interface CartonListCheck {
  cartons: CheckCarton[]
  totals: { cartons: number; boxes: number; toFix: number; held: number; notCounted: number; pending: Vec }
}

const add = (a: Vec, b: Partial<Vec>) => { a.carton += b.carton ?? 0; a.scanned += b.scanned ?? 0; a.unscanned += b.unscanned ?? 0 }

function buildCheck(l: Loaded, plan: ReturnType<typeof planCartonFixes>, ok: PlannedMove[], heldSkus: Set<number>, sizeOf: Map<number, string>): CartonListCheck {
  const okByCarton = new Map<string, Vec>()
  for (const m of ok) {
    const v = okByCarton.get(m.cartonKey) ?? { carton: 0, scanned: 0, unscanned: 0 }
    add(v, { [m.provenance]: m.qty })
    okByCarton.set(m.cartonKey, v)
  }
  const boxById = new Map(l.boxes.map((b) => [b.id, b]))
  const totals = { cartons: 0, boxes: 0, toFix: 0, held: 0, notCounted: 0, pending: { carton: 0, scanned: 0, unscanned: 0 } }
  const cartons: CheckCarton[] = plan.cartons.map((p) => {
    const info = l.cartonInfo.get(p.cartonKey)
    const first = boxById.get(p.boxes[0]?.id)
    const fi = first ? l.boxInfo.get(first.id) : undefined
    const states: CheckCarton['states'] = {}
    for (const b of p.boxes) states[b.state] = (states[b.state] ?? 0) + 1
    const pending = okByCarton.get(p.cartonKey) ?? { carton: 0, scanned: 0, unscanned: 0 }
    const stockTooLow = p.boxes.some((b) => { const x = boxById.get(b.id)!; return x.sku != null && heldSkus.has(x.sku) && (b.pending.carton || b.pending.scanned || b.pending.unscanned) })
      || p.sizes.some((s) => s.pending && heldSkus.has(s.sku))
    totals.cartons++
    totals.boxes += p.boxes.length
    if (!info) totals.notCounted++
    else if (p.held) totals.held++
    if (pending.carton || pending.scanned || pending.unscanned) totals.toFix++
    add(totals.pending, pending)
    return {
      key: p.cartonKey,
      raw: info?.raw ?? l.cartonRaw.get(p.cartonKey) ?? p.cartonKey,
      articleCode: info?.articleCode ?? fi?.articleCode ?? '',
      colourCode: info?.colourCode ?? fi?.colourCode ?? '',
      articleName: info?.articleName ?? null,
      sizes: info ? (info.sizeFrom === info.sizeTo ? info.sizeFrom : `${info.sizeFrom}–${info.sizeTo}`) : '',
      how: info?.how ?? null, at: info?.at ?? null, by: info?.by ?? null,
      listPairs: p.listPairs, countedPairs: p.countedPairs, held: p.held, states, pending, stockTooLow,
      sizeRows: p.sizes.map((s) => ({ size: sizeOf.get(s.sku) ?? String(s.sku), counted: s.counted, list: s.list })),
      boxes: p.boxes.filter((b) => b.state !== 'inside').map((b) => {
        const x = boxById.get(b.id)!
        return { raw: x.boxRaw, size: x.sizeLabel, state: b.state, pending: b.pending }
      }),
    }
  })
  // Work first: fixes waiting, then held, then not counted, then all fine.
  const rank = (c: CheckCarton) => (c.pending.carton || c.pending.scanned || c.pending.unscanned ? 0 : c.held && c.how ? 1 : !c.how ? 2 : 3)
  cartons.sort((a, b) => rank(a) - rank(b) || a.articleCode.localeCompare(b.articleCode) || a.raw.localeCompare(b.raw))
  return { cartons, totals }
}

export async function cartonListCheck(db: Db): Promise<CartonListCheck> {
  const [l, loc] = await Promise.all([loadAll(db, null, true), mainLocationId(db)])
  const plan = planCartonFixes(l.cartons, l.boxes)
  const { bal, sizeOf } = await balancesAndSizes(db, skusOf(l), loc)
  const { ok, heldSkus } = guardNegative(plan.moves, bal)
  return buildCheck(l, plan, ok, heldSkus, sizeOf)
}

// ── Apply ───────────────────────────────────────────────────────────────────────

export interface ApplyResult { movements: number; pairs: Vec; boxes: number; heldSkus: number }

export async function applyCartonFixes(db: Db, actor: Actor): Promise<ApplyResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LIST_LOCK})`)
    const r = await settleFixes(tx, actor, null, 'Relaxo carton list')
    const res: ApplyResult = { movements: r.movements, pairs: r.pairs, boxes: r.boxes, heldSkus: r.heldSkus }
    if (r.movements) await audit(tx, { actor, action: 'carton_list.applied', entityType: 'carton_box', entityId: 'all', after: res })
    return res
  })
}

// ── Remove one carton's list ────────────────────────────────────────────────────

export async function removeCartonList(db: Db, actor: Actor, cartonKey: string): Promise<{ boxes: number; movements: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LIST_LOCK})`)
    const loc = await mainLocationId(tx)
    const l = await loadAll(tx, cartonKey)
    if (!l.boxes.length) throw new CartonListError('This carton has no list (already removed?).')
    const skus = skusOf(l)
    await lockSkus(tx, skus)
    const moves: PlannedMove[] = []
    for (const b of l.boxes) {
      if (b.sku == null) continue
      for (const p of ['carton', 'scanned', 'unscanned'] as const) {
        if (b.applied[p]) moves.push({ sku: b.sku, provenance: p, qty: -b.applied[p], sourceType: 'carton_box', sourceId: b.id, key: `carton_box:${b.id}:${b.seq + 1}:${p}`, boxId: b.id, cartonKey })
      }
    }
    const c = l.cartons[0]
    if (c) {
      for (const [sku, f] of Object.entries(c.sizeFixed)) {
        if (f.qty) moves.push({ sku: Number(sku), provenance: 'carton', qty: -f.qty, sourceType: 'carton_list', sourceId: c.receiptId!, key: `carton_list:${c.receiptId}:${sku}:${f.n + 1}`, boxId: null, cartonKey })
      }
    }
    const { bal } = await balancesAndSizes(tx, skus, loc)
    const { heldSkus } = guardNegative(moves, bal)
    if (heldSkus.size) throw new CartonListError('Undoing this carton\'s fixes would take stock below zero (pairs were sold since). Correct the stock on the Inventory screen instead.')
    await postMoves(tx, actor, loc, moves, 'Relaxo carton list removed')
    await tx.execute(sql`DELETE FROM carton_boxes WHERE "cartonKey" = ${cartonKey}`)
    await audit(tx, { actor, action: 'carton_list.removed', entityType: 'carton_box', entityId: cartonKey, after: { boxes: l.boxes.length, movements: moves.length, boxRaws: l.boxes.map((b) => b.boxRaw) } })
    return { boxes: l.boxes.length, movements: moves.length }
  })
}

// ── Cartons for Relaxo (download) ───────────────────────────────────────────────

export interface CartonForRelaxo {
  raw: string; articleCode: string; colourCode: string; sizes: string; mrp: number | null
  pairs: number | null; how: 'Stocktake' | 'Received'; at: string; by: string; hasList: boolean
}

export async function cartonsForRelaxo(db: DbOrTx, onlyWithoutList: boolean): Promise<CartonForRelaxo[]> {
  const r = await db.execute<{ raw: string; articleCode: string; colourCode: string; sizeFrom: string; sizeTo: string; mrp: string | null; pairs: number | null; match: string; at: string; by: string; hasList: boolean }>(sql`
    SELECT c."rawInput" AS raw, c."articleCode", c."colourCode", c."sizeFrom", c."sizeTo", c.mrp,
           coalesce(c."postedPairs", (SELECT sum((w->>'pairs')::int) FROM jsonb_array_elements(c."waitingSizes") w))::int AS pairs,
           c.match, c."createdAt" AS at, c."userName" AS by,
           EXISTS (SELECT 1 FROM carton_boxes b WHERE b."cartonKey" = c."dedupeKey") AS "hasList"
    FROM carton_receipts c
    WHERE c.status = 'active' AND ${CARTON_ROW}
      ${onlyWithoutList ? sql`AND NOT EXISTS (SELECT 1 FROM carton_boxes b WHERE b."cartonKey" = c."dedupeKey")` : sql``}
    ORDER BY c."createdAt", c.id`)
  return r.rows.map((x) => ({
    raw: x.raw, articleCode: x.articleCode, colourCode: x.colourCode,
    sizes: x.sizeFrom === x.sizeTo ? x.sizeFrom : `${x.sizeFrom}-${x.sizeTo}`,
    mrp: x.mrp == null ? null : Number(x.mrp), pairs: x.pairs == null ? null : Number(x.pairs),
    how: x.match === 'stocktake' ? 'Stocktake' : 'Received', at: new Date(x.at).toISOString(), by: x.by, hasList: Boolean(x.hasList),
  }))
}

const istDate = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })

export function cartonsWorkbook(rows: CartonForRelaxo[]): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Cartons')
  ws.columns = [
    { header: 'Carton QR', key: 'raw', width: 52 },
    { header: 'Article', key: 'art', width: 12 },
    { header: 'Colour', key: 'col', width: 9 },
    { header: 'Sizes', key: 'sizes', width: 8 },
    { header: 'MRP', key: 'mrp', width: 9 },
    { header: 'Pairs', key: 'pairs', width: 7 },
    { header: 'Counted / received', key: 'how', width: 18 },
    { header: 'On', key: 'at', width: 13 },
    { header: 'By', key: 'by', width: 16 },
    { header: 'Box list received', key: 'list', width: 16 },
  ]
  ws.getRow(1).font = { bold: true }
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  for (const r of rows) {
    ws.addRow({ raw: r.raw, art: r.articleCode, col: r.colourCode, sizes: r.sizes, mrp: r.mrp, pairs: r.pairs, how: r.how, at: istDate(r.at), by: r.by, list: r.hasList ? 'Yes' : '' })
  }
  const help = wb.addWorksheet('For Relaxo')
  help.getColumn(1).width = 110
  for (const line of [
    'Please send back the box labels packed in each carton above.',
    'One row per box: column A = Carton QR (copied from the Cartons sheet), column B = Box QR (the full QR text or link of the box).',
    'Or: the carton QR on one row and its box QRs on the rows below it.',
    'Excel (.xlsx) or CSV.',
  ]) help.addRow([line])
  help.getRow(1).font = { bold: true }
  return wb
}

export type { ListLink }
