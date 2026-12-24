# Multi-Vertical Desktop POS System — Technical Architecture & Implementation Blueprint

**Version:** 1.0.0  
**Document Type:** System Architecture, Database Schema & Implementation Plan  
**Target Verticals:** General Retail & Supermarkets, Restaurants/Cafes/Bars, Pharmacies & Chemists, Salons & Spas  
**Architecture Style:** Offline-First, Modular Monolith (Desktop) + Event-Driven Cloud Sync  

---

## Table of Contents
1. [Executive Summary & Design Philosophy](#1-executive-summary--design-philosophy)
2. [Architecture Requirements](#2-architecture-requirements)
   - [2.1 Functional Requirements](#21-functional-requirements)
   - [2.2 Non-Functional Requirements (NFRs)](#22-non-functional-requirements-nfrs)
   - [2.3 High-Level System Architecture](#23-high-level-system-architecture)
   - [2.4 Technology Stack](#24-technology-stack)
   - [2.5 Configuration Profile & Feature Flag Engine](#25-configuration-profile--feature-flag-engine)
   - [2.6 Hardware Abstraction Layer (HAL)](#26-hardware-abstraction-layer-hal)
   - [2.7 Offline-First Synchronization Architecture](#27-offline-first-synchronization-architecture)
   - [2.8 Payments & Fiscal Compliance Architecture](#28-payments--fiscal-compliance-architecture)
   - [2.9 Security & Auditability](#29-security--auditability)
3. [Database Schema (SQLite Local / PostgreSQL Cloud Parity)](#3-database-schema-sqlite-local--postgresql-cloud-parity)
   - [3.1 Schema Conventions & Invariants](#31-schema-conventions--invariants)
   - [3.2 Full SQL DDL Specification](#32-full-sql-ddl-specification)
4. [Vertical Workflow Specifications](#4-vertical-workflow-specifications)
5. [Phased Implementation Roadmap](#5-phased-implementation-roadmap)
6. [Testing, QA & Release Strategy](#6-testing-qa--release-strategy)

---

## 1. Executive Summary & Design Philosophy

Building separate POS codebases for retail, restaurants, pharmacies, and salons creates unsustainable maintenance overhead. Conversely, exposing every feature simultaneously creates a cluttered, error-prone interface.

This blueprint resolves that tension through a **Core Engine + Vertical Profile Architecture**:
* **One Core Engine:** Authentication, shift management, cart & tax calculation, immutable inventory ledger, payment splitting, ESC/POS printing, and offline-first cloud synchronization.
* **Dynamic Configuration Profiles:** Business-type presets (`RETAIL`, `RESTAURANT`, `PHARMACY`, `SALON`, or `HYBRID`) dynamically control UI workspace layouts, catalog item rules, and checkout state machines via feature flags.
* **Offline-First Resilience:** All sales, inventory movements, and local fiscal queues commit to an embedded local database first (`SQLite` with WAL mode) using **UUIDv7** primary keys, syncing asynchronously to the cloud (`PostgreSQL`).

---

## 2. Architecture Requirements

### 2.1 Functional Requirements

| Domain | Core Requirements |
| :--- | :--- |
| **Multi-Vertical Onboarding** | Setup wizard selects primary vertical preset; granular toggles support hybrid outlets (e.g., Salon selling retail products, Pharmacy with convenience retail). |
| **Catalog & Pricing** | Goods, Services, Variants (Size/Color), Recipes/BOMs, Modifiers/Add-ons, Multi-Unit of Measure (Box $\rightarrow$ Strip $\rightarrow$ Tablet), Price Tiers (Retail/Wholesale/Happy Hour). |
| **Inventory Control** | Real-time immutable stock ledger, low-stock alerts, stocktakes/adjustments, supplier POs, FEFO (First-Expired, First-Out) batch tracking, ingredient auto-deduction. |
| **Checkout & Orders** | Fast barcode scanning, hotkeys, hold/park orders, split bills (by amount or seat), table transfers, returns/credit notes, staff assignment per line item. |
| **Payments** | Split tender (Cash + Card + Mobile Money), store credit/customer tabs (debtors), change calculation, tips/service charge. |
| **Fiscal & Compliance** | Pluggable tax engine (VAT-inclusive/exclusive, zero-rated, exempt) and fiscal integration (e.g., KRA eTIMS OSCU/VSCU with QR codes & AUTH signatures). |
| **Reporting & Shifts** | Blind cash drawer open/close (X/Z reports), margin analysis, staff commission reports, expiry forecasts, tax summaries. |

### 2.2 Non-Functional Requirements (NFRs)

* **Offline Availability (99.99% Uptime):** Zero dependency on internet connectivity for ringing up sales, scanning barcodes, opening cash drawers, or printing receipts.
* **Checkout Latency:** `< 50 ms` from barcode scan to line-item render; `< 300 ms` from checkout confirmation to receipt spooling.
* **Financial Precision:** All monetary values stored as **64-bit signed integers in minor currency units (cents)** to eliminate IEEE-754 floating-point rounding discrepancies. Quantities support 4 decimal places (`NUMERIC(12,4)` or scaled integers).
* **Concurrency & Multi-Terminal LAN:** Multiple terminals in the same branch (e.g., Restaurant waiter tablet + Cashier terminal + Kitchen Display) must sync orders over LAN or Cloud within `< 2 seconds` when connected.
* **Hardware Tolerance:** Graceful fallback if a printer or scale disconnects mid-shift (retry queue + visual warning).
* **Data Retention & Audit:** Financial records (`orders`, `payments`, `stock_movements`, `fiscal_logs`) are **append-only / immutable**; corrections use void transactions or credit notes.

### 2.3 High-Level System Architecture

```text
+-------------------------------------------------------------------------------+
|                         DESKTOP APPLICATION (ELECTRON)                        |
|                                                                               |
|  +-------------------------------------------------------------------------+  |
|  |                    RENDERER PROCESS (React + TypeScript)                |  |
|  |  +---------------+  +---------------+  +-------------+  +------------+  |  |
|  |  | Retail ScanUI |  | Floorplan UI  |  | Pharmacy Rx |  | Salon Cal  |  |  |
|  |  +---------------+  +---------------+  +-------------+  +------------+  |  |
|  |                 | Dynamic Workspace Loader (Feature Flags) |            |  |
|  +-----------------------------------+-------------------------------------+  |
|                                      | Typed IPC Bridge (ContextIsolation)    |
|  +-----------------------------------v-------------------------------------+  |
|  |                      MAIN PROCESS (Node.js / TypeScript)                |  |
|  |                                                                         |  |
|  |  +----------------+   +--------------------+   +---------------------+  |  |
|  |  | Core Domain    |   | Hardware Layer     |   | Adapters & Workers  |  |  |
|  |  | - Cart/Tax     |   | - ESC/POS Engine   |   | - Sync Worker       |  |  |
|  |  | - Stock Ledger |   | - USB/Serial/LAN   |   | - M-Pesa / Card     |  |  |
|  |  | - Shift/RBAC   |   | - Scale Parser     |   | - eTIMS VSCU/OSCU   |  |  |
|  |  +-------+--------+   +---------+----------+   +----------+----------+  |  |
|  |          |                      |                         |             |  |
|  |          v                      v                         v             |  |
|  |  +-------------------------------------------------------------------+  |  |
|  |  |              LOCAL PERSISTENCE (SQLite 3 + WAL + SQLCipher)       |  |  |
|  |  +-------------------------------------------------------------------+  |  |
|  +-------------------------------------------------------------------------+  |
+---------------------------------------+---------------------------------------+
                                        | HTTPS / WSS (TLS 1.3)
                                        v
+-------------------------------------------------------------------------------+
|                          CLOUD PLATFORM (MULTI-BRANCH)                        |
|  +----------------------+   +----------------------+   +-------------------+  |
|  | Sync & API Gateway   |   | Central PostgreSQL   |   | Owner Web Portal  |  |
|  | (NestJS / Go)        |-->| (Consolidated Data)  |<--| (Next.js Admin)   |  |
|  +----------------------+   +----------------------+   +-------------------+  |
+-------------------------------------------------------------------------------+
```

### 2.4 Technology Stack

| Layer | Recommended Choice | Rationale |
| :--- | :--- | :--- |
| **Desktop Runtime** | **Electron (Latest LTS)** | Cross-platform (Windows/Linux/macOS), mature native module ecosystem (`serialport`, USB HID, `better-sqlite3`), unified JS/TS codebase. |
| **Frontend UI** | **React 19 + TypeScript + Tailwind CSS + Zustand** | Dynamic layout rendering for multiple verticals; Zustand handles high-frequency cart state cleanly. |
| **Local Database** | **SQLite 3 (`better-sqlite3`) + WAL Mode** | Zero-admin embedded DB; Write-Ahead Logging (WAL) allows concurrent reads/writes; single-file snapshot backups. |
| **Cloud Backend** | **NestJS (TypeScript) or Go + PostgreSQL 16** | Shared TypeScript types/DTOs with Electron if using NestJS; robust relational integrity in PostgreSQL. |
| **Local LAN Sync (Optional)** | **WebSockets (ws) + mDNS/Bonjour** | Allows restaurant waiter tablets or secondary tills to share active open tables over local Wi-Fi even if WAN internet is down. |
| **Packaging & Updates** | **Electron Builder + Auto-Updater** | Signed Windows `.exe`/`.msi` and Linux `.AppImage`/`.deb` installers with staged rollouts. |

### 2.5 Configuration Profile & Feature Flag Engine

Every branch stores a configuration JSON object inside `outlet_profiles`. The UI and Domain Engine read these flags to enable/disable modules without branching code.

```json
{
  "profile_version": "1.0",
  "vertical_preset": "PHARMACY",
  "ui_layout": {
    "default_home_screen": "POS_SEARCH_FIRST",
    "touch_grid_enabled": false,
    "show_quick_hotkeys": true,
    "theme": "light"
  },
  "modules": {
    "inventory_batches_expiry": true,
    "enforce_fefo": true,
    "block_expired_sales": true,
    "unit_breaking_fractional": true,
    "prescriptions_clinical_log": true,
    "table_floor_plan": false,
    "kitchen_kot_routing": false,
    "recipes_bom": false,
    "appointments_calendar": false,
    "staff_line_commissions": false,
    "weighing_scale_integration": false,
    "customer_credit_tabs": true
  },
  "checkout": {
    "allow_negative_stock": false,
    "require_customer_on_credit": true,
    "require_prescription_for_controlled": true,
    "default_tax_mode": "INCLUSIVE",
    "auto_print_receipt": true
  }
}
```

### 2.6 Hardware Abstraction Layer (HAL)

The Main Process isolates device drivers behind clean TypeScript interfaces so the POS core never depends on a specific hardware brand.

* **Receipt & Kitchen Printers:**
  * Protocol: Raw **ESC/POS** over USB (`libusb`), Ethernet/LAN (TCP Port `9100`), or Serial (`COM`/`ttyUSB`).
  * **Never rely on OS Print Spooler dialogs** for thermal receipts (causes 1–3s lag). Build an internal layout compiler that renders text, alignment, cut commands, cash drawer kick (`ESC p 0 25 250`), and QR codes directly into ESC/POS byte buffers.
  * Printer Routing Rules: `RECEIPT_PRINTER`, `KITCHEN_GRILL`, `BAR_PRINTER`, `LABEL_PRINTER` (ZPL/TSPL for pharmacy dosage labels & retail barcodes).
* **Barcode Scanners:**
  * Support USB HID (keyboard wedge with prefix/suffix terminator parsing) and USB Serial/COM scanners.
* **Weighing Scales (Butcheries / Groceries):**
  * Support EAN-13 price/weight-embedded barcode parsing (e.g., `20 PPPPP WWWWW C`) and live RS-232 serial weight polling.
* **Customer-Facing Display (CFD):**
  * Secondary Electron `BrowserWindow` rendered on dual-screen POS terminals or serial VFD pole display commands.

### 2.7 Offline-First Synchronization Architecture

#### Primary Key Strategy: UUIDv7
All tables use **UUIDv7** (time-ordered 128-bit UUIDs generated locally on the terminal). This prevents primary key collisions across multiple offline terminals while maintaining B-tree index locality.

#### Outbox Pattern & Sync Rules
1. Every state-mutating local transaction inserts an event payload into `sync_outbox` within the **same SQLite transaction** as the business data.
2. A background `SyncWorker` polls `sync_outbox` (every 5–15 seconds when online) and pushes batches to `/api/v1/sync/push` with an idempotency key.
3. **Conflict Resolution Policy:**
   * **Sales, Payments, Stock Movements (Append-Only):** No conflicts possible; server merges all immutable events from all terminals.
   * **Stock Balances:** Computed via ledger deltas (`-2 sold` rather than `set qty = 48`), preventing terminals from overwriting each other's offline stock deductions.
   * **Catalog & Prices (Server-Wins):** Cloud admin updates propagate downward via cursor-based delta pulls (`/api/v1/sync/pull?since_seq=...`).
   * **Open Restaurant Tables (LAN/Locking):** Within a multi-terminal restaurant, one terminal acts as the designated LAN coordinator (or uses last-write-wins at the `order_item` level).

### 2.8 Payments & Fiscal Compliance Architecture

#### Payment Adapter Interface
```typescript
interface IPaymentProvider {
  providerId: string; // e.g., 'CASH', 'MPESA_DARAJA', 'CARD_PDQ'
  initiatePayment(req: PaymentRequest): Promise<PaymentInitResult>;
  verifyPayment(ref: string): Promise<PaymentStatus>;
  refundPayment(req: RefundRequest): Promise<RefundResult>;
}
```
* **Mobile Money Integration (e.g., Safaricom M-Pesa Reference):**
  * **STK Push:** Cashier enters customer phone $\rightarrow$ POS triggers Daraja STK Push via Cloud Relay $\rightarrow$ Webhook/Polling confirms `MpesaReceiptNumber` automatically.
  * **C2B Till/Paybill Lookup:** Customer pays manually to Till $\rightarrow$ POS queries recent unlinked C2B confirmations cached from callback listener to match amount & reference without manual typing fraud.

#### Fiscal Compliance Adapter (Reference: KRA eTIMS OSCU / VSCU)
To support automated tax invoicing cleanly across connectivity profiles, the fiscal layer implements a unified `IFiscalAdapter`:
* **VSCU Mode (Virtual Sales Control Unit — Recommended for Offline-First Desktop POS):**
  * Communicates locally with the KRA VSCU service (typically running locally on port `8088`).
  * Signs invoices, generates fiscal AUTH/signature codes, and produces QR code data **even during internet outages**, syncing queued batches to KRA servers when connectivity resumes.
* **OSCU Mode (Online Sales Control Unit — For Always-Online Branches):**
  * Performs device initialization (`selectInitOsdcInfo` using Taxpayer PIN, `bhfId`, and device serial to obtain `cmcKey`) and transmits invoices/credit notes directly to KRA eTIMS APIs in real time.
* **Inventory & Item Sync:** Maps `catalog_items` to eTIMS item classification codes and synchronizes stock-in, stock-out, and credit note reversals automatically.
* **Failure Safety:** If an online fiscal call fails or times out, the sale **still completes** locally, prints a provisional receipt flagged `FISCAL_PENDING`, and queues the payload in `fiscal_logs` for automatic background retry.

### 2.9 Security & Auditability

* **Database Encryption:** Encrypt the local SQLite database at rest using **SQLCipher** (AES-256) with keys stored in the OS Keychain/DPAPI.
* **Authentication:** Fast 4–6 digit PIN login for POS shift switching (stored as `Argon2id` or `bcrypt` hashes) + Password/MFA for Cloud Admin Portal.
* **Authorization (RBAC):** Fine-grained permissions (`pos.discount.override`, `pos.void.order`, `pos.refund`, `inventory.adjust`, `pharmacy.dispense.controlled`, `reports.view.margin`). Manager PIN elevation modal for restricted actions at the till.
* **Tamper-Evident Audit Log:** Every cash drawer open without sale, price override, voided item, and stock adjustment writes an immutable record to `audit_logs`.

---

## 3. Database Schema (SQLite Local / PostgreSQL Cloud Parity)

### 3.1 Schema Conventions & Invariants

1. **Primary Keys:** `id TEXT PRIMARY KEY` storing **UUIDv7** strings.
2. **Money Columns:** `INTEGER` (64-bit signed integer in SQLite; `BIGINT` in PostgreSQL) representing **minor units** (e.g., `15000` = `150.00`).
3. **Quantities:** `NUMERIC(12,4)` (or `REAL` in SQLite with 4-decimal rounding enforcement in app layer) to support fractional units (kg, ml, strips).
4. **Timestamps:** ISO-8601 UTC strings (`TEXT`) or Unix Epoch Milliseconds (`INTEGER`). This DDL uses ISO-8601 UTC `TEXT` (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`) for human readability and JSON portability.
5. **Soft Deletes:** Core master records use `deleted_at TEXT NULL`; transactional/ledger tables are never deleted.

### 3.2 Full SQL DDL Specification

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ============================================================================
-- 1. TENANCY, BRANCHES & VERTICAL CONFIGURATION
-- ============================================================================

CREATE TABLE organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    tax_pin TEXT,                          -- e.g., KRA PIN
    currency_code TEXT NOT NULL DEFAULT 'KES',
    country_code TEXT NOT NULL DEFAULT 'KE',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE branches (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,
    branch_code TEXT NOT NULL,             -- e.g., '00' for HQ / eTIMS bhfId
    phone TEXT,
    email TEXT,
    address TEXT,
    timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE outlet_profiles (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL UNIQUE REFERENCES branches(id),
    vertical_preset TEXT NOT NULL CHECK (vertical_preset IN ('RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON', 'HYBRID')),
    feature_flags_json TEXT NOT NULL,      -- JSON config controlling modules & UI
    receipt_template_json TEXT NOT NULL,   -- Header, footer, logo, QR settings
    tax_config_json TEXT NOT NULL,         -- Inclusive vs Exclusive defaults
    updated_at TEXT NOT NULL
);

CREATE TABLE terminals (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,                    -- e.g., 'Till 01', 'Pharmacy Counter'
    device_serial TEXT NOT NULL UNIQUE,
    fiscal_unit_type TEXT CHECK (fiscal_unit_type IN ('NONE', 'ETIMS_VSCU', 'ETIMS_OSCU')),
    fiscal_config_json TEXT,               -- cmcKey, local VSCU URL, device serial
    hardware_config_json TEXT,             -- Printer IP/USB, Scale COM port, Drawer
    last_sync_seq INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- ============================================================================
-- 2. IDENTITY, RBAC & SHIFT MANAGEMENT
-- ============================================================================

CREATE TABLE roles (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,                    -- Cashier, Manager, Pharmacist, Stylist, Chef
    permissions_json TEXT NOT NULL,        -- Array of permission strings
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE users (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    branch_id TEXT REFERENCES branches(id),
    role_id TEXT NOT NULL REFERENCES roles(id),
    full_name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL,                -- Fast POS login hash
    password_hash TEXT,                    -- Web portal login hash
    commission_rate_bps INTEGER NOT NULL DEFAULT 0, -- Basis points (1000 = 10.00%) for Salons
    is_active INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE shifts (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    terminal_id TEXT NOT NULL REFERENCES terminals(id),
    opened_by_user_id TEXT NOT NULL REFERENCES users(id),
    closed_by_user_id TEXT REFERENCES users(id),
    opening_float_minor INTEGER NOT NULL DEFAULT 0,
    expected_cash_minor INTEGER,
    counted_cash_minor INTEGER,
    variance_minor INTEGER,
    status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
    opened_at TEXT NOT NULL,
    closed_at TEXT,
    notes TEXT
);

CREATE TABLE cash_drawer_events (
    id TEXT PRIMARY KEY,
    shift_id TEXT NOT NULL REFERENCES shifts(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    event_type TEXT NOT NULL CHECK (event_type IN ('PAY_IN', 'PAY_OUT', 'DROP', 'NO_SALE_OPEN')),
    amount_minor INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- ============================================================================
-- 3. UNIVERSAL CATALOG, PRICING, MODIFIERS & RECIPES
-- ============================================================================

CREATE TABLE tax_rates (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,                    -- e.g., 'VAT 16%', 'Zero Rated', 'Exempt'
    fiscal_tax_code TEXT NOT NULL,         -- e.g., eTIMS code 'B', 'C', 'D', 'A'
    rate_bps INTEGER NOT NULL,             -- Basis points: 1600 = 16.00%
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE units_of_measure (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,                    -- Piece, Box, Tablet, Kg, Litre, Session
    symbol TEXT NOT NULL,                  -- pcs, box, tab, kg, l, sess
    fiscal_uom_code TEXT,                  -- eTIMS UOM code
    created_at TEXT NOT NULL
);

CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    parent_id TEXT REFERENCES categories(id),
    name TEXT NOT NULL,
    color_hex TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE catalog_items (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    category_id TEXT REFERENCES categories(id),
    tax_rate_id TEXT NOT NULL REFERENCES tax_rates(id),
    base_uom_id TEXT NOT NULL REFERENCES units_of_measure(id),
    sku TEXT NOT NULL,
    barcode TEXT,
    name TEXT NOT NULL,
    generic_name TEXT,                     -- Pharmacy: active ingredient (e.g., Amoxicillin)
    item_type TEXT NOT NULL CHECK (item_type IN ('STOCKED', 'SERVICE', 'RECIPE', 'BATCHED')),
    track_inventory INTEGER NOT NULL DEFAULT 1,
    is_weighed INTEGER NOT NULL DEFAULT 0, -- Retail: scale integration
    is_controlled_drug INTEGER NOT NULL DEFAULT 0, -- Pharmacy: requires Rx log
    requires_prescription INTEGER NOT NULL DEFAULT 0,
    service_duration_mins INTEGER,         -- Salon: booking slot length
    printer_route TEXT NOT NULL DEFAULT 'RECEIPT', -- Restaurant: RECEIPT, KITCHEN, BAR
    cost_price_minor INTEGER NOT NULL DEFAULT 0,
    selling_price_minor INTEGER NOT NULL DEFAULT 0,
    wholesale_price_minor INTEGER,
    reorder_level REAL NOT NULL DEFAULT 0,
    fiscal_item_cls_code TEXT,             -- eTIMS UNSPSC / Classification code
    is_active INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_catalog_barcode ON catalog_items(barcode);
CREATE INDEX idx_catalog_sku ON catalog_items(sku);
CREATE INDEX idx_catalog_name ON catalog_items(name);

-- Unit Conversions (e.g., 1 Box = 10 Strips, 1 Strip = 10 Tablets)
CREATE TABLE item_uom_conversions (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    uom_id TEXT NOT NULL REFERENCES units_of_measure(id),
    barcode TEXT,
    conversion_factor REAL NOT NULL,       -- Multiplier relative to base_uom
    selling_price_minor INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

-- Retail Variants (Size / Color)
CREATE TABLE item_variants (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    variant_name TEXT NOT NULL,            -- e.g., 'Red / XL'
    sku TEXT NOT NULL,
    barcode TEXT,
    cost_price_minor INTEGER NOT NULL,
    selling_price_minor INTEGER NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Restaurant & Salon Modifiers / Add-ons
CREATE TABLE modifier_groups (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,                    -- e.g., 'Cooking Preference', 'Hair Add-ons'
    min_select INTEGER NOT NULL DEFAULT 0,
    max_select INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE modifiers (
    id TEXT PRIMARY KEY,
    modifier_group_id TEXT NOT NULL REFERENCES modifier_groups(id),
    name TEXT NOT NULL,                    -- e.g., 'Medium Rare', 'Extra Cheese', 'Deep Condition'
    price_delta_minor INTEGER NOT NULL DEFAULT 0,
    linked_ingredient_item_id TEXT REFERENCES catalog_items(id), -- Optional stock deduction
    linked_ingredient_qty REAL DEFAULT 0
);

CREATE TABLE item_modifier_groups (
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    modifier_group_id TEXT NOT NULL REFERENCES modifier_groups(id),
    PRIMARY KEY (item_id, modifier_group_id)
);

-- Restaurant Recipes / Salon Consumables (Bill of Materials)
CREATE TABLE recipes_bom (
    id TEXT PRIMARY KEY,
    parent_item_id TEXT NOT NULL REFERENCES catalog_items(id),
    ingredient_item_id TEXT NOT NULL REFERENCES catalog_items(id),
    quantity_required REAL NOT NULL,
    uom_id TEXT NOT NULL REFERENCES units_of_measure(id)
);

-- ============================================================================
-- 4. INVENTORY, BATCHES (PHARMACY) & SUPPLIERS
-- ============================================================================

CREATE TABLE item_batches (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    batch_number TEXT NOT NULL,
    expiry_date TEXT NOT NULL,             -- YYYY-MM-DD for FEFO sorting
    cost_price_minor INTEGER NOT NULL,
    qty_received REAL NOT NULL,
    qty_remaining REAL NOT NULL,
    received_at TEXT NOT NULL,
    UNIQUE(branch_id, item_id, batch_number)
);
CREATE INDEX idx_batches_fefo ON item_batches(branch_id, item_id, expiry_date);

CREATE TABLE stock_balances (
    branch_id TEXT NOT NULL REFERENCES branches(id),
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    variant_id TEXT NOT NULL DEFAULT 'DEFAULT',
    qty_on_hand REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (branch_id, item_id, variant_id)
);

-- Immutable Stock Audit Ledger
CREATE TABLE stock_movements (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    variant_id TEXT,
    batch_id TEXT REFERENCES item_batches(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    movement_type TEXT NOT NULL CHECK (movement_type IN (
        'PURCHASE_IN', 'SALE_OUT', 'RETURN_IN', 'RECIPE_DEDUCTION',
        'ADJUSTMENT', 'WASTAGE_EXPIRY', 'TRANSFER_IN', 'TRANSFER_OUT'
    )),
    qty_delta REAL NOT NULL,               -- Positive for IN, Negative for OUT
    reference_type TEXT,                   -- 'ORDER', 'PO', 'STOCKTAKE'
    reference_id TEXT,
    notes TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_stock_mov_item ON stock_movements(branch_id, item_id, created_at);

CREATE TABLE suppliers (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,
    tax_pin TEXT,
    phone TEXT,
    email TEXT,
    address TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE purchase_orders (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    created_by_user_id TEXT NOT NULL REFERENCES users(id),
    po_number TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('DRAFT', 'ORDERED', 'RECEIVED', 'CANCELLED')),
    total_minor INTEGER NOT NULL DEFAULT 0,
    received_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE purchase_order_items (
    id TEXT PRIMARY KEY,
    purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id),
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    variant_id TEXT,
    qty_ordered REAL NOT NULL,
    qty_received REAL NOT NULL DEFAULT 0,
    unit_cost_minor INTEGER NOT NULL,
    batch_number TEXT,                     -- Populated upon receiving for Pharmacy
    expiry_date TEXT
);

-- ============================================================================
-- 5. CUSTOMERS, TABLES (RESTAURANT), BOOKINGS (SALON) & RX (PHARMACY)
-- ============================================================================

CREATE TABLE customers (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    full_name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    tax_pin TEXT,                          -- B2B eTIMS buyer PIN
    loyalty_points INTEGER NOT NULL DEFAULT 0,
    credit_limit_minor INTEGER NOT NULL DEFAULT 0,
    credit_balance_minor INTEGER NOT NULL DEFAULT 0, -- Amount owed by customer
    metadata_json TEXT,                    -- Salon formulas/allergies, Pharmacy patient DOB/allergies
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_customers_phone ON customers(phone);

-- Restaurant Floor Plans & Tables
CREATE TABLE floor_zones (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,                    -- e.g., 'Main Dining', 'Patio', 'VIP Lounge'
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE restaurant_tables (
    id TEXT PRIMARY KEY,
    zone_id TEXT NOT NULL REFERENCES floor_zones(id),
    table_name TEXT NOT NULL,              -- e.g., 'T1', 'Booth 4'
    capacity INTEGER NOT NULL DEFAULT 4,
    pos_x INTEGER NOT NULL DEFAULT 0,
    pos_y INTEGER NOT NULL DEFAULT 0,
    shape TEXT NOT NULL DEFAULT 'SQUARE',
    status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'OCCUPIED', 'RESERVED', 'DIRTY')),
    active_order_id TEXT
);

-- Salon & Spa Appointments
CREATE TABLE appointments (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    customer_id TEXT NOT NULL REFERENCES customers(id),
    staff_user_id TEXT NOT NULL REFERENCES users(id),
    service_item_id TEXT NOT NULL REFERENCES catalog_items(id),
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('BOOKED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW', 'CANCELLED')),
    linked_order_id TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_appt_schedule ON appointments(branch_id, start_time, staff_user_id);

-- Pharmacy Clinical / Prescription Records
CREATE TABLE prescriptions (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    customer_id TEXT NOT NULL REFERENCES customers(id),
    prescriber_name TEXT NOT NULL,
    prescriber_reg_no TEXT,
    facility_name TEXT,
    diagnosis_notes TEXT,
    dispensed_by_user_id TEXT REFERENCES users(id),
    created_at TEXT NOT NULL
);

-- ============================================================================
-- 6. ORDERS, PAYMENTS, FISCAL LOGS & SYNC OUTBOX
-- ============================================================================

CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL REFERENCES branches(id),
    terminal_id TEXT NOT NULL REFERENCES terminals(id),
    shift_id TEXT NOT NULL REFERENCES shifts(id),
    cashier_user_id TEXT NOT NULL REFERENCES users(id),
    customer_id TEXT REFERENCES customers(id),
    table_id TEXT REFERENCES restaurant_tables(id), -- Restaurant
    prescription_id TEXT REFERENCES prescriptions(id), -- Pharmacy
    order_number TEXT NOT NULL,            -- Human readable e.g., 'INV-2026-000142'
    order_type TEXT NOT NULL CHECK (order_type IN (
        'DIRECT_SALE', 'DINE_IN', 'TAKEAWAY', 'DELIVERY', 'APPOINTMENT_CHECKOUT', 'CREDIT_NOTE'
    )),
    parent_order_id TEXT REFERENCES orders(id), -- Links Credit Note to original Invoice
    status TEXT NOT NULL CHECK (status IN ('OPEN', 'HELD', 'COMPLETED', 'VOIDED', 'REFUNDED')),
    subtotal_minor INTEGER NOT NULL DEFAULT 0,
    discount_total_minor INTEGER NOT NULL DEFAULT 0,
    tax_total_minor INTEGER NOT NULL DEFAULT 0,
    service_charge_minor INTEGER NOT NULL DEFAULT 0,
    tip_minor INTEGER NOT NULL DEFAULT 0,
    grand_total_minor INTEGER NOT NULL DEFAULT 0,
    amount_paid_minor INTEGER NOT NULL DEFAULT 0,
    balance_due_minor INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_orders_number ON orders(branch_id, order_number);
CREATE INDEX idx_orders_status ON orders(branch_id, status, created_at);

CREATE TABLE order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    item_id TEXT NOT NULL REFERENCES catalog_items(id),
    variant_id TEXT REFERENCES item_variants(id),
    uom_id TEXT NOT NULL REFERENCES units_of_measure(id),
    batch_id TEXT REFERENCES item_batches(id), -- Pharmacy FEFO batch
    assigned_staff_id TEXT REFERENCES users(id), -- Salon commission / Waiter
    item_name_snapshot TEXT NOT NULL,
    quantity REAL NOT NULL,
    unit_price_minor INTEGER NOT NULL,
    discount_minor INTEGER NOT NULL DEFAULT 0,
    tax_rate_bps INTEGER NOT NULL,
    tax_amount_minor INTEGER NOT NULL,
    line_total_minor INTEGER NOT NULL,
    modifiers_json TEXT,                   -- Snapshot of selected modifiers & prices
    dosage_instructions TEXT,              -- Pharmacy label text (e.g., '1x3 after meals')
    kitchen_status TEXT DEFAULT 'NONE' CHECK (kitchen_status IN ('NONE', 'PENDING', 'SENT_TO_KITCHEN', 'READY', 'SERVED')),
    commission_amount_minor INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    shift_id TEXT NOT NULL REFERENCES shifts(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    payment_method TEXT NOT NULL CHECK (payment_method IN (
        'CASH', 'MPESA', 'CARD', 'BANK_TRANSFER', 'INSURANCE', 'STORE_CREDIT', 'LOYALTY'
    )),
    amount_minor INTEGER NOT NULL,
    tendered_minor INTEGER NOT NULL,       -- Cash handed over
    change_minor INTEGER NOT NULL DEFAULT 0,
    provider_reference TEXT,               -- M-Pesa Receipt No, PDQ Auth Code, Insurance Claim ID
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED', 'REVERSED')),
    metadata_json TEXT,
    created_at TEXT NOT NULL
);

-- Fiscal / Tax Authority Submissions (e.g., KRA eTIMS)
CREATE TABLE fiscal_logs (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    fiscal_adapter TEXT NOT NULL,          -- 'ETIMS_VSCU', 'ETIMS_OSCU'
    invoice_number INTEGER NOT NULL,       -- Monotonic fiscal invoice sequence per branch
    request_payload_json TEXT NOT NULL,
    response_payload_json TEXT,
    fiscal_receipt_signature TEXT,         -- KRA rcptSign / AUTH code
    fiscal_qr_data TEXT,                   -- Full QR verification URL/string
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'SYNCED', 'FAILED')),
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    submitted_at TEXT,
    created_at TEXT NOT NULL
);

-- Audit Logs
CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,                  -- 'VOID_ORDER', 'PRICE_OVERRIDE', 'OPEN_DRAWER'
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    old_value_json TEXT,
    new_value_json TEXT,
    authorized_by_user_id TEXT,            -- Manager override ID
    created_at TEXT NOT NULL
);

-- Offline-First Synchronization Queue
CREATE TABLE sync_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, -- Strictly local monotonic order
    event_id TEXT NOT NULL UNIQUE,         -- UUIDv7 idempotency key
    aggregate_type TEXT NOT NULL,          -- 'ORDER', 'STOCK_MOVEMENT', 'SHIFT', 'CUSTOMER'
    aggregate_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE')),
    payload_json TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sync_status IN ('PENDING', 'IN_FLIGHT', 'SYNCED', 'DEAD_LETTER')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL
);
```

---

## 4. Vertical Workflow Specifications

### 4.1 General Retail / Supermarkets / Hardware
* **Workspace:** Split screen—Left: searchable/scannable line items with hotkeys (`F2` Quantity, `F4` Hold, `F8` Discount, `F12` Pay); Right: quick-access top items & numeric keypad.
* **Key Automations:**
  * Weight-embedded barcode parser splits SKU + weight automatically.
  * Multi-UOM "Break Bulk" action converts 1 Carton into $N$ single units in `stock_movements`.
  * Wholesale price tier activates automatically when quantity exceeds threshold or B2B customer is selected.

### 4.2 Restaurants, Cafes & Bars
* **Workspace:** Visual Table Floor Plan (`AVAILABLE` green, `OCCUPIED` blue, `DIRTY` amber) + Touch Grid with visual category tabs.
* **Key Automations:**
  * Adding items to a table writes `kitchen_status = 'PENDING'`. Clicking **Send Order** prints only un-sent items grouped by `printer_route` (`KITCHEN` vs `BAR`) and updates status to `SENT_TO_KITCHEN`.
  * Mandatory Modifier modal pops up automatically when items like steaks or pizzas are tapped.
  * **Split Bill** allows dragging specific `order_items` onto sub-bills or splitting evenly by $N$ guests.
  * Completing payment triggers `RECIPE_DEDUCTION` stock movements from `recipes_bom`.

### 4.3 Pharmacies & Chemists
* **Workspace:** Search bar queries both `name` (Brand) and `generic_name` (Active Ingredient) simultaneously, showing available batches and nearest expiry dates inline.
* **Key Automations:**
  * **FEFO Enforcement:** Auto-selects the oldest non-expired `item_batches` record. If a batch is within 30 days of expiry, flashes an amber warning; if expired, blocks checkout (`block_expired_sales: true`).
  * **Controlled Drugs:** Triggers modal requiring `prescriptions` entry (Prescriber Name, Reg No, Patient ID) before checkout completes.
  * **Label Printing:** Outputs dosage labels (`dosage_instructions` + Patient Name + Drug Name + Expiry) to the thermal label printer.
  * **Split Insurance Billing:** Records primary payment via `INSURANCE` (capturing claim/member number) and patient co-pay via `CASH`/`MPESA`.

### 4.4 Salons, Barbershops & Spas
* **Workspace:** Tabbed view toggling between **Appointment Calendar** (columns per Stylist) and **Walk-In Quick Till**.
* **Key Automations:**
  * Clicking a booked `appointment` converts it into an active `order`, pre-filling customer details, service item, and `assigned_staff_id`.
  * **Mixed Carts:** Client can receive a Haircut (`SERVICE`, assigns 30% commission to Stylist A), Hair Dye (`BOM` consumable deduction), and buy Shampoo (`STOCKED` retail item, assigns 5% retail commission to Receptionist).
  * End-of-day **Commission Report** aggregates `order_items.commission_amount_minor` grouped by `assigned_staff_id`.

---

## 5. Phased Implementation Roadmap

Total Estimated Timeline: **36 Weeks (~9 Months)** for a full-featured, production-hardened multi-vertical release (faster time-to-market achieved by releasing Retail MVP at Week 10).

### Phase 0: Architecture & Engineering Foundations (Weeks 1–3)
* **Deliverables:**
  * Monorepo setup (Turborepo/Nx) sharing TypeScript types between Desktop App, Cloud API, and Web Portal.
  * Electron + React + Tailwind + SQLite (`better-sqlite3` + SQLCipher) boilerplate with typed IPC bridge.
  * Migration runner for local SQLite schema and Cloud PostgreSQL schema.
  * CI/CD pipeline (GitHub Actions) building signed Windows & Linux binaries.

### Phase 1: Core Engine & Retail MVP (Weeks 4–10)
* **Deliverables:**
  * Auth & RBAC (PIN login, Manager override modal, Shift Open/Close + Z-Report).
  * Universal Catalog CRUD (Categories, Tax Rates, UOM conversions, Variants).
  * Core Cart & Calculation Engine (integer minor-unit math, inclusive/exclusive tax, line & cart discounts).
  * Retail UI Workspace (barcode scanning, hotkeys, hold/recall orders, returns/credit notes).
  * Immutable Stock Ledger (`stock_movements` + `stock_balances` + basic PO receiving).
  * **Milestone:** *Sellable standalone Retail POS ready for pilot shops.*

### Phase 2: Hardware Integration, Offline Sync & Cloud Portal (Weeks 11–16)
* **Deliverables:**
  * Hardware Abstraction Layer: ESC/POS USB/LAN/Serial receipt printing, cash drawer kick, dual-screen CFD, RS-232 weighing scale support.
  * Outbox Sync Engine (`SyncWorker` + Cloud NestJS/Go `/sync/push` & `/sync/pull` endpoints).
  * Owner Cloud Web Portal (Next.js): Remote dashboard, live branch sales, multi-branch catalog push, stock alerts.
  * **Milestone:** *Multi-branch Cloud-connected Retail POS with full offline resilience.*

### Phase 3: Payment Integrations & Fiscal Compliance (Weeks 17–21)
* **Deliverables:**
  * Pluggable Payment Layer: Split tender engine, Customer Credit/Debtors ledger.
  * Mobile Money Integration: M-Pesa STK Push + C2B Till payment verification listener.
  * Fiscal Compliance Adapter: KRA eTIMS **VSCU** (offline-capable local unit) and **OSCU** (direct API) connectors, automated item/stock sync, QR code receipt rendering, and credit note linkage.
  * **Milestone:** *Fully tax-compliant & cashless-ready POS.*

### Phase 4: Vertical Extension Modules (Weeks 22–32)
* **Weeks 22–25 — Pharmacy Module:**
  * `item_batches` receiving & FEFO auto-allocation.
  * Expiry dashboard alerts, expired-stock sale blocking, fractional strip/tablet breaking.
  * Prescription logging, controlled-drug compliance gate, dosage label printing, insurance co-pay billing.
* **Weeks 26–29 — Restaurant Module:**
  * Interactive Floor Plan & Table Editor.
  * Modifier Group modals & KOT routing (`KITCHEN` / `BAR` printers).
  * Split bills, table merge/transfer, BOM/Recipe ingredient auto-deduction.
  * LAN WebSocket sync for multi-terminal table locking.
* **Weeks 30–32 — Salon & Spa Module:**
  * Drag-and-drop Appointment Calendar per stylist.
  * Line-item staff assignment & tiered commission calculation + reporting.
  * Client formula/visit history metadata cards.
* **Milestone:** *Unified configurable multi-vertical POS complete.*

### Phase 5: Hardening, Certification & Commercial Launch (Weeks 33–36)
* **Deliverables:**
  * First-Launch Setup Wizard & Preset Profiles (`RETAIL`, `RESTAURANT`, `PHARMACY`, `SALON`, `HYBRID`).
  * Tax Authority Sandbox & Vetting Certification (e.g., KRA Third-Party Integrator certification).
  * Load testing (simulating 100,000+ catalog SKUs in SQLite and 5,000 offline queued orders).
  * Automated encrypted local backup & cloud restore tooling.

---

## 6. Testing, QA & Release Strategy

| Test Level | Focus Areas |
| :--- | :--- |
| **Unit Tests (Vitest/Jest)** | Tax rounding edge cases (inclusive vs exclusive), integer cent splits across 3-way payments, FEFO batch selection, BOM stock deduction math, commission basis points. |
| **Hardware Simulation** | Mock ESC/POS byte stream verifier (asserting drawer kick, QR payload, and cut bytes) + physical test bench (80mm USB/LAN printer, 2D scanner, scale). |
| **Chaos & Offline Testing** | Kill internet mid-checkout; pull power cable during SQLite transaction (verify WAL recovery); queue 1,000 offline orders + verify idempotent cloud sync without duplicate fiscal invoices. |
| **Fiscal Sandbox Testing** | End-to-end validation against eTIMS Sandbox (`etims-api-sbx.kra.go.ke`) covering standard B2C receipts, B2B PIN invoices, zero-rated items, partial credit notes, and stock adjustments. |