# VersaTill POS

VersaTill is an offline-first desktop point-of-sale app for shops, restaurants, pharmacies and salons. It runs as a local Electron app with a local SQLite database. Sales keep working without internet. A small cloud sync server stores orders and stock, and serves an owner web portal.

The full design document is [Versatill POS System blueprint.md](./Versatill POS System blueprint.md). See [PROGRESS.md](./PROGRESS.md) for the implementation status against the roadmap.

## Stack

- Desktop: Electron, React 19, TypeScript, inline CSS, Zustand
- Local database: SQLite through `better-sqlite3`, WAL mode
- Money: stored as integer minor units (KES cents). Never floats.
- Cloud: Node.js HTTP server + SQLite (`server/`), HTML owner portal
- Build: Vite (renderer) + `tsc` (Electron main and preload)

## Quick start

Requirements: Node.js 20+ and npm on Windows.

```bash
npm install
```

Development (Vite dev server + Electron, opens DevTools in a separate window):

```bash
npm run dev
```

Production bundle and start the built app:

```bash
npm run build
npm start
```

Start the cloud sync server and owner portal:

```bash
npm run cloud
```

- Sync API: `http://127.0.0.1:8787`
- Owner portal: `http://127.0.0.1:8787/`
- Portal login: `PORTAL_USER` (default `owner`) and `PORTAL_PASSWORD`. No default password is set; in production the portal authenticates against individual user accounts. Set `PORTAL_PASSWORD` only for the legacy single-account login. Sessions last 12 hours.
- Cloud database: `cloud-data/cloud.db` (ignored by Git)
- Shared secret: set `SYNC_TOKEN` on the server and put the same token in the till remote service settings. The till requires a token for any non-loopback remote endpoint.
- Optional settings: `CLOUD_PORT` (default `8787`), `HOST` (default `127.0.0.1`), `CLOUD_DB_PATH`. Note: `npm run cloud` sets `HOST=0.0.0.0` so other devices on the network can reach the portal; override `HOST` if you want localhost only.

Development mode opens the detached DevTools window because `NODE_ENV=development` triggers it in `electron/main.ts`. The built app does not open DevTools.

## Demo logins (PIN)

| User | Role | PIN |
| :--- | :--- | :--- |
| Admin Manager | MANAGER | 1234 |
| Grace Wanjiku | CASHIER | 1111 |

These accounts come from the development seed (`seedIfEmpty`). A production database created by the setup wizard has only the owner account chosen during setup.
| Dr. Brian Otieno | PHARMACIST | 2222 |
| Mercy Chebet | STYLIST (30%) | 3333 |
| Kevin Mwangi | STYLIST (25%) | 4444 |

A Manager PIN is needed to void an order. The app starts as a RETAIL outlet. You can switch vertical preset from the header (RETAIL, RESTAURANT, PHARMACY, SALON). The preset changes the item list, flags and workflow features. A fresh database is seeded with demo categories and items for all four verticals.

## Using the till

1. Log in with a PIN.
2. Open a shift and enter the opening float.
3. Add items from the catalog. Scan or type a barcode/SKU and press Enter (F2 focuses search). Tap an item to add it.
4. Set quantity, line discount, staff assignment (salons) and notes on each cart line.
5. Hold an order (F4) to park it and recall it from **Held**.
6. Press Pay (F12) to open the payment window:
   - Split tender across Cash, M-Pesa, Card and Customer credit.
   - Cash shows amount and tendered, and calculates change.
   - M-Pesa requires a confirmation reference code.
   - PayHero M-Pesa (optional): configure username, password, channel ID and a public HTTPS callback URL in Settings -> Payments. The callback URL must be reachable by PayHero; without a public address, confirmation relies on polling. The password is stored encoded and is never returned to the UI.
   - Customer credit requires a selected customer with enough available credit.
7. The receipt window shows the sale. Use **Print Receipt** to print.
8. Shift end: **Z-Report** shows totals and requires the counted cash in the drawer and the counted float. **Sign Out** also requires closing the shift first.

### Header actions

