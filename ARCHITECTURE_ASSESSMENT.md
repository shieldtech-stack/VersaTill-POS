# VersaTill POS — Architecture Assessment (WO-VT-000)

Date: 2026-12-23
Work order: WO-VT-000 — Repository and architecture assessment
Scope: Assessment only. No code, schema or database changes were made.

## 1. Executive summary

VersaTill is an Electron desktop POS with a local SQLite database and a
separate Node.js cloud sync server. The till is offline-first for ordinary
sales. The cloud server is supplementary: it stores pushed events and
serves the owner portal. The cloud is not the authority for local
checkout.

The codebase is a single application, not a monorepo. Business rules live
mainly in `electron/db/repositories.ts` (trusted boundary) plus shared
calculation helpers in `src/shared/pricing.ts`. The renderer (`src/`)
calls those rules through a typed IPC bridge (`electron/preload.ts`), so
the trusted boundary is the Electron main process, not the renderer.

The existing implementation is a usable baseline. The main gaps against the
revised roadmap are: partial returns/refunds, stocktake, suppliers and
purchasing, units of measure and variants, cash movements, business
profile/capability configuration, universal item types (service vs stock),
local business server authority for multi-till, and commercial hardening.

The proposed local business server can be introduced incrementally: the
existing cloud server and outbox give a starting point, but they must be
separated into "local authority" and "optional remote service" roles. The
current outbox is event-based and snapshot-heavy; customer balances in
particular need ledger-derived consistency for multi-till.

## 2. Repository and build baseline

Top-level layout:

- `electron/` — Electron main process, database, printing, sync.
- `src/` — React renderer, Zustand store, shared types and pricing.
- `server/` — Node.js cloud sync server and SQLite DB.
- `cloud-data/` — runtime cloud database (ignored by git).
- `dist/`, `dist-electron/` — build output.

Key files:

- `electron/main.ts` — app bootstrap, window creation, IPC handler
  registration (`registerIpcHandlers`), sync worker start/stop.
- `electron/preload.ts` — typed `window.posApi` bridge (context
  isolation on, node integration off).
- `electron/db/database.ts` — SQLite open, WAL, UUIDv7, DB path under
  `app.getPath('userData')`.
- `electron/db/schema.ts` — all table definitions and two migrations.
- `electron/db/repositories.ts` — all business writes and reads (~1400
  lines).
- `electron/db/outbox.ts` — outbox enqueue helper.
- `electron/db/settings.ts` — `app_settings` key/value helper.
- `electron/sync/syncWorker.ts` — push, pull, cursor, retries, presence.
- `electron/printing/printer.ts`, `escpos.ts` — printing.
- `src/store/posStore.ts` — Zustand UI state and IPC calls.
- `src/shared/types.ts`, `pricing.ts`, `receipt.ts` — shared types and
  calculations.
- `server/index.js`, `server/db.js` — cloud server and schema.

Build and type-check commands (from `package.json`):

- `npm run dev` — Vite + Electron.
- `npm run build` — Vite build + tsc Electron.
- `npm start` — run built app.
- `npm run cloud` — cloud server (sets HOST=0.0.0.0, clears NODE_OPTIONS).
- `npx tsc --noEmit -p tsconfig.json` — renderer type-check.
- `npx tsc -p tsconfig.electron.json` — Electron type-check.

Baseline verification recorded in `PROGRESS.md`: tsc passes, build passes,
headless tests for credit, portal auth/user management, catalog/stock
sync pass. Visual verification of several screens is still outstanding.

## 3. Current architecture overview

Deployment today:

- Single Electron app per business, one local SQLite database.
- Optional cloud server at `127.0.0.1:8787` (or LAN) for sync and
  owner portal.
- No local business server; the till talks directly to the cloud.

Trust boundaries:

- Renderer: presentation and UI state only. No direct DB access.
- Electron main process: owns DB, IPC handlers, printing, sync.
- Repositories: the trusted business-rule boundary. Most writes are
  transactional here.
