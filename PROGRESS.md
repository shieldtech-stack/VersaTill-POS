# VersaTill POS — Implementation Progress Report

Last updated: 2026-12-24

This report tracks the code in this repository against the phased roadmap in [Versatill POS System blueprint.md](./Versatill POS System blueprint.md). It states what is built, what is partly built, and what is not started.

## Status summary

| Phase | Scope | Status |
| :--- | :--- | :--- |
| Phase 0 | Architecture and foundations | Mostly done (see notes on monorepo, CI, SQLCipher) |
| Phase 1 | Core engine and Retail MVP | Done for desk use; see gaps |
| Phase 2 | Hardware, offline sync, cloud portal | Mostly done; RS-232 scale and USB ESC/POS printers open |
| Phase 3 | Payments and fiscal compliance | In progress: split tender and customer credit/debtors done; local business server foundation (WO-VT-030), shared transaction authority (WO-VT-031), ledger/stock event consistency (WO-VT-032) and local server recovery (WO-VT-033) and the optional remote services boundary (WO-VT-034) done; M-Pesa Daraja and eTIMS not started |
| Phase 4 | Vertical extension modules | Partly done: pharmacy FEFO, controlled-drug gate, kitchen tickets, staff commission, modifiers, recipes/BOM (WO-VT-044); capability/module management done (WO-VT-041); floor plan, appointments, LAN sync not started |
| Phase 5 | Hardening and launch | In progress: first-run setup wizard done (WO-VT-040); packaging, load tests, KRA certification not started |

## What is built

### Phase 0 — Foundations

- Electron + React 19 + TypeScript app with inline CSS, Zustand store and typed IPC bridge (`window.posApi`, context isolation on, node integration off).
- Local SQLite (`better-sqlite3`) with WAL mode and foreign keys. Schema runs on start through `runMigrations` in `electron/db/schema.ts`, with migrations for `shifts.counted_float_minor` and the `payments` table (`CREDIT` method and `customer_id`).
- UUIDv7 primary keys generated locally (`uuidv7()` in `electron/db/database.ts`).
- Money kept as integer minor units everywhere. Shared display format is `KES X.XX` (`formatKes`).
- Seed data: one outlet profile (starts as RETAIL), five demo users with PINs, eight categories, items for RETAIL, RESTAURANT, PHARMACY (with batches, including one expired batch) and SALON.
- Not done: single monorepo with shared packages, CI/CD pipeline, signed installers, SQLCipher encryption at rest.

### Phase 1 — Core engine and Retail MVP

- PIN login. Role-based users: MANAGER, CASHIER, PHARMACIST, STYLIST. PIN hashes use scrypt.
- Shift open with float, active shift lookup, shift handover gate when another user opened the shift.
- Shift close requires cash in drawer and float counts. Variance is computed and stored. Sign out requires closing the shift first.
- Z-report preview: order count, void count, gross sales, discounts, tax, cash/M-Pesa/card/credit sales, debt collected, opening float, expected cash, staff commissions.
- Catalog browsing per vertical preset: search by name, SKU, barcode, generic name; category chips; quick-add grid.
- Four vertical presets switch the feature flags and visible catalog: RETAIL, RESTAURANT, PHARMACY, SALON. Switching keeps VAT settings.
- Cart engine: integer minor-unit math, line and cart discounts, inclusive/exclusive VAT, VAT forced to 0 when the outlet is not VAT registered, staff commission per line.
- Checkout: direct sale, dine-in, takeaway, service checkout. Split tender. Hold and recall orders. Order list, order detail, void with Manager PIN and reason. Stock restore and credit reversal on void.
- Stock ledger: `stock_movements` rows for sale deduction, restock, adjustment and void return. Stock adjustments from the Stock modal. Pharmacy restock requires batch number and expiry.
- Till catalog create/edit in the Catalog modal, with a Manager PIN check on save. New and edited items push `CATALOG_ITEM` events to the cloud.
- Pharmacy FEFO: batches allocated oldest-expiry first; expired batches blocked when `blockExpiredSales` is on; near-expiry warnings in the stock view.
- Restaurant: table tag, kitchen/bar printer routes, Send Kitchen prints pending tickets and marks them printed.
- Salon: staff assignment per line, commission rate per staff member, commission totals in the Z-report.
- Keyboard shortcuts: F2 search, F4 hold, F12 pay, F11 full screen.
- Not done: removing or deactivating items on the till (remove is in the portal only), variants, units of measure, price tiers, purchase orders, stocktake, returns/credit notes (only full void exists).

### Phase 2 — Hardware, sync, cloud portal