- **Held**: recall or delete parked orders.
- **Orders**: list orders, open details, void with a Manager PIN, reprint receipts or kitchen tickets.
- **Stock**: restock or adjust stock. Pharmacy items require a batch number and expiry date on restock.
- **Catalog**: add and edit catalog items on the till. A manager PIN is required to save. Stock quantity changes use Stock so movement history stays correct.
- **Customers**: add customers with a credit limit. Receive payments (cash, M-Pesa, card) and see the customer ledger.
- **Z-Report**: shift totals and shift close.
- **Sync**: shows pending events when sync is configured. Opens Settings.
- **Customer Display**: opens a second window for the customer to see cart lines and totals.
- **Settings**: printer targets (OS, ESC/POS LAN, ESC/POS serial), sync configuration, VAT settings.
- **Full screen**: F11 or the button toggles full screen and windowed mode.

### VAT

VAT registration, default tax mode (inclusive/exclusive) and the default VAT rate are set in Settings. When the outlet is not VAT registered, tax is forced to zero. Pharmacy items are seeded at 0% tax.

### Customer credit (debtors)

- Add a customer in **Customers** with a credit limit.
- Pay with **Customer credit** in the Pay window, fully or as part of a split tender.
- The server checks the credit limit and blocks the sale when the new balance would exceed it.
- **Customers → Receive payment** records a cash, M-Pesa or card payment against the balance.
- Every credit sale, payment and void adjustment is written to the customer ledger with a running balance.
- Voiding a credited order reverses the credit on the customer account.
- The Z-report shows credit sales, debt collected, and includes cash debt collections in expected drawer cash.

### Hardware

- **Printers**: OS default printer, ESC/POS over LAN (port 9100), ESC/POS over serial COM port. Receipt, kitchen and bar routes use separate settings.
- **Customer display**: second Electron window (`?display=customer`).
- **Barcode scanner**: USB keyboard-wedge scanner into the search field plus Enter.
- **Weighing scale (RS-232)**: not implemented yet.
- **USB ESC/POS printers**: not implemented yet (needs a native USB driver).

## Cloud sync and owner portal

Cloud sync is an optional remote service. Configure it in **Settings → Remote services → Cloud sync**: tick **Enable cloud sync** and set the server URL (for example `http://127.0.0.1:8787`) and the access token. The till pushes pending outbox events every 10 seconds and after **Sync now**. When cloud sync is off, the till keeps events in its local queue and sends nothing.

Push (till to cloud):

- `ORDER` events with the full order detail (items, payments) and later status changes (hold, complete, void).
- `STOCK_MOVEMENT` events with stock deltas (sale deductions, restock/adjustments, void returns). Each event carries the stock movement id. The cloud records each movement id once, so a retry with a new event id cannot apply the delta twice.
- `CUSTOMER` events for customer profile data on create and update (name, phone, contact fields, credit limit, active flag). Once a customer has ledger events, the cloud ignores the balance in a `CUSTOMER` event. For older tills that only send snapshots, the balance still applies when the customer has no ledger events.
- `CUSTOMER_LEDGER` events for each credit sale, payment, void reversal and credit refund (append-only). The cloud stores them in `customer_ledger_events` with the ledger entry id as the unique key and keeps `customers.credit_balance_minor` as the sum of those entries. Retries, duplicates and out-of-order arrivals do not change the balance twice.
- `USER` events with a user snapshot (name, username, role, commission, active flag) once per install when sync starts. PIN hashes are not pushed.
- Presence: after each sync flush the till posts the logged-in user and shift to `/api/v1/sync/presence` (best effort).
- Terminal name: the till sends its name from **Settings → Terminal** (default `TILL-01`).

Pull (cloud to till):

- `CATALOG_ITEM` changes from the owner portal (create, edit, stock change, remove).
- `CATEGORY` changes from the owner portal (create).
- `USER` changes from the owner portal Users tab (create, edit, PIN reset, disable/enable). A PIN reset sends a new PIN hash; other user edits keep the till PIN.
- The till stores its pull cursor in `app_settings` (`sync_pull_cursor`). If the cursor is ahead of the server feed, it resets and pulls again. Pulls apply in one SQLite transaction.

