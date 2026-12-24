import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-stk-'));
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

test('start stocktake creates lines with system quantity', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: user.id });
  assert.ok(detail.session.id);
  assert.equal(detail.session.status, 'OPEN');
  assert.ok(detail.lines.length > 0);
  for (const l of detail.lines) {
    assert.equal(l.status, 'PENDING');
    assert.equal(l.counted_qty, null);
  }
  teardown(dir, db);
});

test('record count sets variance', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: user.id });
  const line = detail.lines[0];
  const updated = repo.recordStocktakeCount({ session_id: detail.session.id, item_id: line.item_id, counted_qty: line.system_qty + 3, user_id: user.id });
  const l = updated.lines.find((x: any) => x.item_id === line.item_id);
  assert.equal(l.counted_qty, line.system_qty + 3);
  assert.equal(l.variance_qty, 3);
  assert.equal(l.status, 'COUNTED');
  teardown(dir, db);
});

test('finalise adjusts stock and records movement', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: user.id });
  const line = detail.lines[0];
  repo.recordStocktakeCount({ session_id: detail.session.id, item_id: line.item_id, counted_qty: line.system_qty + 2, user_id: user.id });
  // count remaining lines as system (no variance)
  for (const l of detail.lines) {
    if (l.item_id === line.item_id) continue;
    repo.recordStocktakeCount({ session_id: detail.session.id, item_id: l.item_id, counted_qty: l.system_qty, user_id: user.id });
  }
  const beforeStock = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(line.item_id) as { stock_qty: number }).stock_qty;
  const finalised = repo.finaliseStocktake({ session_id: detail.session.id, user_id: user.id, manager_pin: '1234' });
  assert.equal(finalised.session.status, 'FINALISED');
  const afterStock = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(line.item_id) as { stock_qty: number }).stock_qty;
  assert.equal(afterStock, beforeStock + 2);
  const moves = db.prepare("SELECT COUNT(*) c FROM stock_movements WHERE movement_type='STOCKTAKE_ADJUSTMENT' AND reference_id=?").get(detail.session.id) as { c: number };
  assert.equal(moves.c, 1);
  teardown(dir, db);
});

test('duplicate finalise is rejected', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: user.id });
  for (const l of detail.lines) {
    repo.recordStocktakeCount({ session_id: detail.session.id, item_id: l.item_id, counted_qty: l.system_qty, user_id: user.id });
  }
  repo.finaliseStocktake({ session_id: detail.session.id, user_id: user.id, manager_pin: '1234' });
  assert.throws(() => repo.finaliseStocktake({ session_id: detail.session.id, user_id: user.id, manager_pin: '1234' }), /not open/i);
  teardown(dir, db);
});

test('movement during open stocktake blocks finalise', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: user.id });
  const line = detail.lines[0];
  repo.recordStocktakeCount({ session_id: detail.session.id, item_id: line.item_id, counted_qty: line.system_qty, user_id: user.id });
  // simulate intervening sale movement
  db.prepare('UPDATE catalog_items SET stock_qty = stock_qty - 1 WHERE id = ?').run(line.item_id);
  for (const l of detail.lines) {
    if (l.item_id === line.item_id) continue;
    repo.recordStocktakeCount({ session_id: detail.session.id, item_id: l.item_id, counted_qty: l.system_qty, user_id: user.id });
  }
  assert.throws(() => repo.finaliseStocktake({ session_id: detail.session.id, user_id: user.id, manager_pin: '1234' }), /changed during count/i);
  teardown(dir, db);
});

test('cancel open stocktake', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: user.id });
  const cancelled = repo.cancelStocktake(detail.session.id, user.id);
  assert.equal(cancelled.session.status, 'CANCELLED');
  teardown(dir, db);
});

test('finalise requires manager PIN', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1111');
  const mgr = repo.verifyUserPin('1234');
  const detail = repo.startStocktake({ user_id: mgr.id });
  for (const l of detail.lines) {
    repo.recordStocktakeCount({ session_id: detail.session.id, item_id: l.item_id, counted_qty: l.system_qty, user_id: mgr.id });
  }
  assert.throws(() => repo.finaliseStocktake({ session_id: detail.session.id, user_id: user.id, manager_pin: '1111' }), /Manager PIN required/);
  teardown(dir, db);
});
