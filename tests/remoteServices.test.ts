import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-remote-'));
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

function stockItem(db: Database.Database) {
  return db
    .prepare(
      "SELECT id, selling_price_minor FROM catalog_items WHERE item_type = 'STOCKED' AND is_active = 1 ORDER BY stock_qty DESC LIMIT 1"
    )
    .get() as { id: string; selling_price_minor: number };
}

test('local sales, refunds and reports work with remote services off and send nothing', async () => {
  const { dir, db } = setupDb();
  const repo = require('../electron/db/repositories') as any;
  const remote = require('../electron/remote/remoteServices') as any;
  const syncWorker = require('../electron/sync/syncWorker') as any;
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Remote call must not happen while remote services are off.');
  }) as typeof fetch;
  try {
    const status = remote.getRemoteServicesStatus();
    assert.equal(status.remote_enabled, false);
    assert.equal(status.features.length, 4);
    const cloud = status.features.find((f: any) => f.id === 'cloud_sync');
    assert.equal(cloud.state, 'NOT_CONFIGURED');
    assert.equal(cloud.state_label, 'Not configured');
    assert.equal(cloud.implemented, true);
    assert.deepEqual(cloud.data_sent.length > 0, true);
    for (const id of ['offsite_backup', 'remote_reporting', 'support_access']) {
      const f = status.features.find((x: any) => x.id === id);
      assert.equal(f.state, 'UNAVAILABLE');
      assert.equal(f.state_label, 'Not available yet');
      assert.equal(f.implemented, false);
      assert.equal(f.configured, false);
    }

    const user = repo.verifyUserPin('1234');
    const item = stockItem(db);
    repo.openShift(user.id, 0);

    const sale = repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
      payments: [{ payment_method: 'CASH', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor }],
    });
    assert.equal(sale.order.status, 'COMPLETED');
    const ret = repo.processReturn({
      original_order_id: sale.order.id,
      user_id: user.id,
      manager_pin: '1234',
      refund_method: 'CASH',
      items: [{ order_item_id: sale.items[0].id, quantity: 1 }],
    });
    assert.equal(ret.return.status, 'COMPLETED');
    const shift = db.prepare('SELECT id FROM shifts WHERE status = ?').get('OPEN') as { id: string };
    const zreport = repo.getZReportPreview(shift.id);
    assert.equal(zreport.order_count, 1);
    assert.ok(zreport.gross_sales_minor > 0);
    assert.ok(zreport.cash_refunds_minor > 0);

    // Events stay in the local outbox. Nothing was sent to a remote server.
    const pending = (db.prepare("SELECT COUNT(*) AS c FROM sync_outbox WHERE sync_status = 'PENDING'").get() as { c: number }).c;
    assert.ok(pending > 0);
    assert.equal(fetchCalls, 0);

    // A saved but switched-off remote endpoint also sends nothing, even on manual sync.
    remote.setSyncConfig({ enabled: false, url: `http://127.0.0.1:${await freePort()}`, token: '' });
    const offStatus = remote.getRemoteServicesStatus().features.find((f: any) => f.id === 'cloud_sync');
    assert.equal(offStatus.state, 'DISABLED');
    assert.equal(offStatus.state_label, 'Off');
    const manual = await syncWorker.syncNow();
    assert.equal(manual.enabled, false);
    assert.equal(fetchCalls, 0);

    // The background worker does not call fetch when cloud sync is off.
    syncWorker.startSyncWorker();
    await new Promise((resolve) => setTimeout(resolve, 120));
    syncWorker.stopSyncWorker();
    assert.equal(fetchCalls, 0);
  } finally {
    syncWorker.stopSyncWorker();
    globalThis.fetch = originalFetch;
    teardown(dir, db);
  }
});

test('remote connection failure does not block checkout, refunds or local reports', async () => {
  const { dir, db } = setupDb();
  const repo = require('../electron/db/repositories') as any;
  const remote = require('../electron/remote/remoteServices') as any;
  const syncWorker = require('../electron/sync/syncWorker') as any;
  try {
    const user = repo.verifyUserPin('1234');
    const item = stockItem(db);
    repo.openShift(user.id, 0);

    // Queue an event before the remote endpoint is switched on.
    const first = repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
      payments: [{ payment_method: 'CASH', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor }],
    });
    assert.equal(first.order.status, 'COMPLETED');

    const deadPort = await freePort();
    remote.setSyncConfig({ enabled: true, url: `http://127.0.0.1:${deadPort}`, token: 'local-test-token' });
    const synced = await syncWorker.syncNow();
    assert.equal(synced.enabled, true);
    assert.ok(synced.last_error, 'push error should be recorded');
    assert.ok(synced.last_pull_error, 'pull error should be recorded');
    assert.ok(synced.pending > 0);
    assert.equal(synced.dead_letter, 0);

    // Local trading and reports continue while the remote endpoint is down.
    const started = Date.now();
    const second = repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
      payments: [{ payment_method: 'CASH', amount_minor: item.selling_price_minor, tendered_minor: item.selling_price_minor }],
    });
    assert.equal(second.order.status, 'COMPLETED');
    const ret = repo.processReturn({
      original_order_id: second.order.id,
      user_id: user.id,
      manager_pin: '1234',
      refund_method: 'CASH',
      items: [{ order_item_id: second.items[0].id, quantity: 1 }],
    });
    assert.equal(ret.return.status, 'COMPLETED');
    const shift = db.prepare('SELECT id FROM shifts WHERE status = ?').get('OPEN') as { id: string };
    const zreport = repo.getZReportPreview(shift.id);
    assert.equal(zreport.order_count, 2);
    assert.ok(Date.now() - started < 5000);
  } finally {
    syncWorker.stopSyncWorker();
    teardown(dir, db);
  }
});

