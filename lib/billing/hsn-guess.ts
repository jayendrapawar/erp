// HSN printed on a bill line when the line has none (owner, 14 Dec 2026: "fill the most common HSN for the
// article that don't have HSN"). Server only.
//
// Order, most specific first:
//   1. the line's own HSN (stamped from the article when billed: stampBillLineHsn),
//   2. the article's HSN (by code, else by name; the most common over its colours),
//   3. the same code in another segment (FL0185G / FL0185L / FL0185S),
//   4. the same code prefix (SF, SX, SS, FL, PUL, PUG …: one HSN each in practice),
//   5. the article's division (Sparx, Flite PU, Bahamas …).
// "Most common" = the HSN most article rows of that group have (ties: the lower HSN).
//
// Only printed, never saved: bill_lines keep their stamped HSN (or NULL), so typing the real HSN in
// Master → Articles fixes every later print. Costs no extra query: a CTE in the print query, read only
// for lines without an HSN (a few ms over the articles table).

import { sql, type SQL } from 'drizzle-orm'

/** CTE to put after WITH in a query that uses lineHsnSql. */
export const HSN_GUESS_CTE = sql`hsn_guess AS (
  SELECT DISTINCT ON (k) k, hsn FROM (
    SELECT k, hsn, count(*) AS n FROM (
      SELECT 'C:' || upper(btrim(a."artCode")) AS k, a.hsn FROM articles a WHERE a.hsn <> '' AND btrim(a."artCode") <> ''
      UNION ALL SELECT 'N:' || upper(btrim(a."artName")), a.hsn FROM articles a WHERE a.hsn <> '' AND btrim(a."artName") <> ''
      UNION ALL SELECT 'F:' || left(upper(btrim(a."artCode")), length(btrim(a."artCode")) - 1), a.hsn FROM articles a
        WHERE a.hsn <> '' AND upper(btrim(a."artCode")) ~ '^[A-Z]+[0-9A-Z]*[0-9][0-9A-Z]*[A-Z]$'
      UNION ALL SELECT 'P:' || substring(upper(btrim(a."artCode")) FROM '^[A-Z]+'), a.hsn FROM articles a
        WHERE a.hsn <> '' AND upper(btrim(a."artCode")) ~ '^[A-Z]+[0-9]'
      UNION ALL SELECT 'D:' || a.division, a.hsn FROM articles a WHERE a.hsn <> '' AND a.division <> ''
    ) x GROUP BY k, hsn
  ) y ORDER BY k, n DESC, hsn
)`

/**
 * The HSN to print for a bill line: its own, else the guess above ('' when nothing fits).
 * `own` = the line's stamped HSN column, `art` = its article number column (code or name as typed).
 */
export function lineHsnSql(own: SQL, art: SQL): SQL {
  return sql`coalesce(nullif(${own}, ''), (
    SELECT g.hsn
    FROM (SELECT upper(btrim(${art})) AS k) l
    LEFT JOIN LATERAL (
      SELECT upper(btrim(a."artCode")) AS code, a.division FROM articles a
      WHERE btrim(a."artCode") <> '' AND (upper(btrim(a."artCode")) = l.k OR upper(btrim(a."artName")) = l.k)
      ORDER BY (upper(btrim(a."artCode")) = l.k) DESC, a.active DESC LIMIT 1) a ON true
    JOIN hsn_guess g ON g.k IN ('C:' || l.k, 'N:' || l.k,
      'F:' || left(coalesce(a.code, l.k), length(coalesce(a.code, l.k)) - 1),
      'P:' || substring(coalesce(a.code, l.k) FROM '^[A-Z]+'),
      'D:' || a.division)
    ORDER BY strpos('CNFPD', left(g.k, 1)) LIMIT 1), '')`
}
