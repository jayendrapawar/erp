# Carton ↔ box links from Relaxo (design)

Status: LIVE. Steps 1–4 (Carton lists screen, Stocktake → Reports → **Carton lists**, `/inventory/cartons`)
live 14 Dec 2026 (main de20889, migration 0040 on production). Step 5 for the **scanner** built 14 Dec 2026
(below); Receive (Purchases) does not use the lists (owner: lists come only until the stocktake is done).

## The problem today

- A sealed carton counted in Stocktake adds its pairs as **carton** stock. Its pairs per size are an
  assortment a worker confirmed, not facts from the carton.
- A box scanned in Stocktake adds +1 **scanned**. We cannot tell whether it came out of a carton we
  already counted, so a box counted inside its carton *and* on its own is counted twice
  (owner decision 9 Dec 2026: never take a pair off a carton on a guess).
- At billing, a box that was never scanned in takes a pair from **carton** stock of its size, else from
  hand-counted stock, else nothing (`lib/billing/bill-stock.ts`). The app does not know *which*
  carton it came from, so it can't say how many pairs are still inside a given carton.

Relaxo says it can give, for each carton label (the carton "link"), the box labels (box "links") packed
inside. Both are the QR texts we already scan, so the parser (`lib/qr/parser.ts`) turns each into the
same duplicate key (`dedupeKey`) used by `scan_events`, `bill_scans` and `carton_receipts`. That key is
the join: no guessing.

## The flow

```
1. Download carton list ──► 2. Relaxo returns boxes ──► 3. Upload ──► 4. Check ──► 5. Apply fixes
   (cartons we counted        per carton                 (stored as    (compare     (admin taps Apply;
    or received)                                          links)        with stock)  every fix undoable)
```

### 1. Download carton list (for Relaxo)

Stocktake → Reports (and Purchases): **Download cartons for Relaxo** → Excel, one row per active
`carton_receipts` row: carton QR text (as scanned), article, colour, size range, counted/received on,
by whom, and whether its boxes are already known. Option: only cartons whose boxes are not known yet.

### 2–3. Upload Relaxo's file

Admin uploads the file Relaxo sends. Every box QR text is read with the same parser as a scan:

- article, colour, size and MRP from the box label;
- the box's duplicate key (needs the serial on the label; boxes without one are listed, not linked);
- the carton matched by its duplicate key (or its serial, if Relaxo gives only the serial).

Stored in a new table (one row per box; a box belongs to one carton only):

| Column | Meaning |
|---|---|
| `boxKey` (unique) | the box's duplicate key |
| `boxRaw` | the box QR text from Relaxo |
| `cartonKey` | the carton's duplicate key |
| `articleCode`, `colourCode`, `sizeLabel`, `mrp`, `skuId` | read from the box label |
| `importId` | which upload it came from (a small `carton_box_imports` table: file, who, when, counts) |
| `fixedAt`, `fixKind`, `movementId` | filled when a fix is applied (makes Apply safe to repeat) |

Uploading the same file twice adds nothing. A box listed under two different cartons is refused and
shown, not stored twice.

### 4. Check against stock (one query, nothing written)

For each carton in the file, every box gets one state:

| Box state | How we know | What's wrong | Fix |
|---|---|---|---|
| **Still in carton** | not scanned, not billed | nothing | — |
| **Counted twice** | carton counted sealed **and** this box has an active Stocktake scan | +1 too many | −1 **carton** of that size (the box scan stays: it is the exact record) |
| **Sold, carton not reduced** | box on a bill that took from hand-counted stock (`stockSource` unscanned) | hand-counted stock went down instead of the carton | −1 **carton**, +1 back to **hand-counted** |
| **Sold, no stock taken** | box on a bill with `stockSource` unscanned_dispatch | carton still holds a pair that left | −1 **carton** |
| **Sold from carton** | bill took from carton stock | nothing | — |
| **Wrong size in carton** | Relaxo's sizes differ from the pairs per size we counted | sizes off (total may be right) | per size: + / − **carton** to match Relaxo |
| **Carton not counted** | boxes known but carton never counted/received | info only | — (shown so someone can look) |

