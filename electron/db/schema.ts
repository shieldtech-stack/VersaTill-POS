import type Database from 'better-sqlite3';
import { uuidv7 } from './database';

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS units_of_measure (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      symbol TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS outlet_profile (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      business_name TEXT NOT NULL,
      branch_name TEXT NOT NULL,
      tax_pin TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      currency_code TEXT NOT NULL DEFAULT 'KES',
      vertical_preset TEXT NOT NULL CHECK (vertical_preset IN ('RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      config_version INTEGER NOT NULL DEFAULT 1,
      feature_flags_json TEXT NOT NULL,
      receipt_header TEXT NOT NULL DEFAULT '',
      receipt_footer TEXT NOT NULL DEFAULT 'Thank you for shopping with us!',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      pin_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('MANAGER', 'CASHIER', 'PHARMACIST', 'STYLIST')),
      commission_rate_bps INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shifts (
      id TEXT PRIMARY KEY,
      terminal_name TEXT NOT NULL DEFAULT 'TILL-01',
      opened_by_user_id TEXT NOT NULL REFERENCES users(id),
      closed_by_user_id TEXT REFERENCES users(id),
      opening_float_minor INTEGER NOT NULL DEFAULT 0,
      expected_cash_minor INTEGER,
      counted_cash_minor INTEGER,
      counted_float_minor INTEGER,
      variance_minor INTEGER,
      status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
      opened_at TEXT NOT NULL,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      vertical_scope TEXT NOT NULL CHECK (vertical_scope IN ('ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
      color_hex TEXT NOT NULL DEFAULT '#334155',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS catalog_items (
      id TEXT PRIMARY KEY,
      category_id TEXT REFERENCES categories(id),
      sku TEXT NOT NULL UNIQUE,
      barcode TEXT,
      name TEXT NOT NULL,
      generic_name TEXT,
      item_type TEXT NOT NULL CHECK (item_type IN ('STOCKED', 'NON_STOCK', 'SERVICE', 'BATCHED')),
      vertical_scope TEXT NOT NULL CHECK (vertical_scope IN ('ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
      base_uom_id TEXT NOT NULL DEFAULT 'uom-piece' REFERENCES units_of_measure(id),
      qty_precision INTEGER NOT NULL DEFAULT 0,
      allow_fractional INTEGER NOT NULL DEFAULT 0,
      parent_item_id TEXT REFERENCES catalog_items(id),
      selling_price_minor INTEGER NOT NULL,
      cost_price_minor INTEGER NOT NULL DEFAULT 0,
      tax_rate_bps INTEGER NOT NULL DEFAULT 1600,
      stock_qty REAL NOT NULL DEFAULT 0,
      reorder_level REAL NOT NULL DEFAULT 5,
      printer_route TEXT NOT NULL DEFAULT 'RECEIPT' CHECK (printer_route IN ('RECEIPT', 'KITCHEN', 'BAR')),
      is_controlled_drug INTEGER NOT NULL DEFAULT 0,
      service_duration_mins INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_items_barcode ON catalog_items(barcode);
    CREATE INDEX IF NOT EXISTS idx_items_vertical ON catalog_items(vertical_scope);

    CREATE TABLE IF NOT EXISTS item_batches (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      qty_remaining REAL NOT NULL,
      cost_price_minor INTEGER NOT NULL,
      received_at TEXT NOT NULL,
      UNIQUE(item_id, batch_number)
    );

    CREATE INDEX IF NOT EXISTS idx_batches_fefo ON item_batches(item_id, expiry_date);

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      customer_code TEXT,
      full_name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      address TEXT,
      credit_limit_minor INTEGER NOT NULL DEFAULT 0,
      credit_balance_minor INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      shift_id TEXT NOT NULL REFERENCES shifts(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      order_number TEXT NOT NULL UNIQUE,
      vertical_type TEXT NOT NULL CHECK (vertical_type IN ('RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
      order_type TEXT NOT NULL CHECK (order_type IN ('DIRECT_SALE', 'DINE_IN', 'TAKEAWAY', 'SERVICE_CHECKOUT')),
      table_tag TEXT,
      customer_id TEXT REFERENCES customers(id),
      customer_name TEXT,
      customer_phone TEXT,
      status TEXT NOT NULL CHECK (status IN ('OPEN', 'HELD', 'COMPLETED', 'VOIDED')),
      subtotal_minor INTEGER NOT NULL DEFAULT 0,
      discount_minor INTEGER NOT NULL DEFAULT 0,
      tax_minor INTEGER NOT NULL DEFAULT 0,
      grand_total_minor INTEGER NOT NULL DEFAULT 0,
      amount_paid_minor INTEGER NOT NULL DEFAULT 0,
      change_minor INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);

    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES catalog_items(id),
      batch_id TEXT REFERENCES item_batches(id),
      assigned_staff_id TEXT REFERENCES users(id),
      assigned_staff_name TEXT,
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      base_quantity REAL,
      uom_id TEXT REFERENCES units_of_measure(id),
      unit_price_minor INTEGER NOT NULL,
      discount_minor INTEGER NOT NULL DEFAULT 0,
      tax_rate_bps INTEGER NOT NULL,
      tax_amount_minor INTEGER NOT NULL,
      line_total_minor INTEGER NOT NULL,
      commission_minor INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      kitchen_status TEXT NOT NULL DEFAULT 'NONE' CHECK (kitchen_status IN ('NONE', 'PENDING', 'PRINTED'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      shift_id TEXT NOT NULL REFERENCES shifts(id),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'MPESA', 'CARD', 'CREDIT')),
      amount_minor INTEGER NOT NULL,
      tendered_minor INTEGER NOT NULL,
      change_minor INTEGER NOT NULL DEFAULT 0,
      reference_code TEXT,
      customer_id TEXT REFERENCES customers(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customer_ledger (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES customers(id),
      entry_type TEXT NOT NULL CHECK (entry_type IN ('CREDIT_SALE', 'PAYMENT', 'ADJUSTMENT')),
      amount_minor INTEGER NOT NULL,
      reference_id TEXT,
      reference_code TEXT,
      payment_method TEXT,
      shift_id TEXT,
      user_id TEXT NOT NULL REFERENCES users(id),
      notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_ledger_customer ON customer_ledger(customer_id, created_at);

    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES catalog_items(id),
      batch_id TEXT REFERENCES item_batches(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      movement_type TEXT NOT NULL CHECK (movement_type IN ('SALE_OUT', 'RESTOCK_IN', 'ADJUSTMENT', 'VOID_RETURN', 'RETURN_IN', 'STOCKTAKE_ADJUSTMENT', 'PURCHASE_IN')),
      qty_delta REAL NOT NULL,
      reference_id TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      aggregate_type TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      operation TEXT NOT NULL CHECK (operation IN ('INSERT', 'UPDATE')),
      payload_json TEXT NOT NULL,
      sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sync_status IN ('PENDING', 'IN_FLIGHT', 'SYNCED', 'DEAD_LETTER')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sync_outbox_status ON sync_outbox(sync_status, seq);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Migration for databases created before counted_float_minor existed.
  const shiftColumns = db.prepare('PRAGMA table_info(shifts)').all() as Array<{ name: string }>;
  if (!shiftColumns.some((c) => c.name === 'counted_float_minor')) {
    db.exec('ALTER TABLE shifts ADD COLUMN counted_float_minor INTEGER');
  }

  // Migration for databases created before customer credit payments existed.
  const paymentCols = db.prepare('PRAGMA table_info(payments)').all() as Array<{ name: string }>;
  const paymentSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payments'").get() as
      | { sql: string }
      | undefined
  )?.sql;
  const needsPaymentRebuild =
    paymentSql !== undefined &&
    (!paymentSql.includes("'CREDIT'") || !paymentCols.some((c) => c.name === 'customer_id'));
  if (needsPaymentRebuild) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec('ALTER TABLE payments RENAME TO payments_legacy');
      db.exec(`
        CREATE TABLE payments (
          id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          shift_id TEXT NOT NULL REFERENCES shifts(id),
          payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'MPESA', 'CARD', 'CREDIT')),
          amount_minor INTEGER NOT NULL,
          tendered_minor INTEGER NOT NULL,
          change_minor INTEGER NOT NULL DEFAULT 0,
          reference_code TEXT,
          customer_id TEXT REFERENCES customers(id),
          created_at TEXT NOT NULL
        );
        INSERT INTO payments (id, order_id, shift_id, payment_method, amount_minor, tendered_minor, change_minor, reference_code, customer_id, created_at)
        SELECT id, order_id, shift_id, payment_method, amount_minor, tendered_minor, change_minor, reference_code, NULL, created_at
        FROM payments_legacy;
        DROP TABLE payments_legacy;
      `);
    })();
    db.pragma('foreign_keys = ON');
  }

  // Migration for databases created before NON_STOCK item type was supported.
  const catalogSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'catalog_items'").get() as
      | { sql: string }
      | undefined
  )?.sql;
  if (catalogSql && !catalogSql.includes("'NON_STOCK'")) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(`
        CREATE TABLE catalog_items_new (
          id TEXT PRIMARY KEY,
          category_id TEXT REFERENCES categories(id),
          sku TEXT NOT NULL UNIQUE,
          barcode TEXT,
          name TEXT NOT NULL,
          generic_name TEXT,
          item_type TEXT NOT NULL CHECK (item_type IN ('STOCKED', 'NON_STOCK', 'SERVICE', 'BATCHED')),
          vertical_scope TEXT NOT NULL CHECK (vertical_scope IN ('ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
          selling_price_minor INTEGER NOT NULL,
          cost_price_minor INTEGER NOT NULL DEFAULT 0,
          tax_rate_bps INTEGER NOT NULL DEFAULT 1600,
          stock_qty REAL NOT NULL DEFAULT 0,
          reorder_level REAL NOT NULL DEFAULT 5,
          printer_route TEXT NOT NULL DEFAULT 'RECEIPT' CHECK (printer_route IN ('RECEIPT', 'KITCHEN', 'BAR')),
          is_controlled_drug INTEGER NOT NULL DEFAULT 0,
          service_duration_mins INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
      `);
      db.exec(`
        INSERT INTO catalog_items_new (
          id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
          selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
          printer_route, is_controlled_drug, service_duration_mins, is_active, created_at
        )
        SELECT id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
               selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
               printer_route, is_controlled_drug, service_duration_mins, is_active, created_at
        FROM catalog_items;
      `);
      db.exec('DROP TABLE catalog_items');
      db.exec('ALTER TABLE catalog_items_new RENAME TO catalog_items');
      db.exec('CREATE INDEX IF NOT EXISTS idx_items_barcode ON catalog_items(barcode)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_items_vertical ON catalog_items(vertical_scope)');
    })();
    db.pragma('foreign_keys = ON');
  }

  // Migration for databases created before business profile/capability fields existed.
  const profileColumns = db.prepare('PRAGMA table_info(outlet_profile)').all() as Array<{ name: string }>;
  if (!profileColumns.some((c) => c.name === 'business_id')) {
    db.exec("ALTER TABLE outlet_profile ADD COLUMN business_id TEXT NOT NULL DEFAULT ''");
  }
  if (!profileColumns.some((c) => c.name === 'capabilities_json')) {
    db.exec("ALTER TABLE outlet_profile ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!profileColumns.some((c) => c.name === 'config_version')) {
    db.exec('ALTER TABLE outlet_profile ADD COLUMN config_version INTEGER NOT NULL DEFAULT 1');
  }
  // WO-VT-040: receipt text lines on the business profile.
  if (!profileColumns.some((c) => c.name === 'receipt_header')) {
    db.exec("ALTER TABLE outlet_profile ADD COLUMN receipt_header TEXT NOT NULL DEFAULT ''");
  }
  if (!profileColumns.some((c) => c.name === 'receipt_footer')) {
    db.exec(
      "ALTER TABLE outlet_profile ADD COLUMN receipt_footer TEXT NOT NULL DEFAULT 'Thank you for shopping with us!'"
    );
  }

  const profiles = db.prepare('SELECT id, vertical_preset, business_id, capabilities_json, config_version FROM outlet_profile').all() as Array<{
    id: string;
    vertical_preset: string;
    business_id: string;
    capabilities_json: string;
    config_version: number;
  }>;
  for (const p of profiles) {
    let needsUpdate = false;
    const businessId = p.business_id && p.business_id.trim() ? p.business_id : uuidv7();
    if (businessId !== p.business_id) needsUpdate = true;
    let capabilities: string[] = [];
    try {
      const parsed = JSON.parse(p.capabilities_json || '[]');
      if (Array.isArray(parsed)) capabilities = parsed;
    } catch {
      capabilities = [];
    }
    if (capabilities.length === 0) {
      capabilities = [p.vertical_preset];
      needsUpdate = true;
    }
    const configVersion = Number.isInteger(p.config_version) && p.config_version > 0 ? p.config_version : 1;
    if (configVersion !== p.config_version) needsUpdate = true;
    if (needsUpdate) {
      db.prepare(
        'UPDATE outlet_profile SET business_id = ?, capabilities_json = ?, config_version = ? WHERE id = ?'
      ).run(businessId, JSON.stringify(capabilities), configVersion, p.id);
    }
  }

  // Migration: add STOCKTAKE_ADJUSTMENT to stock_movements movement_type CHECK.
  const smSql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'stock_movements'").get() as
      | { sql: string }
      | undefined
  )?.sql;
  if (smSql && !smSql.includes("'PURCHASE_IN'")) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec('ALTER TABLE stock_movements RENAME TO stock_movements_legacy');
      db.exec(`
        CREATE TABLE stock_movements (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES catalog_items(id),
          batch_id TEXT REFERENCES item_batches(id),
          user_id TEXT NOT NULL REFERENCES users(id),
          movement_type TEXT NOT NULL CHECK (movement_type IN ('SALE_OUT', 'RESTOCK_IN', 'ADJUSTMENT', 'VOID_RETURN', 'RETURN_IN', 'STOCKTAKE_ADJUSTMENT', 'PURCHASE_IN')),
          qty_delta REAL NOT NULL,
          reference_id TEXT,
          notes TEXT,
          created_at TEXT NOT NULL
        );
      `);
      db.exec(`
        INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
        SELECT id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at
        FROM stock_movements_legacy;
      `);
      db.exec('DROP TABLE stock_movements_legacy');
    })();
    db.pragma('foreign_keys = ON');
  }

  // Partial returns / refunds / credit notes foundation tables.
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_returns (
      id TEXT PRIMARY KEY,
      return_number TEXT NOT NULL UNIQUE,
      original_order_id TEXT NOT NULL REFERENCES orders(id),
      shift_id TEXT,
      user_id TEXT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('PENDING', 'COMPLETED', 'CANCELLED')),
      reason TEXT,
      refund_method TEXT,
      total_minor INTEGER NOT NULL DEFAULT 0,
      tax_minor INTEGER NOT NULL DEFAULT 0,
      discount_minor INTEGER NOT NULL DEFAULT 0,
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_order_returns_original ON order_returns(original_order_id);

    CREATE TABLE IF NOT EXISTS order_return_items (
      id TEXT PRIMARY KEY,
      return_id TEXT NOT NULL REFERENCES order_returns(id) ON DELETE CASCADE,
      original_order_item_id TEXT NOT NULL REFERENCES order_items(id),
      item_id TEXT NOT NULL REFERENCES catalog_items(id),
      batch_id TEXT REFERENCES item_batches(id),
      quantity REAL NOT NULL,
      unit_price_minor INTEGER NOT NULL,
      discount_minor INTEGER NOT NULL DEFAULT 0,
      tax_rate_bps INTEGER NOT NULL,
      tax_amount_minor INTEGER NOT NULL DEFAULT 0,
      line_total_minor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_return_items_return ON order_return_items(return_id);

    CREATE TABLE IF NOT EXISTS return_refunds (
      id TEXT PRIMARY KEY,
      return_id TEXT NOT NULL REFERENCES order_returns(id) ON DELETE CASCADE,
      payment_method TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      tendered_minor INTEGER NOT NULL DEFAULT 0,
      reference_code TEXT,
      customer_id TEXT REFERENCES customers(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_notes (
      id TEXT PRIMARY KEY,
      note_number TEXT NOT NULL UNIQUE,
      return_id TEXT NOT NULL REFERENCES order_returns(id) ON DELETE CASCADE,
      original_order_id TEXT NOT NULL REFERENCES orders(id),
      status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('DRAFT', 'ISSUED', 'VOIDED')),
      total_minor INTEGER NOT NULL DEFAULT 0,
      tax_minor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  // Stocktake foundation tables.
  db.exec(`
    CREATE TABLE IF NOT EXISTS stocktake_sessions (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FINALISED', 'CANCELLED')),
      started_by_user_id TEXT NOT NULL REFERENCES users(id),
      finalised_by_user_id TEXT REFERENCES users(id),
      category_id TEXT REFERENCES categories(id),
      notes TEXT,
      started_at TEXT NOT NULL,
      finalised_at TEXT
    );
    CREATE TABLE IF NOT EXISTS stocktake_lines (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES stocktake_sessions(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES catalog_items(id),
      system_qty REAL NOT NULL,
      counted_qty REAL,
      variance_qty REAL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COUNTED')),
      counted_by_user_id TEXT REFERENCES users(id),
      counted_at TEXT,
      notes TEXT,
      UNIQUE(session_id, item_id)
    );
    CREATE INDEX IF NOT EXISTS idx_stocktake_lines_session ON stocktake_lines(session_id);
  `);

  // Suppliers and purchase receiving foundation (WO-VT-022)
  db.exec(`
    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      supplier_code TEXT,
      name TEXT NOT NULL,
      contact_name TEXT,
      phone TEXT,
      email TEXT,
      address TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      reference TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PARTIAL', 'RECEIVED', 'CANCELLED')),
      notes TEXT,
      created_by_user_id TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(supplier_id, reference)
    );
    CREATE TABLE IF NOT EXISTS purchase_lines (
      id TEXT PRIMARY KEY,
      purchase_id TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES catalog_items(id),
      quantity REAL NOT NULL,
      received_qty REAL NOT NULL DEFAULT 0,
      uom_id TEXT REFERENCES units_of_measure(id),
      conversion_factor REAL NOT NULL DEFAULT 1,
      unit_cost_minor INTEGER NOT NULL,
      notes TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_lines_purchase ON purchase_lines(purchase_id);
    CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id);
  `);

  // Units of measure conversions and item variants foundation (WO-VT-023)
  db.exec(`
    CREATE TABLE IF NOT EXISTS item_uom_conversions (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
      uom_id TEXT NOT NULL REFERENCES units_of_measure(id),
      conversion_factor REAL NOT NULL DEFAULT 1,
      barcode TEXT,
      selling_price_minor INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_uom_conv_item ON item_uom_conversions(item_id);

    CREATE TABLE IF NOT EXISTS item_variants (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
      variant_name TEXT NOT NULL,
      sku TEXT NOT NULL UNIQUE,
      barcode TEXT,
      cost_price_minor INTEGER NOT NULL DEFAULT 0,
      selling_price_minor INTEGER NOT NULL DEFAULT 0,
      stock_qty REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_item_variants_item ON item_variants(item_id);
  `);

  // Ensure a default base unit exists.
  const unitCount = db.prepare('SELECT COUNT(*) as c FROM units_of_measure').get() as { c: number };
  if (unitCount.c === 0) {
    db.prepare('INSERT INTO units_of_measure (id, name, symbol, created_at) VALUES (?, ?, ?, ?)').run(
      'uom-piece',
      'Piece',
      'pcs',
      new Date().toISOString()
    );
  }

  // Migration: add UOM/precision/variant columns to catalog_items if missing.
  const catalogColumns = db.prepare('PRAGMA table_info(catalog_items)').all() as Array<{ name: string }>;
  if (!catalogColumns.some((c) => c.name === 'base_uom_id')) {
    db.exec('ALTER TABLE catalog_items ADD COLUMN base_uom_id TEXT REFERENCES units_of_measure(id)');
  }
  if (!catalogColumns.some((c) => c.name === 'qty_precision')) {
    db.exec('ALTER TABLE catalog_items ADD COLUMN qty_precision INTEGER NOT NULL DEFAULT 0');
  }
  if (!catalogColumns.some((c) => c.name === 'allow_fractional')) {
    db.exec('ALTER TABLE catalog_items ADD COLUMN allow_fractional INTEGER NOT NULL DEFAULT 0');
  }
  if (!catalogColumns.some((c) => c.name === 'parent_item_id')) {
    db.exec('ALTER TABLE catalog_items ADD COLUMN parent_item_id TEXT REFERENCES catalog_items(id)');
  }
  // Backfill base_uom_id for existing items.
  const defaultUnit = db.prepare('SELECT id FROM units_of_measure ORDER BY created_at ASC LIMIT 1').get() as { id: string } | undefined;
  if (defaultUnit) {
    db.prepare('UPDATE catalog_items SET base_uom_id = ? WHERE base_uom_id IS NULL').run(defaultUnit.id);
  }

  // Migration: add base quantity/UOM tracking to order lines and purchase lines.
  const orderItemColumns = db.prepare('PRAGMA table_info(order_items)').all() as Array<{ name: string }>;
  if (!orderItemColumns.some((c) => c.name === 'base_quantity')) {
    db.exec('ALTER TABLE order_items ADD COLUMN base_quantity REAL');
    db.exec('UPDATE order_items SET base_quantity = quantity WHERE base_quantity IS NULL');
  }
  if (!orderItemColumns.some((c) => c.name === 'uom_id')) {
    db.exec('ALTER TABLE order_items ADD COLUMN uom_id TEXT REFERENCES units_of_measure(id)');
  }
  const purchaseLineColumns = db.prepare('PRAGMA table_info(purchase_lines)').all() as Array<{ name: string }>;
  if (!purchaseLineColumns.some((c) => c.name === 'uom_id')) {
    db.exec('ALTER TABLE purchase_lines ADD COLUMN uom_id TEXT REFERENCES units_of_measure(id)');
  }
  if (!purchaseLineColumns.some((c) => c.name === 'conversion_factor')) {
    db.exec('ALTER TABLE purchase_lines ADD COLUMN conversion_factor REAL NOT NULL DEFAULT 1');
  }

  // Cash movements and basic expenses (WO-VT-024)
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      shift_id TEXT REFERENCES shifts(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      category TEXT NOT NULL DEFAULT 'OTHER',
      description TEXT,
      amount_minor INTEGER NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH', 'BANK', 'MPESA', 'CARD', 'OTHER')),
      reference_code TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_expenses_shift ON expenses(shift_id, created_at);

    CREATE TABLE IF NOT EXISTS cash_movements (
      id TEXT PRIMARY KEY,
      shift_id TEXT REFERENCES shifts(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      direction TEXT NOT NULL CHECK (direction IN ('IN', 'OUT')),
      category TEXT NOT NULL DEFAULT 'OTHER',
      method TEXT NOT NULL DEFAULT 'CASH' CHECK (method IN ('CASH', 'BANK', 'MPESA', 'CARD', 'OTHER')),
      amount_minor INTEGER NOT NULL,
      reference_code TEXT,
      notes TEXT,
      expense_id TEXT REFERENCES expenses(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cash_movements_shift ON cash_movements(shift_id, created_at);
  `);

  // Migration: customer/supplier reference fields and order customer link (WO-VT-025).
  const customerColumns = db.prepare('PRAGMA table_info(customers)').all() as Array<{ name: string }>;
  if (!customerColumns.some((c) => c.name === 'customer_code')) {
    db.exec('ALTER TABLE customers ADD COLUMN customer_code TEXT');
  }
  if (!customerColumns.some((c) => c.name === 'address')) {
    db.exec('ALTER TABLE customers ADD COLUMN address TEXT');
  }
  const supplierColumns = db.prepare('PRAGMA table_info(suppliers)').all() as Array<{ name: string }>;
  if (!supplierColumns.some((c) => c.name === 'supplier_code')) {
    db.exec('ALTER TABLE suppliers ADD COLUMN supplier_code TEXT');
  }
  const orderColumns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
  if (!orderColumns.some((c) => c.name === 'customer_id')) {
    db.exec('ALTER TABLE orders ADD COLUMN customer_id TEXT REFERENCES customers(id)');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_customers_code ON customers(customer_code)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_suppliers_code ON suppliers(supplier_code)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id)');
  // Link older orders to the customer recorded on their payments.
  db.exec(`
    UPDATE orders
    SET customer_id = (
      SELECT p.customer_id FROM payments p
      WHERE p.order_id = orders.id AND p.customer_id IS NOT NULL
      ORDER BY p.created_at ASC LIMIT 1
    )
    WHERE customer_id IS NULL
      AND EXISTS (SELECT 1 FROM payments p WHERE p.order_id = orders.id AND p.customer_id IS NOT NULL)
  `);
  // Keep the stored balance in line with the ledger.
  db.exec(`
    UPDATE customers
    SET credit_balance_minor = COALESCE(
      (SELECT SUM(l.amount_minor) FROM customer_ledger l WHERE l.customer_id = customers.id), 0
    )
  `);

  // Local business server terminal registration (WO-VT-030).
  db.exec(`
    CREATE TABLE IF NOT EXISTS business_terminals (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      terminal_name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_seen_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_business_terminals_name ON business_terminals(business_id, terminal_name);
  `);

  // WO-VT-031: terminal identity on sales and shifts, plus the routed transaction log.
  const orderTerminalColumns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
  if (!orderTerminalColumns.some((c) => c.name === 'terminal_id')) {
    db.exec('ALTER TABLE orders ADD COLUMN terminal_id TEXT');
  }
  const shiftTerminalColumns = db.prepare('PRAGMA table_info(shifts)').all() as Array<{ name: string }>;
  if (!shiftTerminalColumns.some((c) => c.name === 'terminal_id')) {
    db.exec('ALTER TABLE shifts ADD COLUMN terminal_id TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS business_transactions (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      terminal_id TEXT NOT NULL,
      terminal_name TEXT NOT NULL,
      operation TEXT NOT NULL,
      entity_id TEXT,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
      http_status INTEGER NOT NULL,
      error_message TEXT,
      response_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_business_tx_success_key
      ON business_transactions(terminal_id, operation, idempotency_key) WHERE status = 'SUCCEEDED';
    CREATE INDEX IF NOT EXISTS idx_business_tx_created ON business_transactions(created_at);
    CREATE INDEX IF NOT EXISTS idx_business_tx_entity ON business_transactions(entity_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_provider_transactions (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      merchant_reference TEXT NOT NULL,
      external_reference TEXT NOT NULL DEFAULT '',
      provider_reference TEXT NOT NULL DEFAULT '',
      checkout_request_id TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      amount_minor INTEGER NOT NULL,
      status TEXT NOT NULL,
      mpesa_receipt TEXT NOT NULL DEFAULT '',
      callback_payload TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ppt_merchant ON payment_provider_transactions(merchant_reference);
    CREATE INDEX IF NOT EXISTS idx_ppt_provider_ref ON payment_provider_transactions(provider_reference);
  `);

  // WO-VT-042: electronics serial numbers and warranty.
  const catalogColumns2 = db.prepare('PRAGMA table_info(catalog_items)').all() as Array<{ name: string }>;
  if (!catalogColumns2.some((c) => c.name === 'is_serialized')) {
    db.exec('ALTER TABLE catalog_items ADD COLUMN is_serialized INTEGER NOT NULL DEFAULT 0');
  }
  if (!catalogColumns2.some((c) => c.name === 'warranty_months')) {
    db.exec('ALTER TABLE catalog_items ADD COLUMN warranty_months INTEGER NOT NULL DEFAULT 0');
  }
  const orderItemColumns2 = db.prepare('PRAGMA table_info(order_items)').all() as Array<{ name: string }>;
  if (!orderItemColumns2.some((c) => c.name === 'serial_number')) {
    db.exec('ALTER TABLE order_items ADD COLUMN serial_number TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS serial_units (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES catalog_items(id),
      serial_number TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'IN_STOCK' CHECK (status IN ('IN_STOCK', 'SOLD', 'RETURNED')),
      order_id TEXT REFERENCES orders(id),
      order_item_id TEXT REFERENCES order_items(id),
      customer_id TEXT REFERENCES customers(id),
      sold_at TEXT,
      warranty_expiry TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(item_id, serial_number)
    );
    CREATE INDEX IF NOT EXISTS idx_serial_units_item ON serial_units(item_id);
    CREATE INDEX IF NOT EXISTS idx_serial_units_status ON serial_units(status);
    CREATE INDEX IF NOT EXISTS idx_serial_units_order ON serial_units(order_id);
  `);

  // WO-VT-044: restaurant modifiers, recipes/BOM and order item modifiers.
  db.exec(`
    CREATE TABLE IF NOT EXISTS modifier_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      min_select INTEGER NOT NULL DEFAULT 0,
      max_select INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS modifiers (
      id TEXT PRIMARY KEY,
      modifier_group_id TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      price_delta_minor INTEGER NOT NULL DEFAULT 0,
      linked_ingredient_item_id TEXT REFERENCES catalog_items(id),
      linked_ingredient_qty REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_modifiers_group ON modifiers(modifier_group_id);
    CREATE TABLE IF NOT EXISTS item_modifier_groups (
      item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
      modifier_group_id TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
      PRIMARY KEY (item_id, modifier_group_id)
    );
    CREATE TABLE IF NOT EXISTS recipes_bom (
      id TEXT PRIMARY KEY,
      parent_item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
      ingredient_item_id TEXT NOT NULL REFERENCES catalog_items(id),
      quantity_required REAL NOT NULL,
      uom_id TEXT REFERENCES units_of_measure(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recipes_parent ON recipes_bom(parent_item_id);
    CREATE TABLE IF NOT EXISTS order_item_modifiers (
      id TEXT PRIMARY KEY,
      order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
      modifier_id TEXT REFERENCES modifiers(id),
      modifier_name TEXT NOT NULL,
      price_delta_minor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_oim_order_item ON order_item_modifiers(order_item_id);
  `);

  // WO-VT-044D: saved ingredient usage per order line (recipe and modifier ingredients).
  // Void and return reverse stock from these rows, not from the current recipe list.
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_item_ingredients (
      id TEXT PRIMARY KEY,
      order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('RECIPE', 'MODIFIER')),
      ingredient_item_id TEXT NOT NULL REFERENCES catalog_items(id),
      quantity REAL NOT NULL,
      batch_id TEXT REFERENCES item_batches(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_oii_order_item ON order_item_ingredients(order_item_id);
  `);

  // Audit trail (WO-VT-051): records who performed manager-PIN-gated actions.
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      permission TEXT NOT NULL DEFAULT '',
      entity_type TEXT,
      entity_id TEXT,
      summary TEXT NOT NULL DEFAULT '',
      details_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
  `);

  // Appointments (WO-VT-046): salon/service appointment scheduling.
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      customer_id TEXT REFERENCES customers(id),
      staff_id TEXT REFERENCES users(id),
      service_item_id TEXT REFERENCES catalog_items(id),
      scheduled_at TEXT NOT NULL,
      duration_mins INTEGER NOT NULL DEFAULT 30,
      status TEXT NOT NULL CHECK (status IN ('BOOKED','CHECKED_IN','COMPLETED','CANCELLED','NO_SHOW')) DEFAULT 'BOOKED',
      notes TEXT,
      order_id TEXT REFERENCES orders(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_appointments_scheduled ON appointments(scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_appointments_customer ON appointments(customer_id);
    CREATE INDEX IF NOT EXISTS idx_appointments_staff ON appointments(staff_id);
  `);

  // Migration version tracking.
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const currentVersion = (db.prepare('SELECT MAX(version) as v FROM schema_migrations').get() as { v: number | null })?.v ?? 0;
  if (currentVersion < 2) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(2, new Date().toISOString());
  }
  if (currentVersion < 3) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(3, new Date().toISOString());
  }
  if (currentVersion < 4) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(4, new Date().toISOString());
  }
  if (currentVersion < 5) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(5, new Date().toISOString());
  }
  if (currentVersion < 6) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(6, new Date().toISOString());
  }
  if (currentVersion < 7) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(7, new Date().toISOString());
  }
  if (currentVersion < 8) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(8, new Date().toISOString());
  }
  if (currentVersion < 9) {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(9, new Date().toISOString());
  }
}
