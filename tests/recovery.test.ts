import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';
import { startBusinessServer } from '../electron/localServer/businessServer';
import {
  BACKUP_PREFIX,
  SAFETY_BACKUP_PREFIX,
  createVerifiedBackup,
  restoreBackupFile,
  verifyBackupFile,
} from '../electron/recovery/backup';
import * as recovery from '../electron/recovery/recoveryController';

interface DbModule {
  getDb: () => Database.Database;
  getDbPath: () => string;
  closeDb: () => void;
}

function openRaw(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  return db;
}

/**
 * Set up a business database on disk and point the app's database module at it.
 * closeDb/getDb reopen the same file so restore flows can be tested in place.
 */
function setupLive(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(dir, 'till.db');
  const dbModule = require('../electron/db/database') as DbModule;
  let current: Database.Database | null = null;
  dbModule.getDb = () => {
    if (!current || !current.open) current = openRaw(dbPath);
    return current;
  };
  dbModule.getDbPath = () => dbPath;
  dbModule.closeDb = () => {
    if (current && current.open) current.close();
    current = null;
  };
  const db = dbModule.getDb();
  runMigrations(db);
  seedIfEmpty(db);
  const repo = require('../electron/db/repositories') as any;
  return { dir, dbPath, db, dbModule, repo, getCurrent: () => dbModule.getDb() };
}

function teardown(dir: string, db: Database.Database | null) {
  try {
    if (db && db.open) db.close();
  } catch {
    // already closed
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

function stockItem(db: Database.Database) {
  return db
    .prepare(
      "SELECT id, name, selling_price_minor FROM catalog_items WHERE item_type = 'STOCKED' AND is_active = 1 ORDER BY stock_qty DESC LIMIT 1"
    )
    .get() as { id: string; name: string; selling_price_minor: number };
}

function countRows(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
}

function seedOperations(db: Database.Database, repo: any) {
  const user = repo.verifyUserPin('1234');
  assert.ok(user, 'manager user exists');
  const item = stockItem(db);
  db.prepare('UPDATE catalog_items SET stock_qty = ? WHERE id = ?').run(50, item.id);
  const cust = repo.createCustomer({
    customer_code: 'RC-001',
    full_name: 'Recovery Customer',
    phone: '0700111222',
    credit_limit_minor: 100000,
  });
  const shift = repo.openShift(user.id, 10000);
  const creditSale = repo.completeCheckout({
    user_id: user.id,
    customer_id: cust.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 2, discount_minor: 0 }],
    payments: [
      {
        payment_method: 'CREDIT',
        amount_minor: item.selling_price_minor * 2,
        tendered_minor: item.selling_price_minor * 2,
      },
    ],
  });
  repo.recordCustomerPayment({
    customer_id: cust.id,
    user_id: user.id,
    amount_minor: 5000,
    payment_method: 'CASH',
  });
  repo.adjustStock(
    {
      item_id: item.id,
      user_id: user.id,
      movement_type: 'ADJUSTMENT',
      qty_delta: 10,
      notes: 'Recovery test restock',
    },
    '1234'
  );
  const cashSale = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
    payments: [
      {
        payment_method: 'CASH',
        amount_minor: item.selling_price_minor,
        tendered_minor: item.selling_price_minor,
      },
    ],
  });
  return { user, item, cust, shift, creditSale, cashSale };
}