Push is idempotent by `event_id`. The till pushes `CATALOG_ITEM` insert/update events for items added or edited on the till. The cloud applies stock deltas to its catalog for pushed stock movements and emits updated catalog changes for other tills. The till applies pulled catalog stock to existing items and adds any local stock movements that are still pending in its outbox, so a pull cannot erase a sale made during sync. On server start, stored `CUSTOMER`, `CUSTOMER_LEDGER` and `STOCK_MOVEMENT` events are re-applied or re-recorded (ledger projection and movement ids) so older data stays consistent and replays stay safe.

Stock conflicts and recovery:

- If a pushed stock movement would make cloud stock negative (for example, a late offline sale after another terminal sold the same units), the cloud does not change stock. It records one `OPEN` conflict in `stock_conflicts` for that movement id.
- The push response includes the number of open conflicts. The till stores this count and shows it in **Settings → Remote services** as stock conflicts that need review.
- `GET /api/v1/sync/conflicts?status=OPEN|RESOLVED|ALL` (token or `SYNC_TOKEN`) lists conflicts.
- `POST /api/v1/sync/conflicts/:id/resolve` with `{ "resolution": "APPLY" }` or `{ "resolution": "DISMISS" }` and an optional `note` closes a conflict. `APPLY` adds the held delta to current stock and pushes the new catalog stock to tills. `DISMISS` closes it without a stock change. A retry of the movement cannot re-apply after either action.
- Rebuilding the local customer balance from the ledger is available as `rebuildCustomerBalance` in `electron/db/repositories.ts`. The app also resyncs the stored balance from the ledger on every start.

Owner portal (`http://127.0.0.1:8787/`):

- **Login**: the portal requires a session. Sign in with `PORTAL_USER` / `PORTAL_PASSWORD` and use **Sign out** in the header. All `/api/v1/portal/*` paths except `login`, `logout` and `session` return 401 without a session.
- **Dashboard**: order count, gross sales, credit sales, outstanding debt, tax, terminal count, low stock alerts.
- **Catalog**: add items (SKU, name, price, cost, stock, reorder level, type, scope, category, VAT), adjust stock (+/-), edit price/stock, remove items. Changes are pushed to tills on the next pull.
- **Categories**: add and remove categories. Added categories are pushed to tills.
- **Orders**: recent pushed orders with terminal, cashier, customer, payment methods, credit amount, status, totals and tax.
- **Debtors**: synced customers with phone, amount owed, credit limit and available credit.
- **Terminals**: terminals that synced, with the logged-in user, role, open shift and last seen time.
- **Users**: till users synced from the cloud. Add users, edit name/username/role/commission, reset PINs, and disable or enable users. Changes reach the till on its next sync. The last active manager cannot be disabled or demoted.

Money in the portal is shown as `KES 1,234.00`, matching the till format.

Limits to know:

- The portal only shows catalog items, orders, debtors and terminals that the cloud knows about. A till must sync at least once before its data appears.
- Portal user changes apply at till login. A user who is already logged in on a till stays logged in until they sign out.
- Presence and open-shift state are best effort. A till that is offline keeps its last seen time.
- Shifts, printer settings and outlet profile are not synced to the cloud yet.
- Portal sessions are kept in server memory, so a server restart signs out the portal. There is one portal login; roles for portal users are not supported yet.

## Local business server (LAN)

Multi-till mode is optional. A single till does not need this server. The server is off by default and local sales never depend on it or on internet.

