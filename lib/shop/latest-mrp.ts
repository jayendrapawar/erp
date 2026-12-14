// Latest MRP of an article code (owner, 4 Dec 2026), shared by the retailer shop (lib/shop/catalogue.ts)
// and the WhatsApp stock photos (lib/stock-photos/list.ts): the newest of (a) the MRP on purchase
// bills of that code (bill date; same colour first on one bill) and (b) MRPs of scanned boxes with a
// manufacture month. Only when neither exists: the MRP seen most recently at receiving / billing.
// Never another code's MRP (child / gents codes differ). Server only.

import { sql, type SQL } from 'drizzle-orm'

/** The latest MRP (numeric, or NULL) of the article row aliased `a` in the surrounding query. */
export const LATEST_MRP: SQL = sql`COALESCE(
  (SELECT x.mrp FROM (
     SELECT l.mrp, b."billDate" AS at, (l."colourCode" = upper(btrim(a."colorCode")))::int AS same
     FROM purchase_bill_lines l JOIN purchase_bills b ON b.id = l."billId"
     WHERE l."articleCode" = upper(btrim(a."artCode")) AND b.status <> 'cancelled' AND l.mrp > 0
     UNION ALL
     SELECT m.mrp, make_date(m."mfgYm" / 100, m."mfgYm" % 100, 1), 0
     FROM article_mrps m
     WHERE m."artCode" = upper(btrim(a."artCode")) AND m."mfgYm" % 100 BETWEEN 1 AND 12 AND m."mfgYm" / 100 BETWEEN 2000 AND 2100
   ) x ORDER BY x.at DESC, x.same DESC, x.mrp DESC LIMIT 1),
  (SELECT m.mrp FROM article_mrps m WHERE m."artCode" = upper(btrim(a."artCode"))
    ORDER BY m."lastSeenAt" DESC NULLS LAST, m.mrp DESC LIMIT 1))`
