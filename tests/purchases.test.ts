import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pur-'));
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

function firstStockedItem(db: Database.Database) {
  return db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type IN ('STOCKED','BATCHED') LIMIT 1").get() as { id: string; stock_qty: number };
}

test('create supplier', () => {
  const { dir, db, repo } = setupDb();
  const s = repo.createSupplier({ name: 'Acme Supplies' }, '1234');
  assert.ok(s.id);
  assert.equal(s.name, 'Acme Supplies');
  assert.equal(s.is_active, 1);
  teardown(dir, db);
});

test('duplicate supplier reference rejected', () => {
  const { dir, db, repo } = setupDb();
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const p = repo.createPurchase({ supplier_id: s.id, reference: 'PO-1', user_id: repo.verifyUserPin('1234').id, lines: [{ item_id: item.id, quantity: 5, unit_cost_minor: 100 }] });
  assert.ok(p.purchase.id);
  assert.throws(() => repo.createPurchase({ supplier_id: s.id, reference: 'PO-1', user_id: repo.verifyUserPin('1234').id, lines: [{ item_id: item.id, quantity: 2, unit_cost_minor: 100 }] }), /Duplicate supplier reference/);
  teardown(dir, db);
});

test('draft purchase does not change stock', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const before = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(item.id) as { stock_qty: number }).stock_qty;
  const p = repo.createPurchase({ supplier_id: s.id, user_id: user.id, lines: [{ item_id: item.id, quantity: 5, unit_cost_minor: 100 }] });
  assert.equal(p.purchase.status, 'DRAFT');
  const after = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(item.id) as { stock_qty: number }).stock_qty;
  assert.equal(after, before);
  teardown(dir, db);
});

test('partial receive updates stock and status', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const before = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(item.id) as { stock_qty: number }).stock_qty;
  const p = repo.createPurchase({ supplier_id: s.id, user_id: user.id, lines: [{ item_id: item.id, quantity: 10, unit_cost_minor: 100 }] });
  const lineId = p.lines[0].id;
  const received = repo.receivePurchase({ purchase_id: p.purchase.id, user_id: user.id, manager_pin: '1234', lines: [{ line_id: lineId, quantity: 4 }] });
  assert.equal(received.purchase.status, 'PARTIAL');
  const after = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(item.id) as { stock_qty: number }).stock_qty;
  assert.equal(after, before + 4);
  const moves = db.prepare("SELECT COUNT(*) c FROM stock_movements WHERE movement_type='PURCHASE_IN' AND reference_id=?").get(p.purchase.id) as { c: number };
  assert.equal(moves.c, 1);
  teardown(dir, db);
});

test('full receive sets RECEIVED', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const p = repo.createPurchase({ supplier_id: s.id, user_id: user.id, lines: [{ item_id: item.id, quantity: 3, unit_cost_minor: 100 }] });
  const lineId = p.lines[0].id;
  const received = repo.receivePurchase({ purchase_id: p.purchase.id, user_id: user.id, manager_pin: '1234', lines: [{ line_id: lineId, quantity: 3 }] });
  assert.equal(received.purchase.status, 'RECEIVED');
  teardown(dir, db);
});

test('receive exceeding outstanding rejected', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const p = repo.createPurchase({ supplier_id: s.id, user_id: user.id, lines: [{ item_id: item.id, quantity: 3, unit_cost_minor: 100 }] });
  const lineId = p.lines[0].id;
  assert.throws(() => repo.receivePurchase({ purchase_id: p.purchase.id, user_id: user.id, manager_pin: '1234', lines: [{ line_id: lineId, quantity: 5 }] }), /exceeds outstanding/i);
  teardown(dir, db);
});

test('cancel draft purchase', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const p = repo.createPurchase({ supplier_id: s.id, user_id: user.id, lines: [{ item_id: item.id, quantity: 3, unit_cost_minor: 100 }] });
  const cancelled = repo.cancelPurchase(p.purchase.id, '1234');
  assert.equal(cancelled.purchase.status, 'CANCELLED');
  teardown(dir, db);
});

test('receive requires manager PIN', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1111');
  const mgr = repo.verifyUserPin('1234');
  const s = repo.createSupplier({ name: 'Acme' }, '1234');
  const item = firstStockedItem(db);
  const p = repo.createPurchase({ supplier_id: s.id, user_id: mgr.id, lines: [{ item_id: item.id, quantity: 3, unit_cost_minor: 100 }] });
  assert.throws(() => repo.receivePurchase({ purchase_id: p.purchase.id, user_id: user.id, manager_pin: '1111' }), /Manager PIN required/);
  teardown(dir, db);
});