- **Host it**: on the designated business computer, open **Settings → Business server**. Tick **Run the business server on this computer**, set the bind address (default `0.0.0.0` = all network interfaces; `127.0.0.1` = this computer only) and port (default `8788`), and save with a Manager PIN. The server runs inside the desktop app and uses the same local database. The status line shows the server addresses, the business ID and the pairing code, or the error if the server did not start (for example, if the port is in use).
- **Register a terminal**: on the other till, open **Settings → Business server**, enter the server URL (for example `http://192.168.1.10:8788`), the business ID and the pairing code, then click **Register this terminal**. The till sends its terminal name. The server returns a terminal token once and stores only its SHA-256 hash. Use **Test connection** to check the address, the business ID and the terminal registration; failures show a plain message.
- **Manage terminals**: the server settings list registered terminals with the last seen time. **Revoke** stops a terminal from connecting (Manager PIN). A revoked terminal name can register again with a new terminal id and a new token; the old token stays rejected and the old row is kept as revoked. **New pairing code** replaces the old code; old codes stop working.
- **Restart and shutdown**: terminal registrations are stored in the till database and survive a server or app restart. On exit the app stops the server and then closes the database. If the server cannot bind the port, the error stays in the status and local trading continues.

API endpoints (`http://<server>:8788`):

| Method and path | Auth | Response |
| :--- | :--- | :--- |
| `GET /api/v1/health` | None (public identity only) | `{ ok, service, api_version, business_id, business_name, database, schema_version, last_backup_at, last_backup_verified_at, time }` |
| `POST /api/v1/terminals/register` | Business ID + pairing code | `{ terminal_id, terminal_name, business_id, business_name, api_token, created_at }` |
| `GET /api/v1/business` | Terminal token | `{ business }` (name, branch, currency, preset, capabilities, config version) |
| `GET /api/v1/catalog` | Terminal token | `{ items }` active items without cost price |
| `GET /api/v1/categories` | Terminal token | `{ categories }` |
| `GET /api/v1/customers` | Terminal token | `{ customers }` with balance derived from the customer ledger |
| `GET /api/v1/orders?limit=20&status=&shift_id=` | Terminal token | `{ orders }` recent orders, limit 1-100 |
| `GET /api/v1/terminals` | Terminal token | `{ terminals, current_terminal_id }` |
| `GET /api/v1/sales/:id` | Terminal token | `{ order }` order detail, or `404` |
| `GET /api/v1/shifts/active` | Terminal token | `{ shift }` the open shift for this terminal, or `null` |
| `GET /api/v1/shifts/:id/z-report` | Terminal token (own shift) | `{ zreport }` |

Routed writes (WO-VT-031). Each needs a terminal token and an `Idempotency-Key` header (1-128 characters):

| Method and path | Body | Response on success |
| :--- | :--- | :--- |
| `POST /api/v1/sales` | `CheckoutRequest` | `201 { transaction_id, terminal_id, order }` |
| `POST /api/v1/sales/:id/void` | `{ manager_pin, reason }` | `200 { transaction_id, terminal_id, order }` |
| `POST /api/v1/sales/:id/returns` | `ReturnRequest` fields | `201 { transaction_id, terminal_id, return }` |
| `POST /api/v1/stock/movements` | `StockAdjustmentRequest` | `201 { transaction_id, terminal_id, item }` |
| `POST /api/v1/customers/:id/payments` | `CustomerPaymentRequest` fields | `201 { transaction_id, terminal_id, customer }` |
| `POST /api/v1/shifts` | `{ user_id, opening_float_minor }` | `201 { transaction_id, terminal_id, shift }` |
| `POST /api/v1/shifts/:id/close` | `{ user_id, counted_cash_minor, counted_float_minor }` | `200 { transaction_id, terminal_id, zreport }` |

A terminal token must belong to an active terminal whose business ID matches the server business ID. Tokens for another business or revoked terminals get `401`. Unknown paths return `404`; bad JSON returns `400`. Request bodies are limited to 16 KB.

### Routed transactions and idempotent retries

