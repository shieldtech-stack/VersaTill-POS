import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';
import { startBusinessServer } from '../electron/localServer/businessServer';

interface TerminalHandle {
  id: string;
  name: string;
  token: string;
}

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-routing-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  return { dir, db };
}

function teardown(dir: string, db: Database.Database) {
  try {
    db.close();
  } catch {
    // already closed
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

function managerId(db: Database.Database): string {
  return (db.prepare("SELECT id FROM users WHERE role = 'MANAGER' LIMIT 1").get() as { id: string }).id;
}

function stockItem(db: Database.Database) {
  return db
    .prepare(
      "SELECT id, name, selling_price_minor FROM catalog_items WHERE item_type = 'STOCKED' AND is_active = 1 ORDER BY stock_qty DESC LIMIT 1"
    )
    .get() as { id: string; name: string; selling_price_minor: number };
}

function setStock(db: Database.Database, itemId: string, qty: number) {
  db.prepare('UPDATE catalog_items SET stock_qty = ? WHERE id = ?').run(qty, itemId);
}

function stockOf(db: Database.Database, itemId: string): number {
  return (db.prepare('SELECT stock_qty FROM catalog_items WHERE id = ?').get(itemId) as { stock_qty: number })
    .stock_qty;
}

function count(db: Database.Database, sql: string, ...params: unknown[]): number {
  return (db.prepare(sql).get(...params) as { c: number }).c;
}

async function postJson(base: string, pathName: string, token: string, key: string | undefined, body: unknown) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
  if (key !== undefined) headers['idempotency-key'] = key;
  const res = await fetch(`${base}${pathName}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const parsed = (await res.json().catch(() => null)) as any;
  return { status: res.status, body: parsed };
}

async function getJson(base: string, pathName: string, token: string) {
  const res = await fetch(`${base}${pathName}`, { headers: { authorization: `Bearer ${token}` } });
  const parsed = (await res.json().catch(() => null)) as any;
  return { status: res.status, body: parsed };
}

async function startServer(db: Database.Database, pairing = 'PAIR1234', enforceStock = true) {
  const server = await startBusinessServer({
    db,
    host: '127.0.0.1',
    port: 0,
    getPairingCode: () => pairing,
    enforceStock,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const profile = db.prepare('SELECT business_id FROM outlet_profile LIMIT 1').get() as { business_id: string };
  const register = async (name: string): Promise<TerminalHandle> => {
    const res = await fetch(`${base}/api/v1/terminals/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        business_id: profile.business_id,
        pairing_code: pairing,
        terminal_name: name,
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as any;
    return { id: body.terminal_id, name, token: body.api_token };
  };
  return { server, base, profile, register };
}

function saleBody(userId: string, itemId: string, quantity: number, amountMinor: number, extra: Record<string, unknown> = {}) {
  return {
    user_id: userId,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity, discount_minor: 0 }],
    payments: [
      { payment_method: 'CASH', amount_minor: amountMinor, tendered_minor: amountMinor },
    ],
    ...extra,
  };
}

