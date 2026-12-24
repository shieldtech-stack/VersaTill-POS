import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

interface CloudHandle {
  url: string;
  token: string;
  stop: () => Promise<void>;
  output: () => string;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function startCloud(dbPath: string, port: number, token: string): Promise<CloudHandle> {
  let output = '';
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      CLOUD_DB_PATH: dbPath,
      CLOUD_PORT: String(port),
      HOST: '127.0.0.1',
      SYNC_TOKEN: token,
      PORTAL_PASSWORD: 'owner123',
      NODE_OPTIONS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  proc.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`Cloud server exited early. Output: ${output}`);
    try {
      const res = await fetch(`${url}/api/v1/portal/session`);
      if (res.ok) break;
    } catch {
      // not ready yet
    }
    if (Date.now() > deadline) throw new Error(`Cloud server did not start. Output: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    url,
    token,
    output: () => output,
    stop: () =>
      new Promise<void>((resolve) => {
        if (proc.exitCode !== null) return resolve();
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        proc.once('exit', finish);
        proc.kill();
        setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // already gone
          }
          finish();
        }, 3000).unref?.();
      }),
  };
}

interface PushEvent {
  event_id: string;
  aggregate_type: string;
  aggregate_id: string;
  operation?: string;
  payload: unknown;
  created_at?: string;
}

async function pushEvents(cloud: CloudHandle, terminal: string, events: PushEvent[]) {
  const res = await fetch(`${cloud.url}/api/v1/sync/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cloud.token}` },
    body: JSON.stringify({
      terminal,
      sent_at: new Date().toISOString(),
      events: events.map((ev) => ({
        operation: 'INSERT',
        created_at: new Date().toISOString(),
        ...ev,
      })),
    }),
  });
  const body = (await res.json().catch(() => null)) as any;
  return { status: res.status, body };
}

async function syncRequest(cloud: CloudHandle, method: string, pathName: string, body?: unknown) {
  const res = await fetch(`${cloud.url}${pathName}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cloud.token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const parsed = (await res.json().catch(() => null)) as any;
  return { status: res.status, body: parsed };
}

function cloudDb(dbPath: string): Database.Database {
  return new Database(dbPath);
}

