-- Rollback of 0040_carton_box_lists.sql. Remove every carton list first (Carton lists → Remove list),
-- so the stock fixes made from them are reversed; their stock_movements stay in the ledger.
DROP TABLE IF EXISTS carton_boxes;
DROP TABLE IF EXISTS carton_box_imports;