- Cloud server: stores pushed events and serves the portal. It is not
  the authority for local sales.

Data store: one SQLite file per install at
`%APPDATA%/versatill-pos/versatill-pos.db` (Windows), WAL mode, foreign
keys on, `synchronous = NORMAL`.

Identity: UUIDv7 generated locally (`uuidv7()` in `database.ts`).

Money: integer minor units everywhere. `formatKes` for display.

## 4. Data flow diagrams (text)

### 4.1 Complete sale

1. Renderer builds `CheckoutRequest` (items, payments, customer, etc.).
2. `window.posApi.completeCheckout` -> IPC `pos:completeCheckout`.
3. `repo.completeCheckout(req)` in main process:
   - Load outlet profile, active shift.
   - Validate controlled-drug Rx gate if enabled.
   - Resolve customer; enforce credit limit against available credit.
   - Generate order id and order number.
   - For each item:
     - BATCHED + batches enabled: FEFO allocation via
       `allocateFefoBatches`; per allocation insert order_item, decrement
       batch and catalog stock, insert SALE_OUT stock_movement, enqueue
       STOCK_MOVEMENT outbox.
     - Otherwise: insert order_item; if not SERVICE decrement catalog
       stock, insert SALE_OUT movement and enqueue outbox.
   - Validate applied payments >= grand total.
   - Insert payments; for CREDIT payments insert customer_ledger
     CREDIT_SALE and update customer credit balance; enqueue CUSTOMER
     outbox on balance change.
   - Update order to COMPLETED with totals.
   - Enqueue ORDER outbox (full order detail).
   All inside one `db.transaction()`.
4. Return `OrderDetail` to renderer; receipt print optional.

### 4.2 Full-order void

1. `repo.voidOrder(orderId, managerPin, reason)`:
   - Verify manager PIN.
   - Load order detail; reject if already voided.
   - Mark order VOIDED.
   - If was COMPLETED:
     - For each CREDIT payment: decrement customer credit balance,
       insert ADJUSTMENT ledger entry; enqueue CUSTOMER outbox per
       affected customer.
     - For each non-SERVICE line: restore catalog stock (and batch
       stock if batched), insert VOID_RETURN movement, enqueue
       STOCK_MOVEMENT outbox.
   - Enqueue ORDER outbox (UPDATE).
   All inside one transaction.

### 4.3 Customer credit payment

1. `repo.recordCustomerPayment(req)`:
   - Validate amount, method, customer, open shift.
   - Decrement customer credit balance; insert PAYMENT ledger entry
     (negative amount).
   - Enqueue CUSTOMER outbox.
   (See repositories.ts around line 1380 for the full tail.)

### 4.4 Stock adjustment / restock

1. `repo.adjustStock(req)`:
   - Load item; reject SERVICE items.
   - For BATCHED + RESTOCK_IN: find or create batch; update batch
     qty; otherwise just adjust catalog stock.
   - Update catalog_items.stock_qty by delta.
   - Insert stock_movement; enqueue STOCK_MOVEMENT outbox.
   Single transaction.

### 4.5 Sync push

1. `syncWorker.pushBatch`: read PENDING rows (up to 100), mark
   IN_FLIGHT, POST to `/api/v1/sync/push` with terminal name and events.
2. On success: mark SYNCED. On failure: increment attempts; DEAD_LETTER
   after 10 attempts.
3. `doFlush` calls pushBatch up to 5 times, then pull, then presence.

### 4.6 Sync pull

1. GET `/api/v1/sync/pull?since_seq=cursor`.
2. Apply changes in one transaction: CATALOG_ITEM, CATEGORY, USER.
3. Update cursor; stale cursor resets to 0 and re-pulls.
4. Pulled catalog stock is merged with pending local stock movements so
   a pull cannot erase a local sale.

