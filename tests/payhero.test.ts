import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pay-'));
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

test('create and list provider transactions', () => {
  const { repo, dir, db } = setupDb();
  const tx = repo.createProviderTransaction({ merchantReference: 'ORDER-1', amountMinor: 50000, phone: '0712345678' });
  assert.equal(tx.status, 'PENDING');
  assert.equal(tx.amountMinor, 50000);
  const list = repo.listProviderTransactions('ALL');
  assert.ok(list.length >= 1);
  teardown(dir, db);
});

test('applyPayHeroCallback marks transaction SUCCESS', () => {
  const { repo, dir, db } = setupDb();
  const tx = repo.createProviderTransaction({ merchantReference: 'ORDER-2', amountMinor: 10000, phone: '0700000000', status: 'QUEUED' });
  repo.updateProviderTransaction(tx.id, { providerReference: 'PH-REF-1' });
  const payload = {
    status: true,
    response: {
      User_Reference: 'ORDER-2',
      Transaction_Reference: 'PH-REF-1',
      MPESA_Reference: 'MPESA123',
      Amount: 100,
      Source: '0700000000',
    },
  };
  const updated = repo.applyPayHeroCallback(payload);
  assert.equal(updated.status, 'SUCCESS');
  assert.equal(updated.mpesaReceipt, 'MPESA123');
  teardown(dir, db);
});

test('PayHero config round-trips', () => {
  const { repo, dir, db } = setupDb();
  const saved = repo.savePayHeroConfig({ username: 'u', password: 'p', channelId: 42, callbackUrl: 'https://x/cb', enabled: true }, '1234');
  assert.equal(saved.channelId, 42);
  assert.equal(saved.enabled, true);
  const loaded = repo.getPayHeroConfig();
  assert.equal(loaded.username, 'u');
  assert.equal(loaded.channelId, 42);
  teardown(dir, db);
});