- Printing: OS default printer, raw ESC/POS over LAN (port 9100) and over serial COM port, with 32/42 column layouts, drawer kick, cut and HTML receipts. Separate receipt, kitchen and bar targets, stored in settings. Receipt reprint and kitchen ticket print are in Orders.
- Customer display: second Electron `BrowserWindow` (`?display=customer`) that mirrors cart lines, totals and the last paid receipt.
- Barcode scanner: USB keyboard-wedge scanner works in the search box (exact barcode/SKU match on Enter).
- Offline sync worker: pushes outbox events (`ORDER`, `STOCK_MOVEMENT`, `CUSTOMER`, `USER`) every 10 seconds and on demand; idempotent by `event_id`; retry and dead-letter views; manual retry of dead-letter events; pull after push; terminal presence posted after each flush.
- Pull feed: `CATALOG_ITEM`, `CATEGORY` and `USER` delta pulls with a stored cursor in `app_settings` (`sync_pull_cursor`). Stale cursors reset and re-pull safely. Pulled changes apply in one transaction. Pulled stock quantities update existing till items, plus any local stock movements still pending in the outbox, so a pull cannot overwrite a sale made during sync.
- Terminal identity: name stored in `app_settings` (`terminal_name`, default `TILL-01`, set in Settings → Terminal); used for shifts, sync push and presence.
- Cloud server (`server/index.js`): `/api/v1/sync/push`, `/api/v1/sync/pull`, `/api/v1/sync/presence`, optional bearer token (`SYNC_TOKEN`), default `127.0.0.1:8787`, SQLite database at `cloud-data/cloud.db`. Cloud applies pushed orders, stock movement deltas, customer snapshots, user snapshots and catalog item snapshots. Stock movements update cloud stock and emit catalog pull changes. On start, stored `CUSTOMER` events are re-applied to the customers table.
- Owner portal (served by the cloud server): cookie session login (`PORTAL_USER`/`PORTAL_PASSWORD`), Dashboard (orders, gross sales, credit sales, outstanding debt, tax, terminals, low stock), Catalog (create with price/cost/stock/reorder/type/scope/category/VAT, stock +/-, edit price/stock, remove), Categories (create, remove), Orders (cashier, customer, payment methods, credit, status), Debtors (phone, owes, limit, available), Terminals (logged-in user, role, open shift, last seen), Users (add, edit, reset PIN, disable/enable; last-manager guard). Portal changes emit pull events for tills.
- Not done: RS-232 weighing scale polling, EAN-13 weight barcode parsing, USB ESC/POS through libusb, serial VFD pole display, multi-terminal LAN sync, syncing shifts, portal roles/multiple portal logins, forced logout of a user already logged in on a till.

### Phase 3 — Payments and fiscal compliance

Built:

- Split tender with Cash, M-Pesa (manual confirmation reference required), Card (optional auth code) and Customer credit.
- Customer/debtor ledger: customers with credit limit and balance, credit sales that check available credit, partial or full credit tender, customer payments (cash, M-Pesa, card) that reduce the balance, ledger entries for credit sale, payment and void adjustment, reversal on void. Cash debt collections are included in expected drawer cash and shown on the Z-report.
- Sync push includes credit payments inside order payloads.

Not started:

- M-Pesa Daraja STK Push and C2B confirmation listener. M-Pesa is currently recorded with a manually typed reference code.
- KRA eTIMS VSCU and OSCU adapters, fiscal logs, AUTH/signature codes, QR code on receipts, credit note linkage, fiscal item/stock sync.
- Customer credit syncs to the cloud as `CUSTOMER` snapshots and is visible in the portal Debtors tab and dashboard.

### Phase 4 — Vertical modules

Built (within the shared core):

- Pharmacy: batches, FEFO allocation, expiry blocking, controlled-drug warning flag, prescription note gate when `requireRxForControlled` is on.
- Restaurant: table tags, kitchen/bar ticket printing, hold/park orders.
- Salon: per-line staff assignment and commission with rates in basis points, Z-report commission summary.
- Vertical presets and feature flags for all four verticals.

Not started:

- Pharmacy: dedicated prescription records table, dosage label printing, insurance co-pay billing, fractional unit breaking.
- Restaurant: floor plan and table editor, modifiers, split bills, table transfer/merge, recipe/BOM ingredient deduction, LAN WebSocket table locking.
- Salon: appointment calendar, client formula/visit history.

### Phase 5 — Hardening and launch

Not started:

- First-launch setup wizard, hybrid preset, packaging with Electron Builder and auto-update, load tests, encrypted backups and cloud restore, KRA third-party certification, automated test suite in the repo.

## Verification done

