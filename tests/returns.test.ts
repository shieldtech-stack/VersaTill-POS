import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ret-'));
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

test('partial return of one line in multi-line sale restores stock and leaves original unchanged', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const items = db.prepare('SELECT id FROM catalog_items WHERE item_type IN (\'STOCKED\',\'BATCHED\') LIMIT 2').all() as { id: string }[];
  // ensure two stock items
  const stockItems = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as { id: string; stock_qty: number }[];
  const first = stockItems[0];
  const second = stockItems[1];
  repo.openShift(user.id, 0);

  const before1 = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(first.id) as { stock_qty: number }).stock_qty;
  const before2 = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(second.id) as { stock_qty: number }).stock_qty;

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [
      { item_id: first.id, quantity: 2, discount_minor: 0, assigned_staff_id: null },
      { item_id: second.id, quantity: 1, discount_minor: 0, assigned_staff_id: null },
    ],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });

  const retLine = detail.items.find((i: any) => i.item_id === first.id);
  const ret = repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    reason: 'damaged',
    items: [{ order_item_id: retLine.id, quantity: 1 }],
  });

  assert.equal(ret.return.status, 'COMPLETED');
  assert.equal(ret.items.length, 1);
  assert.equal(ret.items[0].quantity, 1);

  // stock restored for first only
  const after1 = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(first.id) as { stock_qty: number }).stock_qty;
  const after2 = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(second.id) as { stock_qty: number }).stock_qty;
  assert.equal(after1, before1 - 2 + 1);
  assert.equal(after2, before2 - 1);

  // original order unchanged
  const orig = repo.getOrderDetail(detail.order.id);
  assert.equal(orig.order.status, 'COMPLETED');
  assert.equal(orig.items.length, 2);

  // movement recorded
  const moves = db.prepare("SELECT COUNT(*) c FROM stock_movements WHERE movement_type='RETURN_IN'").get() as { c: number };
  assert.equal(moves.c, 1);

  teardown(dir, db);
});

test('repeated returns cannot exceed original quantity', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 3, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 2 }] });
  assert.throws(() => repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', idempotency_key: 'second-attempt', items: [{ order_item_id: line.id, quantity: 2 }] }), /exceeds/);
  // remaining 1 ok
  const r2 = repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 1 }] });
  assert.equal(r2.items[0].quantity, 1);
  teardown(dir, db);
});

test('idempotent retry does not duplicate', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  const beforeMoves = (db.prepare("SELECT COUNT(*) c FROM stock_movements WHERE movement_type='RETURN_IN'").get() as { c: number }).c;
  const r1 = repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 1 }], idempotency_key: 'retry-1' });
  const r2 = repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 1 }], idempotency_key: 'retry-1' });
  assert.equal(r1.return.id, r2.return.id);
  const afterMoves = (db.prepare("SELECT COUNT(*) c FROM stock_movements WHERE movement_type='RETURN_IN'").get() as { c: number }).c;
  assert.equal(afterMoves, beforeMoves + 1);
  teardown(dir, db);
});