test('remote service config is separate from the LAN server, validated for secure use, and old sync config is read', () => {
  const { dir, db } = setupDb();
  const remote = require('../electron/remote/remoteServices') as any;
  const localServer = require('../electron/localServer/localServerController') as any;
  const { setSetting } = require('../electron/db/settings') as any;
  try {
    assert.throws(() => remote.setSyncConfig({ enabled: true, url: 'not a url', token: '' }), /not valid/);
    assert.throws(() => remote.setSyncConfig({ enabled: true, url: 'ftp://pos.example.com', token: '' }), /http/);
    assert.throws(() => remote.setSyncConfig({ enabled: true, url: 'http://pos.example.com', token: 'x' }), /https/);
    assert.throws(() => remote.setSyncConfig({ enabled: true, url: 'https://pos.example.com', token: '' }), /access token/);
    assert.throws(
      () => remote.setSyncConfig({ enabled: true, url: 'https://192.168.1.10:8787', token: '' }),
      /access token/
    );

    const saved = remote.setSyncConfig({ enabled: true, url: 'https://pos.example.com/', token: 'secret-token' });
    assert.deepEqual(saved, { enabled: true, url: 'https://pos.example.com', token: 'secret-token' });
    const status = remote.getRemoteServicesStatus();
    assert.equal(status.remote_enabled, true);
    const cloud = status.features.find((f: any) => f.id === 'cloud_sync');
    assert.equal(cloud.state, 'ENABLED');
    assert.equal(cloud.state_label, 'On');
    assert.equal(cloud.endpoint, 'https://pos.example.com');
    // Status shown in the UI and IPC never includes the access token.
    assert.equal(JSON.stringify(status).includes('secret-token'), false);

    // Turning cloud sync off turns remote traffic off.
    remote.setSyncConfig({ enabled: false, url: 'https://pos.example.com', token: 'secret-token' });
    assert.equal(remote.isCloudSyncEnabled(), false);
    assert.equal(remote.getRemoteServicesStatus().features.find((f: any) => f.id === 'cloud_sync').state, 'DISABLED');

    // Features that are not built cannot be enabled, so no data is sent for them.
    assert.throws(
      () => remote.setRemoteFeatureConfig('offsite_backup', { enabled: true, endpoint: 'https://backup.example.com', token: 'x' }),
      /not available/
    );
    assert.throws(
      () => remote.setRemoteFeatureConfig('remote_reporting', { enabled: true, endpoint: 'https://reports.example.com', token: 'x' }),
      /not available/
    );
    const after = remote.setRemoteFeatureConfig('support_access', { enabled: false, endpoint: '', token: '' });
    assert.equal(after.features.offsite_backup.enabled, false);
    assert.equal(
      remote.getRemoteServicesStatus().features.find((f: any) => f.id === 'offsite_backup').state_label,
      'Not available yet'
    );

    // Remote config does not change the local LAN business server config.
    const localCfg = localServer.getLocalServerConfig();
    assert.equal(localCfg.enabled, false);
    assert.equal(localCfg.host, '0.0.0.0');
    assert.equal(localCfg.port, 8788);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM app_settings WHERE key = 'local_server_config'").get() as { c: number }).c,
      0
    );

    // Old sync_config settings from before this change are still read.
    db.prepare("DELETE FROM app_settings WHERE key = 'remote_services_config'").run();
    setSetting('sync_config', JSON.stringify({ enabled: true, url: 'http://127.0.0.1:8787', token: 'abc' }));
    assert.deepEqual(remote.getSyncConfig(), { enabled: true, url: 'http://127.0.0.1:8787', token: 'abc' });
    assert.equal(remote.getRemoteServicesStatus().features.find((f: any) => f.id === 'cloud_sync').state, 'ENABLED');
  } finally {
    teardown(dir, db);
  }
});
