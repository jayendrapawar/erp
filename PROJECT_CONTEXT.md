# Shayona — Project Context

Last verified against the code: **15 Dec 2026** (branch `development`, audit at 4f5ff10; Stage 1 changes up to f094597).
Audit companions: [TECHNICAL_ROADMAP.md](TECHNICAL_ROADMAP.md) (issues + plan), [TESTING_STATUS.md](TESTING_STATUS.md) (what was tested).
Detailed per-feature notes live in [docs/architecture/](docs/architecture/); this file is the map.

---

## 1. What the business is and what the app does

Shayona is a footwear wholesaler in Surat (brands: Relaxo's Sparx, Flite, Bahamas and others). It buys cartons from
Relaxo, stores them in a godown, takes orders from retailers (through salesmen, a retailer web shop and walk-ins),
picks and bills them, dispatches through tempo drivers, and collects money.

The app runs this whole chain:

```
Purchase bills (Relaxo, mail/upload) ─► Receive cartons ─► Stock (ledger) ◄─ Stocktake scanner
                                                              │
Salesman / Shop / Walk-in order ─► Picker ─► Biller (scan boxes, bill) ─► Dispatcher (tempo) ─► Delivered
                                                              │
                                     Sale bill (frozen amounts, GST) ─► Party ledger ◄─ Payments / Collections / Credit notes
```

Expected volume (owner, 15 Dec 2026): 600 bills/month, 800–1,000 in peak season (25–40 bills a day). ~30 KB of
data per bill.

## 2. Technology stack

| Layer | Choice |
|---|---|
| Framework | Next.js **16.4.5** App Router (Turbopack dev), React 19.2, TypeScript 5.7 strict |
| UI | Tailwind CSS 4, shadcn/Base UI components, lucide icons, recharts; dark theme default + toggle; Hindi + English (lib/i18n) |
| Data | PostgreSQL on **Neon Free** (Singapore), Drizzle ORM + raw SQL, node-postgres pool (max 10, 15 s connect timeout, one retry for reads) |
| Auth (staff) | Better Auth 1.7 — Google sign-in only on the live site; roles in `user.role` (comma list), read from DB per request; 5-min cookie cache; 30-day sessions |
| Auth (retailers) | Separate PIN sign-in for `/shop` (scrypt hash, lockout, signed httpOnly cookie) — lib/shop/auth.ts |
| Hosting | Vercel (functions pinned to `sin1` next to the DB); `main` deploys to production |
| Files | Vercel Blob (article photos, shop images, catalogue photos) |
| Integrations | Gmail IMAP (Relaxo bill mail import), SMTP (bill e-mails), Safexpress tracking, WhatsApp via a Baileys "linked device" sender on the office PC (tools/whatsapp-sender, polls the app with a bearer token), tesseract.js OCR (label photos), Vercel Analytics |
| Offline | Service worker (public/sw.js), IndexedDB outbox for orders/collections (lib/outbox*), IndexedDB scan queue (lib/offline-queue + sync-engine) |
| Tests | Node test runner via tsx: `npm test` (311 unit tests), `npm run test:db` (integration tests in a throw-away schema of the TEST DB) |

Size: ~62,000 lines of TypeScript in app/components/lib; 49 Drizzle tables + ~20 raw-SQL tables; 41 numbered
migrations (custom runner `scripts/db/migrate.ts`, never drizzle-kit push).

## 3. Environments and databases (critical)

| | LIVE | TEST |
|---|---|---|
| Neon | project green-brook-45938907, endpoint `ep-fancy-feather-biuadaj5` | old production, endpoint `ep-royal-tooth-b3ub6jie` |
| Env file | `.env.neon` | `.env.local` (+ `.env`) |
| Used by | Vercel Production only | local `next dev`, tests, Vercel Preview + Development |
| Data | fresh since 14 Dec 2026 (master data + stock copied; numbering fresh) | real history until 14 Dec; customer phones/e-mails masked |
| Compute | locked at 0.25 CU (stays inside Free 100 CU-h) | Free |

Rules: never connect local work or tests to LIVE; migrations only with approval; back up before any LIVE change.
Test sign-in (email + password) works only in `next dev`, off Vercel, never against the LIVE endpoint (lib/dev-login.ts).

## 4. Roles and access

Roles: admin, supervisor, accountant, warehouse, salesman, picker, biller, dispatcher (lib/permissions.ts holds the
whole permission map). A new Google user gets the placeholder role `user` = no access until an admin assigns roles.
The owner's e-mail is auto-promoted to admin (lib/auth.ts).

Every server action and API route calls a guard (`requirePermission` / `requireAnyRole` or a local wrapper of them);
pages call `requirePageUser`. Verified for all exported actions and routes on 15 Dec 2026 (TESTING_STATUS.md §3).

| Screen | admin | accountant | supervisor | salesman | biller | dispatcher | warehouse | picker |
|---|---|---|---|---|---|---|---|---|
| Home, Stocktake report (/dashboard), Inventory, Stocktake scanner | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Orders (hub per role) | admin hub | admin hub | – | salesman | biller | dispatcher | – | – (Home figures only) |
| Payments | ✓ | ✓ | – | view + collect | – | – | – | – |
| Purchases | ✓ | ✓ | ✓ | – | – | – | ✓ | – |
| Master (users, retailers, articles …) | ✓ | ✓ (no users/sets/bill/settings) | – | – | – | – | – | – |
| Reports | ✓ | ✓ | ✓ (pickers) | – | – | – | – | – |
| Carton lists | ✓ | ✓ | ✓ | – | – | – | – | – |
| Stock photos | ✓ | ✓ | ✓ | ✓ | – | – | – | – |

## 5. Module map

Each module: purpose · main screens · key tables · server entry points · main risks.

### 5.1 Orders & Billing (`/orders`, `/orders/admin|salesman|biller|dispatcher`)
- **Purpose:** order intake → picking → billing → dispatch. The heart of the app.
- **Salesman:** new order with size matrix per colour, sets, article notes (MRP only, Disc %, carton pack, MIX
  colour), drafts kept on the phone, offline outbox, voice order (separate branch), Bill as Shayona/Sai/Cash.
- **Biller:** queue of picked orders; scan boxes (QR) against the order (size/colour mismatch colours), item
  discounts, bill types (within state / outside / without GST / walk-in), bundles + cartons, picker + helper splits,
  Direct bill drafts (bill without an order), Receipts list, print/PDF/e-mail/WhatsApp, edit/cancel/restore bill.
- **Dispatcher:** pick up bills per delivery partner/area, mark delivered.
- **Admin hub:** all tabs, loads one tab at a time via `GET /api/orders/admin-tab`; order ↔ direct bill match;
  procurement summary/shortfall.
- **Tables:** orders, order_items, bill_lines, sale_bills, bill_scans, direct_bill_drafts, order_picker_splits,
  document_sequences, delivery_partners, order_sets.
- **Entry points:** app/actions/orders.ts, billing.ts, delivery.ts, bill-*.ts; lib/billing/*, lib/orders/*.
- **Money rules:** lib/billing/bill-totals.ts — integer paise, basis points; rate per pair = MRP − line disc %
  rounded **up** to the rupee; bill discount (default 4.75 %, none without GST); CGST/SGST 2.5 % each or IGST 5 %,
  each rounded half-up to the paisa; round-off to the nearest rupee. Amounts are frozen in `sale_bills` (CHECK
  constraints tie them together; a trigger forbids edits). Three bill counters: Shayona GST (no prefix), Sai without
  GST (`E…`), walk-in (`W…`); numbers taken inside the billing transaction under a row lock (no gaps, no duplicates).
- **Risks:** largest components (salesman-dashboard 3,167 lines, biller-dashboard 2,826, billing-scanner-page 1,951);
  full catalogue embedded in every Orders page render (PERF-02, see roadmap); the 30-second full-page refresh on the salesman screen was replaced by a list-only refresh (Stage 1, PERF-01).

### 5.2 Payments (`/payments`)
- **Purpose:** party ledger (accounts receivable).
- **Tabs:** Outstanding, Collections (salesman cash/cheque handed over, accepted by office), Bank statement (PDF/Excel
  import + match), Payments, Party statement (PDF), Credit notes, Returns (scan returned boxes → credit note per
  bill), Opening balances.
- **Tables:** party_ledger_entries (append-only, reversals), party_allocations (FIFO + manual), payments (clientId
  idempotent), credit_notes(+lines), receipt_slips, bank_*, payer_aliases, salesman_deposits/day_entries,
  receipt_messages, party_balances.
- **Entry points:** app/actions/payments.ts, collections.ts; lib/payments/*.
- **Rules:** a bill posts one ledger debit in the billing transaction; a party's advance is applied to new bills;
  cancel reverses (paid money becomes advance); early-payment discount; cheque return/bounce.

### 5.3 Inventory (`/inventory`, `/inventory/cartons`, `/inventory/photos`)
- **Purpose:** stock by article/colour/size, cartons vs boxes, movements, unscanned dispatch, made-month filter,
  Relaxo carton lists (box ↔ carton links + fixes), WhatsApp stock photos (phone share + office-PC groups).
- **Tables:** stock_movements (append-only ledger) → stock_balances (trigger-maintained, never written directly),
  carton_receipts, carton_assortments, carton_box_imports, carton_boxes, article_photos.
- **Entry points:** app/actions/inventory.ts, stock-photos.ts; lib/inventory/*, lib/stock-photos/*.

### 5.4 Stocktake / Warehouse scanner (`/scanner`, `/dashboard`)
- **Purpose:** one-time godown stocktake by QR scanning (sealed cartons, open boxes, racks/areas), photo-label OCR
  fallback, missing-article review, hourly per-person report.
- **Tables:** scan_events, stocktake_sessions, racks, locations, missing_article_reviews, flags, legacy_scans.
- **Entry points:** app/actions/scan.ts, scanner.ts, label-match.ts; `POST /api/scanner/scan`; lib/inventory/scan-service.ts.

### 5.5 Purchases (`/purchases`)
- **Purpose:** Relaxo purchase bills (PDF upload or Gmail import), Safexpress status, receive cartons against bills,
  expected vs unexpected stock.
- **Tables:** purchase_bills, purchase_bill_lines, bill_mail_messages, carton_receipts.
- **Entry points:** app/actions/purchases.ts; `/api/purchases/upload|check-mail|transport`; lib/purchases/*.

### 5.6 Master (`/master`, `/master/shop`)
- **Tabs:** Users (roles), Retailers (party master, party codes, GST, tax type, shop PIN), Suppliers, Articles
  (Article → colour → size; codes; photos; upload from Excel), Assortments, Delivery partners, Sets, Bill template
  (rates, bank, QR, terms, bill numbering), Banks, Settings (WhatsApp sender), Shop (Puck page editor, types,
  discounts).
- **Rule:** every write to articles/colours/sizes/retailers must call `bumpCatalogueVersion(tx)` so phones re-download
  the catalogue.

### 5.7 Retailer shop (`/shop`, `/shop/sign-in`, `/shop/orders`)
- **Purpose:** retailers sign in with phone + PIN, browse photos/MRPs, place orders (status `to_confirm`), see their
  orders. Catalogue cached with `unstable_cache` (30 min, tag invalidation).

### 5.8 Reports (`/reports`)
- Sales and Pickers (picker pay per billed pair). GST filing deliberately stays in the old ERP.

### 5.9 Cross-cutting
- Keyboard shortcuts / command palette / go-to keys (components/*keys*, lib/shortcuts).
- Hindi translations (lib/i18n, lib/translations.ts — two mechanisms).
- Audit trail: `audit_events` (who, what, before/after, reason) written for bill/payment changes.
- Reliability: `requirePageUser` (DB trouble → error screen, never false logout), `withDbRetry`, `app/error.tsx`,
  `app/loading.tsx`, list limits + "Show more".

## 6. Data model highlights

- **Catalogue:** articles (one row per article+colour code) → article_colors, article_sizes (SKUs), article_mrps,
  article_photos; catalog_* tables keep the import provenance.
- **Orders:** orders (status enum: to_confirm, pending, assigned, packed, billed, dispatched, delivered, cancelled…),
  order_items (ordered sizes), bill_lines (billed rows per article+MRP), bill_scans (each box scanned onto a bill or
  draft; unique active dedupe key = a box can be on one bill only).
- **Money:** sale_bills (frozen, one active per order, unique active bill number), party_ledger_entries (debits and
  credits, idempotency keys, one reversal each), party_allocations.
- **Stock:** stock_movements (idempotency key, reversal once) → stock_balances via trigger.
- Integrity is enforced mostly **in the database** (unique partial indexes, CHECK constraints, triggers, row locks),
  which is the right place for it.

## 7. Technical constraints (permanent)

- Neon Free: 100 CU-h/month (live locked to 0.25 CU ≈ 13 awake hours/day), 0.5–1 GB storage, **5 GB transfer/month**,
  suspends after 5 min idle, ~1.2 s wake-up. Never add night-time crons or polling that keeps the DB awake.
- Priority order for every feature: fast UX → fewest DB operations → low compute/bandwidth → correct business data
  (never traded away) → maintainable code.
- Laptop used for development: 8 GB RAM; dev server + headless browser have crashed it before — keep browser tests
  short, one tab, GPU off.
- Several Claude sessions work on the same `development` working tree at once — commit only your own files/hunks.

## 8. Deployment

`development` branch → reviewed → merged to `main` → Vercel builds production (~1 min). Migrations run by hand with
`npm run db:migrate -- --env-file .env.neon --confirm ep-fancy-feather-biuadaj5` after a backup
(`npm run db:backup`). Backups are JSONL per table under `backups/<endpoint>/<timestamp>/` on this laptop (git-ignored); since 15 Dec 2026 `scripts/db/daily-backup.cmd` makes a compressed daily copy into a Google Drive folder (30 days kept) once it is scheduled. The release steps are in [docs/runbooks/production-release.md](docs/runbooks/production-release.md), including `--fail-if-pending` (no release while LIVE lacks a migration).
Rollback = redeploy the previous Vercel build; database rollback = `.down.sql` files or restore from backup / Neon
history.