- `npx tsc --noEmit -p tsconfig.json` passes.
- `npx tsc -p tsconfig.electron.json` passes.
- `npm run build` passes.
- Headless test with a temporary userData folder for customer credit (2026-12-23): credit sale updates balance and order customer, credit limit blocks overspend, credit without customer is rejected, Z-report shows credit sales and expected cash, cash debt payment lowers balance and raises expected cash, overpayment is rejected, M-Pesa payment without reference is rejected, void reverses credit and writes a ledger entry, payment with no balance is rejected. Legacy `payments` table migration test passes and can run twice.
- Earlier headless checks: portal item pulled into till, checkout pushed, dashboard incremented; stock sync sale deduction and restock; stale cursor reset.
- Portal/server test (2026-12-23): unauthenticated portal endpoints return 401; login/logout/session work; backfill of a stored `CUSTOMER` event populates debtors and dashboard debt; user create/edit/PIN reset/disable, duplicate username, short PIN and last-manager guard behave as expected; pull changes include PIN hashes only for create and PIN reset.
- Headless till + cloud test (2026-12-23): seed users queue once as `USER` events; credit customer and balance sync to portal debtors; portal-created user pulls to till and can log in with the portal PIN; PIN reset rejects the old PIN; disabling blocks login; role/commission edits pull without changing the PIN.
- Catalog/stock test (2026-12-23): cashier PIN rejected on till catalog create/edit; manager PIN accepted; item create/edit pushed to cloud with barcode and generic name; cloud kept its own stock on edit; sale stock synced both ways; race test with a pending local adjustment during a pull kept the correct local stock.
- Not verified: visual check of the login screen, Users tab, Terminals/Debtors tabs, Orders columns, dashboard cards, Settings Terminal tab, Catalog modal, Stock modal, Customers modal, credit payment window and Z-report rows. The user should open the app and portal and test these screens.

## Recent changes (2026-12-23, later)

- WO-VT-000 completed: repository and architecture assessment saved as `ARCHITECTURE_ASSESSMENT.md` (no code changes).
- WO-VT-001 drafted: architecture decisions and interface contracts saved as `ARCHITECTURE_DECISIONS_WO-VT-001.md` for review; implementation gated on approval.
- WO-VT-010 completed: extracted high-value business rules into `src/shared/rules.ts` (credit limit, checkout payments, M-Pesa reference, controlled-drug Rx, void eligibility, stock adjustment validation, service/stock item type, shift variance, catalog normalization, cart totals). Wired `repositories.ts` and `posStore.ts` to use them. Build and typecheck pass; headless rule checks passed.
- Committed tests added for extracted rules: `tests/rules.test.ts` and `tests/migration.test.ts`, run via `npm test` (Node test runner).
- WO-VT-011 in progress: added `NON_STOCK` catalogue item type, migration for older databases, non-stock items excluded from stock movements/UI stock checks, manager-PIN item deactivation (`deactivateCatalogItem`/`setCatalogItemActive`) with IPC and Catalog UI, portal dropdown support, and a committed non-stock sale test.
- WO-VT-012 in progress: added durable business profile fields (`business_id`, `capabilities_json`, `config_version`), capability validation/normalization in `src/shared/rules.ts`, migration for older databases, `updateBusinessCapabilities` repository method, and committed tests.
- WO-VT-013 in progress: added permission model (`Permission`, `ROLE_PERMISSIONS`, `hasPermission`) in `src/shared/rules.ts`; standardized manager-PIN checks via `requireManagerPin`/`requirePermissionPin`; added boundary checks to adjustStock, switchVerticalPreset, setVatConfig, updateBusinessCapabilities and resetDemoDatabase; validated recording users; added committed permission tests.

- Owner portal frozen bug fixed: the served portal script in `server/index.js` (`portalHtml()`) had two JS string literals split across a newline in the Users table rows (Edit and Reset PIN buttons). Fixed the concatenation so the page script parses. Verified with `node --check` on the extracted script and in a hidden Electron window (login, tab clicks, 5 users/15 buttons, 2 catalog rows, 8 order rows, no script errors).
- Cloud server now reachable from other devices on the LAN: `npm run cloud` sets `HOST=0.0.0.0` and clears `NODE_OPTIONS`. The Freebuff Desktop `node-loopback.cjs` hook (injected via `NODE_OPTIONS`) was forcing all Node servers to bind to 127.0.0.1, which is why earlier `HOST=0.0.0.0` attempts still bound to localhost. A Windows Firewall inbound rule for TCP 8787 (all profiles) was also added.
- The cloud server was restarted on `0.0.0.0:8787`; verified with `curl` from the Wi-Fi IP (200) and the sync pull endpoint (200).

## Recent changes (WO-VT-020)

- Added partial returns/refunds/credit notes foundation: `order_returns`, `order_return_items`, `return_refunds`, `credit_notes` tables; `RETURN_IN` stock movement type; `processReturn`/aliases in `electron/db/repositories.ts`; permission `order.refund`; committed tests in `tests/returns.test.ts` (66 tests pass).

## Recent changes (WO-VT-023)

