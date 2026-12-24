import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-perm-'));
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

test('catalog create rejects cashier PIN and accepts manager PIN', () => {
  const { dir, db, repo } = setupDb();
  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const input = {
    category_id: category.id,
    sku: 'PERM-1',
    barcode: null,
    name: 'Perm item',
    generic_name: null,
    item_type: 'STOCKED',
    vertical_scope: 'ALL',
    selling_price_minor: 1000,
    cost_price_minor: 500,
    tax_rate_bps: 0,
    stock_qty: 5,
    reorder_level: 1,
    printer_route: 'RECEIPT',
    is_controlled_drug: 0,
    service_duration_mins: null,
  };

  assert.throws(() => repo.createCatalogItem(input, '1111'), /Manager PIN required/);
  const created = repo.createCatalogItem(input, '1234');
  assert.equal(created.sku, 'PERM-1');

  teardown(dir, db);
});

test('stock adjust rejects cashier PIN and accepts manager PIN', () => {
  const { dir, db, repo } = setupDb();
  const item = db.prepare('SELECT id FROM catalog_items LIMIT 1').get() as { id: string };
  const user = repo.verifyUserPin('1111');

  assert.throws(
    () => repo.adjustStock({ item_id: item.id, user_id: user.id, movement_type: 'ADJUSTMENT', qty_delta: 1 }, '1111'),
    /Manager PIN required/
  );

  const updated = repo.adjustStock({ item_id: item.id, user_id: user.id, movement_type: 'ADJUSTMENT', qty_delta: 1 }, '1234');
  assert.ok(updated);

  teardown(dir, db);
});

test('void order rejects cashier PIN and accepts manager PIN', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1111');
  const item = db.prepare('SELECT id FROM catalog_items LIMIT 1').get() as { id: string };
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });

  assert.throws(() => repo.voidOrder(detail.order.id, '1111', 'test void'), /Manager PIN required/);
  const voided = repo.voidOrder(detail.order.id, '1234', 'test void');
  assert.equal(voided.order.status, 'VOIDED');

  teardown(dir, db);
});

test('settings changes reject cashier PIN and accept manager PIN', () => {
  const { dir, db, repo } = setupDb();

  assert.throws(() => repo.switchVerticalPreset('RETAIL', undefined, '1111'), /Manager PIN required/);
  const profile = repo.switchVerticalPreset('RETAIL', undefined, '1234');
  assert.ok(profile);

  assert.throws(() => repo.setVatConfig(true, 'INCLUSIVE', 1600, '1111'), /Manager PIN required/);
  repo.setVatConfig(true, 'INCLUSIVE', 1600, '1234');

  assert.throws(() => repo.updateBusinessCapabilities(['RETAIL'], '1111'), /Manager PIN required/);
  repo.updateBusinessCapabilities(['RETAIL', 'SERVICES'], '1234');

  assert.throws(() => repo.resetDemoDatabase('1111'), /Manager PIN required/);

  teardown(dir, db);
});
