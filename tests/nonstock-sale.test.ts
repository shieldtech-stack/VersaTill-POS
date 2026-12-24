import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

test('non-stock item sells without a stock movement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-nonstock-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  runMigrations(db);
  seedIfEmpty(db);

  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const user = db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string };
  const itemId = 'ns-item-1';
  db.prepare(
    `INSERT INTO catalog_items (
       id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
       selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
       printer_route, is_controlled_drug, service_duration_mins, is_active, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    itemId, category.id, 'NS-1', null, 'Delivery charge', null, 'NON_STOCK', 'ALL',
    1000, 0, 0, 0, 0, 'RECEIPT', 0, null, new Date().toISOString()
  );

  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as {
    openShift: (userId: string, floatMinor: number) => { id: string };
    completeCheckout: (req: any) => { order: { status: string } };
  };

  repo.openShift(user.id, 0);

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 2000, tendered_minor: 2000 }],
  });

  assert.equal(detail.order.status, 'COMPLETED');

  const movementCount = (
    db.prepare('SELECT COUNT(*) as c FROM stock_movements WHERE item_id = ?').get(itemId) as { c: number }
  ).c;
  assert.equal(movementCount, 0);

  const stockRow = db.prepare('SELECT stock_qty FROM catalog_items WHERE id = ?').get(itemId) as { stock_qty: number };
  assert.equal(stockRow.stock_qty, 0);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});