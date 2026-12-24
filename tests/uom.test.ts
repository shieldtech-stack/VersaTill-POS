import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-uom-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;
  return { dir, db, repo };
}

function teardown(dir: string, db: Database.Database) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('migration creates uom tables and default unit', () => {
  const { dir, db, repo } = setupDb();
  const units = db.prepare('SELECT COUNT(*) c FROM units_of_measure').get() as { c: number };
  assert.ok(units.c >= 1);
  const item = db.prepare('SELECT base_uom_id FROM catalog_items LIMIT 1').get() as { base_uom_id: string };
  assert.ok(item.base_uom_id);
  teardown(dir, db);
});

test('create unit and conversion', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type IN ('STOCKED','BATCHED') LIMIT 1").get() as { id: string };
  const carton = repo.createUnitOfMeasure({ name: 'Carton', symbol: 'ctn' });
  assert.ok(carton.id);
  const conv = repo.createUomConversion({ item_id: item.id, uom_id: carton.id, conversion_factor: 12, barcode: 'BC-CTN', selling_price_minor: 1000 });
  assert.equal(conv.conversion_factor, 12);
  assert.equal(repo.convertToBaseQuantity(2, 12), 24);
  teardown(dir, db);
});

test('create variant', () => {
  const { dir, db, repo } = setupDb();
  const item = db.prepare("SELECT id FROM catalog_items LIMIT 1").get() as { id: string };
  const v = repo.createVariant({ item_id: item.id, variant_name: 'Red / XL', sku: 'VAR-RED-XL', barcode: '999', selling_price_minor: 1000 });
  assert.ok(v.id);
  assert.equal(v.sku, 'VAR-RED-XL');
  assert.throws(() => repo.createVariant({ item_id: item.id, variant_name: 'Dup', sku: 'VAR-RED-XL' }), /already exists/);
  teardown(dir, db);
});

test('checkout alternate UOM deducts base quantity', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const item = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE sku = 'RET-001'").get() as { id: string; stock_qty: number };
  const carton = repo.createUnitOfMeasure({ name: 'Carton', symbol: 'ctn' });
  repo.createUomConversion({ item_id: item.id, uom_id: carton.id, conversion_factor: 12, selling_price_minor: 78000 });
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 2, discount_minor: 0, uom_id: carton.id }],
    payments: [{ payment_method: 'CASH', amount_minor: 156000, tendered_minor: 156000 }],
  });
  assert.equal(detail.order.status, 'COMPLETED');
  const stock = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id = ?').get(item.id) as { stock_qty: number }).stock_qty;
  assert.equal(stock, item.stock_qty - 24);
  const move = db.prepare("SELECT qty_delta FROM stock_movements WHERE item_id = ? AND movement_type = 'SALE_OUT'").get(item.id) as { qty_delta: number };
  assert.equal(move.qty_delta, -24);
  assert.equal(detail.items[0].quantity, 2);
  assert.equal(detail.items[0].base_quantity, 24);
  teardown(dir, db);
});

test('purchase receiving alternate UOM increases base stock', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const supplier = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE sku = 'RET-001'").get() as { id: string; stock_qty: number };
  const carton = repo.createUnitOfMeasure({ name: 'Carton', symbol: 'ctn' });
  repo.createUomConversion({ item_id: item.id, uom_id: carton.id, conversion_factor: 12 });
  const purchase = repo.createPurchase({
    supplier_id: supplier.id,
    user_id: user.id,
    lines: [{ item_id: item.id, quantity: 2, unit_cost_minor: 1000, uom_id: carton.id }],
  });
  assert.equal(purchase.lines[0].conversion_factor, 12);
  const lineId = purchase.lines[0].id;
  const partial = repo.receivePurchase({
    purchase_id: purchase.purchase.id,
    user_id: user.id,
    manager_pin: '1234',
    lines: [{ line_id: lineId, quantity: 1 }],
  });
  assert.equal(partial.purchase.status, 'PARTIAL');
  const afterPartial = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id = ?').get(item.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterPartial, item.stock_qty + 12);
  const move = db.prepare("SELECT qty_delta FROM stock_movements WHERE item_id = ? AND movement_type = 'PURCHASE_IN'").get(item.id) as { qty_delta: number };
  assert.equal(move.qty_delta, 12);
  repo.receivePurchase({
    purchase_id: purchase.purchase.id,
    user_id: user.id,
    manager_pin: '1234',
    lines: [{ line_id: lineId, quantity: 1 }],
  });
  const afterFull = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id = ?').get(item.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterFull, item.stock_qty + 24);
  teardown(dir, db);
});

test('old db migration adds uom columns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-uom-mig-'));
  const dbPath = path.join(dir, 'old.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE catalog_items (
    id TEXT PRIMARY KEY,
    category_id TEXT,
    sku TEXT NOT NULL UNIQUE,
    barcode TEXT,
    name TEXT NOT NULL,
    generic_name TEXT,
    item_type TEXT NOT NULL CHECK (item_type IN ('STOCKED', 'SERVICE', 'BATCHED')),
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
  );`);
  db.prepare(`INSERT INTO catalog_items (id, sku, name, item_type, vertical_scope, selling_price_minor, created_at) VALUES (?,?,?,?,?,?,?)`).run('o1','O1','Old','STOCKED','ALL',100,'2026-01-01T00:00:00.000Z');
  runMigrations(db);
  const cols = db.prepare('PRAGMA table_info(catalog_items)').all() as { name: string }[];
  assert.ok(cols.some(c => c.name === 'base_uom_id'));
  const row = db.prepare('SELECT base_uom_id FROM catalog_items WHERE id=?').get('o1') as { base_uom_id: string };
  assert.ok(row.base_uom_id);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});