- **Turn routing on**: register the till, then tick **Send sales, returns, stock, customer payments and shifts to this server** in **Settings → Business server**. When it is off, the till saves in its own database as before.
- **What goes to the server**: checkout, order void, returns, stock adjustments, customer payments, shift open and close, the active shift, the Z-report preview, order detail and the order list. The server checks permissions (Manager PIN), credit limits, stock and shift ownership. The client cannot bypass a check by changing its local state.
- **Terminal identity**: the server takes the terminal id and name from the token, not from the request body. Orders and shifts store `terminal_id`. Every routed write, including a failed one, adds a row to `business_transactions` with terminal id, terminal name, operation, entity id, idempotency key, HTTP status and time.
- **Idempotency**: the business operation and its transaction row commit in one SQLite transaction. A retry with the same key and the same body returns the stored response and does not run the operation again. The same key with a different body gets `409`. A missing key gets `400`. The client reuses one key for its automatic retry.
- **Stock enforcement**: the **Block sales when stock is not enough** server setting (default on) makes a sale fail with `409 Not enough stock...` when a stock item does not have enough quantity. Credit-limit failures also return `409`.
- **Order numbers**: the server allocates order numbers from the highest daily suffix, so routed sales from all terminals share one sequence.
- **Lost connection**: if the server cannot be reached, the till shows a plain message and does not confirm the operation. A successful retry with the same key returns the original result.
- **Shifts per terminal**: a routed shift belongs to its terminal. Another terminal cannot read its Z-report (`403`) or close it (`409`).

Network and firewall:

- Bind `0.0.0.0` to accept other devices on the local network. Use a trusted private network only; the LAN API is plain HTTP and has no TLS yet.
- On Windows, allow inbound TCP 8788 on private networks, for example: `netsh advfirewall firewall add rule name="VersaTill local business server" dir=in action=allow protocol=TCP localport=8788 profile=private`.
- LAN settings are stored separately from the remote (cloud) service settings. Turning cloud sync off or losing internet does not affect the local server.

Limits to know:

- **Data sharing**: a client till still reads its catalogue, customers, users and returns from its own database. To route transactions to a server, the client till must use the same user, item and customer ids as the business server (for example, a copy of the business database). Pulling catalogue, customer and user records from the server to a new till is not built yet.
- The server runs inside the desktop app. There is no separate headless server process yet.
- One server process uses the app database connection. Do not point two app instances at the same database file.
- Park orders, cash movements, expenses, stocktakes, suppliers and catalogue edits are not routed through the server yet.

### Remote services boundary

- **Separate settings**: the local LAN business server config (`local_server_config`, `local_server_client`) and the remote service config (`remote_services_config`) are stored in separate settings. Changing one never changes the other.
- **Optional and off by default**: remote services are off until an owner sets a URL, token and switches the feature on. Under **Settings → Remote services**, each remote feature shows its state: **Not configured**, **Off**, **On**, or **Not available yet**. Data that a feature sends is listed next to it.
- **What exists today**: only **Cloud sync** is built. **Off-site backup**, **Remote reporting** and **Support access** are listed as **Not available yet**. They have no controls and cannot be switched on, so no data is sent for them.
- **Local operation does not depend on remote services**: checkout, refunds, stock, shifts, Z-reports and LAN server requests use only the local SQLite database. The sync worker runs in the background. A failed or slow remote server records a sync error and does not block or delay a sale, refund or report. The outbox keeps events until they are sent.
- **Secure authentication**: a remote server on the network must use `https://` for hosts on the internet. Every non-loopback endpoint needs an access token; the till refuses to save the setting without one. The cloud server accepts `Authorization: Bearer <SYNC_TOKEN>`. If the cloud server binds to a network address without `SYNC_TOKEN`, it prints a warning at start.
- **Data minimisation**: the till sends only the cloud sync payload listed above (orders, items, payments, stock movements, customer profile and ledger entries, user profile without PIN hashes, terminal/user/shift presence). The access token is never included in sync status, logs or error messages. Turning cloud sync off stops all remote requests, including **Sync now** and **Retry failed**.
- **What is not claimed**: there are no remote backup, reporting or support endpoints yet. Cloud sync is one-way best effort for reporting; it is not a failover or a live copy of the till database.
- **Old settings**: a till with the earlier `sync_config` setting keeps working. The old setting is read as the cloud sync remote feature.

### First-run setup