test('cloud ledger events reconcile concurrent credit and payment events and ignore snapshot balances', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cloud-ledger-'));
  const dbPath = path.join(dir, 'cloud.db');
  const port = await freePort();
  const token = 'ledger-test-token';
  let cloud = await startCloud(dbPath, port, token);
  let db: Database.Database | null = null;
  try {
    // Customer profile event.
    const profileEvent = await pushEvents(cloud, 'TILL-A', [
      {
        event_id: 'ev-profile-1',
        aggregate_type: 'CUSTOMER',
        aggregate_id: 'c1',
        payload: {
          id: 'c1',
          customer_code: 'C-1',
          full_name: 'Ledger Customer',
          phone: '0700000000',
          credit_limit_minor: 50000,
          credit_balance_minor: 0,
          is_active: 1,
        },
      },
    ]);
    assert.equal(profileEvent.status, 200);
    assert.equal(profileEvent.body.accepted, 1);

    // Two terminals push a credit sale and a payment at the same time.
    const now = new Date().toISOString();
    const [credit, payment] = await Promise.all([
      pushEvents(cloud, 'TILL-A', [
        {
          event_id: 'ev-ledger-credit',
          aggregate_type: 'CUSTOMER_LEDGER',
          aggregate_id: 'c1',
          payload: {
            id: 'led-1',
            customer_id: 'c1',
            customer_name: 'Ledger Customer',
            entry_type: 'CREDIT_SALE',
            amount_minor: 10000,
            reference_id: 'ord-1',
            user_id: 'u1',
            notes: 'Credit sale',
            created_at: now,
          },
        },
      ]),
      pushEvents(cloud, 'TILL-B', [
        {
          event_id: 'ev-ledger-payment',
          aggregate_type: 'CUSTOMER_LEDGER',
          aggregate_id: 'c1',
          payload: {
            id: 'led-2',
            customer_id: 'c1',
            entry_type: 'PAYMENT',
            amount_minor: -4000,
            reference_code: 'MPESA1',
            payment_method: 'MPESA',
            user_id: 'u1',
            notes: 'Payment',
            created_at: now,
          },
        },
      ]),
    ]);
    assert.equal(credit.status, 200);
    assert.equal(payment.status, 200);

    db = cloudDb(dbPath);
    const balance = () =>
      (
        db!.prepare('SELECT credit_balance_minor AS b FROM customers WHERE id = ?').get('c1') as { b: number }
      ).b;
    const ledgerSum = () =>
      (
        db!
          .prepare("SELECT COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger_events WHERE customer_id = 'c1'")
          .get() as { s: number }
      ).s;
    assert.equal(balance(), 6000);
    assert.equal(ledgerSum(), 6000);

    // A stale full-balance snapshot cannot overwrite the ledger-derived balance.
    const staleSnapshot = await pushEvents(cloud, 'TILL-A', [
      {
        event_id: 'ev-profile-stale',
        aggregate_type: 'CUSTOMER',
        aggregate_id: 'c1',
        payload: {
          id: 'c1',
          customer_code: 'C-1',
          full_name: 'Ledger Customer',
          phone: '0799999999',
          credit_limit_minor: 60000,
          credit_balance_minor: 10000,
          is_active: 1,
        },
      },
    ]);
    assert.equal(staleSnapshot.status, 200);
    assert.equal(balance(), 6000);
    const profileRow = db.prepare('SELECT phone, credit_limit_minor FROM customers WHERE id = ?').get('c1') as {
      phone: string;
      credit_limit_minor: number;
    };
    assert.equal(profileRow.phone, '0799999999');
    assert.equal(profileRow.credit_limit_minor, 60000);

    // The same ledger entry sent with a new event id does not change the balance twice.
    const duplicateLedger = await pushEvents(cloud, 'TILL-A', [
      {
        event_id: 'ev-ledger-credit-dup',
        aggregate_type: 'CUSTOMER_LEDGER',
        aggregate_id: 'c1',
        payload: {
          id: 'led-1',
          customer_id: 'c1',
          entry_type: 'CREDIT_SALE',
          amount_minor: 10000,
          reference_id: 'ord-1',
          user_id: 'u1',
          created_at: now,
        },
      },
    ]);
    assert.equal(duplicateLedger.status, 200);
    assert.equal(balance(), 6000);
    assert.equal(ledgerSum(), 6000);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM customer_ledger_events WHERE customer_id = 'c1'").get() as { c: number }).c,
      2
    );

    // Out-of-order events: payment first, then the credit sale.
    await pushEvents(cloud, 'TILL-B', [
      {
        event_id: 'ev-c2-payment',
        aggregate_type: 'CUSTOMER_LEDGER',
        aggregate_id: 'c2',
        payload: {
          id: 'led-c2-1',
          customer_id: 'c2',
          customer_name: 'Out Of Order',
          entry_type: 'PAYMENT',
          amount_minor: -3000,
          user_id: 'u1',
          created_at: now,
        },
      },
    ]);
    const balanceC2 = () =>
      (
        db!.prepare('SELECT credit_balance_minor AS b FROM customers WHERE id = ?').get('c2') as { b: number }
      ).b;
    assert.equal(balanceC2(), -3000);
    await pushEvents(cloud, 'TILL-A', [
      {
        event_id: 'ev-c2-credit',
        aggregate_type: 'CUSTOMER_LEDGER',
        aggregate_id: 'c2',
        payload: {
          id: 'led-c2-2',
          customer_id: 'c2',
          entry_type: 'CREDIT_SALE',
          amount_minor: 5000,
          user_id: 'u1',
          created_at: now,
        },
      },
    ]);
    assert.equal(balanceC2(), 2000);

    // The portal debtors view shows the ledger-derived balances.
    const login = await fetch(`${cloud.url}/api/v1/portal/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'owner123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(cookie);
    const debtorsRes = await fetch(`${cloud.url}/api/v1/portal/debtors`, { headers: { cookie } });
    assert.equal(debtorsRes.status, 200);
    const debtors = (await debtorsRes.json()) as any[];
    assert.equal(debtors.find((d) => d.id === 'c1').credit_balance_minor, 6000);

    // Restart: the balance stays rebuildable from stored ledger events.
    db.close();
    db = null;
    await cloud.stop();
    cloud = await startCloud(dbPath, port, token);
    db = cloudDb(dbPath);
    assert.equal(balance(), 6000);
    assert.equal(ledgerSum(), 6000);
    const replay = await pushEvents(cloud, 'TILL-A', [
      {
        event_id: 'ev-after-restart',
        aggregate_type: 'CUSTOMER_LEDGER',
        aggregate_id: 'c1',
        payload: {
          id: 'led-2',
          customer_id: 'c1',
          entry_type: 'PAYMENT',
          amount_minor: -4000,
          user_id: 'u1',
          created_at: now,
        },
      },
    ]);
    assert.equal(replay.status, 200);
    assert.equal(balance(), 6000);
  } finally {
    db?.close();
    await cloud.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloud stock events are idempotent and negative-stock conflicts can be listed and resolved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cloud-stock-'));
  const dbPath = path.join(dir, 'cloud.db');
  const port = await freePort();
  const token = 'stock-test-token';
  let cloud = await startCloud(dbPath, port, token);
  let db: Database.Database | null = null;
  try {
    const created = await pushEvents(cloud, 'TILL-A', [
      {
        event_id: 'ev-item-1',
        aggregate_type: 'CATALOG_ITEM',
        aggregate_id: 'item-1',
        payload: {
          id: 'item-1',
          sku: 'SKU-1',
          name: 'Item 1',
          item_type: 'STOCKED',
          vertical_scope: 'ALL',
          selling_price_minor: 1000,
          tax_rate_bps: 0,
          stock_qty: 5,
          reorder_level: 1,
          printer_route: 'RECEIPT',
          is_active: 1,
        },
      },
    ]);
    assert.equal(created.status, 200);

    const move = (eventId: string, terminal: string, movementId: string, delta: number) =>
      pushEvents(cloud, terminal, [
        {
          event_id: eventId,
          aggregate_type: 'STOCK_MOVEMENT',
          aggregate_id: 'item-1',
          payload: { id: movementId, item_id: 'item-1', qty_delta: delta, movement_type: 'SALE_OUT' },
        },
      ]);

    const first = await move('ev-m1', 'TILL-A', 'mv-1', -2);
    assert.equal(first.status, 200);

    db = cloudDb(dbPath);
    const stock = () =>
      (db!.prepare('SELECT stock_qty AS q FROM catalog_items WHERE id = ?').get('item-1') as { q: number }).q;
    assert.equal(stock(), 3);

    // Same event id, then same movement id with a new event id: stock changes once.
    const dupEvent = await move('ev-m1', 'TILL-A', 'mv-1', -2);
    assert.equal(dupEvent.status, 200);
    assert.equal(dupEvent.body.duplicates, 1);
    assert.equal(stock(), 3);
    const dupMovement = await move('ev-m1b', 'TILL-A', 'mv-1', -2);
    assert.equal(dupMovement.status, 200);
    assert.equal(stock(), 3);

    // A movement that would make stock negative is held as an OPEN conflict.
    const conflictPush = await move('ev-m2', 'TILL-B', 'mv-2', -5);
    assert.equal(conflictPush.status, 200);
    assert.ok(conflictPush.body.conflicts >= 1);
    assert.equal(stock(), 3);

    const retryConflict = await move('ev-m2b', 'TILL-B', 'mv-2', -5);
    assert.equal(retryConflict.status, 200);
    assert.equal(stock(), 3);

    const unauth = await fetch(`${cloud.url}/api/v1/sync/conflicts`);
    assert.equal(unauth.status, 401);
    const badStatus = await syncRequest(cloud, 'GET', '/api/v1/sync/conflicts?status=NOPE');
    assert.equal(badStatus.status, 400);

    const listed = await syncRequest(cloud, 'GET', '/api/v1/sync/conflicts?status=OPEN');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.conflicts.length, 1);
    const conflict = listed.body.conflicts[0];
    assert.equal(conflict.movement_id, 'mv-2');
    assert.equal(conflict.item_id, 'item-1');
    assert.equal(conflict.qty_delta, -5);
    assert.equal(conflict.stock_before, 3);
    assert.equal(conflict.status, 'OPEN');

    // A late receipt arrives, then the conflict is applied (stock reconciles: 3 + 10 - 5 = 8).
    await move('ev-m3', 'TILL-A', 'mv-3', 10);
    assert.equal(stock(), 13);
    const badResolution = await syncRequest(cloud, 'POST', `/api/v1/sync/conflicts/${conflict.id}/resolve`, {
      resolution: 'MAYBE',
    });
    assert.equal(badResolution.status, 400);
    const applied = await syncRequest(cloud, 'POST', `/api/v1/sync/conflicts/${conflict.id}/resolve`, {
      resolution: 'APPLY',
      note: 'Receipt arrived',
    });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.conflict.status, 'RESOLVED');
    assert.equal(applied.body.conflict.resolution, 'APPLY');
    assert.equal(stock(), 8);
    const applyAgain = await syncRequest(cloud, 'POST', `/api/v1/sync/conflicts/${conflict.id}/resolve`, {
      resolution: 'APPLY',
    });
    assert.equal(applyAgain.status, 409);
    const replayApplied = await move('ev-m2c', 'TILL-B', 'mv-2', -5);
    assert.equal(replayApplied.status, 200);
    assert.equal(stock(), 8);

    // Dismiss a second conflict without changing stock.
    const secondConflictPush = await move('ev-m4', 'TILL-B', 'mv-4', -50);
    assert.ok(secondConflictPush.body.conflicts >= 1);
    const openList = await syncRequest(cloud, 'GET', '/api/v1/sync/conflicts?status=OPEN');
    assert.equal(openList.body.conflicts.length, 1);
    const secondConflict = openList.body.conflicts[0];
    assert.equal(secondConflict.movement_id, 'mv-4');
    const dismissed = await syncRequest(cloud, 'POST', `/api/v1/sync/conflicts/${secondConflict.id}/resolve`, {
      resolution: 'DISMISS',
    });
    assert.equal(dismissed.status, 200);
    assert.equal(dismissed.body.conflict.resolution, 'DISMISS');
    assert.equal(stock(), 8);

    // Restart: movement ids are rebuilt from stored events, so a replay still cannot apply twice.
    db.close();
    db = null;
    await cloud.stop();
    cloud = await startCloud(dbPath, port, token);
    db = cloudDb(dbPath);
    assert.equal(stock(), 8);
    await move('ev-m1-restart', 'TILL-A', 'mv-1', -2);
    await move('ev-m4-restart', 'TILL-B', 'mv-4', -50);
    assert.equal(stock(), 8);

    // After both conflicts are resolved, the push response reports no open conflicts.
    const clean = await move('ev-m5', 'TILL-A', 'mv-5', 1);
    assert.equal(clean.status, 200);
    assert.equal(clean.body.conflicts, 0);
    assert.equal(stock(), 9);
  } finally {
    db?.close();
    await cloud.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('till emits append-only ledger events, rebuilds the balance projection, and the cloud reconciles those events', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-till-ledger-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;

  const cloudDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-till-cloud-'));
  let cloud: CloudHandle | null = null;
  let cloudRead: Database.Database | null = null;
  try {
    const user = repo.verifyUserPin('1234');
    const item = db
      .prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type = 'STOCKED' AND is_active = 1 LIMIT 1")
      .get() as { id: string; selling_price_minor: number };
    const customer = repo.createCustomer({
      customer_code: 'LC-1',
      full_name: 'Local Ledger Customer',
      phone: '0711111111',
      credit_limit_minor: 100000,
    });
    repo.openShift(user.id, 0);

    const outbox = (type: string) =>
      db
        .prepare('SELECT aggregate_type, aggregate_id, payload_json FROM sync_outbox WHERE aggregate_type = ? ORDER BY seq')
        .all(type) as Array<{ aggregate_type: string; aggregate_id: string; payload_json: string }>;
    assert.equal(outbox('CUSTOMER').length, 1);

    // Credit sale emits one ledger event, not a balance snapshot.
    const saleAmount = item.selling_price_minor * 2;
    const sale = repo.completeCheckout({
      user_id: user.id,
      customer_id: customer.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 2, discount_minor: 0 }],
      payments: [{ payment_method: 'CREDIT', amount_minor: saleAmount, tendered_minor: saleAmount }],
    });
    assert.equal(outbox('CUSTOMER').length, 1);
    let ledgerEvents = outbox('CUSTOMER_LEDGER');
    assert.equal(ledgerEvents.length, 1);
    const creditPayload = JSON.parse(ledgerEvents[0].payload_json);
    assert.equal(creditPayload.entry_type, 'CREDIT_SALE');
    assert.equal(creditPayload.amount_minor, saleAmount);
    assert.equal(creditPayload.customer_id, customer.id);
    const ledgerRows = db
      .prepare('SELECT id FROM customer_ledger WHERE customer_id = ? ORDER BY created_at')
      .all(customer.id) as Array<{ id: string }>;
    assert.ok(ledgerRows.some((row) => row.id === creditPayload.id));

    // Payment emits a second ledger event, still with one customer profile event only.
    repo.recordCustomerPayment({
      customer_id: customer.id,
      user_id: user.id,
      amount_minor: item.selling_price_minor,
      payment_method: 'CASH',
    });
    assert.equal(outbox('CUSTOMER').length, 1);
    ledgerEvents = outbox('CUSTOMER_LEDGER');
    assert.equal(ledgerEvents.length, 2);
    const paymentPayload = JSON.parse(ledgerEvents[1].payload_json);
    assert.equal(paymentPayload.entry_type, 'PAYMENT');
    assert.equal(paymentPayload.amount_minor, -item.selling_price_minor);

    // A credit refund emits an adjustment event.
    const ret = repo.processReturn({
      original_order_id: sale.order.id,
      user_id: user.id,
      manager_pin: '1234',
      refund_method: 'CREDIT',
      items: [{ order_item_id: sale.items[0].id, quantity: 1 }],
    });
    assert.equal(ret.return.status, 'COMPLETED');
    assert.equal(outbox('CUSTOMER').length, 1);
    ledgerEvents = outbox('CUSTOMER_LEDGER');
    assert.equal(ledgerEvents.length, 3);
    const returnPayload = JSON.parse(ledgerEvents[2].payload_json);
    assert.equal(returnPayload.entry_type, 'ADJUSTMENT');
    assert.ok(returnPayload.amount_minor < 0);

    // Stock movement events carry the movement id that the cloud uses for dedupe.
    const stockEvent = db
      .prepare("SELECT payload_json FROM sync_outbox WHERE aggregate_type = 'STOCK_MOVEMENT' ORDER BY seq LIMIT 1")
      .get() as { payload_json: string };
    const stockPayload = JSON.parse(stockEvent.payload_json);
    assert.ok(stockPayload.id);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM stock_movements WHERE id = ?').get(stockPayload.id) as { c: number }).c,
      1
    );

    // Rebuilding the projection from ledger entries fixes a tampered stored balance.
    const ledgerSum = (
      db
        .prepare('SELECT COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger WHERE customer_id = ?')
        .get(customer.id) as { s: number }
    ).s;
    assert.equal(repo.getCustomerBalance(customer.id), ledgerSum);
    db.prepare('UPDATE customers SET credit_balance_minor = 123456 WHERE id = ?').run(customer.id);
    assert.deepEqual(repo.rebuildCustomerBalance(), { updated: 1 });
    assert.equal(
      (db.prepare('SELECT credit_balance_minor AS b FROM customers WHERE id = ?').get(customer.id) as { b: number }).b,
      ledgerSum
    );
    assert.deepEqual(repo.rebuildCustomerBalance(customer.id), { updated: 0 });

    // Push the local profile and ledger events to the cloud: the cloud balance matches.
    const port = await freePort();
    const token = 'till-ledger-token';
    cloud = await startCloud(path.join(cloudDir, 'cloud.db'), port, token);
    const profileEvents = outbox('CUSTOMER').map((row) => ({
      event_id: `ev-customer-${row.aggregate_id}`,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      payload: JSON.parse(row.payload_json),
    }));
    const ledgerOutbox = outbox('CUSTOMER_LEDGER').map((row, index) => ({
      event_id: `ev-ledger-${index}`,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      payload: JSON.parse(row.payload_json),
    }));
    const pushed = await pushEvents(cloud, 'TILL-01', [...profileEvents, ...ledgerOutbox]);
    assert.equal(pushed.status, 200);
    assert.equal(pushed.body.accepted, 4);

    cloudRead = cloudDb(path.join(cloudDir, 'cloud.db'));
    const cloudBalance = (
      cloudRead.prepare('SELECT credit_balance_minor AS b FROM customers WHERE id = ?').get(customer.id) as {
        b: number;
      }
    ).b;
    assert.equal(cloudBalance, ledgerSum);
    const cloudLedgerSum = (
      cloudRead
        .prepare('SELECT COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger_events WHERE customer_id = ?')
        .get(customer.id) as { s: number }
    ).s;
    assert.equal(cloudLedgerSum, ledgerSum);
  } finally {
    cloudRead?.close();
    if (cloud) await cloud.stop();
    try {
      db.close();
    } catch {
      // already closed
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cloudDir, { recursive: true, force: true });
  }
});