test('routed sales enforce stock across terminals and record terminal identity and unique order numbers', async () => {
  const { dir, db } = setupDb();
  const item = stockItem(db);
  const user = managerId(db);
  const { server, base, register } = await startServer(db);
  try {
    const termA = await register('TILL-A');
    const termB = await register('TILL-B');
    setStock(db, item.id, 1);

    const shiftA = await postJson(base, '/api/v1/shifts', termA.token, 'open-a', { user_id: user, opening_float_minor: 0 });
    const shiftB = await postJson(base, '/api/v1/shifts', termB.token, 'open-b', { user_id: user, opening_float_minor: 0 });
    assert.equal(shiftA.status, 201);
    assert.equal(shiftB.status, 201);
    assert.equal(shiftA.body.shift.terminal_id, termA.id);
    assert.equal(shiftB.body.shift.terminal_id, termB.id);
    assert.notEqual(shiftA.body.shift.id, shiftB.body.shift.id);

    // Both terminals try to sell the last unit at the same time.
    const body = saleBody(user, item.id, 1, item.selling_price_minor);
    const [first, second] = await Promise.all([
      postJson(base, '/api/v1/sales', termA.token, 'race-a', body),
      postJson(base, '/api/v1/sales', termB.token, 'race-b', body),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const winner = first.status === 201 ? { res: first, term: termA, shift: shiftA.body.shift } : { res: second, term: termB, shift: shiftB.body.shift };
    const loser = first.status === 201 ? { res: second, term: termB } : { res: first, term: termA };
    assert.match(String(loser.res.body.error), /Not enough stock/i);
    assert.equal(winner.res.body.terminal_id, winner.term.id);
    const order = winner.res.body.order;
    assert.equal(order.order.terminal_id, winner.term.id);
    assert.equal(order.order.shift_id, winner.shift.id);
    assert.match(order.order.order_number, /^ORD-\d{8}-\d{4}$/);

    // The stock was deducted once and both attempts are in the audit log with their terminal.
    assert.equal(stockOf(db, item.id), 0);
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM orders'), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM stock_movements WHERE movement_type = 'SALE_OUT'"), 1);
    const audit = db
      .prepare(
        "SELECT terminal_id, operation, status, http_status FROM business_transactions WHERE operation = 'SALE_CREATE' ORDER BY created_at, rowid"
      )
      .all() as Array<{ terminal_id: string; operation: string; status: string; http_status: number }>;
    assert.equal(audit.length, 2);
    assert.equal(audit.filter((a) => a.status === 'SUCCEEDED').length, 1);
    assert.equal(audit.find((a) => a.status === 'SUCCEEDED')!.terminal_id, winner.term.id);
    assert.equal(audit.find((a) => a.status === 'FAILED')!.terminal_id, loser.term.id);
    assert.equal(audit.find((a) => a.status === 'FAILED')!.http_status, 409);
    assert.equal(audit.find((a) => a.status === 'SUCCEEDED')!.operation, 'SALE_CREATE');

    // A later sale on the other terminal gets the next order number and its own terminal id.
    setStock(db, item.id, 5);
    const next = await postJson(base, '/api/v1/sales', loser.term.token, 'after-race', body);
    assert.equal(next.status, 201);
    assert.notEqual(next.body.order.order.order_number, order.order.order_number);
    assert.equal(next.body.order.order.terminal_id, loser.term.id);
    assert.equal(stockOf(db, item.id), 4);
  } finally {
    await server.close();
  }
  teardown(dir, db);
});

test('duplicate sale and return retries with the same idempotency key do not run twice', async () => {
  const { dir, db } = setupDb();
  const item = stockItem(db);
  const user = managerId(db);
  setStock(db, item.id, 20);
  const { server, base, register } = await startServer(db);
  try {
    const term = await register('TILL-A');
    const shift = await postJson(base, '/api/v1/shifts', term.token, 'open-1', { user_id: user, opening_float_minor: 0 });
    assert.equal(shift.status, 201);

    const body = saleBody(user, item.id, 1, item.selling_price_minor);
    const first = await postJson(base, '/api/v1/sales', term.token, 'sale-key-1', body);
    assert.equal(first.status, 201);
    const again = await postJson(base, '/api/v1/sales', term.token, 'sale-key-1', body);
    assert.equal(again.status, 201);
    assert.equal(again.body.order.order.id, first.body.order.order.id);
    assert.equal(again.body.order.order.order_number, first.body.order.order.order_number);
    assert.equal(again.body.transaction_id, first.body.transaction_id);

    // One order, one payment and one stock movement only.
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM orders'), 1);
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM payments'), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM stock_movements WHERE movement_type = 'SALE_OUT'"), 1);
    assert.equal(stockOf(db, item.id), 19);
    assert.equal(
      count(db, "SELECT COUNT(*) AS c FROM business_transactions WHERE status = 'SUCCEEDED' AND operation = 'SALE_CREATE'"),
      1
    );

    // The same key with a different request is rejected.
    const changed = await postJson(base, '/api/v1/sales', term.token, 'sale-key-1', saleBody(user, item.id, 2, item.selling_price_minor * 2));
    assert.equal(changed.status, 409);
    assert.match(String(changed.body.error), /different request/i);
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM orders'), 1);

    // A key is required.
    const noKey = await postJson(base, '/api/v1/sales', term.token, undefined, body);
    assert.equal(noKey.status, 400);
    assert.match(String(noKey.body.error), /Idempotency-Key/);

    // Two identical requests in flight at the same time also create one order.
    const [dup1, dup2] = await Promise.all([
      postJson(base, '/api/v1/sales', term.token, 'sale-key-2', body),
      postJson(base, '/api/v1/sales', term.token, 'sale-key-2', body),
    ]);
    assert.equal(dup1.status, 201);
    assert.equal(dup2.status, 201);
    assert.equal(dup1.body.order.order.id, dup2.body.order.order.id);
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM orders'), 2);
    assert.equal(stockOf(db, item.id), 18);

    // Return retry with the same key restores stock once and returns the same return.
    const sale = await postJson(base, '/api/v1/sales', term.token, 'sale-key-3', saleBody(user, item.id, 2, item.selling_price_minor * 2));
    assert.equal(sale.status, 201);
    assert.equal(stockOf(db, item.id), 16);
    const returnBody = {
      user_id: user,
      manager_pin: '1234',
      refund_method: 'CASH',
      items: [{ order_item_id: sale.body.order.items[0].id, quantity: 1 }],
    };
    const retPath = `/api/v1/sales/${sale.body.order.order.id}/returns`;
    const ret1 = await postJson(base, retPath, term.token, 'return-key-1', returnBody);
    assert.equal(ret1.status, 201);
    assert.equal(ret1.body.return.return.status, 'COMPLETED');
    const ret2 = await postJson(base, retPath, term.token, 'return-key-1', returnBody);
    assert.equal(ret2.status, 201);
    assert.equal(ret2.body.return.return.id, ret1.body.return.return.id);
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM order_returns'), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM stock_movements WHERE movement_type = 'RETURN_IN'"), 1);
    assert.equal(stockOf(db, item.id), 17);
  } finally {
    await server.close();
  }
  teardown(dir, db);
});

test('concurrent credit sales through the server cannot exceed the available credit limit', async () => {
  const { dir, db } = setupDb();
  const item = stockItem(db);
  const user = managerId(db);
  setStock(db, item.id, 10);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO customers (id, full_name, phone, credit_limit_minor, credit_balance_minor, is_active, created_at)
     VALUES ('cust-limit', 'Limited Customer', '0700000001', ?, 0, 1, ?)`
  ).run(item.selling_price_minor, now);
  const { server, base, register } = await startServer(db);
  try {
    const termA = await register('TILL-A');
    const termB = await register('TILL-B');
    assert.equal((await postJson(base, '/api/v1/shifts', termA.token, 'open-a', { user_id: user, opening_float_minor: 0 })).status, 201);
    assert.equal((await postJson(base, '/api/v1/shifts', termB.token, 'open-b', { user_id: user, opening_float_minor: 0 })).status, 201);

    const creditSale = {
      user_id: user,
      customer_id: 'cust-limit',
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
      payments: [
        { payment_method: 'CREDIT', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor },
      ],
    };
    const [a, b] = await Promise.all([
      postJson(base, '/api/v1/sales', termA.token, 'credit-a', creditSale),
      postJson(base, '/api/v1/sales', termB.token, 'credit-b', creditSale),
    ]);
    assert.deepEqual([a.status, b.status].sort((x, y) => x - y), [201, 409]);
    const failed = a.status === 409 ? a : b;
    assert.match(String(failed.body.error), /Credit limit exceeded/i);

    const ledgerSum = (
      db.prepare("SELECT COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger WHERE customer_id = 'cust-limit'").get() as {
        s: number;
      }
    ).s;
    assert.equal(ledgerSum, item.selling_price_minor);
    const stored = db.prepare("SELECT credit_balance_minor AS b FROM customers WHERE id = 'cust-limit'").get() as {
      b: number;
    };
    assert.equal(stored.b, item.selling_price_minor);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM payments WHERE payment_method = 'CREDIT'"), 1);
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM orders'), 1);
  } finally {
    await server.close();
  }
  teardown(dir, db);
});

test('refunds, stock movements, customer payments and shifts go through the server with terminal attribution', async () => {
  const { dir, db } = setupDb();
  const item = stockItem(db);
  const user = managerId(db);
  setStock(db, item.id, 20);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO customers (id, full_name, phone, credit_limit_minor, credit_balance_minor, is_active, created_at)
     VALUES ('cust-pay', 'Paying Customer', '0700000002', ?, 0, 1, ?)`
  ).run(item.selling_price_minor * 5, now);
  const { server, base, register } = await startServer(db);
  try {
    const termA = await register('TILL-A');
    const termB = await register('TILL-B');
    const shiftA = await postJson(base, '/api/v1/shifts', termA.token, 'open-a', { user_id: user, opening_float_minor: 0 });
    const shiftB = await postJson(base, '/api/v1/shifts', termB.token, 'open-b', { user_id: user, opening_float_minor: 0 });
    assert.equal(shiftA.status, 201);
    assert.equal(shiftB.status, 201);

    // Sale on A, then a return that is checked on the server.
    const sale = await postJson(base, '/api/v1/sales', termA.token, 'sale-1', saleBody(user, item.id, 2, item.selling_price_minor * 2));
    assert.equal(sale.status, 201);
    assert.equal(stockOf(db, item.id), 18);
    const returnPath = `/api/v1/sales/${sale.body.order.order.id}/returns`;
    const returnBody = {
      user_id: user,
      manager_pin: '1234',
      refund_method: 'CASH',
      items: [{ order_item_id: sale.body.order.items[0].id, quantity: 1 }],
    };
    const badReturn = await postJson(base, returnPath, termA.token, 'return-bad-pin', { ...returnBody, manager_pin: '1111' });
    assert.equal(badReturn.status, 400);
    assert.match(String(badReturn.body.error), /Manager PIN required/i);
    const goodReturn = await postJson(base, returnPath, termA.token, 'return-ok', returnBody);
    assert.equal(goodReturn.status, 201);
    assert.equal(goodReturn.body.return.return.status, 'COMPLETED');
    assert.equal(stockOf(db, item.id), 19);

    // Stock movement on A.
    const stockNoPin = await postJson(base, '/api/v1/stock/movements', termA.token, 'stock-bad', {
      item_id: item.id,
      user_id: user,
      movement_type: 'ADJUSTMENT',
      qty_delta: 5,
      notes: 'No pin',
    });
    assert.equal(stockNoPin.status, 400);
    assert.match(String(stockNoPin.body.error), /Manager PIN required/i);
    const stockPath = '/api/v1/stock/movements';
    const stockBody = {
      item_id: item.id,
      user_id: user,
      movement_type: 'ADJUSTMENT',
      qty_delta: 5,
      notes: 'Server restock',
      manager_pin: '1234',
    };
    const stockOk = await postJson(base, stockPath, termA.token, 'stock-1', stockBody);
    assert.equal(stockOk.status, 201);
    assert.equal(stockOk.body.item.stock_qty, 24);
    assert.equal(stockOk.body.terminal_id, termA.id);
    const stockAgain = await postJson(base, stockPath, termA.token, 'stock-1', stockBody);
    assert.equal(stockAgain.status, 201);
    assert.equal(stockOf(db, item.id), 24);

    // Credit sale on A, payment collected on B.
    const creditSale = await postJson(base, '/api/v1/sales', termA.token, 'credit-sale', {
      user_id: user,
      customer_id: 'cust-pay',
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
      payments: [
        { payment_method: 'CREDIT', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor },
      ],
    });
    assert.equal(creditSale.status, 201);
    const payPath = '/api/v1/customers/cust-pay/payments';
    const payBody = { user_id: user, amount_minor: item.selling_price_minor, payment_method: 'CASH' };
    const paid = await postJson(base, payPath, termB.token, 'pay-1', payBody);
    assert.equal(paid.status, 201);
    assert.equal(paid.body.customer.credit_balance_minor, 0);
    assert.equal(paid.body.terminal_id, termB.id);
    const paidAgain = await postJson(base, payPath, termB.token, 'pay-1', payBody);
    assert.equal(paidAgain.status, 201);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM customer_ledger WHERE customer_id = 'cust-pay' AND entry_type = 'PAYMENT'"), 1);
    const payAgain = await postJson(base, payPath, termB.token, 'pay-2', payBody);
    assert.equal(payAgain.status, 400);
    assert.match(String(payAgain.body.error), /no outstanding balance/i);

    // Void on B, with manager PIN checked on the server.
    const voidSale = await postJson(base, '/api/v1/sales', termB.token, 'void-sale', saleBody(user, item.id, 1, item.selling_price_minor));
    assert.equal(voidSale.status, 201);
    const stockAfterSale = stockOf(db, item.id);
    const voidPath = `/api/v1/sales/${voidSale.body.order.order.id}/void`;
    const voidBad = await postJson(base, voidPath, termB.token, 'void-bad', { manager_pin: '1111', reason: 'Wrong' });
    assert.equal(voidBad.status, 400);
    assert.match(String(voidBad.body.error), /Manager PIN required/i);
    const voidOk = await postJson(base, voidPath, termB.token, 'void-1', { manager_pin: '1234', reason: 'Customer changed mind' });
    assert.equal(voidOk.status, 200);
    assert.equal(voidOk.body.order.order.status, 'VOIDED');
    assert.equal(voidOk.body.terminal_id, termB.id);
    assert.equal(stockOf(db, item.id), stockAfterSale + 1);
    const voidReplay = await postJson(base, voidPath, termB.token, 'void-1', { manager_pin: '1234', reason: 'Customer changed mind' });
    assert.equal(voidReplay.status, 200);
    assert.equal(voidReplay.body.order.order.id, voidSale.body.order.order.id);
    const voidNewKey = await postJson(base, voidPath, termB.token, 'void-2', { manager_pin: '1234', reason: 'Again' });
    assert.equal(voidNewKey.status, 400);
    assert.match(String(voidNewKey.body.error), /already voided/i);

    // Shift ownership and close on the server.
    const wrongTerminalReport = await getJson(base, `/api/v1/shifts/${shiftA.body.shift.id}/z-report`, termB.token);
    assert.equal(wrongTerminalReport.body.zreport, undefined);
    assert.equal(wrongTerminalReport.status, 403);
    const wrongClose = await postJson(base, `/api/v1/shifts/${shiftA.body.shift.id}/close`, termB.token, 'close-wrong', {
      user_id: user,
      counted_cash_minor: 0,
      counted_float_minor: 0,
    });
    assert.equal(wrongClose.status, 409);
    assert.match(String(wrongClose.body.error), /another terminal/i);

    const activeA = await getJson(base, '/api/v1/shifts/active', termA.token);
    assert.equal(activeA.body.shift.id, shiftA.body.shift.id);
    const reportA = await getJson(base, `/api/v1/shifts/${shiftA.body.shift.id}/z-report`, termA.token);
    assert.equal(reportA.status, 200);
    assert.equal(reportA.body.zreport.shift.id, shiftA.body.shift.id);

    const closePath = `/api/v1/shifts/${shiftA.body.shift.id}/close`;
    const closeBody = { user_id: user, counted_cash_minor: 0, counted_float_minor: 0 };
    const closed = await postJson(base, closePath, termA.token, 'close-a', closeBody);
    assert.equal(closed.status, 200);
    assert.equal(closed.body.zreport.shift.status, 'CLOSED');
    const closeReplay = await postJson(base, closePath, termA.token, 'close-a', closeBody);
    assert.equal(closeReplay.status, 200);
    assert.equal(closeReplay.body.zreport.shift.status, 'CLOSED');
    const closeNew = await postJson(base, closePath, termA.token, 'close-a-2', closeBody);
    assert.equal(closeNew.status, 400);
    assert.match(String(closeNew.body.error), /already closed/i);
    assert.equal((await getJson(base, '/api/v1/shifts/active', termA.token)).body.shift, null);

    // Terminal attribution is in the audit log for every routed operation.
    const operations = db
      .prepare("SELECT DISTINCT operation, terminal_id FROM business_transactions WHERE status = 'SUCCEEDED'")
      .all() as Array<{ operation: string; terminal_id: string }>;
    const terminalsByOperation = new Map<string, Set<string>>();
    for (const row of operations) {
      const set = terminalsByOperation.get(row.operation) ?? new Set<string>();
      set.add(row.terminal_id);
      terminalsByOperation.set(row.operation, set);
    }
    assert.ok(terminalsByOperation.get('SALE_CREATE')?.has(termA.id));
    assert.ok(terminalsByOperation.get('SALE_CREATE')?.has(termB.id));
    assert.ok(terminalsByOperation.get('SALE_RETURN')?.has(termA.id));
    assert.ok(terminalsByOperation.get('STOCK_MOVEMENT')?.has(termA.id));
    assert.ok(terminalsByOperation.get('CUSTOMER_PAYMENT')?.has(termB.id));
    assert.ok(terminalsByOperation.get('SALE_VOID')?.has(termB.id));
    assert.ok(terminalsByOperation.get('SHIFT_CLOSE')?.has(termA.id));
  } finally {
    await server.close();
  }
  teardown(dir, db);
});

test('client routing sends till operations to the server and gives a clear message when the server is unreachable', async () => {
  const { dir, db } = setupDb();
  const item = stockItem(db);
  const user = managerId(db);
  setStock(db, item.id, 10);
  const { server, base, profile } = await startServer(db, 'PAIR1234');
  const ctl = require('../electron/localServer/localServerController') as typeof import('../electron/localServer/localServerController');
  const localClient = require('../electron/localServer/localClient') as typeof import('../electron/localServer/localClient');
  const repo = require('../electron/db/repositories') as any;
  try {
    assert.equal(localClient.isClientRoutingEnabled(), false);
    assert.equal(ctl.getLocalClientConfig().registered, false);
    assert.throws(() => ctl.setLocalClientRouting(true), /Register this terminal/i);

    const registered = await ctl.registerWithLocalServer({
      url: base,
      business_id: profile.business_id,
      pairing_code: 'PAIR1234',
      terminal_name: 'TILL-01',
    });
    assert.equal(registered.ok, true);
    const clientCfg = ctl.getLocalClientConfig();
    assert.equal(clientCfg.registered, true);
    assert.equal(clientCfg.route_transactions, false);
    assert.equal(localClient.isClientRoutingEnabled(), false);
    assert.equal(ctl.setLocalClientRouting(true).route_transactions, true);
    assert.equal(localClient.isClientRoutingEnabled(), true);

    const shift = await localClient.openShift(user, 0);
    assert.equal(shift.terminal_id, clientCfg.terminal_id);
    const order = await localClient.completeCheckout(
      saleBody(user, item.id, 1, item.selling_price_minor) as any
    );
    assert.equal(order.order.terminal_id, clientCfg.terminal_id);
    assert.equal(stockOf(db, item.id), 9);
    const detail = await localClient.getOrderDetail(order.order.id);
    assert.equal(detail?.order.id, order.order.id);
    const orders = await localClient.listOrders('ALL');
    assert.ok(orders.some((o: any) => o.id === order.order.id));

    const adjusted = await localClient.adjustStock(
      { item_id: item.id, user_id: user, movement_type: 'ADJUSTMENT', qty_delta: 2, notes: 'Client restock' },
      '1234'
    );
    assert.equal(adjusted.stock_qty, 11);
    const history = await localClient.getZReportPreview(shift.id);
    assert.equal(history.shift.id, shift.id);

    const audit = db
      .prepare("SELECT operation, terminal_id FROM business_transactions WHERE status = 'SUCCEEDED' ORDER BY created_at, rowid")
      .all() as Array<{ operation: string; terminal_id: string }>;
    assert.ok(audit.some((row) => row.operation === 'SALE_CREATE' && row.terminal_id === clientCfg.terminal_id));
    assert.ok(audit.some((row) => row.operation === 'STOCK_MOVEMENT' && row.terminal_id === clientCfg.terminal_id));

    // Switching routing off returns to the local database path.
    assert.equal(ctl.setLocalClientRouting(false).route_transactions, false);
    assert.equal(localClient.isClientRoutingEnabled(), false);
    const localOrder = repo.completeCheckout(saleBody(user, item.id, 1, item.selling_price_minor));
    assert.ok(localOrder.order.id);
    assert.equal(stockOf(db, item.id), 10);

    // With routing on and the server down, the till reports a clear state and does not save.
    ctl.setLocalClientRouting(true);
    await server.close();
    await assert.rejects(() => localClient.getActiveShift(), /Cannot reach the business server/);
    await assert.rejects(
      () => localClient.completeCheckout(saleBody(user, item.id, 1, item.selling_price_minor) as any),
      /Cannot reach the business server/
    );
    assert.equal(stockOf(db, item.id), 10);
  } finally {
    await server.close();
  }
  teardown(dir, db);
});