- Added units of measure foundation: `units_of_measure`, `item_uom_conversions`, `item_variants` tables; `base_uom_id`, `qty_precision`, `allow_fractional`, `parent_item_id` columns on `catalog_items`; default `Piece` unit; migration backfills existing items.
- Added repository functions for units, conversions, variants, conversion calculation helpers, and quantity precision helpers.
- Added tests in `tests/uom.test.ts` (92 tests pass).

## Recent changes (WO-VT-024)

- Added `cash_movements` and `expenses` tables. Cash movements record direction, category, method, amount, user, shift, reference and notes. Expenses record category, description, amount and payment method, and link to a cash movement.
- Added `recordCashMovement`, `getCashMovement`, `listCashMovements`, `recordExpense`, `listExpenses` and `getExpenseSummary`, with IPC, preload and shared types.
- Z-report and shift close now include cash refunds, drawer cash movements and expenses. Cash refunds reduce expected drawer cash. Non-cash movements and non-cash expenses do not change drawer cash.
- Added tests in `tests/cash.test.ts` (100 tests pass).

## Recent changes (WO-VT-025)

- Added `customer_code`, `address` and `supplier_code` reference fields, plus `orders.customer_id` to link sales to customers.
- Customer balance is now derived from `customer_ledger` (sum of ledger amounts). `customers.credit_balance_minor` is kept as a synced projection. Checkout, void, returns and payments use ledger-derived balances.
- Added customer lookup and history functions: `getCustomer`, `updateCustomer`, `getCustomerBalance`, `searchCustomers`, `getCustomerHistory`. `updateCustomer` changes contact and credit-limit fields but never overwrites the balance.
- Added supplier lookup and history functions: `getSupplier`, `searchSuppliers`, `getSupplierHistory`. Supplier create and update accept `supplier_code`.
- Added IPC and preload bindings, a searchable Customers modal with contact fields and sales/returns/ledger history, and a new Suppliers modal with lookup and purchase history.
- Added tests in `tests/parties.test.ts` (105 tests pass).
- Review fixes: migrations link old orders to payment customers and resync stored balances from the ledger. Credit refunds now use the order customer when no customer is given, and a credit refund without a customer is rejected. Removed duplicate balance fields from customer history. Supplier search matches the supplier list, and cancelled purchases are excluded from purchase totals.

## Recent changes (WO-VT-030)

- Added the local business server foundation. It is optional and off by default; single-till installations do not use it.
- New `business_terminals` table (migration version 3). It stores terminal id, business id, terminal name, SHA-256 token hash, active flag, created time and last seen time. Terminal names are unique per business. `resetDemoDatabase` clears terminals and the pairing code with the demo data.
- New server module `electron/localServer/businessServer.ts` serves a documented LAN API over Node HTTP: public health check, terminal registration with pairing code and business ID check, and authenticated read endpoints for business identity, catalog, categories, customers (ledger-derived balance), recent orders and terminals. Every protected request needs a Bearer token for an active terminal of the same business. Unknown paths return 404 and bad JSON returns 400.
- New controller `electron/localServer/localServerController.ts` stores LAN config in `app_settings` (`local_server_config`, separate from cloud sync), generates the pairing code, starts and stops the server, lists and revokes terminals, and implements client register/test connection with clear messages. Settings changes, pairing-code changes and revocation need the Manager PIN (`settings.manage`).
- Electron main starts the server on launch when enabled and stops it before closing the database on quit. A failed start (for example, port in use) is kept in the status and does not block local trading.
- Settings UI: new **Business server** tab for hosting, status, pairing code, terminal list with revoke, and client registration/test connection.
- Added `tests/localServer.test.ts` (4 tests, 109 total): config validation; health, auth, registration, business mismatch, revocation; ledger-derived customer balance; restart persistence and integrity check; manager-PIN gate, port-in-use error, client register and test connection.
- Added a README section for the local business server: endpoints, auth, binding, firewall rule and limits.
- Not verified: visual check of the new Settings tab. LAN access from a second physical device was not tested; tests use loopback with the server bound to `127.0.0.1`. Transaction routing through the server is not implemented (WO-VT-031).

## Recent changes (WO-VT-031)

