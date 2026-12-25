import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sku-'));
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

test('createCatalogItem auto-generates a retail SKU when blank', () => {
  const { repo, dir, db } = setupDb();
  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const input = {
    category_id: category.id,
    sku: '   ',
    name: 'Auto item',
    generic_name: null,
    item_type: 'STOCKED',
    vertical_scope: 'ALL',
    selling_price_minor: 1000,
    cost_price_minor: 500,
    tax_rate_bps: 0,
    stock_qty: 1,
    reorder_level: 1,
    printer_route: 'RECEIPT',
    is_controlled_drug: 0,
    service_duration_mins: null,
  };
  const created = repo.createCatalogItem(input, '1234');
  assert.match(created.sku, /^RET-\d{3}$/);
  teardown(dir, db);
});

test('createCatalogItem increments the generated sequence', () => {
  const { repo, dir, db } = setupDb();
  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const base = {
    category_id: category.id,
    sku: '',
    name: 'Auto item',
    generic_name: null,
    item_type: 'STOCKED',
    vertical_scope: 'ALL',
    selling_price_minor: 1000,
    cost_price_minor: 500,
    tax_rate_bps: 0,
    stock_qty: 1,
    reorder_level: 1,
    printer_route: 'RECEIPT',
    is_controlled_drug: 0,
    service_duration_mins: null,
  };
  const first = repo.createCatalogItem({ ...base, name: 'First' }, '1234');
  const second = repo.createCatalogItem({ ...base, name: 'Second' }, '1234');
  const n1 = Number(first.sku.split('-')[1]);
  const n2 = Number(second.sku.split('-')[1]);
  assert.equal(n2, n1 + 1);
  teardown(dir, db);
});

test('createCatalogItem uses PHM prefix for pharmacy scope', () => {
  const { repo, dir, db } = setupDb();
  const category = db.prepare('SELECT id FROM categories LIMIT 1').get() as { id: string };
  const input = {
    category_id: category.id,
    sku: '',
    name: 'Pharmacy auto item',
    generic_name: null,
    item_type: 'STOCKED',
    vertical_scope: 'PHARMACY',
    selling_price_minor: 1000,
    cost_price_minor: 500,
    tax_rate_bps: 0,
    stock_qty: 1,
    reorder_level: 1,
    printer_route: 'RECEIPT',
    is_controlled_drug: 0,
    service_duration_mins: null,
  };
  const created = repo.createCatalogItem(input, '1234');
  assert.match(created.sku, /^PHM-\d{3}$/);
  teardown(dir, db);
});
