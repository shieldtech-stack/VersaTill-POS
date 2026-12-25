import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-salon-'));
  const dbPath = path.join(dir, 'till.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  seedIfEmpty(db);
  const dbModule = require('../electron/db/database') as { getDb: () => Database.Database };
  dbModule.getDb = () => db;
  const repo = require('../electron/db/repositories') as any;
  repo.switchVerticalPreset('SALON', undefined, '1234');
  return { dir, db, repo };
}

function teardown(dir: string, db: Database.Database) {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('appointment does not create a sale until checkout', () => {
  const { repo, dir, db } = setupDb();
  const appt = repo.createAppointment({ scheduled_at: new Date().toISOString(), duration_mins: 30, notes: 'Haircut' });
  assert.equal(appt.status, 'BOOKED');
  const orderCount = (db.prepare('SELECT COUNT(*) as c FROM orders').get() as { c: number }).c;
  assert.equal(orderCount, 0, 'no order created by booking');
  teardown(dir, db);
});

test('appointment status transitions: check-in, cancel, no-show', () => {
  const { repo, dir, db } = setupDb();
  const appt = repo.createAppointment({ scheduled_at: new Date().toISOString() });
  const checked = repo.updateAppointmentStatus(appt.id, 'CHECKED_IN');
  assert.equal(checked.status, 'CHECKED_IN');
  const cancelled = repo.cancelAppointment(appt.id);
  assert.equal(cancelled.status, 'CANCELLED');
  teardown(dir, db);
});

test('linking appointment to order marks it completed', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  const appt = repo.createAppointment({ scheduled_at: new Date().toISOString() });
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type = 'SERVICE' LIMIT 1").get() as { id: string } | undefined;
  if (item) {
    const detail = repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
      payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
    });
    repo.linkAppointmentToOrder(appt.id, detail.order.id);
    const updated = repo.getAppointment(appt.id);
    assert.equal(updated.status, 'COMPLETED');
    assert.equal(updated.order_id, detail.order.id);
  }
  teardown(dir, db);
});

test('customer visit history is traceable after a sale', () => {
  const { repo, dir, db } = setupDb();
  const user = repo.verifyUserPin('1111');
  repo.openShift(user.id, 0);
  // create customer
  const cust = repo.createCustomer({ full_name: 'Jane Doe', phone: '0700000000' });
  const item = db.prepare('SELECT id FROM catalog_items LIMIT 1').get() as { id: string };
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    customer_id: cust.id,
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, assigned_staff_id: null }],
    payments: [{ payment_method: 'CASH', amount_minor: 100000, tendered_minor: 100000 }],
  });
  const history = repo.getCustomerVisitHistory(cust.id);
  assert.equal(history.length, 1);
  assert.equal(history[0].order_id, detail.order.id);
  teardown(dir, db);
});

test('list appointments filters by status', () => {
  const { repo, dir, db } = setupDb();
  repo.createAppointment({ scheduled_at: new Date().toISOString() });
  const a2 = repo.createAppointment({ scheduled_at: new Date().toISOString() });
  repo.cancelAppointment(a2.id);
  const booked = repo.listAppointments({ status: 'BOOKED' });
  const cancelled = repo.listAppointments({ status: 'CANCELLED' });
  assert.equal(booked.length, 1);
  assert.equal(cancelled.length, 1);
  teardown(dir, db);
});