- A fresh installation with no business profile shows the **first-run setup wizard** before login. It creates the business profile, starter categories, terminal name, receipt printer basics and the owner account. No demo users or catalogue items are created.
- Setup works offline. Each step saves a draft in settings, so setup can resume after an interruption. The final step runs in one database transaction; if it fails, nothing is saved.
- Business types can be combined (retail, restaurant, pharmacy, salon). Feature flags and starter categories merge for the selected types.
- The owner account is a Manager with a 4 to 8 digit PIN. Demo PIN hints are shown only on installations created from the demo seed.
- Existing databases keep their data and skip setup. A Manager can change business details later in **Settings -> Business profile**.
- Capabilities (retail, restaurant, pharmacy, salon, services, electronics, cyber cafe) can be turned on or off in **Settings -> Business profile**. Turning one off keeps its data but hides its workflows. Dependencies are checked (for example electronics needs retail, cyber cafe needs services).
- Currency is stored in the profile; amount labels still use KES formatting in this version.

### Backup and restore

- **Backups folder**: `%APPDATA%/versatill-pos/backups` on Windows (a `backups` folder next to the till database on other systems).
- **Back up now**: in **Settings → Business server**, click **Back up now**. The app uses the SQLite online backup function, so the copy includes committed writes that are still in the WAL file. The copy is written to a temporary file, checked with `PRAGMA integrity_check` and the required tables, moved to its final name, and checked again. The status line shows a backup as saved only after these checks pass. If a check or write fails, the last success details stay as they were and the error is shown.
- **File names**: `versatill-backup-YYYYMMDD-HHMMSS.db` for normal backups and `versatill-pre-restore-YYYYMMDD-HHMMSS.db` for safety copies. The folder keeps the newest 10 files for each prefix.
- **Status**: the database setting `backup_status` stores `last_success_at`, `last_backup_filename`, `last_backup_size_bytes`, `last_verified_at`, `last_attempt_at` and `last_error`. The Settings backup line and `GET /api/v1/health` (`last_backup_at`, `last_backup_verified_at`) show the last verified backup.
- **Restore**: pick a backup from the list and click **Restore**. The app asks for a Manager PIN (permission `database.restore`) and a confirmation. It then checks the backup, makes and verifies a safety copy of the current data, stops the local server, closes the database, replaces the database file and removes old WAL files, runs migrations on the restored data, checks integrity, reopens the database and restarts the local server. Restore also rejects files outside the backups folder. If the restore fails, the safety copy is put back. Close and open the app after a restore so every screen reloads the restored data.
- **Clean installation**: restore copies into a new empty database file, so a verified backup can be restored on a newly installed app.

### Recovery procedures

- **Server app crash or closed window**: open the app again. SQLite recovers the WAL on the next open. If the business server is enabled, it starts again with the saved settings; check the status line or `GET /api/v1/health`. A routed operation that got no response was not confirmed on the till; retry it. A retry with the same key returns the first result if it was saved.
- **Host computer restart or power loss**: start the computer and open the app. Committed data stays. The database uses `busy_timeout = 5000` and the WAL journal, and the app folds the WAL into the main file on a clean exit. Check the health endpoint and make a backup after recovery.
- **Terminal restart**: the terminal registration (server URL, terminal id, token, routing setting) is stored in the till database and survives a restart. If the server cannot be reached, check **Test connection** in **Settings → Business server** and the server status on the server computer. If the server rejected the token (revoked or replaced terminal), register the till again with the pairing code.
- **Move the server to a replacement computer**: (1) on the old server, click **Back up now** and confirm the status line shows the verified backup; (2) copy that `.db` file to a safe place, for example a USB drive; (3) install VersaTill on the new computer and open it once; (4) copy the backup file into the `backups` folder on the new computer (`%APPDATA%/versatill-pos/backups`); (5) on the new computer open **Settings → Business server**, find the file under Backups, click **Restore** and enter the Manager PIN; (6) enable the business server and check the status line and addresses; (7) on each till, if the server address changed, revoke that terminal on the server, then register the till again with the new address, business ID and pairing code, and click **Test connection**. Terminal registrations, users, sales, payments, stock and customer ledger come from the restored database.

What is not possible while the server is unavailable:

