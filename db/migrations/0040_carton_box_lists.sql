-- detect: select exists (select 1 from information_schema.tables where table_name = 'carton_boxes') as present
--
-- Carton ↔ box lists from Relaxo (owner, 14 Dec 2026; docs/architecture/carton-box-links.md).
-- Relaxo sends, weekly or monthly until the stocktake is finished, an Excel of the box labels packed
-- in each carton label we counted. The boxes are compared with stock (scans, bills, cartons) and an
-- admin applies the fixes (lib/inventory/carton-lists.ts).
--
-- carton_box_imports  one row per uploaded file: who, when, how many boxes / cartons were added.
-- carton_boxes        one row per box: its label key (unique: a box is in one carton only), the
--                     carton label key, what the box label says, and the fix already applied for it
--                     ("fixCarton" / "fixScanned" / "fixUnscanned" pairs, "fixSeq" times changed).
--                     Size corrections of a carton are stock_movements with "sourceType" 'carton_list'.
--
-- Additive only; no data changed. Rollback: 0040_carton_box_lists.down.sql.

CREATE TABLE carton_box_imports (
  id          serial PRIMARY KEY,
  "fileName"  text NOT NULL DEFAULT '',
  boxes       integer NOT NULL DEFAULT 0,
  cartons     integer NOT NULL DEFAULT 0,
  "userId"    text REFERENCES "user"(id) ON DELETE SET NULL,
  "userName"  text NOT NULL DEFAULT '',
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE carton_boxes (
  id             bigserial PRIMARY KEY,
  "importId"     integer NOT NULL REFERENCES carton_box_imports(id),
  "cartonKey"    text NOT NULL,
  "cartonRaw"    text NOT NULL,
  "boxKey"       text NOT NULL,
  "boxRaw"       text NOT NULL,
  "articleCode"  text NOT NULL DEFAULT '',
  "colourCode"   text NOT NULL DEFAULT '',
  "sizeLabel"    text NOT NULL DEFAULT '',
  mrp            numeric(10, 2),
  "fixCarton"    integer NOT NULL DEFAULT 0,
  "fixScanned"   integer NOT NULL DEFAULT 0,
  "fixUnscanned" integer NOT NULL DEFAULT 0,
  "fixSeq"       integer NOT NULL DEFAULT 0,
  "fixedAt"      timestamptz,
  "fixedBy"      text REFERENCES "user"(id) ON DELETE SET NULL,
  "createdAt"    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX carton_boxes_box ON carton_boxes ("boxKey");
CREATE INDEX carton_boxes_carton ON carton_boxes ("cartonKey");
