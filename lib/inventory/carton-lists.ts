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
import type { Actor, Db, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { mainLocationId } from './ledger'
import type { ListLink, ListReadResult, ListSheet } from './carton-list-read'
import {
  guardNegative, planCartonFixes,
  type BoxState, type PlanBox, type PlanCarton, type PlannedMove, type Prov, type SoldFrom, type Vec,
} from './carton-fix-plan'

const NORM = (col: unknown) => sql`upper(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'))`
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

export async function saveCartonList(db: Db, actor: Actor, fileName: string, read: ListReadResult): Promise<SaveResult> {
  if (!read.links.length) return { added: 0, already: 0, conflicts: [], cartons: 0 }
  return db.transaction(async (tx) => {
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

// ── Loading what the plan needs ─────────────────────────────────────────────────

interface CartonInfo {
  receiptId: number
  cartonKey: string
  raw: string
  articleCode: string
  colourCode: string
  sizeFrom: string
  sizeTo: string
  how: 'stocktake' | 'receive'
  at: string
  by: string
  articleName: string | null
}

interface Loaded {
  boxes: PlanBox[]
  boxInfo: Map<number, { articleCode: string; colourCode: string }>
  cartons: PlanCarton[]
  cartonInfo: Map<string, CartonInfo>
  cartonRaw: Map<string, string>
}

/** `parallel`: only with the pool (one connection runs one query at a time inside a transaction). */
async function loadAll(db: DbOrTx, only: string | null = null, parallel = false): Promise<Loaded> {
  const filterBox = only ? sql`WHERE b."cartonKey" = ${only}` : sql``
  const filterCarton = only ? sql`c."dedupeKey" = ${only}` : sql`c."dedupeKey" IN (SELECT DISTINCT "cartonKey" FROM carton_boxes)`
  const boxesQuery = () =>
    db.execute<{
      id: number; cartonKey: string; cartonRaw: string; boxRaw: string; articleCode: string; colourCode: string; sizeLabel: string
      fixCarton: number; fixScanned: number; fixUnscanned: number; fixSeq: number
      sku: number | null; scanned: boolean; received: boolean; sold: string | null; onDraft: boolean
    }>(sql`
      SELECT b.id, b."cartonKey", b."cartonRaw", b."boxRaw", b."articleCode", b."colourCode", b."sizeLabel",
             b."fixCarton", b."fixScanned", b."fixUnscanned", b."fixSeq",
             k.id AS sku,
             EXISTS (SELECT 1 FROM scan_events e WHERE e.purpose = 'stocktake' AND e."dedupeKey" = b."boxKey" AND e.status = 'active' AND e.resolution = 'resolved') AS scanned,
             EXISTS (SELECT 1 FROM carton_receipts r WHERE r."dedupeKey" = b."boxKey" AND r.status = 'active' AND r."postedAt" IS NOT NULL) AS received,
             (SELECT s."stockSource" FROM bill_scans s WHERE s."dedupeKey" = b."boxKey" AND s.status = 'active' AND s."postedAt" IS NOT NULL LIMIT 1) AS sold,
             EXISTS (SELECT 1 FROM bill_scans s WHERE s."dedupeKey" = b."boxKey" AND s.status = 'active' AND s."postedAt" IS NULL) AS "onDraft"
      FROM carton_boxes b
      LEFT JOIN LATERAL (
        SELECT s.id FROM articles a JOIN article_sizes s ON s."articleId" = a.id AND s."sizeLabel" = b."sizeLabel" AND s.active
        WHERE ${NORM(sql`a."artCode"`)} = b."articleCode" AND ${NORM(sql`a."colorCode"`)} = b."colourCode" AND a.active
        ORDER BY s.id LIMIT 1) k ON TRUE
      ${filterBox}
      ORDER BY b."cartonKey", b.id`)
  const cartonsQuery = () =>
    db.execute<{
      id: number; cartonKey: string; raw: string; articleCode: string; colourCode: string; sizeFrom: string; sizeTo: string
      match: string; at: string; by: string; posted: boolean; articleName: string | null
      counted: Record<string, number>; sizeFixed: Record<string, { qty: number; n: number }>
    }>(sql`
      SELECT c.id, c."dedupeKey" AS "cartonKey", c."rawInput" AS raw, c."articleCode", c."colourCode", c."sizeFrom", c."sizeTo",
             c.match, c."createdAt" AS at, c."userName" AS by, c."postedAt" IS NOT NULL AS posted,
             (SELECT a."artName" FROM articles a WHERE ${NORM(sql`a."artCode"`)} = c."articleCode" AND a.active ORDER BY a.id LIMIT 1) AS "articleName",
             coalesce((SELECT json_object_agg(x.sku, x.q) FROM (
               SELECT m."skuId" AS sku, sum(m.quantity)::int AS q FROM stock_movements m
               WHERE m."sourceType" = 'carton_receipt' AND m."sourceId" = c.id::text AND m."movementType" IN ('receipt', 'stocktake_carton')
               GROUP BY 1) x), '{}'::json) AS counted,
             coalesce((SELECT json_object_agg(x.sku, json_build_object('qty', x.q, 'n', x.n)) FROM (
               SELECT m."skuId" AS sku, sum(m.quantity)::int AS q, count(*)::int AS n FROM stock_movements m
               WHERE m."sourceType" = 'carton_list' AND m."sourceId" = c.id::text
               GROUP BY 1) x), '{}'::json) AS "sizeFixed"
      FROM carton_receipts c
      WHERE c.status = 'active' AND ${filterCarton}`)
  const [bx, ct] = parallel ? await Promise.all([boxesQuery(), cartonsQuery()]) : [await boxesQuery(), await cartonsQuery()]

  const cartonRaw = new Map<string, string>()
  const boxInfo = new Map<number, { articleCode: string; colourCode: string }>()
  const boxes: PlanBox[] = bx.rows.map((r) => {
    cartonRaw.set(r.cartonKey, r.cartonRaw)
    boxInfo.set(Number(r.id), { articleCode: r.articleCode, colourCode: r.colourCode })
    return {
      id: Number(r.id), cartonKey: r.cartonKey, boxRaw: r.boxRaw, sizeLabel: r.sizeLabel,
      sku: r.sku == null ? null : Number(r.sku),
      scanned: Boolean(r.scanned), received: Boolean(r.received),
      sold: (r.sold as SoldFrom | null) ?? null, onDraft: Boolean(r.onDraft),
      applied: { carton: Number(r.fixCarton), scanned: Number(r.fixScanned), unscanned: Number(r.fixUnscanned) },
      seq: Number(r.fixSeq),
    }
  })
  const cartonInfo = new Map<string, CartonInfo>()
  const cartons: PlanCarton[] = ct.rows.map((r) => {
    cartonInfo.set(r.cartonKey, {
      receiptId: Number(r.id), cartonKey: r.cartonKey, raw: r.raw, articleCode: r.articleCode, colourCode: r.colourCode,
      sizeFrom: r.sizeFrom, sizeTo: r.sizeTo, how: r.match === 'stocktake' ? 'stocktake' : 'receive',
      at: new Date(r.at).toISOString(), by: r.by, articleName: r.articleName,
    })
    const counted: Record<number, number> = {}
    for (const [k, q] of Object.entries(r.counted ?? {})) counted[Number(k)] = Number(q)
    const sizeFixed: Record<number, { qty: number; n: number }> = {}
    for (const [k, v] of Object.entries(r.sizeFixed ?? {})) sizeFixed[Number(k)] = { qty: Number(v.qty), n: Number(v.n) }
    return { cartonKey: r.cartonKey, receiptId: Number(r.id), posted: Boolean(r.posted), counted, sizeFixed }
  })
  return { boxes, boxInfo, cartons, cartonInfo, cartonRaw }
}

function skusOf(l: Loaded): number[] {
  const s = new Set<number>()
  for (const b of l.boxes) if (b.sku != null) s.add(b.sku)
  for (const c of l.cartons) for (const k of [...Object.keys(c.counted), ...Object.keys(c.sizeFixed)]) s.add(Number(k))
  return [...s].sort((a, b) => a - b)
}

async function balancesAndSizes(db: DbOrTx, skus: number[], loc: number): Promise<{ bal: (sku: number, p: Prov) => number; sizeOf: Map<number, string> }> {
  const m = new Map<string, number>()
  const sizeOf = new Map<number, string>()
  if (skus.length) {
    const r = await db.execute<{ sku: number; sizeLabel: string; carton: number; scanned: number; unscanned: number }>(sql`
      SELECT s.id AS sku, s."sizeLabel",
             coalesce(sum(b.quantity) FILTER (WHERE b.provenance = 'carton'), 0)::int AS carton,
             coalesce(sum(b.quantity) FILTER (WHERE b.provenance = 'scanned'), 0)::int AS scanned,
             coalesce(sum(b.quantity) FILTER (WHERE b.provenance = 'unscanned'), 0)::int AS unscanned
      FROM article_sizes s LEFT JOIN stock_balances b ON b."skuId" = s.id AND b."locationId" = ${loc}
      WHERE s.id IN (SELECT json_array_elements_text(${J(skus)}::json)::int)
      GROUP BY s.id, s."sizeLabel"`)
    for (const x of r.rows) {
      sizeOf.set(Number(x.sku), x.sizeLabel)
      for (const p of ['carton', 'scanned', 'unscanned'] as const) m.set(`${x.sku}:${p}`, Number(x[p]))
    }
  }
  return { bal: (sku, p) => m.get(`${sku}:${p}`) ?? 0, sizeOf }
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

async function lockSkus(tx: Tx, skus: number[]) {
  if (skus.length) await tx.execute(sql`SELECT pg_advisory_xact_lock(7301, x::int) FROM json_array_elements_text(${J(skus)}::json) x ORDER BY x::int`)
}

async function postMoves(tx: Tx, actor: Actor, loc: number, moves: PlannedMove[], reason: string) {
  if (!moves.length) return
  await tx.execute(sql`
    INSERT INTO stock_movements ("skuId", "locationId", provenance, quantity, "movementType", "sourceType", "sourceId", "idempotencyKey", "userId", reason)
    SELECT x.sku, ${loc}, x.provenance, x.qty, 'adjustment', x."sourceType", x."sourceId"::text, x.key, ${actor.id}, ${reason}
    FROM json_to_recordset(${J(moves)}::json) AS x(sku int, provenance text, qty int, "sourceType" text, "sourceId" bigint, key text)
    ON CONFLICT ("idempotencyKey") DO NOTHING`)
}

export async function applyCartonFixes(db: Db, actor: Actor): Promise<ApplyResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LIST_LOCK})`)
    const loc = await mainLocationId(tx)
    // Lock every size involved, then read again: a bill or carton count that finished meanwhile is seen.
    await lockSkus(tx, skusOf(await loadAll(tx)))
    const l = await loadAll(tx)
    const plan = planCartonFixes(l.cartons, l.boxes)
    const { bal } = await balancesAndSizes(tx, skusOf(l), loc)
    const { ok, heldSkus } = guardNegative(plan.moves, bal)
    // Only boxes whose every move is posted get their new "applied" vector.
    const heldBox = new Set(plan.moves.filter((m) => m.boxId != null && heldSkus.has(m.sku)).map((m) => m.boxId!))
    const nextOf = new Map(plan.cartons.flatMap((c) => c.boxes).map((b) => [b.id, b.next]))
    const boxIds = [...new Set(ok.filter((m) => m.boxId != null).map((m) => m.boxId!))].filter((id) => !heldBox.has(id))
    await postMoves(tx, actor, loc, ok.filter((m) => m.boxId == null || !heldBox.has(m.boxId)), 'Relaxo carton list')
    if (boxIds.length) {
      await tx.execute(sql`
        UPDATE carton_boxes b SET "fixCarton" = x.carton, "fixScanned" = x.scanned, "fixUnscanned" = x.unscanned,
               "fixSeq" = b."fixSeq" + 1, "fixedAt" = now(), "fixedBy" = ${actor.id}
        FROM json_to_recordset(${J(boxIds.map((id) => ({ id, ...nextOf.get(id)! })))}::json) AS x(id bigint, carton int, scanned int, unscanned int)
        WHERE b.id = x.id`)
    }
    const posted = ok.filter((m) => m.boxId == null || !heldBox.has(m.boxId))
    const pairs: Vec = { carton: 0, scanned: 0, unscanned: 0 }
    for (const m of posted) add(pairs, { [m.provenance]: m.qty })
    const res: ApplyResult = { movements: posted.length, pairs, boxes: boxIds.length, heldSkus: heldSkus.size }
    if (posted.length) await audit(tx, { actor, action: 'carton_list.applied', entityType: 'carton_box', entityId: 'all', after: res })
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
