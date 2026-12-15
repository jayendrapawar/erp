-- Rollback of 0042_order_line_indexes.sql: only removes the two indexes (no data involved).
DROP INDEX IF EXISTS order_items_order_idx;
DROP INDEX IF EXISTS bill_lines_order_idx;
