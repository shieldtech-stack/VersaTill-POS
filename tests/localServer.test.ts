import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';
import { normalizeLocalServerConfig } from '../src/shared/rules';
import {
  LOCAL_SERVER_SERVICE,
  hashTerminalToken,
  normalizePairingCode,
  startBusinessServer,
} from '../electron/localServer/businessServer';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-localserver-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  return { dir, db, dbPath };
}

function teardown(dir: string, db: Database.Database) {
  try {
    db.close();
  } catch {
    // already closed
  }
  fs.rmSync(dir, { recursive: true, force: true });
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

function jsonHeaders(token?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

test('local server config validation', () => {
  assert.deepEqual(normalizeLocalServerConfig({}), {
    enabled: false,
    host: '0.0.0.0',
    port: 8788,
    enforce_stock: true,
  });
  assert.deepEqual(normalizeLocalServerConfig({ enabled: true, host: '192.168.1.20', port: 9000 }), {
    enabled: true,
    host: '192.168.1.20',
    port: 9000,
    enforce_stock: true,
  });
  assert.equal(normalizeLocalServerConfig({ enable_stock: false } as any).enforce_stock, true);
  assert.equal(normalizeLocalServerConfig({ enforce_stock: false }).enforce_stock, false);
  assert.throws(() => normalizeLocalServerConfig({ host: 'not a host' }), /valid IPv4/);
  assert.throws(() => normalizeLocalServerConfig({ port: 70000 }), /between 1024 and 65535/);
  assert.throws(() => normalizeLocalServerConfig({ port: 80 }), /between 1024 and 65535/);
  assert.equal(normalizePairingCode(' abcd-2345 '), 'ABCD2345');
});

test('local business server requires auth, registers terminals and serves ledger balances', async () => {
  const { dir, db } = setupDb();
  const profile = db.prepare('SELECT business_id, business_name FROM outlet_profile LIMIT 1').get() as {
    business_id: string;
    business_name: string;
  };
  const pairing = 'ABCD2345';
  const server = await startBusinessServer({
    db,
    host: '127.0.0.1',
    port: 0,
    getPairingCode: () => pairing,
  });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    // Public health check gives only service and business identity.
    const health = await fetch(`${base}/api/v1/health`);
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as Record<string, unknown>;
    assert.equal(healthBody.service, LOCAL_SERVER_SERVICE);
    assert.equal(healthBody.business_id, profile.business_id);
    assert.equal(healthBody.business_name, profile.business_name);

    // Protected operations reject missing, wrong and unregistered tokens.
    assert.equal((await fetch(`${base}/api/v1/customers`)).status, 401);
    assert.equal((await fetch(`${base}/api/v1/business`, { headers: jsonHeaders('not-a-token') })).status, 401);
    const wrongBusinessToken = 'other-business-token';
    db.prepare(
      `INSERT INTO business_terminals (id, business_id, terminal_name, token_hash, is_active, created_at)
       VALUES ('other-term', 'another-business', 'TILL-X', ?, 1, ?)`
    ).run(hashTerminalToken(wrongBusinessToken), new Date().toISOString());
    assert.equal(
      (await fetch(`${base}/api/v1/business`, { headers: jsonHeaders(wrongBusinessToken) })).status,
      401
    );

    // Registration checks terminal name, business ID and pairing code.
    const register = (body: Record<string, unknown>) =>
      fetch(`${base}/api/v1/terminals/register`, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(body),
      });
    assert.equal(
      (await register({ business_id: profile.business_id, pairing_code: pairing, terminal_name: ' ' })).status,
      400
    );
    assert.equal(
      (await register({ business_id: 'other-business', pairing_code: pairing, terminal_name: 'TILL-02' })).status,
      403
    );
    assert.equal(
      (await register({ business_id: profile.business_id, pairing_code: 'WRONG999', terminal_name: 'TILL-02' })).status,
      401
    );
    const badJson = await fetch(`${base}/api/v1/terminals/register`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: '{bad',
    });
    assert.equal(badJson.status, 400);

    const registered = await register({
      business_id: profile.business_id,
      pairing_code: 'abcd-2345',
      terminal_name: 'TILL-02',
    });
    assert.equal(registered.status, 201);
    const regBody = (await registered.json()) as Record<string, unknown>;
    assert.equal(regBody.business_id, profile.business_id);
    assert.equal(regBody.terminal_name, 'TILL-02');
    const token = String(regBody.api_token);
    assert.match(token, /^[a-f0-9]{64}$/);
    const stored = db
      .prepare('SELECT token_hash, last_seen_at FROM business_terminals WHERE id = ?')
      .get(regBody.terminal_id) as { token_hash: string; last_seen_at: string | null };
    assert.equal(stored.token_hash, hashTerminalToken(token));
    assert.notEqual(stored.token_hash, token);
    assert.equal(stored.last_seen_at, null);

    // Duplicate names are rejected; bad or missing data is not written.
    assert.equal(
      (await register({ business_id: profile.business_id, pairing_code: pairing, terminal_name: 'TILL-02' })).status,
      409
    );

    // Authenticated reads.
    const business = (await (await fetch(`${base}/api/v1/business`, { headers: jsonHeaders(token) })).json()) as any;
    assert.equal(business.business.business_id, profile.business_id);
    assert.deepEqual(business.business.capabilities, ['RETAIL']);

    const catalog = (await (await fetch(`${base}/api/v1/catalog`, { headers: jsonHeaders(token) })).json()) as any;
    assert.ok(catalog.items.length > 0);
    assert.equal('cost_price_minor' in catalog.items[0], false);

    const categories = (await (
      await fetch(`${base}/api/v1/categories`, { headers: jsonHeaders(token) })
    ).json()) as any;
    assert.ok(categories.categories.length > 0);

    // Customers: the API reports the ledger sum even when the stored snapshot is wrong.
    const userId = (db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO customers (id, customer_code, full_name, phone, credit_limit_minor, credit_balance_minor, is_active, created_at)
       VALUES ('cust-1', 'C-1', 'Ledger Customer', '0700000000', 100000, 999999, 1, ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, user_id, created_at)
       VALUES ('led-1', 'cust-1', 'CREDIT_SALE', 2500, ?, ?)`
    ).run(userId, now);
    db.prepare(
      `INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, user_id, created_at)
       VALUES ('led-2', 'cust-1', 'PAYMENT', -500, ?, ?)`
    ).run(userId, now);
    const customers = (await (await fetch(`${base}/api/v1/customers`, { headers: jsonHeaders(token) })).json()) as any;
    const ledgerCustomer = customers.customers.find((c: any) => c.id === 'cust-1');
    assert.ok(ledgerCustomer);
    assert.equal(ledgerCustomer.credit_balance_minor, 2000);

    // Orders: recent list with a bounded limit.
    db.prepare(
      `INSERT INTO shifts (id, terminal_name, opened_by_user_id, opening_float_minor, status, opened_at)
       VALUES ('shift-1', 'TILL-01', ?, 0, 'OPEN', ?)`
    ).run(userId, now);
    db.prepare(
      `INSERT INTO orders (id, shift_id, user_id, order_number, vertical_type, order_type, status,
                           grand_total_minor, amount_paid_minor, created_at)
       VALUES ('order-1', 'shift-1', ?, 'ORD-1', 'RETAIL', 'DIRECT_SALE', 'COMPLETED', 1000, 1000, ?)`
    ).run(userId, now);
    const orders = (await (await fetch(`${base}/api/v1/orders?limit=5`, { headers: jsonHeaders(token) })).json()) as any;
    assert.equal(orders.orders.length, 1);
    assert.equal(orders.orders[0].order_number, 'ORD-1');
    assert.equal((await fetch(`${base}/api/v1/orders?limit=1000`, { headers: jsonHeaders(token) })).status, 400);

    // Terminal list hides token hashes and records the last seen time.
    const terminals = (await (await fetch(`${base}/api/v1/terminals`, { headers: jsonHeaders(token) })).json()) as any;
    const self = terminals.terminals.find((t: any) => t.id === regBody.terminal_id);
    assert.ok(self);
    assert.equal('token_hash' in self, false);
    assert.ok(self.last_seen_at);
    assert.equal(terminals.current_terminal_id, regBody.terminal_id);

    // Unknown endpoint with a valid token is a clear 404.
    assert.equal((await fetch(`${base}/api/v1/not-a-route`, { headers: jsonHeaders(token) })).status, 404);

    // A revoked terminal cannot call the API.
    db.prepare('UPDATE business_terminals SET is_active = 0 WHERE id = ?').run(regBody.terminal_id);
    assert.equal((await fetch(`${base}/api/v1/business`, { headers: jsonHeaders(token) })).status, 401);
  } finally {
    await server.close();
  }
  await assert.rejects(fetch(`${base}/api/v1/health`));
  teardown(dir, db);
});

test('local business server keeps terminal registrations across a restart and the database stays sound', async () => {
  const { dir, db } = setupDb();
  const profile = db.prepare('SELECT business_id FROM outlet_profile LIMIT 1').get() as { business_id: string };
  const pairing = 'RESTART1';
  const options = { db, host: '127.0.0.1', port: 0, getPairingCode: () => pairing };

  const first = await startBusinessServer(options);
  const base = `http://127.0.0.1:${first.port}`;
  const reg = await fetch(`${base}/api/v1/terminals/register`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ business_id: profile.business_id, pairing_code: pairing, terminal_name: 'TILL-09' }),
  });
  assert.equal(reg.status, 201);
  const token = String(((await reg.json()) as Record<string, unknown>).api_token);
  await first.close();

  // Re-running migrations on the same database is safe and keeps registrations.
  runMigrations(db);
  const version = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
  assert.equal(version, 5);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS c FROM business_terminals').get() as { c: number }).c,
    1
  );

  const second = await startBusinessServer(options);
  try {
    const res = await fetch(`http://127.0.0.1:${second.port}/api/v1/business`, { headers: jsonHeaders(token) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.business.business_id, profile.business_id);
    const integrity = (db.pragma('integrity_check') as Array<{ integrity_check: string }>)[0];
    assert.equal(integrity.integrity_check, 'ok');
  } finally {
    await second.close();
  }
  teardown(dir, db);
});

