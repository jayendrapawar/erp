// Carton undo guard for Relaxo carton lists (server only; kept apart from carton-lists.ts so Purchases
// does not load the Excel reader). docs/architecture/carton-box-links.md.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/** For undoing a carton (voidCartonReceipt): true while fixes from its Relaxo list are in stock. */
export async function cartonHasListFixes(db: DbOrTx, receiptId: number, cartonKey: string): Promise<boolean> {
  const r = await db.execute<{ fixed: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM carton_boxes WHERE "cartonKey" = ${cartonKey} AND ("fixCarton" <> 0 OR "fixScanned" <> 0 OR "fixUnscanned" <> 0))
        OR EXISTS (SELECT 1 FROM stock_movements m WHERE m."sourceType" = 'carton_list' AND m."sourceId" = ${String(receiptId)}
                   GROUP BY m."skuId" HAVING sum(m.quantity) <> 0) AS fixed`)
  return Boolean(r.rows[0]?.fixed)
}
