-- detect: select exists (select 1 from pg_indexes where schemaname = current_schema() and indexname = 'order_items_order_idx') and exists (select 1 from pg_indexes where schemaname = current_schema() and indexname = 'bill_lines_order_idx') as present
--
-- Order and bill lines by order (audit DB-01, owner approved 15 Dec 2026). Opening an order, the
-- picker/dispatch detail, printing a bill and every bill edit read the lines of ONE order, but
-- order_items and bill_lines had no index on "orderId": each read scanned every line ever saved
-- (TEST, 15 Dec: Seq Scan over all 3,612 order lines, 47 pages, for one order). They grow by about
-- 15 rows per bill, forever.
--
-- Cost: one more small index updated per saved line (microseconds). Adds indexes only; no data change.
-- Tables are small, so the short write lock while each index is built is not noticeable.

CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items ("orderId");
CREATE INDEX IF NOT EXISTS bill_lines_order_idx ON bill_lines ("orderId");