### 4.7 Cloud apply (server/index.js)

- Pushed ORDER: upsert order + order_items + payments.
- Pushed STOCK_MOVEMENT: update cloud catalog stock; emit a CATALOG_ITEM
  pull change.
- Pushed CUSTOMER: upsert customer (credit limit/balance).
- Pushed USER: upsert user (no PIN hash pushed).
- Pushed CATALOG_ITEM: upsert cloud catalog item; keep existing cloud
  stock on update.
- Backfill stored CUSTOMER events into customers table on server start.

## 5. Table and entity inventory (till SQLite)

Tables (from `schema.ts`):

- `outlet_profile` — one row, business identity and feature flags.
- `users` — till users, PIN hash, role, commission.
- `shifts` — shift open/close, counts, variance.
- `categories` — catalog categories.
- `catalog_items` — items/services, stock, price, tax, scope.
- `item_batches` — pharmacy batches (FEFO).
- `customers` — customers and credit balance.
- `orders` — orders with status and totals.
- `order_items` — order lines (with batch, staff, kitchen status).
- `payments` — payments per order (incl. CREDIT + customer_id).
- `customer_ledger` — credit ledger entries.
- `stock_movements` — stock ledger.
- `sync_outbox` — push queue.
- `app_settings` — key/value (terminal name, sync config, cursor,
  users-pushed flag).

Cloud tables (from `server/db.js`): `events` (all pushed events, idempotent
by event_id), `pull_changes` (seq-keyed change log for pull), `orders`
(with full payload_json), `catalog_items`, `categories`, `customers`,
`terminals` (with presence columns), `users`. Order items and payments
are stored inside the order payload, not as separate cloud tables.

Entity relationships:

- order 1..* order_items, payments.
- order_item -> catalog_item (and optional batch, staff user).
- payment -> customer (for CREDIT).
- customer 1..* customer_ledger.
- catalog_item 1..* item_batches, stock_movements.
- shift 1..* orders, payments.

## 6. Risk register

1. Multi-till concurrency (high): current outbox uses full customer
   balance snapshots; last-write-wins can lose concurrent credit
   sales/payments. Stock uses deltas (better) but ordering and duplicate
   application need review.
2. Single SQLite writer per process: fine for one till; multi-till needs
   a single authority process, not file sharing.
3. Order number generation (`generateNextOrderNumber`) counts orders with
   a prefix; under concurrent inserts or retries this can collide. Must
   move to central authority for multi-till.
4. No partial returns/refunds: only full void exists; void restores all
   stock and reverses all credit. Business need for partial returns is
   unmet.
5. No stocktake, suppliers, purchasing, units of measure, variants.
6. No audit trail table for sensitive actions (voids, adjustments,
   price changes) beyond order notes.
7. Default demo credentials and PINs; production hardening not done.
8. Portal sessions in memory; server restart signs out portal.
9. Single portal login; no roles.
10. Printing and hardware: RS-232 scale and USB ESC/POS unimplemented.
11. Migration safety: schema migrations are ad-hoc ALTER/REBUILD; no
    versioned migration framework. Risk grows with more schema changes.
12. No automated test suite in repo; verification is manual/headless
    scripts not committed.
13. Visual verification of several screens still outstanding.
14. `resetDemoDatabase` IPC exists with no UI guard beyond the handler.
15. Service items: `item_type` already supports STOCKED/SERVICE/BATCHED,
    but service handling is scattered (checks `item_type !== 'SERVICE'`
    in checkout and void). Universal item model is partial.

## 7. File-level refactoring recommendations

Classified per WO-VT-000 (retain / improve / defer / replace).

- `electron/db/database.ts` — retain. Add a migration-version table
  later (improve).
- `electron/db/schema.ts` — improve. Move to versioned migrations
  before large schema growth; keep current tables.
