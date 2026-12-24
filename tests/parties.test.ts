import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-party-'));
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

function stockItem(db: Database.Database) {
  return db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE sku = 'RET-001'").get() as {
    id: string;
    selling_price_minor: number;
  };
}

test('customer history reconciles to ledger entries', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const item = stockItem(db);
  const cust = repo.createCustomer({
    customer_code: 'CUST-001',
    full_name: 'Jane Doe',
    phone: '0712345678',
    email: 'jane@example.com',
    address: 'Nairobi',
    credit_limit_minor: 100000,
  });
  assert.equal(cust.customer_code, 'CUST-001');
  repo.openShift(user.id, 0);
  const sale = repo.completeCheckout({
    user_id: user.id,
    customer_id: cust.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 2, discount_minor: 0 }],
    payments: [{ payment_method: 'CREDIT', amount_minor: item.selling_price_minor * 2, tendered_minor: item.selling_price_minor * 2 }],
  });
  repo.recordCustomerPayment({ customer_id: cust.id, user_id: user.id, amount_minor: 5000, payment_method: 'CASH' });
  const ret = repo.processReturn({
    original_order_id: sale.order.id,
    user_id: user.id,
    manager_pin: '1234',
    refund_method: 'CREDIT',
    items: [{ order_item_id: sale.items[0].id, quantity: 1 }],
  });
  assert.equal(ret.return.status, 'COMPLETED');
  const history = repo.getCustomerHistory(cust.id);
  assert.ok(history);
  assert.equal(history.orders.length, 1);
  assert.equal(history.orders[0].id, sale.order.id);
  assert.equal(history.returns.length, 1);
  assert.equal(history.payments.length, 1);
  const ledgerSum = history.ledger.reduce((sum: number, e: any) => sum + e.amount_minor, 0);
  assert.equal(history.balance_minor, ledgerSum);
  assert.equal(repo.getCustomerBalance(cust.id), ledgerSum);
  assert.equal((db.prepare('SELECT credit_balance_minor b FROM customers WHERE id=?').get(cust.id) as { b: number }).b, ledgerSum);
  teardown(dir, db);
});

test('customer balance cannot be overwritten by editing snapshot or customer', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const item = stockItem(db);
  const cust = repo.createCustomer({ full_name: 'Snapshot Test', credit_limit_minor: 100000 });
  repo.openShift(user.id, 0);
  repo.completeCheckout({
    user_id: user.id,
    customer_id: cust.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
    payments: [{ payment_method: 'CREDIT', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor }],
  });
  const trueBalance = item.selling_price_minor;
  db.prepare('UPDATE customers SET credit_balance_minor = ? WHERE id = ?').run(999999, cust.id);
  assert.equal(repo.getCustomer(cust.id).credit_balance_minor, trueBalance);
  assert.equal(repo.getCustomerBalance(cust.id), trueBalance);
  assert.equal(repo.listCustomers().find((c: any) => c.id === cust.id).credit_balance_minor, trueBalance);
  const updated = repo.updateCustomer(cust.id, { full_name: 'Snapshot Test', credit_balance_minor: 1 } as any);
  assert.equal(updated.credit_balance_minor, trueBalance);
  assert.throws(
    () => repo.recordCustomerPayment({ customer_id: cust.id, user_id: user.id, amount_minor: trueBalance + 1, payment_method: 'CASH' }),
    /more than the outstanding/i
  );
  teardown(dir, db);
});

test('customer reference fields can be searched and duplicate codes rejected', () => {
  const { dir, db, repo } = setupDb();
  const c1 = repo.createCustomer({ customer_code: 'WALK-01', full_name: 'Walk In Customer', phone: '0700' });
  assert.ok(repo.searchCustomers('walk-01').some((c: any) => c.id === c1.id));
  assert.ok(repo.searchCustomers('0700').some((c: any) => c.id === c1.id));
  assert.throws(() => repo.createCustomer({ customer_code: 'walk-01', full_name: 'Other' }), /already exists/);
  const updated = repo.updateCustomer(c1.id, { phone: '0799', address: 'Mombasa' });
  assert.equal(updated.address, 'Mombasa');
  assert.ok(repo.searchCustomers('0799').some((c: any) => c.id === c1.id));
  teardown(dir, db);
});

test('credit refund uses order customer and updates ledger and history', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const item = stockItem(db);
  const cust = repo.createCustomer({ full_name: 'Refund Customer', credit_limit_minor: 100000 });
  repo.openShift(user.id, 0);
  const sale = repo.completeCheckout({
    user_id: user.id,
    customer_id: cust.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor }],
  });
  assert.equal(repo.getCustomerBalance(cust.id), 0);
  const ret = repo.processReturn({
    original_order_id: sale.order.id,
    user_id: user.id,
    manager_pin: '1234',
    refund_method: 'CREDIT',
    items: [{ order_item_id: sale.items[0].id, quantity: 1 }],
  });
  assert.equal(ret.refunds[0].customer_id, cust.id);
  assert.equal(repo.getCustomerBalance(cust.id), -item.selling_price_minor);
  const history = repo.getCustomerHistory(cust.id);
  assert.equal(history.balance_minor, -item.selling_price_minor);
  assert.equal(history.returns.length, 1);
  assert.equal((db.prepare('SELECT credit_balance_minor b FROM customers WHERE id=?').get(cust.id) as { b: number }).b, -item.selling_price_minor);

  const walkIn = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor }],
  });
  assert.throws(
    () => repo.processReturn({
      original_order_id: walkIn.order.id,
      user_id: user.id,
      manager_pin: '1234',
      refund_method: 'CREDIT',
      items: [{ order_item_id: walkIn.items[0].id, quantity: 1 }],
    }),
    /customer is required/i
  );
  teardown(dir, db);
});

test('supplier history and lookup work', () => {
  const { dir, db, repo } = setupDb();
  const manager = repo.verifyUserPin('1234');
  const supplier = repo.createSupplier(
    { supplier_code: 'SUP-01', name: 'Acme Supplies', phone: '0711', contact_name: 'Mary' },
    '1234'
  );
  assert.equal(supplier.supplier_code, 'SUP-01');
  assert.ok(repo.searchSuppliers('ACM').some((s: any) => s.id === supplier.id));
  assert.ok(repo.searchSuppliers('sup-01').some((s: any) => s.id === supplier.id));
  assert.equal(repo.getSupplier(supplier.id).name, 'Acme Supplies');
  assert.throws(
    () => repo.createSupplier({ supplier_code: 'SUP-01', name: 'Duplicate' }, '1234'),
    /already exists/
  );
  const item = stockItem(db);
  const p1 = repo.createPurchase({
    supplier_id: supplier.id,
    user_id: manager.id,
    lines: [{ item_id: item.id, quantity: 2, unit_cost_minor: 1000 }],
  });
  const p2 = repo.createPurchase({
    supplier_id: supplier.id,
    user_id: manager.id,
    lines: [{ item_id: item.id, quantity: 3, unit_cost_minor: 1000 }],
  });
  repo.receivePurchase({ purchase_id: p1.purchase.id, user_id: manager.id, manager_pin: '1234' });
  const history = repo.getSupplierHistory(supplier.id);
  assert.equal(history.purchase_count, 2);
  assert.equal(history.purchases.length, 2);
  assert.equal(history.total_purchased_minor, 5000);
  assert.equal(history.total_received_minor, 2000);
  assert.ok(history.last_purchase_at);
  assert.equal(repo.getSupplierHistory('missing'), null);
  void p2;
  teardown(dir, db);
});