- Routed transactional writes through the local business server. Authenticated terminals can create sales, void sales, process returns, adjust stock, record customer payments, open and close shifts, and read the active shift, a shift Z-report and order detail/list. All use the server database and server-side validation (Manager PIN, credit limit, stock, shift ownership).
- Added `business_transactions` (migration version 4): one row per routed write with terminal id, terminal name, operation, entity id, idempotency key, request hash, status, HTTP status and stored response. A partial unique index allows one successful transaction per terminal, operation and idempotency key.
- Added `terminal_id` to `orders` and `shifts`. Shifts opened through the server are per terminal; checkout, payments and returns use the terminal's own open shift. Closing or reading another terminal's Z-report is rejected.
- Idempotent writes: `Idempotency-Key` header required on every routed write. Same key and same request returns the stored response without a second side effect; same key with a different request returns `409`; a missing key returns `400`. The operation and its transaction row commit in one SQLite transaction. Failed business operations return `409` for conflicts or `400` for other validation errors, and are logged with `status = 'FAILED'`.
- Stock enforcement setting on the server (`enforce_stock`, default on). Routed sales check total requested base quantity per stock item before deduction and return `409 Not enough stock...` when stock is too low. Credit-limit failures now return `409`. Order numbers now use the highest daily suffix instead of a count, so routed sales from all terminals share one unique sequence.
- Client routing in the till: `localClient.ts` sends the listed operations to the configured business server when routing is enabled. Each write uses one idempotency key for its automatic retry. Unreachable server, revoked token and business errors return plain messages. `localClient.isClientRoutingEnabled()` is checked in the main IPC handlers; when off, the local repository path is unchanged.
- Settings UI: added **Block sales when stock is not enough** and **Send sales, returns, stock, customer payments and shifts to this server** controls in **Settings → Business server**.
- Added `tests/terminalRouting.test.ts` (5 tests, 114 total): concurrent last-unit stock race across two terminals, terminal identity and unique order numbers, idempotent sale/return retries (including in-flight duplicates), credit-limit race, returns/stock/payments/void/shift-close with permissions and terminal checks, client routing success and unreachable-server message.
- Known limits: client tills still read catalogue, customers, users and returns from their own database, so a second till must use the same ids as the server; syncing those reads to a new till is follow-up work. Park orders, cash movements, expenses, stocktakes and supplier operations are not routed. The new Settings controls were not viewed on screen. LAN tests use loopback.

## Recent changes (WO-VT-032)

- Terminal replacement fix: a revoked terminal name can register again. The revoked row keeps its old token hash and is renamed with a `(revoked ...)` suffix, and a new row gets a new terminal id and token. The old token stays rejected. Added a test in `tests/localServer.test.ts`.
- Local till now sends append-only `CUSTOMER_LEDGER` outbox events (one per ledger entry) for credit sales, payments, void adjustments and credit refunds. Customer profile events (`CUSTOMER`) are sent only on customer create and update. Financial changes no longer push balance snapshots.
- Added `rebuildCustomerBalance(customerId?)` in `electron/db/repositories.ts` to rebuild the stored projection from ledger entries. Startup migrations already resync all balances.
- Cloud server (`server/db.js`, `server/index.js`): new `customer_ledger_events` table keyed by ledger entry id, `stock_movement_events` table keyed by movement id, and `stock_conflicts` table. `customers` gains `customer_code`, `email`, `address` and `notes`.
- Cloud `CUSTOMER_LEDGER` handling inserts each entry once (`INSERT OR IGNORE`) and recomputes the customer balance as the sum of its ledger entries. Concurrent credit and payment events reconcile; duplicate or out-of-order events do not double-count. `CUSTOMER` events update profile fields only; a snapshot balance is ignored when ledger entries exist (legacy fallback kept when no ledger entries exist).
- Cloud `STOCK_MOVEMENT` handling dedupes by movement id, so retries with the same or a new event id do not apply a delta twice. A movement that would make stock negative is held as an `OPEN` conflict instead of changing stock. Push responses include the open conflict count; the till stores it and shows it in the Cloud sync settings.
- Added `GET /api/v1/sync/conflicts` and `POST /api/v1/sync/conflicts/:id/resolve` (`APPLY` or `DISMISS`, optional `note`). `APPLY` adds the held delta to current stock and emits a catalog pull change. Resolved or replayed movements cannot re-apply.
- Cloud startup backfill now re-applies stored `CUSTOMER_LEDGER` events, records stock movement ids from older `STOCK_MOVEMENT` events (without re-applying their deltas), and then recomputes ledger-derived balances.
- Added `tests/syncConsistency.test.ts` (3 tests): cloud ledger concurrency, snapshot protection, duplicates, out-of-order events, portal debtors, restart; cloud stock dedupe, negative-stock conflict listing, APPLY/DISMISS recovery, restart replay; local ledger event emission, projection rebuild and end-to-end cloud reconciliation.
- Known limits: the portal has no conflict review screen yet; use the sync conflicts endpoint. Conflicts are not resolved automatically. The new Cloud sync conflict line was not viewed on screen.

## Recent changes (WO-VT-033)

