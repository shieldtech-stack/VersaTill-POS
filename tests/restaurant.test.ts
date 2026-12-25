import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { runMigrations } from '../electron/db/schema';
import { seedIfEmpty } from '../electron/db/seed';

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-rest-'));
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

test('create modifier group and modifier', () => {
  const { dir, db, repo } = setupDb();
  const group = repo.createModifierGroup({ name: 'Cooking Preference', min_select: 0, max_select: 1 }, '1234');
  assert.ok(group.id);
  assert.equal(group.name, 'Cooking Preference');

  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Medium Rare', price_delta_minor: 0 }, '1234');
  assert.ok(mod.id);
  assert.equal(mod.name, 'Medium Rare');
  assert.equal(mod.price_delta_minor, 0);

  const mods = repo.listModifiers(group.id);
  assert.equal(mods.length, 1);
  teardown(dir, db);
});

test('link modifier group to catalog item', () => {
  const { dir, db, repo } = setupDb();
  const group = repo.createModifierGroup({ name: 'Add-ons' }, '1234');
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };
  repo.setItemModifierGroups(item.id, [group.id], '1234');
  const groups = repo.listItemModifierGroups(item.id);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, group.id);
  teardown(dir, db);
});

test('create and delete recipe', () => {
  const { dir, db, repo } = setupDb();
  const parent = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };
  const ingredient = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1 OFFSET 1").get() as { id: string };
  const recipe = repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: ingredient.id, quantity_required: 2 }, '1234');
  assert.ok(recipe.id);
  assert.equal(recipe.quantity_required, 2);

  const recipes = repo.listRecipes(parent.id);
  assert.equal(recipes.length, 1);

  repo.deleteRecipe(recipe.id, '1234');
  assert.equal(repo.listRecipes(parent.id).length, 0);
  teardown(dir, db);
});

test('recipe ingredient deducted on checkout', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 0);

  // Find two stocked items
  const items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string; stock_qty: number }>;
  const parent = items[0];
  const ingredient = items[1];

  // Create recipe: 1 parent requires 2 ingredient
  repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: ingredient.id, quantity_required: 2 }, '1234');

  const beforeIngredient = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;

  // Sell 3 of parent
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: parent.id, quantity: 3, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  assert.ok(detail.order.id);
  const afterIngredient = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterIngredient, beforeIngredient - 6); // 3 * 2

  // Check stock movement recorded
  const moves = db.prepare("SELECT COUNT(*) c FROM stock_movements WHERE movement_type='SALE_OUT' AND item_id=? AND reference_id=?").get(ingredient.id, detail.order.id) as { c: number };
  assert.ok(moves.c >= 1);
  teardown(dir, db);
});

test('recipe ingredient restored on void', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 0);

  const items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string; stock_qty: number }>;
  const parent = items[0];
  const ingredient = items[1];

  repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: ingredient.id, quantity_required: 2 }, '1234');

  const beforeIngredient = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: parent.id, quantity: 2, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  const afterSale = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterSale, beforeIngredient - 4);

  // Void the order
  repo.voidOrder(detail.order.id, '1234', 'test void');

  const afterVoid = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterVoid, beforeIngredient);
  teardown(dir, db);
});

test('modifier price delta included in line total', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 0);

  const item = db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string; selling_price_minor: number };

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0, modifiers: [{ modifier_id: null, modifier_name: 'Extra Cheese', price_delta_minor: 50 }] }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  assert.ok(detail.order.id);
  // Line total should include the modifier delta
  const lineTotal = detail.items[0].line_total_minor;
  assert.ok(lineTotal > item.selling_price_minor); // modifier added
  // Modifiers stored
  assert.equal(detail.items[0].modifiers?.length, 1);
  assert.equal(detail.items[0].modifiers?.[0].modifier_name, 'Extra Cheese');
  teardown(dir, db);
});

test('transferTableTag changes table on held order', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  const shift = repo.openShift(user.id, 0);

  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };

  const parked = repo.parkOrder({
    user_id: user.id,
    table_tag: 'T1',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
  });

  assert.equal(parked.order.table_tag, 'T1');

  const transferred = repo.transferTableTag(parked.order.id, 'T2', '1234');
  assert.equal(transferred.order.table_tag, 'T2');
  teardown(dir, db);
});

test('transferTableTag requires manager PIN', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  const shift = repo.openShift(user.id, 0);

  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };

  const parked = repo.parkOrder({
    user_id: user.id,
    table_tag: 'T1',
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
  });

  assert.throws(() => repo.transferTableTag(parked.order.id, 'T2'), /Manager PIN required/);
  assert.throws(() => repo.transferTableTag(parked.order.id, 'T2', '1111'), /Manager PIN required/);
  teardown(dir, db);
});

test('splitOrder splits items into new order', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  const shift = repo.openShift(user.id, 0);

  const items = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string }>;

  const parked = repo.parkOrder({
    user_id: user.id,
    table_tag: 'T1',
    items: [
      { item_id: items[0].id, quantity: 1, discount_minor: 0 },
      { item_id: items[1].id, quantity: 2, discount_minor: 0 },
    ],
  });

  const originalItemCount = parked.items.length;
  assert.equal(originalItemCount, 2);
  const originalGrandTotal = parked.order.grand_total_minor;

  // Split the first item into a new order
  const splitItem = parked.items[0];
  const newOrder = repo.splitOrder(parked.order.id, [splitItem.id], 'T2', user.id);

  assert.ok(newOrder.order.id);
  assert.notEqual(newOrder.order.id, parked.order.id);
  assert.equal(newOrder.order.table_tag, 'T2');
  assert.equal(newOrder.items.length, 1);

  // Original should now have 1 item
  const original = repo.getOrderDetail(parked.order.id);
  assert.equal(original.items.length, 1);

  // Split bills must reconcile to the original order total.
  assert.equal(original.order.grand_total_minor + newOrder.order.grand_total_minor, originalGrandTotal);
  teardown(dir, db);
});

test('deleting a used modifier keeps order history', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.openShift(user.id, 0);

  const group = repo.createModifierGroup({ name: 'Extras' }, '1234');
  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Sauce', price_delta_minor: 20 }, '1234');
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{
      item_id: item.id,
      quantity: 1,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: mod.price_delta_minor }],
    }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  repo.deleteModifier(mod.id, '1234');
  const after = repo.getOrderDetail(detail.order.id);
  assert.equal(after.items[0].modifiers?.length, 1);
  assert.equal(after.items[0].modifiers?.[0].modifier_name, 'Extra Sauce');
  assert.equal(repo.listModifiers(group.id).length, 0);
  teardown(dir, db);
});

test('splitOrder rejects when items not found', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  const shift = repo.openShift(user.id, 0);

  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };

  const parked = repo.parkOrder({
    user_id: user.id,
    items: [{ item_id: item.id, quantity: 1, discount_minor: 0 }],
  });

  assert.throws(() => repo.splitOrder(parked.order.id, ['nonexistent-id'], null, user.id), /No matching items/);
  teardown(dir, db);
});
