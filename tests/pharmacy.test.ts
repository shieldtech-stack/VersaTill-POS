import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-phm-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;
  repo.switchVerticalPreset('PHARMACY', undefined, '1234');
  return { dir, db, dbPath, repo };
}

function teardown(dir: string, db: Database.Database) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('controlled drug sale is blocked without patient or Rx note', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-004'").get() as { id: string };
  assert.throws(
    () =>
      repo.completeCheckout({
        user_id: user.id,
        order_type: 'DIRECT_SALE',
        items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
        payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
      }),
    /Controlled\/Rx medication requires/i
  );
  teardown(dir, db);
});

test('controlled drug sale is allowed with an Rx note', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-004'").get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    customer_name: null,
    notes: 'Rx: Dr. A, patient John, qty 1',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  assert.equal(detail.order.status, 'COMPLETED');
  teardown(dir, db);
});

test('expired batch is blocked when blockExpiredSales is on', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  // Create an expired batch for PHM-002
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-002'").get() as { id: string };
  const past = new Date();
  past.setDate(past.getDate() - 5);
  db.prepare(
    "INSERT INTO item_batches (id, item_id, batch_number, expiry_date, qty_remaining, cost_price_minor, received_at) VALUES (?,?,?,?,?,?,?)"
  ).run('exp-batch-1', item.id, 'EXP-1', past.toISOString().slice(0, 10), 5, 4500, new Date().toISOString());
  // block expired: ensure only expired batch remains by zeroing fresh? Fresh batch still has qty. Sell more than fresh to force expired.
  // Simpler: delete fresh batches
  db.prepare("DELETE FROM item_batches WHERE item_id = ? AND id != 'exp-batch-1'").run(item.id);
  db.prepare('UPDATE catalog_items SET stock_qty = 5 WHERE id = ?').run(item.id);
  assert.throws(
    () =>
      repo.completeCheckout({
        user_id: user.id,
        order_type: 'DIRECT_SALE',
        items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
        payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
      }),
    /expired/i
  );
  teardown(dir, db);
});

test('FEFO allocates the oldest-expiry batch first', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-001'").get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    notes: 'Rx: test',
    items: [{ item_id: item.id, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = db.prepare('SELECT batch_id FROM order_items WHERE order_id = ?').get(detail.order.id) as { batch_id: string };
  const batch = db.prepare('SELECT batch_number FROM item_batches WHERE id = ?').get(line.batch_id) as { batch_number: string };
  assert.equal(batch.batch_number, 'AMX-26A', 'oldest expiry batch allocated first');
  teardown(dir, db);
});

test('whitespace-only Rx note is rejected for controlled drug', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-004'").get() as { id: string };
  assert.throws(
    () =>
      repo.completeCheckout({
        user_id: user.id,
        order_type: 'DIRECT_SALE',
        customer_name: '   ',
        notes: '   ',
        items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
        payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
      }),
    /Controlled\/Rx medication requires/i
  );
  teardown(dir, db);
});

test('Rx note is stored on the order for audit', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-004'").get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    notes: '  Rx: Dr. A, patient John  ',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const order = db.prepare('SELECT notes FROM orders WHERE id = ?').get(detail.order.id) as { notes: string | null };
  assert.equal(order.notes, 'Rx: Dr. A, patient John', 'note is trimmed and stored');
  teardown(dir, db);
});

test('batch history is recorded on sale (batch_id on order item)', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'PHM-001'").get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    notes: 'Rx: test',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = db.prepare('SELECT batch_id FROM order_items WHERE order_id = ?').get(detail.order.id) as { batch_id: string | null };
  assert.ok(line.batch_id, 'batch_id recorded on order item');
  teardown(dir, db);
});
