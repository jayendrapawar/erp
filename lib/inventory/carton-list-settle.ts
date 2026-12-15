// Settling Relaxo carton lists against stock (server only; no Excel library, so the scanner can use it).
// Owner, 14 Dec 2026; docs/architecture/carton-box-links.md.
//
//   loadAll         what the plan needs: listed boxes + their state, the counted cartons (2 statements)
//   settleFixes     post what the plan says for one carton or all, inside the caller's transaction
//   listedCarton    the carton a box label is listed in (1 indexed read)
//
// Used by Carton lists → Apply (all cartons, admin), and by the scanner for one carton: a carton counted
// from its Relaxo list, a box of a counted carton scanned, or such a scan undone.

import { sql } from 'drizzle-orm'
import type { Actor, DbOrTx, Tx } from '@/lib/db/types'
import { mainLocationId } from './ledger'
import {
  guardNegative, planCartonFixes,
  type PlanBox, type PlanCarton, type PlannedMove, type Prov, type SoldFrom, type Vec,
} from './carton-fix-plan'

const NORM = (col: unknown) => sql`upper(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'))`
const J = (v: unknown) => JSON.stringify(v)
/**
 * A box's number from its key, leading zeros dropped: "box-serial:<n>" (Relaxo's file) or the serial at
 * the end of a box QR ("box:A1…-0798600705"); last 10 digits, as huNumber (carton-list-read.ts).
 */
export const BOX_NO = (col: unknown) => sql`ltrim(right(CASE WHEN ${col} LIKE 'box-serial:%' THEN substr(${col}, 12) ELSE substring(${col} from '-([0-9]{6,})$') END, 10), '0')`

