import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function makeDb(): { dir: string; dbPath: string; db: Database.Database } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-setup-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return { dir, dbPath, db };
}

function cleanup(dir: string, db: Database.Database): void {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function patchDb(db: Database.Database): void {
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
}

test('first-run setup creates an owner and profile without demo data', () => {
  const { dir, db, dbPath } = makeDb();
  runMigrations(db);
  patchDb(db);

  const setup = require('../electron/setup/setupController') as {
    getSetupStatus: () => { needs_setup: boolean; completed_at: string | null; draft: any };
    saveSetupDraft: (draft: any) => { needs_setup: boolean; draft: any };
    completeSetup: (input: any) => { needs_setup: boolean; completed_at: string | null; draft: any };
  };
  const repo = require('../electron/db/repositories') as any;
  const settings = require('../electron/db/settings') as { getTerminalName: () => string };
  const printer = require('../electron/printing/printer') as { getPrinterConfig: () => any };

  let status = setup.getSetupStatus();
  assert.equal(status.needs_setup, true);
  assert.equal(status.completed_at, null);

  const savedDraft = setup.saveSetupDraft({
    step: 2,
    business_name: 'Acme Store',
    branch_name: 'Main Branch',
    business_types: ['RETAIL', 'PHARMACY'],
    currency_code: 'KES',
    vat_registered: false,
    default_vat_rate_bps: 0,
    terminal_name: 'TILL-09',
    printer_mode: 'ESC_POS_LAN',
    printer_host: '192.168.1.50',
    printer_port: 9100,
    printer_paper_width: 32,
    owner_full_name: 'Jane Owner',
    owner_username: 'jane',
    receipt_header: 'Welcome',
    receipt_footer: 'Bye',
  });
  assert.equal(savedDraft.draft.step, 2);
  assert.equal(savedDraft.needs_setup, true);

  const resumed = setup.getSetupStatus();
  assert.equal(resumed.draft.step, 2);
  assert.equal(resumed.draft.business_name, 'Acme Store');

  setup.completeSetup({ ...resumed.draft, owner_pin: '9876', owner_pin_confirm: '9876' });

  const done = setup.getSetupStatus();
  assert.equal(done.needs_setup, false);
  assert.ok(done.completed_at);
  assert.equal(done.draft, null);

  const profile = repo.getOutletProfile();
  assert.equal(profile.business_name, 'Acme Store');
  assert.deepEqual(profile.capabilities, ['RETAIL', 'PHARMACY']);
  assert.equal(profile.vertical_preset, 'RETAIL');
  assert.equal(profile.feature_flags.enableBatchesExpiry, true);
  assert.equal(profile.feature_flags.vatRegistered, false);
  assert.equal(profile.currency_code, 'KES');
  assert.equal(profile.receipt_header, 'Welcome');
  assert.equal(profile.receipt_footer, 'Bye');

  const users = repo.listUsers();
  assert.equal(users.length, 1);
  assert.equal(users[0].role, 'MANAGER');
  assert.equal(users[0].full_name, 'Jane Owner');
  assert.ok(repo.verifyUserPin('9876'));
  assert.equal(repo.verifyUserPin('1234'), null);

  const categories = repo.listCategories('ALL').map((c: any) => c.name);
  assert.ok(categories.includes('Groceries'));
  assert.ok(categories.includes('Prescription / Rx'));
  assert.equal(repo.listCatalog('ALL').length, 0);

  const printerConfig = printer.getPrinterConfig();
  assert.equal(printerConfig.receipt.mode, 'ESC_POS_LAN');
  assert.equal(printerConfig.receipt.host, '192.168.1.50');
  assert.equal(printerConfig.receipt.paper_width, 32);
  assert.equal(settings.getTerminalName(), 'TILL-09');

  // A completed setup cannot run again or reset data.
  assert.throws(
    () => setup.completeSetup({ ...resumed.draft, owner_pin: '9876', owner_pin_confirm: '9876' }),
    /already complete/
  );
  assert.equal(repo.getOutletProfile().business_name, 'Acme Store');
  assert.equal(repo.listUsers().length, 1);

  // Receipt output uses the saved header and footer.
  const categoryId = repo.listCategories('ALL')[0].id;
  const itemId = 'setup-item-1';
  db.prepare(
    `INSERT INTO catalog_items (
       id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
       selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
       printer_route, is_controlled_drug, service_duration_mins, is_active, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(itemId, categoryId, 'SU-1', null, 'Test item', null, 'NON_STOCK', 'ALL', 1000, 0, 0, 0, 0, 'RECEIPT', 0, null, new Date().toISOString());

  const ownerId = repo.listUsers()[0].id;
  repo.openShift(ownerId, 0);
  const detail = repo.completeCheckout({
    user_id: ownerId,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: itemId, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 1000, tendered_minor: 1000 }],
  });
  const { buildReceiptHtml } = require('../src/shared/receipt') as { buildReceiptHtml: (p: any, d: any) => string };
  const html = buildReceiptHtml(repo.getOutletProfile(), detail);
  assert.ok(html.includes('Welcome'));
  assert.ok(html.includes('Bye'));

  cleanup(dir, db);
  void dbPath;
});

test('existing seeded database skips setup and keeps demo data', () => {
  const { dir, db } = makeDb();
  runMigrations(db);
  seedIfEmpty(db);
  patchDb(db);

  const setup = require('../electron/setup/setupController') as any;
  const repo = require('../electron/db/repositories') as any;

  const status = setup.getSetupStatus();
  assert.equal(status.needs_setup, false);
  assert.throws(() => setup.saveSetupDraft({ step: 2 }), /already complete/);
  assert.throws(
    () => setup.completeSetup({ business_name: 'X', business_types: ['RETAIL'], owner_full_name: 'X', owner_username: 'x', owner_pin: '1234', owner_pin_confirm: '1234' }),
    /already complete/
  );
  assert.ok(repo.listUsers().length >= 5);
  assert.ok(repo.getOutletProfile().business_name.length > 0);

  cleanup(dir, db);
});

test('business profile can be updated by an authorised owner', () => {
  const { dir, db } = makeDb();
  runMigrations(db);
  seedIfEmpty(db);
  patchDb(db);

  const repo = require('../electron/db/repositories') as any;

  const updated = repo.updateBusinessProfile(
    {
      business_name: 'New Name',
      branch_name: 'Branch 2',
      phone: '0700',
      tax_pin: 'P1',
      currency_code: 'USD',
      receipt_header: 'Hi',
      receipt_footer: 'Bye',
      capabilities: ['RETAIL', 'SERVICES'],
    },
    '1234'
  );
  assert.equal(updated.business_name, 'New Name');
  assert.equal(updated.currency_code, 'USD');
  assert.deepEqual(updated.capabilities, ['RETAIL', 'SERVICES']);
  assert.equal(updated.receipt_header, 'Hi');
  assert.equal(updated.receipt_footer, 'Bye');

  assert.throws(
    () =>
      repo.updateBusinessProfile(
        {
          business_name: 'X',
          branch_name: 'Branch 2',
          phone: '0700',
          tax_pin: 'P1',
          currency_code: 'USD',
          receipt_header: 'Hi',
          receipt_footer: 'Bye',
          capabilities: ['NOPE'],
        },
        '1234'
      ),
    /Unsupported business capability/
  );
  assert.throws(
    () =>
      repo.updateBusinessProfile(
        {
          business_name: 'X',
          branch_name: 'Branch 2',
          phone: '0700',
          tax_pin: 'P1',
          currency_code: 'USD',
          receipt_header: 'Hi',
          receipt_footer: 'Bye',
          capabilities: ['RETAIL'],
        },
        '9999'
      ),
    /permission|PIN|Invalid/i
  );

  const reloaded = repo.getOutletProfile();
  assert.equal(reloaded.business_name, 'New Name');

  cleanup(dir, db);
});