- `electron/db/repositories.ts` — improve. Split by aggregate (orders,
  stock, customers, catalog) into modules; keep transaction boundaries.
  Do not rewrite now.
- `electron/db/outbox.ts` — retain. Extend event types as needed.
- `electron/sync/syncWorker.ts` — improve. Separate push/pull modules;
  keep for now. Replace snapshot balance sync with ledger events when
  multi-till work starts.
- `electron/main.ts` — retain. IPC handlers are thin; keep.
- `electron/preload.ts` — retain.
- `src/store/posStore.ts` — improve. Move high-value rules to
  application/domain layer (WO-VT-010).
- `src/shared/pricing.ts` — retain as domain calculation helper;
  expand tests.
- `server/index.js` — improve. Split into routes; separate local
  authority vs optional remote later.
- `server/db.js` — improve. Align with till schema over time.

Defer: monorepo restructuring, new framework, database replacement.

## 8. Smallest viable implementation sequence

1. Phase 0 (this assessment) + WO-VT-001 architecture decisions.
2. Phase 1: boundary extraction (WO-VT-010), universal catalogue
   (WO-VT-011), business profile (WO-VT-012), permission consistency
   (WO-VT-013).
3. Phase 2: partial returns (WO-VT-020), stocktake (WO-VT-021),
   suppliers/receiving (WO-VT-022), units/variants (WO-VT-023), cash
   movements (WO-VT-024), customer/supplier improvements (WO-VT-025).
4. Phase 3: local business server (WO-VT-030..034) only after Phase 0
   architecture approval; reuse existing server/outbox as starting point.
5. Phase 4: setup wizard, capability management, vertical extensions.
6. Phase 5: security, backup/restore, packaging, release verification.
7. Phase 6 (held): Daraja and eTIMS only after external readiness.

## 9. Deviations between documentation and code

- `PROGRESS.md` describes the portal and till features accurately based
  on code inspection of schema, repositories, sync worker and server.
- `server/index.js` cloud binds to `0.0.0.0` only when `NODE_OPTIONS` is
  cleared (Freebuff Desktop injects a loopback require). Documented
  separately in PROGRESS.md and README.md.
- `catalog_items.item_type` already supports STOCKED/SERVICE/BATCHED,
  so the universal catalogue foundation is partly present; WO-VT-011
  still needs deactivation, composite/bundle extension points and
  consistent service handling.
- `outlet_profile.feature_flags_json` is a loose JSON blob; business
  profile/capability separation (WO-VT-012) is not yet present.
- No migration version table exists; migrations are column/table checks.

## 10. Conclusion on local business server (Phase 3)

The existing cloud server and outbox provide a usable starting point for
a local business server: HTTP API, SQLite, push/pull with cursors, auth
token. However, before multi-till:

- Separate "local authority" endpoints from "optional remote sync"
  endpoints.
- Replace customer balance snapshots with append-only ledger events and
  derived projections.
- Centralize order number allocation and stock enforcement at the
  server.
- Define offline fallback behaviour for terminals losing connection.

These are feasible incrementally without rewriting the till. Phase 3
should not start until Phase 0/1 decisions are approved.

## 11. Baseline commands and results (recorded)

- `npx tsc --noEmit -p tsconfig.json` — passes (per PROGRESS.md).
- `npx tsc -p tsconfig.electron.json` — passes (per PROGRESS.md).
- `npm run build` — passes (per PROGRESS.md).
- Headless tests for credit, portal auth/user management, catalog/stock
  sync — pass (per PROGRESS.md).
- No new commands run for this assessment work order; no code changed.

## 12. Known limitations of this assessment

- This is a documentation-based assessment, not a full source audit of
  every file. `repositories.ts` (~1400 lines) and `posStore.ts` were
  sampled, not line-by-line reviewed.
- Cloud DB schema (`server/db.js`) was not fully read; treat as
  approximate.
- No performance or load measurements were taken.
- Visual verification of UI screens remains outstanding.