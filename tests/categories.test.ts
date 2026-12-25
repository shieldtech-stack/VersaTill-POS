import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cat-'));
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

test('createCategory adds a category and lists it', () => {
  const { repo, dir, db } = setupDb();
  const created = repo.createCategory('Snacks', 'RETAIL', '#ff0000', '1234');
  assert.equal(created.name, 'Snacks');
  assert.equal(created.vertical_scope, 'RETAIL');
  assert.equal(created.color_hex, '#ff0000');
  const names = repo.listCategories('ALL').map((c: any) => c.name);
  assert.ok(names.includes('Snacks'));
  teardown(dir, db);
});

test('createCategory rejects duplicate name in same scope', () => {
  const { repo, dir, db } = setupDb();
  repo.createCategory('Snacks', 'RETAIL', null, '1234');
  assert.throws(() => repo.createCategory('snacks', 'RETAIL', null, '1234'), /already exists/i);
  teardown(dir, db);
});

test('createCategory rejects invalid scope', () => {
  const { repo, dir, db } = setupDb();
  assert.throws(() => repo.createCategory('Snacks', 'NOPE', null, '1234'), /Invalid category scope/i);
  teardown(dir, db);
});

test('createCategory requires a manager PIN', () => {
  const { repo, dir, db } = setupDb();
  assert.throws(() => repo.createCategory('Snacks', 'RETAIL', null, '1111'), /Manager PIN required/i);
  teardown(dir, db);
});

test('createCategory enqueues an outbox row', () => {
  const { repo, dir, db } = setupDb();
  const created = repo.createCategory('Snacks', 'RETAIL', null, '1234');
  const row = db.prepare("SELECT aggregate_type, aggregate_id, operation FROM sync_outbox WHERE aggregate_type = 'CATEGORY'").get() as any;
  assert.equal(row.aggregate_type, 'CATEGORY');
  assert.equal(row.aggregate_id, created.id);
  assert.equal(row.operation, 'INSERT');
  teardown(dir, db);
});

test('deleteCategory removes an unused category', () => {
  const { repo, dir, db } = setupDb();
  const created = repo.createCategory('Snacks', 'RETAIL', null, '1234');
  repo.deleteCategory(created.id, '1234');
  const names = repo.listCategories('ALL').map((c: any) => c.name);
  assert.ok(!names.includes('Snacks'));
  teardown(dir, db);
});

test('deleteCategory refuses a category used by items', () => {
  const { repo, dir, db } = setupDb();
  const cats = repo.listCategories('ALL');
  assert.ok(cats.length > 0);
  const used = cats[0];
  assert.throws(() => repo.deleteCategory(used.id, '1234'), /used by catalog items/i);
  teardown(dir, db);
});

test('deleteCategory requires a manager PIN', () => {
  const { repo, dir, db } = setupDb();
  const created = repo.createCategory('Snacks', 'RETAIL', null, '1234');
  assert.throws(() => repo.deleteCategory(created.id, '1111'), /Manager PIN required/i);
  teardown(dir, db);
});

test('deleteCategory throws for unknown id', () => {
  const { repo, dir, db } = setupDb();
  assert.throws(() => repo.deleteCategory('no-such-id', '1234'), /Category not found/i);
  teardown(dir, db);
});