Shown as a review screen: one card per carton (article, colour, "12 boxes: 7 inside, 3 sold,
2 counted twice"), problems in colour, a total at the top ("−9 pairs carton stock, +2 hand-counted").

### 5. Apply fixes (admin only)

**Apply** posts the fixes in one transaction:

- `stock_movements` with movement type `adjustment`, source `carton_box`, idempotency key
  `carton_box:<boxId>:<kind>`, reason "Relaxo carton list: counted twice / sold from carton / size";
- the same per-size lock as billing and hand corrections (`pg_advisory_xact_lock(7301, sku)`);
- never below zero: if a size has less carton stock than the fix needs, that box is held back and
  shown ("carton stock already 0 — check by hand");
- waiting cartons (not in master yet) get their `waitingSizes` corrected instead of movements;
- an audit row with the counts.

**Undo** of an applied fix posts the reverse movement, like every other undo.

## After the links exist (the everyday rules)

Once a carton's boxes are known, the screens use the facts instead of guesses:

1. **Stocktake, carton scan:** pairs per size come from Relaxo's list (no assortment to choose), minus
   boxes already scanned or sold: "12 boxes, 2 already scanned → count +10".
2. **Stocktake, box scan** of a box whose carton was counted sealed: the pair **moves** carton →
   scanned (−1 / +1, no change in total) and the phone says "From carton SX0703G … — moved, not
   added". This brings back "Box from carton", but only when Relaxo's list says so.
3. **Billing:** a box from a counted carton takes from **carton** stock (as now), and the carton's
   "still inside" count goes down.
4. **Purchases → Receive:** a received carton with a known list adds its real sizes.
5. **Undo a carton** is refused while fixes from its list are applied (undo the fixes first).

## Cost on Neon Free (AGENTS.md)

| Action | Statements | Expected time | Notes |
|---|---|---|---|
| Download carton list | 1 read | ~0.3 s warm, +1–3 s cold start | Excel built on the server |
| Upload Relaxo file (~600 boxes) | read: 0 statements; save: 1 transaction, 4–5 statements | ~0.5–1 s | file read on the server, sent twice (read, then save); ~150 bytes/box, 10,000 boxes ≈ 2 MB |
| Check (review screen) | 3 reads in 2 round trips (boxes + cartons in parallel, then stock of those sizes) | ~0.3–0.6 s warm | no per-box queries |
| Apply fixes | 1 transaction, ~10 statements whatever the number of boxes | ~0.5–1 s | reads again after locking the sizes, so a bill made meanwhile is seen |
| Box scan with a link | +1 indexed lookup inside the existing scan transaction | +~5 ms | |
| Carton scan with a list | the existing read + 1 indexed lookup | +~5 ms | |
| Billing | 0 extra (a join inside the existing statement) | — | |

Indexes: `carton_boxes(boxKey)` unique, `carton_boxes(cartonKey)`. The existing partial indexes on
`scan_events (purpose, dedupeKey)`, `bill_scans (dedupeKey)` and `carton_receipts (dedupeKey)` serve the
joins. No polling, no cache, no new service.

## Risks to data and how they are handled

- **Relaxo's list is wrong or partial** → nothing changes stock on upload; an admin reviews and taps
  Apply; every fix is undoable.
- **Same file uploaded twice / Apply tapped twice** → unique box key and idempotency keys; no repeat.
- **A box in two cartons** → refused and listed.
- **Box labels without a serial** (some old layouts) → can't be linked; listed.
- **Carton stock already used up by bills** → fix held back, never negative.
- **Older bills**: a bill already printed is never changed; only stock movements are added.
- **"Counted twice" fix choice** → carton −1 keeps the box scan; voiding the box scan instead would give
  the same total but lose the exact record of the loose box.

## Build order (each step small and testable)

1. Migration: `carton_box_imports`, `carton_boxes` (needs owner OK).
2. Parser test with Relaxo's sample; upload screen + Download carton list.
3. Check screen (read only) — **useful on its own**: shows how many pairs are counted twice today.
4. Apply / Undo fixes.
5. Everyday rules (carton scan from list, box scan moves from carton, Receive).

## Scanner with Relaxo lists (built 14 Dec 2026)

- **Carton scan:** when the carton's list was uploaded, the card shows "Relaxo's list of this carton"
  (pairs per size) and the Sealed button counts exactly those, no assortment to choose. Boxes of it already
  scanned, sold or received on their own come off the carton in the same transaction ("the carton adds 10").
  The worker can still count it another way if the carton does not match; Carton lists then shows the
  difference for the admin. A list with another article/colour or a size outside the label's range is not
  offered (the card says why).
- **Box scan:** a box of a counted carton in a list moves carton → scanned (−1 carton, +1 scanned; the
  phone shows "From a counted carton — moved, not added"). Undoing the scan puts it back in the carton. Only
  that box is settled: other fixes of the carton (sold boxes, sizes) wait for an admin's Apply.
- A box of a carton nobody counted is an ordinary loose pair.
- Code: `lib/inventory/carton-list-settle.ts` (settleFixes, listedCarton) used by `stocktake-carton.ts`
  (count `fromList`) and `scan-service.ts` (recordBoxScan, voidScanEvent). Cost: one indexed read per box
  scan (`carton_boxes.boxKey`); ~6 statements more only when the box is listed.
- Tested on production inside a transaction that is always rolled back (made-up article ZZT999G), because
  the development database branch had expired; `tests/db/carton-lists.test.ts` covers the same for a dev DB.

## Owner decisions (14 Dec 2026)

1. Relaxo will mostly send **Excel**. No sample yet: the reader (`lib/inventory/carton-list-read.ts`)
   accepts carton + box on one row, or a carton row with its box rows below, several labels in a cell,
   and links; anything it can't place is listed, never guessed. Check it against the first real file.
2. Counted twice → take the pair off the **carton** (the box scan stays).
3. Only an **admin** applies fixes or removes a list (`cartons.lists.fix`). Admin, supervisor and
   accountant see the check, download and upload (`cartons.lists`).
4. Lists come **weekly or monthly until the stocktake scanning is finished**, not with each invoice. So
   step 5 (Receive using the list) is not needed for now; the download offers "Cartons without a list"
   so each round asks Relaxo only for new cartons.

## How it is built

| Part | File |
|---|---|
| Tables (migration 0040) | `carton_box_imports`, `carton_boxes` (`lib/db/schema.ts`) |
| Reading the file (pure) | `lib/inventory/carton-list-read.ts` |
| What to fix (pure) | `lib/inventory/carton-fix-plan.ts` — per box: where it should be counted vs where it is; fix = need − already applied |
| Save, check, apply, remove, download | `lib/inventory/carton-lists.ts` |
| Carton undo refused while fixes are in stock | `lib/inventory/carton-list-guard.ts`, used by `voidCartonReceipt` |
| API | `app/api/carton-lists/route.ts` (check, download, upload), `app/api/carton-lists/fix/route.ts` (apply, remove) |
| Screen | `app/inventory/cartons/page.tsx`, `components/carton-lists/carton-lists-page.tsx` |
| Tests | `tests/inventory/carton-lists.test.ts` (reader + plan), `tests/db/carton-lists.test.ts` (whole flow) |

Fix movements: `movementType` `adjustment`; box fixes `sourceType` `carton_box` (key
`carton_box:<box id>:<n>:<provenance>`), size fixes `carton_list` (key `carton_list:<receipt id>:<sku>:<n>`).
A carton is held (nothing posted) when the list's pairs differ from the counted pairs, a box is not in
the master, or the carton is waiting for its article. Remove list reverses its fixes and deletes its
boxes (the upload record stays); refused if that would take stock below zero.
