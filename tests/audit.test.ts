import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-audit-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;
  return { dir, db, dbPath, repo };
}

function teardown(dir: string, db: Database.Database) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('switchVerticalPreset records an audit entry', () => {
  const { repo, dir, db } = setupDb();
  repo.switchVerticalPreset('RESTAURANT', undefined, '1234');
  const rows = repo.listAuditLog(50);
  assert.ok(rows.length >= 1);
  const entry = rows.find((r: any) => r.action === 'change the business preset');
  assert.ok(entry, 'audit entry for preset change');
  assert.equal(entry.permission, 'settings.manage');
  assert.ok(entry.actor_name, 'actor name recorded');
  teardown(dir, db);
});

test('updateBusinessProfile records an audit entry', () => {
  const { repo, dir, db } = setupDb();
  const profile = repo.getOutletProfile();
  repo.updateBusinessProfile({ business_name: profile.business_name, capabilities: profile.capabilities }, '1234');
  const rows = repo.listAuditLog(50);
  const entry = rows.find((r: any) => r.action === 'change the business profile');
  assert.ok(entry, 'audit entry for profile change');
  assert.equal(entry.entity_type, 'business_profile');
  teardown(dir, db);
});

test('adjustStock records an audit entry', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type = 'STOCKED' LIMIT 1").get() as { id: string };
  repo.openShift(user.id, 0);
  repo.adjustStock({ item_id: item.id, user_id: user.id, movement_type: 'ADJUSTMENT', qty_delta: 1 }, '1234');
  const rows = repo.listAuditLog(50);
  const entry = rows.find((r: any) => r.action === 'adjust stock');
  assert.ok(entry, 'audit entry for stock adjustment');
  assert.equal(entry.entity_type, 'catalog_item');
  assert.equal(entry.entity_id, item.id);
  teardown(dir, db);
});

test('voidOrder records an audit entry', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items LIMIT 1").get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  repo.voidOrder(detail.order.id, '1234', 'test void');
  const rows = repo.listAuditLog(50);
  const entry = rows.find((r: any) => r.action === 'void an order');
  assert.ok(entry, 'audit entry for void');
  assert.equal(entry.entity_type, 'order');
  assert.equal(entry.entity_id, detail.order.id);
  teardown(dir, db);
});

test('listAuditLog filters by actor', () => {
  const { repo, dir, db } = setupDb();
  repo.switchVerticalPreset('RETAIL', undefined, '1234');
  const manager = db.prepare("SELECT id FROM users WHERE role = 'MANAGER' LIMIT 1").get() as { id: string };
  const rows = repo.listAuditLog(50, manager.id);
  assert.ok(rows.length >= 1);
  for (const r of rows) assert.equal(r.actor_user_id, manager.id);
  teardown(dir, db);
});

test('failed PIN does not record an audit entry', () => {
  const { repo, dir, db } = setupDb();
  const before = repo.listAuditLog(50).length;
  assert.throws(() => repo.switchVerticalPreset('RESTAURANT', undefined, '9999'), /Manager PIN required/);
  const after = repo.listAuditLog(50).length;
  assert.equal(after, before);
  teardown(dir, db);
});