test('a revoked terminal name can register again with a new token and the old token stays rejected', async () => {
  const { dir, db } = setupDb();
  const profile = db.prepare('SELECT business_id FROM outlet_profile LIMIT 1').get() as { business_id: string };
  const pairing = 'REPLACE1';
  const server = await startBusinessServer({
    db,
    host: '127.0.0.1',
    port: 0,
    getPairingCode: () => pairing,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const register = (name: string) =>
    fetch(`${base}/api/v1/terminals/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ business_id: profile.business_id, pairing_code: pairing, terminal_name: name }),
    });
  try {
    const first = await register('TILL-02');
    assert.equal(first.status, 201);
    const firstBody = (await first.json()) as any;
    const firstToken = String(firstBody.api_token);

    // An active name cannot register again.
    assert.equal((await register('TILL-02')).status, 409);

    // Revoke the terminal, then its token is rejected.
    db.prepare('UPDATE business_terminals SET is_active = 0 WHERE id = ?').run(firstBody.terminal_id);
    assert.equal(
      (await fetch(`${base}/api/v1/business`, { headers: { authorization: `Bearer ${firstToken}` } })).status,
      401
    );

    // Replacement: the revoked name registers again with a new id and a new token.
    const second = await register('TILL-02');
    assert.equal(second.status, 201);
    const secondBody = (await second.json()) as any;
    assert.equal(secondBody.terminal_name, 'TILL-02');
    assert.notEqual(secondBody.terminal_id, firstBody.terminal_id);
    assert.notEqual(secondBody.api_token, firstToken);

    // The old token stays rejected; the new token works.
    assert.equal(
      (await fetch(`${base}/api/v1/business`, { headers: { authorization: `Bearer ${firstToken}` } })).status,
      401
    );
    const ok = await fetch(`${base}/api/v1/business`, {
      headers: { authorization: `Bearer ${secondBody.api_token}` },
    });
    assert.equal(ok.status, 200);

    // The old row is kept as revoked, with its old token hash and a free name.
    const oldRow = db
      .prepare('SELECT terminal_name, is_active, token_hash FROM business_terminals WHERE id = ?')
      .get(firstBody.terminal_id) as { terminal_name: string; is_active: number; token_hash: string };
    assert.equal(oldRow.is_active, 0);
    assert.match(oldRow.terminal_name, /TILL-02 \(revoked /);
    assert.equal(oldRow.token_hash, hashTerminalToken(firstToken));
    const activeCount = (
      db
        .prepare("SELECT COUNT(*) AS c FROM business_terminals WHERE terminal_name = 'TILL-02' AND is_active = 1")
        .get() as { c: number }
    ).c;
    assert.equal(activeCount, 1);
  } finally {
    await server.close();
  }
  teardown(dir, db);
});

test('local server controller gates settings, reports start errors and connects a client terminal', async () => {
  const { dir, db } = setupDb();
  const ctl = require('../electron/localServer/localServerController') as typeof import('../electron/localServer/localServerController');
  try {
    assert.deepEqual(ctl.getLocalServerConfig(), {
      enabled: false,
      host: '0.0.0.0',
      port: 8788,
      enforce_stock: true,
    });
    assert.equal(ctl.getLocalServerStatus().running, false);

    const port = await freePort();
    // Cashier PIN cannot change server settings.
    await assert.rejects(
      () => ctl.setLocalServerConfig({ enabled: true, host: '127.0.0.1', port, enforce_stock: true }, '1111'),
      /Manager PIN required/
    );
    assert.equal(ctl.getLocalServerConfig().enabled, false);

    // An occupied port gives a clear error state, not a crash.
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', resolve));
    try {
      await ctl.setLocalServerConfig({ enabled: true, host: '127.0.0.1', port, enforce_stock: true }, '1234');
      const blocked = ctl.getLocalServerStatus();
      assert.equal(blocked.running, false);
      assert.match(blocked.last_error ?? '', /port is already in use/i);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }

    // Saving again starts the server and shows its address, business ID and pairing code.
    await ctl.setLocalServerConfig({ enabled: true, host: '127.0.0.1', port, enforce_stock: true }, '1234');
    const status = ctl.getLocalServerStatus();
    assert.equal(status.running, true);
    assert.equal(status.last_error, null);
    assert.deepEqual(status.urls, [`http://127.0.0.1:${port}`]);
    assert.match(status.pairing_code, /^[A-Z2-9]{8}$/);
    const base = `http://127.0.0.1:${port}`;

    // Unreachable address gives a clear failure message.
    const unreachable = await ctl.testLocalServerConnection({ url: 'http://127.0.0.1:1' });
    assert.equal(unreachable.ok, false);
    assert.match(unreachable.message, /Cannot reach/);

    // Health-only check works before registration and rejects a wrong business ID.
    const healthOnly = await ctl.testLocalServerConnection({ url: base, business_id: status.business_id });
    assert.equal(healthOnly.ok, true);
    assert.equal(healthOnly.terminal_id, null);
    const wrongBusiness = await ctl.testLocalServerConnection({ url: base, business_id: 'another-business' });
    assert.equal(wrongBusiness.ok, false);
    assert.match(wrongBusiness.message, /different business/);

    // Register a client terminal with a wrong code, then with the right code.
    const wrongCode = await ctl.registerWithLocalServer({
      url: base,
      business_id: status.business_id,
      pairing_code: 'ZZZZZZZZ',
      terminal_name: 'TILL-02',
    });
    assert.equal(wrongCode.ok, false);
    assert.match(wrongCode.message, /pairing code/i);

    const registered = await ctl.registerWithLocalServer({
      url: base,
      business_id: status.business_id,
      pairing_code: status.pairing_code,
      terminal_name: 'TILL-02',
    });
    assert.equal(registered.ok, true);
    assert.ok(registered.terminal_id);
    const terminals = ctl.listRegisteredTerminals();
    assert.equal(terminals.filter((t) => t.is_active === 1).length, 1);
    const terminalId = registered.terminal_id as string;

    // The registered client now passes the authenticated check.
    const connected = await ctl.testLocalServerConnection();
    assert.equal(connected.ok, true);
    assert.match(connected.message, /Connected to/);
    assert.equal(connected.terminal_id, terminalId);

    // Revoking needs a manager PIN and blocks the terminal.
    assert.throws(() => ctl.revokeBusinessTerminal(terminalId, '1111'), /Manager PIN required/);
    ctl.revokeBusinessTerminal(terminalId, '1234');
    const afterRevoke = await ctl.testLocalServerConnection();
    assert.equal(afterRevoke.ok, false);
    assert.match(afterRevoke.message, /not registered/i);

    // A new pairing code replaces the old one.
    const before = status.pairing_code;
    const rotated = await ctl.regenerateLocalServerPairingCode('1234');
    assert.notEqual(rotated.pairing_code, before);
  } finally {
    await ctl.stopLocalServer();
  }
  teardown(dir, db);
});
