// The WhatsApp stock-photo list (owner, 15 Dec 2026; docs/architecture/stock-photos.md). Server only.
//
// Every article colour with a photo that has pairs in stock or pairs still to come on an open Relaxo
// bill (status expected / partial, cartons not yet received), grouped by article name + colour like
// the shop. Old MRP: stock whose box / carton label shows an MRP below the latest one (MRP_STOCK, the
// same lot rule as stock by made month). 2 queries in parallel (the list; the live extra discounts).
// Nothing is cached: stock changes all day.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { expandSizeRange, sizeSortOrders } from '@/lib/catalog/sizes'
import { LATEST_MRP } from '@/lib/shop/latest-mrp'
import { MRP_STOCK } from '@/lib/inventory/dated-stock'
import { discountFor, productKey, todayInIndia, type ShopDiscount } from '@/lib/shop/store-model'
import { sortItems, type StockPhotoItem, type StockPhotoRange } from './model'

type Row = {
  id: number
  name: string
  code: string
  color: string
  segment: string | null
  division: string | null
  type: string | null
  photo: string
  width: number | null
  height: number | null
  inStock: string[] | null
  ordered: Array<{ f: string; t: string }> | null
  sizes: string[] | null
  mrp: string | null
  /** Pairs in stock per size and label MRP. */
  lots: Array<{ m: string | number; s: string; o: number; n: number }> | null
  /** Pairs in stock per size (sizes with stock only). */
  pairs: Array<{ s: string; n: number }> | null
}

export async function buildStockPhotoList(db: DbOrTx, today = todayInIndia()): Promise<StockPhotoItem[]> {
  const [rows, discounts] = await Promise.all([
    db.execute<Row>(sql`
      WITH ${MRP_STOCK}, bal AS (
        SELECT s."articleId", s."sizeLabel" AS size, s."sortOrder" AS ord, sum(b.quantity)::int AS q
        FROM stock_balances b JOIN article_sizes s ON s.id = b."skuId"
        GROUP BY s.id HAVING sum(b.quantity) > 0),
      open AS (
        SELECT l."articleCode" AS code, l."colourCode" AS col, l."sizeFrom" AS f, l."sizeTo" AS t
        FROM purchase_bill_lines l JOIN purchase_bills pb ON pb.id = l."billId"
        WHERE pb.status IN ('expected', 'partial')
          AND l.cartons > (SELECT count(*) FROM carton_receipts c WHERE c."billLineId" = l.id AND c.status = 'active')),
      pick AS (
        SELECT a.id,
               (SELECT json_agg(json_build_object('f', o.f, 't', o.t)) FROM open o
                 WHERE o.code = upper(btrim(a."artCode")) AND o.col = upper(btrim(a."colorCode"))) AS ordered
        FROM articles a
        WHERE EXISTS (SELECT 1 FROM article_photos p WHERE p."articleId" = a.id))
      SELECT a.id, a."artName" AS name, a."artCode" AS code, a.color, a.segment,
             coalesce(nullif(btrim(a.division), ''), initcap(c.brand)) AS division,
             nullif(btrim(coalesce(a."productType", '')), '') AS type,
             ph.url AS photo, ph.width, ph.height,
             (SELECT json_agg(bal.size ORDER BY bal.ord) FROM bal WHERE bal."articleId" = a.id) AS "inStock",
             (SELECT json_agg(json_build_object('s', bal.size, 'n', bal.q) ORDER BY bal.ord) FROM bal WHERE bal."articleId" = a.id) AS pairs,
             pick.ordered,
             (SELECT json_agg(s."sizeLabel" ORDER BY s."sortOrder") FROM article_sizes s WHERE s."articleId" = a.id) AS sizes,
             ${LATEST_MRP} AS mrp,
             (SELECT json_agg(json_build_object('m', ms.mrp, 's', s."sizeLabel", 'o', s."sortOrder", 'n', ms.n))
                FROM mrp_stock ms JOIN article_sizes s ON s.id = ms."skuId" WHERE s."articleId" = a.id) AS lots
      FROM pick JOIN articles a ON a.id = pick.id
      LEFT JOIN catalog_articles c ON c.id = a."catalogArticleId"
      CROSS JOIN LATERAL (SELECT p.url, p.width, p.height FROM article_photos p WHERE p."articleId" = a.id ORDER BY p."sortOrder", p.id LIMIT 1) ph
      WHERE pick.ordered IS NOT NULL OR EXISTS (SELECT 1 FROM bal WHERE bal."articleId" = a.id)`),
    db.execute<{ artName: string; color: string; pct: string; endsOn: string | null }>(sql`
      SELECT "artName", color, pct, "endsOn"::text AS "endsOn" FROM shop_discounts
      WHERE "endsOn" IS NULL OR "endsOn" >= (now() AT TIME ZONE 'Asia/Kolkata')::date`),
  ])
  const disc: ShopDiscount[] = discounts.rows.map((d) => ({ artName: d.artName, color: d.color, pct: Number(d.pct), endsOn: d.endsOn }))
  return groupRows(rows.rows, disc, today)
}