test('backup is verified, includes pending WAL writes, and only reports success after verification', async () => {
  const { dir, dbPath, db, repo } = setupLive('vt-recovery-');
  try {
    seedOperations(db, repo);
    const backupDir = path.join(dir, 'backups');

    // Keep WAL frames out of the main file so the backup must read the WAL.
    db.pragma('wal_autocheckpoint = 0');
    const item = stockItem(db);
    const user = repo.verifyUserPin('1234');
    const latest = repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
      payments: [
        {
          payment_method: 'CASH',
          amount_minor: item.selling_price_minor,
          tendered_minor: item.selling_price_minor,
        },
      ],
    });
    assert.ok(fs.existsSync(`${dbPath}-wal`), 'WAL file exists before the backup');

    const liveCounts = {
      users: countRows(db, 'users'),
      orders: countRows(db, 'orders'),
      payments: countRows(db, 'payments'),
      customer_ledger: countRows(db, 'customer_ledger'),
      stock_movements: countRows(db, 'stock_movements'),
    };

    const result = await recovery.createBackupNow();
    assert.equal(result.verification.ok, true);
    assert.equal(result.verification.integrity, 'ok');
    assert.ok(result.filename.startsWith(BACKUP_PREFIX));
    assert.ok(fs.existsSync(path.join(backupDir, result.filename)));

    const status = recovery.getBackupStatus();
    assert.ok(status.last_success_at, 'success time is set');
    assert.equal(status.last_backup_filename, result.filename);
    assert.ok(status.last_verified_at, 'verified time is set');
    assert.equal(status.last_error, null);
    assert.equal(status.backup_dir, backupDir);

    const backupDb = new Database(path.join(backupDir, result.filename), { readonly: true });
    try {
      assert.equal((backupDb.prepare('PRAGMA integrity_check').get() as any).integrity_check, 'ok');
      assert.equal(countRows(backupDb, 'orders'), liveCounts.orders);
      assert.equal(countRows(backupDb, 'payments'), liveCounts.payments);
      assert.equal(countRows(backupDb, 'customer_ledger'), liveCounts.customer_ledger);
      assert.equal(countRows(backupDb, 'stock_movements'), liveCounts.stock_movements);
      assert.equal(countRows(backupDb, 'users'), liveCounts.users);
      const saved = backupDb.prepare('SELECT id FROM orders WHERE id = ?').get(latest.order.id);
      assert.ok(saved, 'the sale held in the WAL is in the backup');
    } finally {
      backupDb.close();
    }

    // A corrupt file fails verification.
    const corruptPath = path.join(backupDir, 'versatill-backup-corrupt.db');
    fs.writeFileSync(corruptPath, 'this is not a database');
    const corruptCheck = recovery.verifyBackup(corruptPath);
    assert.equal(corruptCheck.ok, false);
    assert.ok(corruptCheck.error);

    // Restore rejects a corrupt file, a path outside the backups folder and a cashier PIN.
    await assert.rejects(
      () => recovery.restoreBackupNow(corruptPath, '1234'),
      /cannot be restored/i
    );
    await assert.rejects(
      () => recovery.restoreBackupNow(path.join(dir, 'other.db'), '1234'),
      /backups folder/i
    );
    await assert.rejects(
      () => recovery.restoreBackupNow(path.join(backupDir, result.filename), '1111'),
      /Manager PIN required/i
    );

    // Retention keeps only the newest backups for the same prefix.
    const retentionDir = path.join(dir, 'retention');
    for (let day = 1; day <= 3; day += 1) {
      await createVerifiedBackup({
        db,
        targetDir: retentionDir,
        now: new Date(Date.UTC(2026, 0, day, 9, 0, 0)),
        retention: 2,
      });
    }
    const kept = fs.readdirSync(retentionDir).filter((name) => name.endsWith('.db'));
    assert.equal(kept.length, 2);
    assert.ok(kept.every((name) => !name.includes('20260101')), 'oldest backup was removed');
  } finally {
    teardown(dir, db);
  }
});

test('a failed backup never reports success and records the error', async () => {
  const { dir, db } = setupLive('vt-recovery-fail-');
  try {
    // Put a file where the backups folder should be so the backup cannot be written.
    fs.writeFileSync(path.join(dir, 'backups'), 'not a folder');
    const before = recovery.getBackupStatus();
    assert.equal(before.last_success_at, null);
    await assert.rejects(() => recovery.createBackupNow(), /Backup failed/);
    const after = recovery.getBackupStatus();
    assert.equal(after.last_success_at, null);
    assert.equal(after.last_backup_filename, null);
    assert.ok(after.last_attempt_at);
    assert.ok(after.last_error);
    assert.equal(recovery.listBackups().length, 0);
  } finally {
    teardown(dir, db);
  }
});