- Added `electron/recovery/backup.ts`: online SQLite backup with `db.backup()` to a temporary file, `PRAGMA integrity_check` and required-table checks, atomic rename, and a second verification before success is reported. Retention keeps the newest 10 backups per prefix. `verifyBackupFile` checks a backup file without changing it. `restoreBackupFile` verifies the source and a copied temp file, removes the old database and `-wal`/`-shm`/`-journal` files, swaps in the copy, runs migrations and checks integrity.
- Added `electron/recovery/recoveryController.ts`: `backup_status` setting with last success, filename, size, verified time, attempt time and last error; `createBackupNow` never updates success fields before verification passes; `listBackups`; `restoreBackupNow` requires the Manager PIN (new permission `database.restore`), accepts only files inside the backups folder, makes a verified `versatill-pre-restore-*` safety copy first, stops the local server, closes the database, restores, reopens and restarts the server. On failure it puts the safety copy back. The restore is recorded in `restore_status` inside the restored database.
- IPC and preload: `pos:getBackupStatus`, `pos:createBackup`, `pos:listBackups`, `pos:verifyBackup`, `pos:restoreBackup`. The restore handler stops and restarts the sync worker around the restore.
- Settings → Business server has a Backups area: last verified backup, last error, **Back up now**, the 5 newest backups with **Restore** (Manager PIN prompt and confirmation), and the backups folder path.
- Local server health (`GET /api/v1/health`) now includes `database: 'ok'`, `schema_version`, `last_backup_at` and `last_backup_verified_at`. The health endpoint still needs no terminal token.
- Database resilience: `getDb()` sets `busy_timeout = 5000`; `closeDb()` folds the WAL with `wal_checkpoint(TRUNCATE)` (best effort) before closing.
- Added `tests/recovery.test.ts` (5 tests): verified backup with pending WAL frames and rejection of corrupt, outside-folder and cashier attempts plus retention; failed backup never reports success; restore to a clean database keeps sales, payments, stock movements, customer ledger, users, and works with repositories after restore; restore over a live database needs the Manager PIN, keeps a verified safety copy and records the restore; health endpoint reports database, schema version and last backup, and data survives a server restart.
- README: expanded health row, added **Backup and restore** and **Recovery procedures** sections, including moving the server to a replacement computer and what does not work while the server is unavailable.
- Known limits: backups are manual, stored on the same computer disk and not encrypted; no automatic failover or replication. The Backups UI was not viewed on screen.

## Recent changes (WO-VT-034)

- Added `electron/remote/remoteServices.ts`, the boundary for optional remote services. Remote config is stored in `app_settings` (`remote_services_config`), separate from the LAN business server settings (`local_server_config`, `local_server_client`). The old `sync_config` setting is still read as cloud sync.
- Defined four remote capabilities with purpose and data sent: **Cloud sync** (built), **Off-site backup**, **Remote reporting** and **Support access** (listed as **Not available yet**). The three unbuilt features cannot be enabled; trying to enable one is rejected.
- Cloud sync is gated by the feature switch: background flush, terminal presence, **Sync now** and **Retry failed** send nothing when cloud sync is off. The local outbox still collects events so nothing is lost.
- Safe configuration: remote URL must be http/https; a host on the internet must use https; every non-loopback endpoint needs an access token. The token is kept in settings and is not included in `getRemoteServicesStatus`, sync status, logs or error text.
- Added `getRemoteServicesStatus` (shared types `RemoteServicesConfig`, `RemoteFeatureStatus`, `RemoteServicesStatus`, IPC `pos:getRemoteServicesStatus`, preload). Settings tab **Cloud sync** is now **Remote services**: it lists every remote feature with its state (**Not configured**, **Off**, **On**, **Not available yet**) and shows the cloud sync controls under it. Manual sync buttons are disabled while cloud sync is off.
- Cloud server prints a warning when it binds to a non-loopback address without `SYNC_TOKEN`.
- Added `tests/remoteServices.test.ts` (3 tests): local sale, refund and Z-report work with fetch blocked and remote off (outbox keeps events, manual sync and worker send nothing); unreachable remote endpoint records sync errors while checkout, refund and Z-report still succeed; URL/token/https validation, token hidden from status, unbuilt features cannot be enabled, LAN config unchanged, and legacy `sync_config` is read.
- README: added **Remote services boundary** and updated the cloud sync section, settings path and cloud server token note.
- Known limits: off-site backup, remote reporting and support access exist only as named capabilities; nothing is sent for them. Cloud sync uses bearer tokens over https for remote hosts; there is no per-device key rotation or field-level redaction beyond what the outbox already sends. The updated Remote services tab was not viewed on screen.

## Recent changes (WO-VT-040)