/** Rows (one per article code + colour) → photos (one per article name + colour). Exported for tests. */
export function groupRows(rows: Row[], discounts: ShopDiscount[], today: string): StockPhotoItem[] {
  const items = new Map<string, StockPhotoItem>()
  for (const r of rows) {
    const range = toRange(r)
    if (!range) continue
    const key = productKey(r.name, r.color)
    const item = items.get(key)
    if (item) {
      item.ranges.push(range)
      item.division ??= r.division
      continue
    }
    items.set(key, {
      key, name: r.name.trim(), color: r.color.trim(), division: r.division,
      // Photos shared by several codes are stored as url#CODE (article_photos.url is unique).
      photo: r.photo.split('#')[0], photoW: r.width, photoH: r.height,
      ranges: [range],
      discountPct: discountFor(discounts, r.name, r.color, today)?.pct ?? null,
    })
  }
  for (const i of items.values()) i.ranges.sort((a, b) => firstOrder(a) - firstOrder(b) || a.code.localeCompare(b.code))
  return sortItems([...items.values()])
}

/** Children's 11–13 before 1 (same scale as the shop). */
function firstOrder(r: StockPhotoRange): number {
  const s = [...r.inStock, ...r.arriving]
  return s.length ? (sizeSortOrders(s).get(s[0]) ?? 999) : 999
}

function toRange(r: Row): StockPhotoRange | null {
  const inStock = r.inStock ?? []
  const have = new Set(inStock)
  const coming = new Set<string>()
  for (const o of r.ordered ?? []) {
    const x = expandSizeRange(o.f, o.t)
    if (x.ok) for (const s of x.sizes) if (!have.has(s)) coming.add(s)
  }
  if (inStock.length === 0 && coming.size === 0) return null
  // Arriving sizes in the article's own size order (sizes outside the master go last, in chart order).
  const all = [...new Set([...(r.sizes ?? []), ...coming])]
  const order = sizeSortOrders(all)
  const arriving = [...coming].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
  const mrp = r.mrp == null ? null : Number(r.mrp)
  return { code: r.code, segment: r.segment, type: r.type, mrp, inStock, arriving, oldMrp: oldMrpOf(r.lots ?? [], mrp, have), stock: stockOf(r) }
}

/** Pairs per size in stock, split by the MRP on their labels (highest first); the rest have no label MRP. */
function stockOf(r: Row): StockPhotoRange['stock'] {
  return (r.pairs ?? []).map((p) => {
    const by = new Map<number, number>()
    for (const l of r.lots ?? []) {
      const m = Number(l.m)
      if (l.s === p.s && m > 0 && Number(l.n) > 0) by.set(m, (by.get(m) ?? 0) + Number(l.n))
    }
    return { size: p.s, pairs: Number(p.n), byMrp: [...by].sort((a, b) => b[0] - a[0]).map(([mrp, pairs]) => ({ mrp, pairs })) }
  })
}

/** Sizes in stock at a label MRP below the latest one (half a rupee of slack), lowest MRP first. */
function oldMrpOf(lots: NonNullable<Row['lots']>, latest: number | null, have: Set<string>): StockPhotoRange['oldMrp'] {
  if (latest == null) return []
  const by = new Map<number, Array<{ s: string; o: number }>>()
  for (const l of lots) {
    const m = Number(l.m)
    if (!(m > 0 && m < latest - 0.5) || !have.has(l.s)) continue
    const list = by.get(m) ?? []
    if (!list.some((x) => x.s === l.s)) list.push({ s: l.s, o: l.o })
    by.set(m, list)
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([m, list]) => ({ mrp: m, sizes: list.sort((a, b) => a.o - b.o).map((x) => x.s) }))
}
