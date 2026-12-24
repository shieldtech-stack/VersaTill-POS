import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cash-'));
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

test('cash in and out affect expected drawer cash', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 10000);
  repo.recordCashMovement({ user_id: user.id, direction: 'IN', category: 'PETTY_CASH', method: 'CASH', amount_minor: 5000 });
  repo.recordCashMovement({ user_id: user.id, direction: 'OUT', category: 'CASH_WITHDRAWAL', method: 'CASH', amount_minor: 2000 });
  const preview = repo.getZReportPreview(shift.id);
  assert.equal(preview.drawer_cash_in_minor, 5000);
  assert.equal(preview.drawer_cash_out_minor, 2000);
  assert.equal(preview.expected_cash_minor, 13000);
  teardown(dir, db);
});

test('non-cash movement does not affect drawer cash', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 10000);
  repo.recordCashMovement({ user_id: user.id, direction: 'OUT', category: 'CASH_DEPOSIT', method: 'BANK', amount_minor: 4000 });
  repo.recordCashMovement({ user_id: user.id, direction: 'IN', category: 'PETTY_CASH', method: 'MPESA', amount_minor: 3000 });
  const preview = repo.getZReportPreview(shift.id);
  assert.equal(preview.drawer_cash_in_minor, 0);
  assert.equal(preview.drawer_cash_out_minor, 0);
  assert.equal(preview.expected_cash_minor, 10000);
  const rows = repo.listCashMovements(shift.id);
  assert.equal(rows.length, 2);
  teardown(dir, db);
});

test('cash expense reduces drawer cash and non-cash expense does not', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 10000);
  repo.recordExpense({ user_id: user.id, category: 'TRANSPORT', description: 'Delivery', amount_minor: 1500, payment_method: 'CASH' });
  repo.recordExpense({ user_id: user.id, category: 'UTILITIES', description: 'Token', amount_minor: 2500, payment_method: 'MPESA' });
  const preview = repo.getZReportPreview(shift.id);
  assert.equal(preview.expenses_total_minor, 4000);
  assert.equal(preview.cash_expenses_minor, 1500);
  assert.equal(preview.drawer_cash_out_minor, 1500);
  assert.equal(preview.expected_cash_minor, 8500);
  const summary = repo.getExpenseSummary(shift.id);
  assert.equal(summary.expense_count, 2);
  assert.equal(summary.total_minor, 4000);
  assert.equal(summary.cash_total_minor, 1500);
  assert.equal(summary.non_cash_total_minor, 2500);
  teardown(dir, db);
});

test('shift close reconciles sales, refunds, expenses and drawer movements', () => {
  const { dir, db, repo } = setupDb();
  const manager = repo.verifyUserPin('1234');
  const shift = repo.openShift(manager.id, 10000);
  const item = db.prepare("SELECT id FROM catalog_items WHERE sku = 'RET-001'").get() as { id: string };
  const sale = repo.completeCheckout({
    user_id: manager.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: 6500, tendered_minor: 6500 }],
  });
  repo.processReturn({
    original_order_id: sale.order.id,
    user_id: manager.id,
    manager_pin: '1234',
    refund_method: 'CASH',
    items: [{ order_item_id: sale.items[0].id, quantity: 1 }],
  });
  repo.recordCashMovement({ user_id: manager.id, direction: 'IN', category: 'PETTY_CASH', method: 'CASH', amount_minor: 1000 });
  repo.recordExpense({ user_id: manager.id, category: 'SUPPLIES', amount_minor: 500, payment_method: 'CASH' });
  repo.recordExpense({ user_id: manager.id, category: 'INTERNET', amount_minor: 2000, payment_method: 'BANK' });
  const preview = repo.getZReportPreview(shift.id);
  assert.equal(preview.cash_sales_minor, 6500);
  assert.equal(preview.cash_refunds_minor, 6500);
  assert.equal(preview.drawer_cash_in_minor, 1000);
  assert.equal(preview.drawer_cash_out_minor, 500);
  assert.equal(preview.expected_cash_minor, 10500);
  const closed = repo.closeShift(shift.id, manager.id, 10500, 0);
  assert.equal(closed.shift.status, 'CLOSED');
  assert.equal(closed.shift.variance_minor, 0);
  teardown(dir, db);
});

test('posted cash movements are not silently deletable', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.openShift(user.id, 0);
  const movement = repo.recordCashMovement({ user_id: user.id, direction: 'IN', category: 'PETTY_CASH', amount_minor: 1000 });
  assert.equal(repo.deleteCashMovement, undefined);
  assert.equal(repo.updateCashMovement, undefined);
  assert.ok(repo.getCashMovement(movement.id));
  teardown(dir, db);
});

test('recording movement on closed shift is rejected', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 0);
  repo.closeShift(shift.id, user.id, 0, 0);
  assert.throws(
    () => repo.recordCashMovement({ user_id: user.id, shift_id: shift.id, direction: 'IN', amount_minor: 1000 }),
    /closed shift/i
  );
  teardown(dir, db);
});