- Client tills with routing on cannot complete sales, returns, stock adjustments, customer payments or shift open/close. They show a message and do not save the operation in their own database.
- There is no automatic failover and no replication between servers. Only one app instance may use the business database. Another computer does not take over by itself.
- To keep trading during a long server outage, use a till with routing off (its own local database) or move the database to another computer and restore it there by hand. Data saved separately must be reconciled by hand.
- Cloud sync is separate from the local server. Losing the local server does not stop cloud sync on a till that works offline.

Limits to know:

- Backups are manual. There is no timer or automatic backup schedule yet (planned for WO-VT-052).
- Backups are stored on the same computer disk and are not encrypted. Copy backup files to another disk or drive to protect against disk failure.
- A restore replaces all local business data. A user who is not in the restored data cannot log in until a user from that data is used.
- No automatic failover or replication is claimed or built.

## Data and safety

- Till database: `%APPDATA%/versatill-pos/versatill-pos.db` on Windows. On other systems it is the Electron `userData` folder. Verified backups are stored in the `backups` folder next to the database.
- Cloud database: `cloud-data/cloud.db` in the project folder. New tables `customer_ledger_events`, `stock_movement_events` and `stock_conflicts` store ledger events, applied movement ids and stock conflicts.
- Do not edit or delete the real till database for tests. For testing, point Electron at a temporary `userData` folder.
- The IPC handler `pos:resetDemoDatabase` resets the local demo database (deletes all local orders, users, catalog, shifts, customers, ledger and outbox events, then seeds demo data again). It has no button in the UI yet.
- The schema runs migrations on start. Old `shifts` tables gain `counted_float_minor` and `terminal_id`. Old `payments` tables are rebuilt to allow `CREDIT` payments and the `customer_id` column. `orders` gains `terminal_id`. Databases gain the `business_terminals` and `business_transactions` tables for local server terminal registration and routed transaction audit/idempotency.

## Project structure

```text
electron/
  main.ts                  App window, customer display window, IPC handlers
  preload.ts               Typed window.posApi bridge
  db/
    database.ts            SQLite open, WAL, UUIDv7, DB path
    schema.ts              Tables, indexes and migrations
    seed.ts                Demo profile, users, categories, items, batches
    repositories.ts        Shifts, orders, checkout, void, stock, customers, credit
    outbox.ts              Sync outbox writer
    settings.ts            App settings key/value helper
  localServer/
    businessServer.ts      LAN business API: health, registration, authenticated reads, routed writes
    localServerController.ts  Server config, lifecycle, pairing code, terminal list, client test
    localClient.ts         Client routing: send writes to the server with idempotent retries
  printing/                ESC/POS bytes, LAN/serial printer, receipts, kitchen tickets
  sync/syncWorker.ts       Outbox push, delta pull, cursor, retry, dead letter
  remote/remoteServices.ts Remote service boundary: optional feature config, safe URL/token checks, status
  recovery/
    backup.ts              Verified online backup, backup file check, safe file restore
    recoveryController.ts  Backup status, backup now, manager-gated restore, server restart
src/
  App.tsx                  Login -> shift gate -> workspace
  store/posStore.ts        Zustand store: cart, catalog, checkout, user, shift
  shared/                  Types, pricing/VAT/FEFO, receipt HTML
  components/              Workspace, pay modal, modals (orders, stock, customers, settings), login, display
server/
  index.js                 Sync push/pull API and owner portal
  db.js                    Cloud SQLite schema
```

## Scripts

| Command | What it does |
| :--- | :--- |
| `npm run dev` | Vite dev server + Electron in development mode |
| `npm run dev:renderer` | Vite dev server only |
| `npm run dev:electron` | Type-check Electron code and start Electron against the dev server |
| `npm run build` | Build renderer to `dist/` and Electron code to `dist-electron/` |
| `npm start` | Run the built Electron app |
| `npm run cloud` | Start the cloud sync server and owner portal |

Type-check only: `npx tsc --noEmit -p tsconfig.json` and `npx tsc -p tsconfig.electron.json`.