export interface CartonInfo {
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

export interface Loaded {
  boxes: PlanBox[]
  boxInfo: Map<number, { articleCode: string; colourCode: string }>
  cartons: PlanCarton[]
  cartonInfo: Map<string, CartonInfo>
  cartonRaw: Map<string, string>
}

/** `parallel`: only with the pool (one connection runs one query at a time inside a transaction). */
export async function loadAll(db: DbOrTx, only: string | null = null, parallel = false): Promise<Loaded> {
  const filterBox = only ? sql`WHERE cb."cartonKey" = ${only}` : sql``
  const filterCarton = only ? sql`c."dedupeKey" = ${only}` : sql`c."dedupeKey" IN (SELECT DISTINCT "cartonKey" FROM carton_boxes)`
  const boxesQuery = () =>
    db.execute<{
      id: number; cartonKey: string; cartonRaw: string; boxRaw: string; articleCode: string; colourCode: string; sizeLabel: string
      fixCarton: number; fixScanned: number; fixUnscanned: number; fixSeq: number
      sku: number | null; scanned: boolean; received: boolean; sold: string | null; onDraft: boolean
    }>(sql`
      -- Boxes match by their number (the serial at the end of the box QR, leading zeros dropped), so a
      -- list from Relaxo's file ("box-serial:<n>") and one with QR text both find the scans and bills.
      -- Each number set is read once and hash-joined (no per-box lookups).
      WITH sc AS (SELECT DISTINCT ${BOX_NO(sql`e."dedupeKey"`)} AS n FROM scan_events e
                  WHERE e.purpose = 'stocktake' AND e.status = 'active' AND e.resolution = 'resolved' AND e."dedupeKey" LIKE 'box:%'),
           rc AS (SELECT DISTINCT ${BOX_NO(sql`r."dedupeKey"`)} AS n FROM carton_receipts r
                  WHERE r.status = 'active' AND r."postedAt" IS NOT NULL AND r."dedupeKey" LIKE 'box:%'),
           bs AS (SELECT ${BOX_NO(sql`s."dedupeKey"`)} AS n,
                         (array_agg(s."stockSource" ORDER BY s.id) FILTER (WHERE s."postedAt" IS NOT NULL))[1] AS sold,
                         bool_or(s."postedAt" IS NULL) AS draft
                  FROM bill_scans s WHERE s.status = 'active' AND s."dedupeKey" LIKE 'box:%' GROUP BY 1),
           b AS (SELECT cb.*, ${BOX_NO(sql`cb."boxKey"`)} AS n FROM carton_boxes cb ${filterBox})
      SELECT b.id, b."cartonKey", b."cartonRaw", b."boxRaw", b."articleCode", b."colourCode", b."sizeLabel",
             b."fixCarton", b."fixScanned", b."fixUnscanned", b."fixSeq",
             k.id AS sku,
             sc.n IS NOT NULL AS scanned,
             rc.n IS NOT NULL AS received,
             bs.sold AS sold,
             coalesce(bs.draft, false) AS "onDraft"
      FROM b
      LEFT JOIN sc ON sc.n = b.n
      LEFT JOIN rc ON rc.n = b.n
      LEFT JOIN bs ON bs.n = b.n
      LEFT JOIN LATERAL (
        SELECT s.id FROM articles a JOIN article_sizes s ON s."articleId" = a.id AND s."sizeLabel" = b."sizeLabel" AND s.active
        WHERE ${NORM(sql`a."artCode"`)} = b."articleCode" AND ${NORM(sql`a."colorCode"`)} = b."colourCode" AND a.active
        ORDER BY s.id LIMIT 1) k ON TRUE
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

export function skusOf(l: Loaded): number[] {
  const s = new Set<number>()
  for (const b of l.boxes) if (b.sku != null) s.add(b.sku)
  for (const c of l.cartons) for (const k of [...Object.keys(c.counted), ...Object.keys(c.sizeFixed)]) s.add(Number(k))
  return [...s].sort((a, b) => a - b)
}

export async function balancesAndSizes(db: DbOrTx, skus: number[], loc: number): Promise<{ bal: (sku: number, p: Prov) => number; sizeOf: Map<number, string> }> {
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

export async function lockSkus(tx: Tx, skus: number[]) {
  if (skus.length) await tx.execute(sql`SELECT pg_advisory_xact_lock(7301, x::int) FROM json_array_elements_text(${J(skus)}::json) x ORDER BY x::int`)
}

export async function postMoves(tx: Tx, actor: Actor, loc: number, moves: PlannedMove[], reason: string) {
  if (!moves.length) return
  await tx.execute(sql`
    INSERT INTO stock_movements ("skuId", "locationId", provenance, quantity, "movementType", "sourceType", "sourceId", "idempotencyKey", "userId", reason)
    SELECT x.sku, ${loc}, x.provenance, x.qty, 'adjustment', x."sourceType", x."sourceId"::text, x.key, ${actor.id}, ${reason}
    FROM json_to_recordset(${J(moves)}::json) AS x(sku int, provenance text, qty int, "sourceType" text, "sourceId" bigint, key text)
    ON CONFLICT ("idempotencyKey") DO NOTHING`)
}

export interface SettleResult { movements: number; pairs: Vec; boxes: number; heldSkus: number; moves: PlannedMove[] }

/**
 * Post the fixes the plan shows (all cartons, or only `only`), inside the caller's transaction.
 * Locks every size involved, then reads again, so a bill or count finished meanwhile is seen. Sizes whose
 * stock would go below zero are left out (the Carton lists screen shows them). Safe to repeat.
 */
export async function settleFixes(tx: Tx, actor: Actor, only: string | null, reason: string, opts: { boxId?: number } = {}): Promise<SettleResult> {
  const loc = await mainLocationId(tx)
  await lockSkus(tx, skusOf(await loadAll(tx, only)))
  const l = await loadAll(tx, only)
  const plan = planCartonFixes(l.cartons, l.boxes)
  // A box scan settles only its own box: other fixes of the carton wait for an admin (Carton lists → Apply).
  if (opts.boxId != null) plan.moves = plan.moves.filter((m) => m.boxId === opts.boxId)
  const pairs: Vec = { carton: 0, scanned: 0, unscanned: 0 }
  if (!plan.moves.length) return { movements: 0, pairs, boxes: 0, heldSkus: 0, moves: [] }
  const { bal } = await balancesAndSizes(tx, skusOf(l), loc)
  const { ok, heldSkus } = guardNegative(plan.moves, bal)
  const nextOf = new Map(plan.cartons.flatMap((c) => c.boxes).map((b) => [b.id, b.next]))
  const boxIds = [...new Set(ok.filter((m) => m.boxId != null).map((m) => m.boxId!))]
  await postMoves(tx, actor, loc, ok, reason)
  if (boxIds.length) {
    // Only boxes whose moves were posted get their new "applied" pairs (a box's moves share one size).
    await tx.execute(sql`
      UPDATE carton_boxes b SET "fixCarton" = x.carton, "fixScanned" = x.scanned, "fixUnscanned" = x.unscanned,
             "fixSeq" = b."fixSeq" + 1, "fixedAt" = now(), "fixedBy" = ${actor.id}
      FROM json_to_recordset(${J(boxIds.map((id) => ({ id, ...nextOf.get(id)! })))}::json) AS x(id bigint, carton int, scanned int, unscanned int)
      WHERE b.id = x.id`)
  }
  for (const m of ok) pairs[m.provenance] += m.qty
  return { movements: ok.length, pairs, boxes: boxIds.length, heldSkus: heldSkus.size, moves: ok }
}

/** The carton a box label is listed in by Relaxo, or null. Uses the unique index on "boxKey". */
export async function listedCarton(db: DbOrTx, boxKey: string): Promise<{ id: number; cartonKey: string; cartonRaw: string } | null> {
  // By the QR key, or by the box's number when the list came from Relaxo's file (both use the unique index).
  const n = (boxKey.match(/-(\d{6,})$/)?.[1] ?? '').slice(-10).replace(/^0+(?=\d)/, '')
  const r = await db.execute<{ id: number; cartonKey: string; cartonRaw: string }>(sql`
    SELECT id, "cartonKey", "cartonRaw" FROM carton_boxes WHERE "boxKey" = ${boxKey} OR "boxKey" = ${`box-serial:${n || '-'}`} LIMIT 1`)
  return r.rows[0] ? { ...r.rows[0], id: Number(r.rows[0].id) } : null
}
