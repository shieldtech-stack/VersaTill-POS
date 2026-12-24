const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const DB_PATH = process.env.CLOUD_DB_PATH || path.join(process.cwd(), 'cloud-data', 'cloud.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    event_id TEXT PRIMARY KEY,
    terminal TEXT,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    received_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_events_received ON events(received_at);

  CREATE TABLE IF NOT EXISTS pull_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_pull_seq ON pull_changes(seq);

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    order_number TEXT,
    terminal TEXT,
    status TEXT,
    grand_total_minor INTEGER DEFAULT 0,
    tax_minor INTEGER DEFAULT 0,
    amount_paid_minor INTEGER DEFAULT 0,
    change_minor INTEGER DEFAULT 0,
    created_at TEXT,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);

  CREATE TABLE IF NOT EXISTS catalog_items (
    id TEXT PRIMARY KEY,
    sku TEXT,
    name TEXT NOT NULL,
    barcode TEXT,
    generic_name TEXT,
    category_id TEXT,
    vertical_scope TEXT DEFAULT 'ALL',
    item_type TEXT DEFAULT 'STOCKED',
    selling_price_minor INTEGER DEFAULT 0,
    cost_price_minor INTEGER DEFAULT 0,
    tax_rate_bps INTEGER DEFAULT 0,
    stock_qty REAL DEFAULT 0,
    reorder_level REAL DEFAULT 0,
    printer_route TEXT DEFAULT 'RECEIPT',
    is_controlled_drug INTEGER DEFAULT 0,
    service_duration_mins INTEGER,
    is_active INTEGER DEFAULT 1,
    updated_at TEXT,
    payload_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    vertical_scope TEXT DEFAULT 'ALL',
    color_hex TEXT DEFAULT '#334155',
    sort_order INTEGER DEFAULT 0,
    payload_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    phone TEXT,
    credit_limit_minor INTEGER DEFAULT 0,
    credit_balance_minor INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    updated_at TEXT,
    payload_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS terminals (
    terminal_id TEXT PRIMARY KEY,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    username TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'CASHIER',
    commission_rate_bps INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    pin_hash TEXT,
    updated_at TEXT,
    payload_json TEXT NOT NULL
  );

  -- WO-VT-032: append-only customer ledger events. The balance is a projection.
  CREATE TABLE IF NOT EXISTS customer_ledger_events (
    ledger_id TEXT PRIMARY KEY,
    event_id TEXT,
    customer_id TEXT NOT NULL,
    entry_type TEXT NOT NULL,
    amount_minor INTEGER NOT NULL,
    reference_id TEXT,
    reference_code TEXT,
    payment_method TEXT,
    shift_id TEXT,
    user_id TEXT,
    notes TEXT,
    terminal TEXT,
    created_at TEXT NOT NULL,
    received_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_cloud_ledger_customer ON customer_ledger_events(customer_id);

  -- WO-VT-032: applied stock movements, so a retry with a new event id cannot double-apply.
  CREATE TABLE IF NOT EXISTS stock_movement_events (
    movement_id TEXT PRIMARY KEY,
    event_id TEXT,
    item_id TEXT NOT NULL,
    qty_delta REAL NOT NULL,
    terminal TEXT,
    created_at TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );

  -- WO-VT-032: stock movements that would make stock negative. Visible and recoverable.
  CREATE TABLE IF NOT EXISTS stock_conflicts (
    id TEXT PRIMARY KEY,
    movement_id TEXT NOT NULL UNIQUE,
    event_id TEXT,
    terminal TEXT,
    item_id TEXT NOT NULL,
    qty_delta REAL NOT NULL,
    stock_before REAL,
    status TEXT NOT NULL DEFAULT 'OPEN',
    resolution TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cloud_stock_conflict_status ON stock_conflicts(status, created_at);
`);

// Migration for terminals created before presence tracking.
const terminalColumns = db.prepare('PRAGMA table_info(terminals)').all().map((c) => c.name);
for (const [name, type] of [
  ['active_user_id', 'TEXT'],
  ['active_user_name', 'TEXT'],
  ['active_user_role', 'TEXT'],
  ['shift_id', 'TEXT'],
]) {
  if (!terminalColumns.includes(name)) db.exec(`ALTER TABLE terminals ADD COLUMN ${name} ${type}`);
}

// Migration for catalog columns added after the first schema.
const catalogColumns = db.prepare('PRAGMA table_info(catalog_items)').all().map((c) => c.name);
for (const [name, type] of [
  ['barcode', 'TEXT'],
  ['generic_name', 'TEXT'],
  ['service_duration_mins', 'INTEGER'],
]) {
  if (!catalogColumns.includes(name)) db.exec(`ALTER TABLE catalog_items ADD COLUMN ${name} ${type}`);
}

// Migration for customer profile columns added after the first schema.
const customerColumns = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
for (const [name, type] of [
  ['customer_code', 'TEXT'],
  ['email', 'TEXT'],
  ['address', 'TEXT'],
  ['notes', 'TEXT'],
]) {
  if (!customerColumns.includes(name)) db.exec(`ALTER TABLE customers ADD COLUMN ${name} ${type}`);
}

module.exports = { db, DB_PATH };