- Added first-run setup wizard for fresh installations. A database without an outlet profile shows the wizard before login. Existing databases keep their data and skip setup. No demo users or catalogue items are seeded for new installations.
- Setup has five steps: business profile and business types, tax settings, receipt and terminal with receipt printer basics, owner account, and review. Each step saves a draft in `app_settings` (`setup_state`), so setup can resume after an interruption. Completion runs in one SQLite transaction and stores `setup_completed_at`; if it fails, nothing is saved.
- Combined business types are supported: selecting RETAIL, RESTAURANT, PHARMACY and SALON merges their feature flags and creates starter categories for each selected type. Business types and capabilities can be changed later by a Manager in Settings -> Business profile.
- Added `receipt_header` and `receipt_footer` columns to `outlet_profile` (migration for older databases) and used them in the HTML and ESC/POS receipts.
- Added `getSetupStatus`, `saveSetupDraft`, `completeSetup`, `updateBusinessProfile` IPC/preload methods and `SetupWizard.tsx`. The owner account is a Manager with a 4 to 8 digit PIN. Demo PIN hints are hidden after a wizard-created installation.
- Added `tests/setup.test.ts` (3 tests): fresh setup without demo data, resume-safe draft, combined types, owner login, printer and terminal settings, receipt header/footer, re-run protection; existing seeded database skips setup; authorised update of the business profile and permission checks. Test count is 129 passing.
- Known limits: currency is stored in the profile but amount labels still use KES formatting; starter categories only, no starter catalogue items; full capability management is WO-VT-041.

## Recent changes (WO-VT-041)

- Added a capability/module registry in `src/shared/rules.ts` (`CAPABILITY_REGISTRY`, with id, label, description, dependencies and conflicts) and a re-export module `src/shared/capabilities.ts`. Capabilities are RETAIL, RESTAURANT, PHARMACY, SALON, SERVICES, ELECTRONICS and CYBER.
- Added validation: unknown capabilities, missing dependencies (ELECTRONICS requires RETAIL; CYBER requires SERVICES) and incompatible combinations are rejected. `normalizeBusinessConfig` now validates the combination. Helpers `hasCapability`, `isCapabilityEnabled`, `capabilityDependencies`, `capabilityConflicts`, `resolveCapabilityDependencies`, `capabilityLabel`, `capabilityDescription`, `requireCapabilityEnabled` added with alias names.
- `updateBusinessCapabilities` now recomputes feature flags and vertical preset like `updateBusinessProfile`, so toggling a capability hides or shows its workflows instead of only changing the stored list. Manager PIN still required.
- Added `requireCapability` in repositories and gated capability-specific operations: pharmacy batch stock adjustments and batched catalog items require PHARMACY; kitchen/bar printing requires RESTAURANT. A disabled capability cannot be used through direct IPC/API calls.
- Settings -> Business profile now shows capability descriptions, dependencies and explains why a toggle is disabled. Disabling a capability keeps historical data and only hides workflows.
- Added `tests/capabilities.test.ts` (12 tests). Test count is 141 passing.
- Known limits: dependencies are a small fixed set; no per-capability configuration beyond feature flags; disabling a capability does not remove existing catalog items or historical transactions.

## Recent changes (WO-VT-042)

- Added electronics serial number and warranty foundation: `serial_units` table (migration version 6), `is_serialized` and `warranty_months` on `catalog_items`, and `serial_number` on `order_items`.
- Added serial management repository functions, IPC and preload bindings, and capability gating behind ELECTRONICS.
- Checkout enforces one serial per unit for serialized items and marks serials SOLD; void restores them to stock.
- Catalog modal and cart now support serialized items and serial entry.
- Added `tests/serials.test.ts`. Test count is 147 passing.

## Recent changes (WO-VT-043)

- Service sales now report separately: `ZReportSummary` includes `service_sales_minor` (sum of completed service line totals) and `product_sales_minor` (sum of completed stocked/batched line totals), so reports can distinguish service sales from physical product sales.
- Service items continue to sell without stock quantity and use the common pricing engine for discounts and VAT.

## Recent changes (WO-VT-044)

- Added restaurant modifiers: `modifier_groups`, `modifiers`, `item_modifier_groups` tables and repository CRUD functions with manager-PIN gating.
- Added recipe/BOM support: `recipes_bom` table and repository functions; recipe ingredients are deducted as stock movements on checkout and restored on void/return.
- Added `order_item_modifiers` table to store selected modifiers per order line; modifier price deltas are included in line totals.
- Kitchen tickets (ESC/POS and HTML) now show modifiers per line.
- Added table transfer (`transferTableTag`) and split bill (`splitOrder`) functions with IPC/preload bindings.
- Added `modifiers` field to `CartLineInput` and `OrderItemRecord` types.
- Schema version bumped to 7.

## Recent changes (WO-VT-050)

- Removed the default portal password (`owner123`); production portal login now authenticates against individual user accounts in the `users` table (username + PIN) with role returned in the session. The legacy single-account login remains available only when `PORTAL_PASSWORD` is set.
- Added rate limiting and lockout for portal login (5 failures in 15 minutes locks the account/IP for 15 minutes) and for local PIN login (20 failures in 15 minutes locks for 5 minutes).
- Portal session cookie now uses `Secure` when the request is HTTPS (or forwarded as HTTPS), in addition to `HttpOnly` and `SameSite=Lax`. Session payload includes role and user id.
- Local `verifyUserPin` keeps secure scrypt hashing and timing-safe comparison; failed attempts are tracked and lock out after the threshold.
- Updated `README.md` to document the removed default and development-only seed accounts.

