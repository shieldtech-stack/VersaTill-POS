import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cap-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;
  const rules = require('../src/shared/rules') as any;
  return { dir, db, dbPath, repo, rules };
}

function teardown(dir: string, db: Database.Database) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('capability registry lists all capabilities', () => {
  const { rules, dir, db } = setupDb();
  const ids = rules.CAPABILITY_REGISTRY.map((c: any) => c.id);
  assert.ok(ids.includes('RETAIL'));
  assert.ok(ids.includes('ELECTRONICS'));
  assert.ok(ids.includes('CYBER'));
  teardown(dir, db);
});

test('normalizeBusinessConfig rejects capability with missing dependency', () => {
  const { rules, dir, db } = setupDb();
  assert.throws(
    () => rules.normalizeBusinessConfig({ capabilities: ['ELECTRONICS'] }),
    /requires RETAIL/i
  );
  teardown(dir, db);
});

test('normalizeBusinessConfig accepts capability with its dependency', () => {
  const { rules, dir, db } = setupDb();
  const cfg = rules.normalizeBusinessConfig({ capabilities: ['RETAIL', 'ELECTRONICS'] });
  assert.deepEqual(cfg.capabilities, ['RETAIL', 'ELECTRONICS']);
  teardown(dir, db);
});

test('normalizeBusinessConfig rejects unknown capability', () => {
  const { rules, dir, db } = setupDb();
  assert.throws(() => rules.normalizeBusinessConfig({ capabilities: ['NOPE'] }), /Unsupported business capability/);
  teardown(dir, db);
});

test('hasCapability and isCapabilityEnabled helpers work', () => {
  const { rules, dir, db } = setupDb();
  assert.equal(rules.hasCapability(['RETAIL', 'SERVICES'], 'SERVICES'), true);
  assert.equal(rules.hasCapability(['RETAIL'], 'SERVICES'), false);
  assert.equal(rules.isCapabilityEnabled({ capabilities: ['RETAIL'] }, 'RETAIL'), true);
  teardown(dir, db);
});

test('updateBusinessCapabilities rejects missing dependency', () => {
  const { repo, dir, db } = setupDb();
  assert.throws(
    () => repo.updateBusinessCapabilities(['ELECTRONICS'], '1234'),
    /requires RETAIL/i
  );
  teardown(dir, db);
});

test('updateBusinessCapabilities recomputes feature flags and preset', () => {
  const { repo, dir, db } = setupDb();
  const updated = repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  assert.deepEqual(updated.capabilities, ['RETAIL', 'RESTAURANT']);
  assert.equal(updated.vertical_preset, 'RETAIL');
  assert.equal(updated.feature_flags.enableKitchenTicket, true);
  assert.equal(updated.feature_flags.enableTableTags, true);
  teardown(dir, db);
});

test('switchVerticalPreset updates capabilities and feature flags', () => {
  const { repo, dir, db } = setupDb();
  const updated = repo.switchVerticalPreset('RESTAURANT', undefined, '1234');
  assert.equal(updated.vertical_preset, 'RESTAURANT');
  assert.deepEqual(updated.capabilities, ['RESTAURANT']);
  assert.equal(updated.feature_flags.enableKitchenTicket, true);
  assert.equal(updated.feature_flags.enableTableTags, true);
  teardown(dir, db);
});

test('updateBusinessCapabilities requires manager PIN', () => {
  const { repo, dir, db } = setupDb();
  assert.throws(() => repo.updateBusinessCapabilities(['RETAIL', 'SERVICES'], '1111'), /Manager PIN required/);
  teardown(dir, db);
});

test('adjustStock on batched item requires pharmacy capability', () => {
  const { repo, dir, db } = setupDb();
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type = 'BATCHED' LIMIT 1").get() as { id: string };
  const user = repo.verifyUserPin('1111');
  assert.throws(
    () => repo.adjustStock({ item_id: item.id, user_id: user.id, movement_type: 'ADJUSTMENT', qty_delta: 1 }, '1234'),
    /pharmacy capability is not enabled|Capability PHARMACY/i
  );
  teardown(dir, db);
});

test('createCatalogItem batched requires pharmacy capability', () => {
  const { repo, dir, db } = setupDb();
  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const input = {
    category_id: category.id,
    sku: 'CAP-BATCH-1',
    barcode: null,
    name: 'Batched item',
    generic_name: null,
    item_type: 'BATCHED',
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
  assert.throws(() => repo.createCatalogItem(input, '1234'), /pharmacy capability is not enabled|Capability PHARMACY/i);
  teardown(dir, db);
});

test('printKitchenTicket requires restaurant capability', async () => {
  // printing module uses getOutletProfile which reads db; ensure capability off
  const { dir, db } = setupDb();
  // seeded db is RETAIL capability, so should fail
  const printer = require('../electron/printing/printer') as any;
  // need an order id; create one
  const repo = require('../electron/db/repositories') as any;
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items LIMIT 1").get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const res = await printer.printKitchenTicket(detail.order.id, 'KITCHEN');
  assert.equal(res.ok, false);
  assert.match(res.error || '', /Restaurant capability/i);
  teardown(dir, db);
});

test('resolveCapabilityDependencies expands dependencies', () => {
  const { rules, dir, db } = setupDb();
  const out = rules.resolveCapabilityDependencies(['ELECTRONICS']);
  assert.ok(out.includes('RETAIL'));
  assert.ok(out.includes('ELECTRONICS'));
  teardown(dir, db);
});
