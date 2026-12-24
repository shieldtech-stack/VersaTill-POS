import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ser-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;
  repo.updateBusinessCapabilities(['RETAIL', 'ELECTRONICS'], '1234');
  return { dir, db, dbPath, repo };
}

function teardown(dir: string, db: Database.Database) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('create serialized item, add serial, sell, cannot sell twice, void restores', () => {
  const { repo, dir, db } = setupDb();
  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const user = repo.verifyUserPin('1111');
  const created = repo.createCatalogItem(
    {
      sku: 'SER-1',
      name: 'Serialized gadget',
      category_id: category.id,
      barcode: null,
      generic_name: null,
      item_type: 'STOCKED',
      vertical_scope: 'ALL',
      selling_price_minor: 1000,
      cost_price_minor: 500,
      tax_rate_bps: 0,
      stock_qty: 5,
      reorder_level: 1,
      printer_route: 'RECEIPT',
      is_controlled_drug: 0,
      service_duration_mins: null,
      is_serialized: 1,
      warranty_months: 12,
    },
    '1234'
  );
  assert.equal(created.is_serialized, 1);

  const serial = repo.createSerialUnit({ item_id: created.id, serial_number: 'SN001' }, '1234');
  assert.equal(serial.status, 'IN_STOCK');

  // Open a shift
  const shift = repo.openShift(user.id, 0);

  // Sell the serialized item with the serial
  const detail = repo.completeCheckout(
    {
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: created.id, quantity: 1, discount_minor: 0, serial_numbers: ['SN001'] }],
      payments: [{ payment_method: 'CASH', amount_minor: 1000, tendered_minor: 1000 }],
    }
  );
  assert.ok(detail.order.id);

  // Serial now SOLD
  const after = repo.listSerialUnits(created.id);
  assert.equal(after.find((s: any) => s.serial_number === 'SN001').status, 'SOLD');

  // Selling again with same serial fails
  assert.throws(
    () =>
      repo.completeCheckout(
        {
          user_id: user.id,
          order_type: 'DIRECT_SALE',
          items: [{ item_id: created.id, quantity: 1, discount_minor: 0, serial_numbers: ['SN001'] }],
          payments: [{ payment_method: 'CASH', amount_minor: 1000, tendered_minor: 1000 }],
        }
      ),
    /not in stock/i
  );

  // Selling without serial fails
  assert.throws(
    () =>
      repo.completeCheckout(
        {
          user_id: user.id,
          order_type: 'DIRECT_SALE',
          items: [{ item_id: created.id, quantity: 1, discount_minor: 0 }],
          payments: [{ payment_method: 'CASH', amount_minor: 1000, tendered_minor: 1000 }],
        }
      ),
    /Serial number required/i
  );

  // Void restores serial to stock
  repo.voidOrder(detail.order.id, '1234', 'test void');
  const restored = repo.listSerialUnits(created.id);
  assert.equal(restored.find((s: any) => s.serial_number === 'SN001').status, 'IN_STOCK');

  teardown(dir, db);
});