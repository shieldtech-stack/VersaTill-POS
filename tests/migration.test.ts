import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';

test('catalog_items migration adds NON_STOCK support and preserves rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-mig-'));
  const dbPath = path.join(dir, 'old.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = OFF');

  // Minimal older schema: catalog_items with the old CHECK (no NON_STOCK).
  db.exec(`
    CREATE TABLE catalog_items (
      id TEXT PRIMARY KEY,
      category_id TEXT,
      sku TEXT NOT NULL UNIQUE,
      barcode TEXT,
      name TEXT NOT NULL,
      generic_name TEXT,
      item_type TEXT NOT NULL CHECK (item_type IN ('STOCKED', 'SERVICE', 'BATCHED')),
      vertical_scope TEXT NOT NULL CHECK (vertical_scope IN ('ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
      selling_price_minor INTEGER NOT NULL,
      cost_price_minor INTEGER NOT NULL DEFAULT 0,
      tax_rate_bps INTEGER NOT NULL DEFAULT 1600,
      stock_qty REAL NOT NULL DEFAULT 0,
      reorder_level REAL NOT NULL DEFAULT 5,
      printer_route TEXT NOT NULL DEFAULT 'RECEIPT' CHECK (printer_route IN ('RECEIPT', 'KITCHEN', 'BAR')),
      is_controlled_drug INTEGER NOT NULL DEFAULT 0,
      service_duration_mins INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
  `);
  db.prepare(
    `INSERT INTO catalog_items (id, sku, name, item_type, vertical_scope, selling_price_minor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('old-1', 'OLD-1', 'Old item', 'STOCKED', 'ALL', 1000, '2026-01-01T00:00:00.000Z');

  runMigrations(db);

  const sqlRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'catalog_items'")
    .get() as { sql: string };
  assert.match(sqlRow.sql, /'NON_STOCK'/);

  const oldRow = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get('old-1') as { name: string } | undefined;
  assert.ok(oldRow);
  assert.equal(oldRow!.name, 'Old item');

  // A NON_STOCK item can now be inserted.
  db.prepare(
    `INSERT INTO catalog_items (id, sku, name, item_type, vertical_scope, selling_price_minor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('new-ns', 'NS-1', 'Delivery charge', 'NON_STOCK', 'ALL', 500, '2026-01-02T00:00:00.000Z');

  const nsRow = db.prepare('SELECT item_type FROM catalog_items WHERE id = ?').get('new-ns') as { item_type: string };
  assert.equal(nsRow.item_type, 'NON_STOCK');

  // Re-running migration is safe.
  runMigrations(db);
  const count = (db.prepare('SELECT COUNT(*) as c FROM catalog_items').get() as { c: number }).c;
  assert.equal(count, 2);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('outlet_profile migration adds business profile fields', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-profile-mig-'));
  const dbPath = path.join(dir, 'old.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = OFF');

  db.exec(`
    CREATE TABLE outlet_profile (
      id TEXT PRIMARY KEY,
      business_name TEXT NOT NULL,
      branch_name TEXT NOT NULL,
      tax_pin TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      currency_code TEXT NOT NULL DEFAULT 'KES',
      vertical_preset TEXT NOT NULL CHECK (vertical_preset IN ('RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON')),
      feature_flags_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO outlet_profile (id, business_name, branch_name, tax_pin, phone, currency_code, vertical_preset, feature_flags_json, updated_at)
    VALUES ('p1', 'Biz', 'Main', '', '', 'KES', 'RETAIL', '{}', '2026-01-01T00:00:00.000Z');
  `);

  runMigrations(db);

  const row = db.prepare('SELECT business_id, capabilities_json, config_version FROM outlet_profile WHERE id = ?').get('p1') as {
    business_id: string;
    capabilities_json: string;
    config_version: number;
  };
  assert.ok(row.business_id && row.business_id.length > 0);
  assert.deepEqual(JSON.parse(row.capabilities_json), ['RETAIL']);
  assert.equal(row.config_version, 1);

  // Re-running is safe.
  runMigrations(db);
  const versionRow = db.prepare('SELECT MAX(version) as v FROM schema_migrations').get() as { v: number };
  assert.ok(versionRow.v >= 2);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});