test('restore to a clean installation preserves sales, payments, stock movements, customer ledger and users', async () => {
  const source = setupLive('vt-recovery-src-');
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-recovery-clean-'));
  try {
    const data = seedOperations(source.db, source.repo);
    const sourceLedgerSum = (
      source.db
        .prepare('SELECT COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger WHERE customer_id = ?')
        .get(data.cust.id) as { s: number }
    ).s;
    const sourceCounts: Record<string, number> = {};
    for (const table of [
      'users',
      'customers',
      'orders',
      'order_items',
      'payments',
      'customer_ledger',
      'stock_movements',
      'catalog_items',
    ]) {
      sourceCounts[table] = countRows(source.db, table);
    }
    const sourceVersion = (
      source.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }
    ).v;

    const backup = await createVerifiedBackup({
      db: source.db,
      targetDir: path.join(source.dir, 'backups'),
    });
    assert.equal(backup.verification.ok, true);

    const cleanDbPath = path.join(targetDir, 'new-install', 'till.db');
    const restored = restoreBackupFile(backup.path, cleanDbPath);
    for (const [table, expected] of Object.entries(sourceCounts)) {
      assert.equal(restored.counts[table], expected, `${table} count preserved`);
    }

    const restoredDb = openRaw(cleanDbPath);
    try {
      assert.equal(
        (restoredDb.prepare('PRAGMA integrity_check').get() as any).integrity_check,
        'ok'
      );
      for (const [table, expected] of Object.entries(sourceCounts)) {
        assert.equal(countRows(restoredDb, table), expected, `${table} rows in restored file`);
      }
      assert.equal(
        (restoredDb.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as any).v,
        sourceVersion
      );
      assert.ok(
        restoredDb.prepare('SELECT id FROM orders WHERE id = ?').get(data.creditSale.order.id)
      );
      assert.ok(
        restoredDb.prepare('SELECT id FROM payments WHERE order_id = ?').get(data.creditSale.order.id)
      );
      assert.ok(restoredDb.prepare('SELECT id FROM users WHERE username = ?').get(data.user.username));
      assert.ok(
        restoredDb
          .prepare("SELECT id FROM stock_movements WHERE item_id = ? AND movement_type = 'SALE_OUT'")
          .get(data.item.id)
      );
      const restoredLedgerSum = (
        restoredDb
          .prepare('SELECT COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger WHERE customer_id = ?')
          .get(data.cust.id) as { s: number }
      ).s;
      assert.equal(restoredLedgerSum, sourceLedgerSum);

      // The restored database works with the app's normal repository functions.
      source.dbModule.getDb = () => restoredDb;
      assert.ok(source.repo.verifyUserPin('1234'));
      assert.equal(source.repo.getCustomerBalance(data.cust.id), sourceLedgerSum);
      const nextSale = source.repo.completeCheckout({
        user_id: data.user.id,
        order_type: 'DIRECT_SALE',
        items: [{ item_id: data.item.id, quantity: 1, discount_minor: 0 }],
        payments: [
          {
            payment_method: 'CASH',
            amount_minor: data.item.selling_price_minor,
            tendered_minor: data.item.selling_price_minor,
          },
        ],
      });
      assert.ok(nextSale.order.order_number);
    } finally {
      restoredDb.close();
    }
  } finally {
    teardown(source.dir, source.db);
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
});

test('restore over a live database needs a Manager PIN and keeps a verified safety copy', async () => {
  const live = setupLive('vt-recovery-live-');
  try {
    const user = live.repo.verifyUserPin('1234');
    const original = live.repo.createCustomer({ full_name: 'Original Customer' });
    const backup = await recovery.createBackupNow();

    live.repo.createCustomer({ full_name: 'Changed Later' });
    assert.equal(
      (live.getCurrent().prepare("SELECT COUNT(*) AS c FROM customers WHERE full_name = 'Changed Later'").get() as any).c,
      1
    );

    await assert.rejects(
      () => recovery.restoreBackupNow(backup.path, '1111'),
      /Manager PIN required/i
    );
    assert.equal(
      (live.getCurrent().prepare("SELECT COUNT(*) AS c FROM customers WHERE full_name = 'Changed Later'").get() as any).c,
      1,
      'cashier PIN did not change the data'
    );

    const restored = await recovery.restoreBackupNow(backup.path, '1234');
    assert.equal(restored.backup_filename, backup.filename);
    assert.ok(restored.safety_backup_filename.startsWith(SAFETY_BACKUP_PREFIX));

    const liveDb = live.getCurrent();
    assert.ok(liveDb.prepare('SELECT id FROM customers WHERE id = ?').get(original.id));
    assert.equal(
      (liveDb.prepare("SELECT COUNT(*) AS c FROM customers WHERE full_name = 'Changed Later'").get() as any).c,
      0,
      'the restore removed data saved after the backup'
    );
    assert.ok(live.repo.verifyUserPin('1234'));

    const restoreNote = liveDb
      .prepare("SELECT value FROM app_settings WHERE key = 'restore_status'")
      .get() as { value: string } | undefined;
    assert.ok(restoreNote, 'restore status is recorded in the restored database');
    const parsedNote = JSON.parse(restoreNote.value);
    assert.equal(parsedNote.restored_from, backup.filename);
    assert.equal(parsedNote.safety_backup_filename, restored.safety_backup_filename);

    const backupDir = path.join(live.dir, 'backups');
    const safetyPath = path.join(backupDir, restored.safety_backup_filename);
    assert.ok(fs.existsSync(safetyPath));
    assert.equal(verifyBackupFile(safetyPath).ok, true);
    const safetyDb = new Database(safetyPath, { readonly: true });
    try {
      assert.equal(
        (safetyDb.prepare("SELECT COUNT(*) AS c FROM customers WHERE full_name = 'Changed Later'").get() as any).c,
        1,
        'the safety copy keeps the data from before the restore'
      );
    } finally {
      safetyDb.close();
    }

    const listed = recovery.listBackups();
    assert.ok(listed.some((file) => file.filename === restored.safety_backup_filename && file.kind === 'pre-restore'));
    assert.ok(listed.some((file) => file.filename === backup.filename && file.kind === 'backup'));
  } finally {
    teardown(live.dir, live.getCurrent());
  }
});