## Recommended next steps

1. Restart the built app on the existing database and confirm the `payments` migration succeeds and old receipts and shifts still open.
2. Verify the Customers modal, credit payment, and Z-report rows on screen.
3. Restart the cloud server to load the new portal login, user management and debtor backfill, then check the portal in a browser.
4. Add receipt/print support for credit labels.
5. Start M-Pesa Daraja integration next, or the KRA eTIMS VSCU adapter, based on priority.
6. RS-232 weighing scale support for retail.

## Recent changes (WO-VT-062 PayHero M-Pesa)

- Added PayHero M-Pesa provider boundary and adapter: settings storage (`payhero_config`), `payment_provider_transactions` table, repository functions, PayHero STK push initiation and status query, callback receiver in the local business server, and IPC/preload bindings.
- Settings -> Payments tab configures PayHero; PayModal can send an STK push and poll for confirmation. Sales are recorded only after a confirmed payment; manual M-Pesa reference entry still works.
- Added `tests/payhero.test.ts` (3 tests). Test count is 144 passing.

## Recent changes (WO-VT-044 held-order modifier fix)

- Held orders now store selected modifiers with their `modifier_id`, so loading a held order keeps the saved choices and editing does not add a second copy of the same modifier.
- `parkOrder` adds the modifier delta to the line unit price, the same way checkout does, and stores the base `unit_price_minor`.
- `getOrderDetail` returns `modifier_id` for each saved modifier.
- The Sale Complete preview shows modifiers under each item as indented sub-lines with `+ name` and the price delta.
- Added a held-order edit test in `tests/restaurant.test.ts`.

## Recent changes (WO-VT-044C)

- Modifiers are now checked on the server side in `resolveLineModifiers` (`electron/db/repositories.ts`) for both checkout and held orders.
- A modifier with a catalog id must exist, be active, and belong to a modifier group linked to the item. Its name and price delta come from the database, not from the client request.
- Group limits are enforced: the line must pick at least `min_select` and at most `max_select` modifiers for each group linked to the item.
- Modifiers need the RESTAURANT capability. A sale or held order with modifiers is rejected when RESTAURANT is disabled, including through the local business server.
- A modifier that was deleted after an order was held stays on the held order as a saved snapshot. Checkout accepts that snapshot only with its stored name and price delta; a changed price is rejected.
- Updated and added tests in `tests/restaurant.test.ts` (16 tests pass): catalog price is used instead of client values, capability gate, unknown/inactive/unlinked modifier rejection, min/max selection limits, and held-order checkout with a deleted modifier snapshot.
- Known limits: modifier `linked_ingredient_item_id` stock is not deducted yet. Recipe reversal still reads the current recipe list instead of a saved snapshot (next: WO-VT-044D).

## Recent changes (WO-VT-044D)

- Added the `order_item_ingredients` table (schema version 8). Each checkout saves every recipe and modifier ingredient deduction for the order line: ingredient item, quantity, batch (when FEFO is used) and source (`RECIPE` or `MODIFIER`).
- Modifier linked ingredient stock is now deducted on checkout. Each active modifier with `linked_ingredient_item_id` and `linked_ingredient_qty` takes that quantity times the sold line quantity. Batched ingredients use FEFO when batch expiry is on.
- Void and partial return now restore ingredient stock from the saved snapshot rows, not from the current `recipes_bom` list. A recipe or modifier changed after the sale does not change what is restored.
- Batched ingredient reversal now restores the saved batch and quantity directly. Partial returns restore a proportional share of each saved ingredient row.
- Added tests in `tests/restaurant.test.ts`: modifier ingredient deduction and void restore, partial return restore after the modifier changes, batched modifier ingredient void restore, and recipe snapshot reversal on void and return after the recipe changes.
- Updated `tests/recovery.test.ts` and `tests/localServer.test.ts` for schema version 8.
- Known limits: orders completed before version 8 have no ingredient snapshot, so void and return do not restore recipe or modifier ingredients for those orders. Server stock enforcement does not count recipe or modifier ingredient demand.

## Recent changes (business profile PIN prompt fix)

- Electron does not support `window.prompt`, so the Manager PIN prompts in Settings and the header preset switcher failed. They now use an in-app `PinDialog`.
- `switchVerticalPreset` now also saves the capability list for the selected preset and raises `config_version`. Before, the top-bar preset switch changed the preset but left capabilities as `['RETAIL']`.
- Added a test in `tests/capabilities.test.ts` for the preset switch capability update.