test('service return does not create stock movement', () => {
  const { dir, db, repo } = setupDb();
  // create service item
  const cat = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const sid = 'svc-ret-1';
  db.prepare(`INSERT INTO catalog_items (id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope, selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level, printer_route, is_controlled_drug, service_duration_mins, is_active, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sid, cat.id, 'SVC-RET', null, 'Service', null, 'SERVICE', 'ALL', 500, 0, 0, 0, 0, 'RECEIPT', 0, null, 1, new Date().toISOString());
  const user = repo.verifyUserPin('1234');
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: sid, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 1000, tendered_minor: 1000 }],
  });
  const line = detail.items[0];
  const beforeMoves = (db.prepare('SELECT COUNT(*) c FROM stock_movements').get() as { c: number }).c;
  repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 1 }] });
  const afterMoves = (db.prepare('SELECT COUNT(*) c FROM stock_movements').get() as { c: number }).c;
  assert.equal(afterMoves, beforeMoves);
  teardown(dir, db);
});

test('refund total reconciles to returned quantity', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 4, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  const ret = repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 2 }] });
  assert.equal(ret.return.total_minor, Math.round(line.line_total_minor * (2 / 4)));
  assert.equal(ret.credit_note.total_minor, ret.return.total_minor);
  teardown(dir, db);
});

test('credit sale return reduces customer balance', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  // create customer
  const cust = repo.createCustomer({ full_name: 'Cust', phone: '0700', credit_limit_minor: 100000, notes: null });
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    customer_id: cust.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CREDIT', amount_minor: 6500, tendered_minor: 6500 }],
  });
  const balBefore = (db.prepare('SELECT credit_balance_minor FROM customers WHERE id=?').get(cust.id) as { credit_balance_minor: number }).credit_balance_minor;
  const line = detail.items[0];
  repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', refund_method: 'CREDIT', items: [{ order_item_id: line.id, quantity: 1 }] });
  const balAfter = (db.prepare('SELECT credit_balance_minor FROM customers WHERE id=?').get(cust.id) as { credit_balance_minor: number }).credit_balance_minor;
  assert.ok(balAfter < balBefore);
  teardown(dir, db);
});

test('cashier PIN rejected for return', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1111');
  const mgr = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(mgr.id, 0);
  const detail = repo.completeCheckout({
    user_id: mgr.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  assert.throws(() => repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1111', items: [{ order_item_id: line.id, quantity: 1 }] }), /Manager PIN required/);
  teardown(dir, db);
});

test('partial return on split-tender sale keeps original payments and restores stock', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string; selling_price_minor: number }[];
  const itemId = stockItems[0].id;
  const price = stockItems[0].selling_price_minor;
  repo.openShift(user.id, 0);
  const total = price * 2;
  const half = Math.round(total / 2);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [
      { payment_method: 'CASH', amount_minor: half, tendered_minor: half },
      { payment_method: 'CARD', amount_minor: total - half, tendered_minor: total - half },
    ],
  });
  const beforeStock = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(itemId) as { stock_qty: number }).stock_qty;
  const line = detail.items[0];
  const ret = repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    items: [{ order_item_id: line.id, quantity: 1 }],
  });
  const afterStock = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(itemId) as { stock_qty: number }).stock_qty;
  assert.equal(afterStock, beforeStock + 1);
  assert.equal(ret.return.total_minor, price);
  // original order and payments unchanged
  const orig = repo.getOrderDetail(detail.order.id);
  assert.equal(orig.payments.length, 2);
  assert.equal(orig.order.status, 'COMPLETED');
  teardown(dir, db);
});

test('partial return with discount allocates proportional discount', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string; selling_price_minor: number }[];
  const itemId = stockItems[0].id;
  const price = stockItems[0].selling_price_minor;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 2, discount_minor: 100, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: price * 2, tendered_minor: price * 2 }],
  });
  const line = detail.items[0];
  const ret = repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    items: [{ order_item_id: line.id, quantity: 1 }],
  });
  assert.equal(ret.items[0].discount_minor, Math.round(line.discount_minor * 0.5));
  assert.equal(ret.return.discount_minor, ret.items[0].discount_minor);
  teardown(dir, db);
});

test('partial return with tax allocates proportional tax', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 4, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  const ret = repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    items: [{ order_item_id: line.id, quantity: 2 }],
  });
  assert.equal(ret.return.tax_minor, Math.round(line.tax_amount_minor * 0.5));
  teardown(dir, db);
});

test('partial return of credit sale reduces balance proportionally', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const cust = repo.createCustomer({ full_name: 'Cust2', phone: '0711', credit_limit_minor: 100000, notes: null });
  const stockItems = db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string; selling_price_minor: number }[];
  const itemId = stockItems[0].id;
  const price = stockItems[0].selling_price_minor;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    customer_id: cust.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CREDIT', amount_minor: price * 2, tendered_minor: price * 2 }],
  });
  const balBefore = (db.prepare('SELECT credit_balance_minor FROM customers WHERE id=?').get(cust.id) as { credit_balance_minor: number }).credit_balance_minor;
  const line = detail.items[0];
  repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    refund_method: 'CREDIT',
    items: [{ order_item_id: line.id, quantity: 1 }],
  });
  const balAfter = (db.prepare('SELECT credit_balance_minor FROM customers WHERE id=?').get(cust.id) as { credit_balance_minor: number }).credit_balance_minor;
  assert.equal(balBefore - balAfter, price);
  teardown(dir, db);
});

test('return on voided order is rejected', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  repo.voidOrder(detail.order.id, '1234', 'void');
  const line = detail.items[0];
  assert.throws(() => repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 1 }] }), /completed/i);
  teardown(dir, db);
});

test('void after return is rejected', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 2, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  repo.processReturn({ original_order_id: detail.order.id, user_id: user.id, manager_pin: '1234', items: [{ order_item_id: line.id, quantity: 1 }] });
  assert.throws(() => repo.voidOrder(detail.order.id, '1234', 'void'), /returns/i);
  teardown(dir, db);
});

test('refund total mismatch is rejected', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const stockItems = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").all() as { id: string }[];
  const itemId = stockItems[0].id;
  repo.openShift(user.id, 0);
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const line = detail.items[0];
  assert.throws(() => repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    refunds: [{ payment_method: 'CASH', amount_minor: 1, tendered_minor: 1 }],
    items: [{ order_item_id: line.id, quantity: 1 }],
  }), /does not match/);
  teardown(dir, db);
});