test('health endpoint reports database state and last backup, and data survives a server restart', async () => {
  const { dir, dbPath, db, repo } = setupLive('vt-recovery-health-');
  let server: Awaited<ReturnType<typeof startBusinessServer>> | null = null;
  let reopened: Database.Database | null = null;
  try {
    seedOperations(db, repo);
    const businessId = (db.prepare('SELECT business_id FROM outlet_profile LIMIT 1').get() as any)
      .business_id;
    const countsBefore = {
      orders: countRows(db, 'orders'),
      customer_ledger: countRows(db, 'customer_ledger'),
      stock_movements: countRows(db, 'stock_movements'),
      users: countRows(db, 'users'),
    };

    server = await startBusinessServer({
      db,
      host: '127.0.0.1',
      port: 0,
      getPairingCode: () => 'PAIR1234',
    });
    const firstBase = `http://127.0.0.1:${server.port}`;
    const firstHealth = (await (await fetch(`${firstBase}/api/v1/health`)).json()) as any;
    assert.equal(firstHealth.ok, true);
    assert.equal(firstHealth.database, 'ok');
    assert.equal(firstHealth.schema_version, 9);
    assert.equal(firstHealth.last_backup_at, null);
    assert.equal(firstHealth.business_id, businessId);

    const backup = await recovery.createBackupNow();
    const secondHealth = (await (await fetch(`${firstBase}/api/v1/health`)).json()) as any;
    assert.ok(secondHealth.last_backup_at, 'health reports the last successful backup');
    assert.ok(secondHealth.last_backup_verified_at);
    assert.equal(secondHealth.database, 'ok');

    await server.close();
    server = null;
    db.close();
    reopened = openRaw(dbPath);
    assert.equal((reopened.prepare('PRAGMA integrity_check').get() as any).integrity_check, 'ok');
    runMigrations(reopened);

    server = await startBusinessServer({
      db: reopened,
      host: '127.0.0.1',
      port: 0,
      getPairingCode: () => 'PAIR1234',
    });
    const secondBase = `http://127.0.0.1:${server.port}`;
    const afterRestart = (await (await fetch(`${secondBase}/api/v1/health`)).json()) as any;
    assert.equal(afterRestart.ok, true);
    assert.equal(afterRestart.database, 'ok');
    assert.equal(afterRestart.schema_version, 9);
    assert.equal(afterRestart.business_id, businessId);
    assert.equal(afterRestart.last_backup_at, secondHealth.last_backup_at);
    assert.equal(countRows(reopened, 'orders'), countsBefore.orders);
    assert.equal(countRows(reopened, 'customer_ledger'), countsBefore.customer_ledger);
    assert.equal(countRows(reopened, 'stock_movements'), countsBefore.stock_movements);
    assert.equal(countRows(reopened, 'users'), countsBefore.users);
    assert.ok(verifyBackupFile(backup.path).ok);
  } finally {
    if (server) await server.close();
    teardown(dir, reopened ?? db);
  }
});
