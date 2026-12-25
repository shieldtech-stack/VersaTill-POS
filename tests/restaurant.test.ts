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

test('modifier price uses catalog delta and ignores client values', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  const shift = repo.openShift(user.id, 0);

  const item = db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string; selling_price_minor: number };
  const group = repo.createModifierGroup({ name: 'Add-ons' }, '1234');
  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Cheese', price_delta_minor: 50 }, '1234');
  repo.setItemModifierGroups(item.id, [group.id], '1234');

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{
      item_id: item.id,
      quantity: 1,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod.id, modifier_name: 'Cheap', price_delta_minor: 1 }],
    }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  assert.equal(detail.order.grand_total_minor, item.selling_price_minor + 50);
  assert.equal(detail.items[0].modifiers?.length, 1);
  assert.equal(detail.items[0].modifiers?.[0].modifier_id, mod.id);
  assert.equal(detail.items[0].modifiers?.[0].modifier_name, 'Extra Cheese');
  assert.equal(detail.items[0].modifiers?.[0].price_delta_minor, 50);
  teardown(dir, db);
});

test('modifiers need RESTAURANT capability', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };
  const group = repo.createModifierGroup({ name: 'Add-ons' }, '1234');
  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Cheese', price_delta_minor: 50 }, '1234');
  repo.setItemModifierGroups(item.id, [group.id], '1234');

  assert.throws(
    () => repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: item.id, quantity: 1, discount_minor: 0, modifiers: [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: mod.price_delta_minor }] }],
      payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
    }),
    /Capability RESTAURANT is not enabled/
  );
  teardown(dir, db);
});

test('rejects modifiers that are unknown, inactive or not linked to the item', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);
  const items = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string }>;
  const group = repo.createModifierGroup({ name: 'Add-ons' }, '1234');
  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Cheese', price_delta_minor: 50 }, '1234');
  repo.setItemModifierGroups(items[0].id, [group.id], '1234');

  const sell = (itemId: string, modifiers: Array<{ modifier_id: string | null; modifier_name: string; price_delta_minor: number }>) =>
    repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: itemId, quantity: 1, discount_minor: 0, modifiers }],
      payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
    });

  assert.throws(() => sell(items[0].id, [{ modifier_id: 'missing-id', modifier_name: 'X', price_delta_minor: 0 }]), /Modifier not found/);
  assert.throws(() => sell(items[1].id, [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: 50 }]), /is not available/);
  assert.throws(() => sell(items[0].id, [{ modifier_id: null, modifier_name: 'Free item', price_delta_minor: 500 }]), /is not available/);

  repo.updateModifier(mod.id, { is_active: 0 }, '1234');
  assert.throws(() => sell(items[0].id, [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: 50 }]), /is not available/);
  teardown(dir, db);
});

test('enforces modifier group min and max selections', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);
  const items = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string }>;

  const maxGroup = repo.createModifierGroup({ name: 'Sauce', min_select: 0, max_select: 1 }, '1234');
  const sauce1 = repo.createModifier({ modifier_group_id: maxGroup.id, name: 'Chilli', price_delta_minor: 10 }, '1234');
  const sauce2 = repo.createModifier({ modifier_group_id: maxGroup.id, name: 'Garlic', price_delta_minor: 10 }, '1234');
  repo.setItemModifierGroups(items[0].id, [maxGroup.id], '1234');

  const minGroup = repo.createModifierGroup({ name: 'Size', min_select: 1, max_select: 2 }, '1234');
  repo.createModifier({ modifier_group_id: minGroup.id, name: 'Large', price_delta_minor: 100 }, '1234');
  repo.setItemModifierGroups(items[1].id, [minGroup.id], '1234');

  const sell = (itemId: string, modifiers: Array<{ modifier_id: string | null; modifier_name: string; price_delta_minor: number }>) =>
    repo.completeCheckout({
      user_id: user.id,
      order_type: 'DIRECT_SALE',
      items: [{ item_id: itemId, quantity: 1, discount_minor: 0, modifiers }],
      payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
    });

  assert.throws(
    () => sell(items[0].id, [
      { modifier_id: sauce1.id, modifier_name: sauce1.name, price_delta_minor: 10 },
      { modifier_id: sauce2.id, modifier_name: sauce2.name, price_delta_minor: 10 },
    ]),
    /Choose up to 1 for Sauce/
  );
  assert.throws(() => sell(items[1].id, []), /Choose at least 1 for Size/);
  teardown(dir, db);
});

test('held order checkout keeps a deleted modifier snapshot and its price', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id, selling_price_minor FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string; selling_price_minor: number };
  const group = repo.createModifierGroup({ name: 'Add-ons' }, '1234');
  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Cheese', price_delta_minor: 50 }, '1234');
  repo.setItemModifierGroups(item.id, [group.id], '1234');

  const parked = repo.parkOrder({
    user_id: user.id,
    table_tag: 'T1',
    items: [{
      item_id: item.id,
      quantity: 1,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: mod.price_delta_minor }],
    }],
  });
  repo.deleteModifier(mod.id, '1234');
  const loaded = repo.getOrderDetail(parked.order.id)!;
  const snapshot = loaded.items[0].modifiers![0];
  assert.equal(snapshot.modifier_id, null);
  assert.equal(snapshot.modifier_name, 'Extra Cheese');

  const pay = (priceDelta: number) => repo.completeCheckout({
    user_id: user.id,
    order_type: 'DINE_IN',
    existing_order_id: parked.order.id,
    table_tag: 'T1',
    items: [{
      item_id: item.id,
      quantity: 1,
      discount_minor: 0,
      modifiers: [{ modifier_id: null, modifier_name: 'Extra Cheese', price_delta_minor: priceDelta }],
    }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  assert.throws(() => pay(1), /is not available/);
  const detail = pay(snapshot.price_delta_minor);
  assert.equal(detail.order.grand_total_minor, item.selling_price_minor + 50);
  assert.equal(detail.items[0].modifiers?.[0].modifier_name, 'Extra Cheese');
  teardown(dir, db);
});

test('held order keeps modifier id and does not double charge on edit', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };

  const group = repo.createModifierGroup({ name: 'Add-ons', min_select: 0, max_select: 2 }, '1234');
  const mod1 = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Cheese', price_delta_minor: 50 }, '1234');
  const mod2 = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Sauce', price_delta_minor: 25 }, '1234');
  repo.setItemModifierGroups(item.id, [group.id], '1234');

  const parked = repo.parkOrder({
    user_id: user.id,
    table_tag: 'T1',
    items: [{
      item_id: item.id,
      quantity: 1,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod1.id, modifier_name: mod1.name, price_delta_minor: mod1.price_delta_minor }],
    }],
  });
  const saved = repo.getOrderDetail(parked.order.id)!;
  assert.equal(saved.items[0].modifiers?.length, 1);
  assert.equal(saved.items[0].modifiers?.[0].modifier_id, mod1.id);

  // Edit the loaded line: keep the saved modifier and add another one.
  const kept = saved.items[0].modifiers![0];
  const updated = repo.parkOrder({
    existing_order_id: parked.order.id,
    user_id: user.id,
    table_tag: 'T1',
    items: [{
      item_id: item.id,
      quantity: 1,
      discount_minor: 0,
      modifiers: [
        { modifier_id: kept.modifier_id, modifier_name: kept.modifier_name, price_delta_minor: kept.price_delta_minor },
        { modifier_id: mod2.id, modifier_name: mod2.name, price_delta_minor: mod2.price_delta_minor },
      ],
    }],
  });
  assert.equal(updated.items[0].modifiers?.length, 2);
  const names = updated.items[0].modifiers!.map((m: { modifier_name: string }) => m.modifier_name).sort();
  assert.deepEqual(names, ['Extra Cheese', 'Extra Sauce']);
  assert.ok(updated.items[0].line_total_minor > saved.items[0].line_total_minor);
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
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);

  const group = repo.createModifierGroup({ name: 'Extras' }, '1234');
  const mod = repo.createModifier({ modifier_group_id: group.id, name: 'Extra Sauce', price_delta_minor: 20 }, '1234');
  const item = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };
  repo.setItemModifierGroups(item.id, [group.id], '1234');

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

test('modifier linked ingredient is deducted on checkout and restored on void', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);
  const items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string; stock_qty: number }>;
  const parent = items[0];
  const ingredient = items[1];

  const group = repo.createModifierGroup({ name: 'Extras' }, '1234');
  const mod = repo.createModifier({
    modifier_group_id: group.id,
    name: 'Extra Bacon',
    price_delta_minor: 50,
    linked_ingredient_item_id: ingredient.id,
    linked_ingredient_qty: 1.5,
  }, '1234');
  repo.setItemModifierGroups(parent.id, [group.id], '1234');

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{
      item_id: parent.id,
      quantity: 2,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: mod.price_delta_minor }],
    }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });

  const afterSale = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterSale, ingredient.stock_qty - 3);
  const usage = db.prepare('SELECT source, ingredient_item_id, quantity, batch_id FROM order_item_ingredients WHERE order_item_id = ?').get(detail.items[0].id) as { source: string; ingredient_item_id: string; quantity: number; batch_id: string | null };
  assert.equal(usage.source, 'MODIFIER');
  assert.equal(usage.ingredient_item_id, ingredient.id);
  assert.equal(usage.quantity, 3);
  assert.equal(usage.batch_id, null);

  repo.voidOrder(detail.order.id, '1234', 'test void');
  const afterVoid = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterVoid, ingredient.stock_qty);
  teardown(dir, db);
});

test('modifier linked ingredient is restored on partial return from the saved snapshot', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT'], '1234');
  repo.openShift(user.id, 0);
  const items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 2").all() as Array<{ id: string; stock_qty: number }>;
  const parent = items[0];
  const ingredient = items[1];

  const group = repo.createModifierGroup({ name: 'Extras' }, '1234');
  const mod = repo.createModifier({
    modifier_group_id: group.id,
    name: 'Extra Bacon',
    price_delta_minor: 50,
    linked_ingredient_item_id: ingredient.id,
    linked_ingredient_qty: 1.5,
  }, '1234');
  repo.setItemModifierGroups(parent.id, [group.id], '1234');

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{
      item_id: parent.id,
      quantity: 2,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: mod.price_delta_minor }],
    }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });
  const lineId = detail.items[0].id;

  // Change the modifier recipe after the sale. Return must use the saved snapshot.
  repo.updateModifier(mod.id, { linked_ingredient_qty: 10 }, '1234');

  repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    idempotency_key: 'return-1',
    items: [{ order_item_id: lineId, quantity: 1 }],
  });
  const afterFirst = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterFirst, ingredient.stock_qty - 3 + 1.5);

  repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    idempotency_key: 'return-2',
    items: [{ order_item_id: lineId, quantity: 1 }],
  });
  const afterSecond = (db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(ingredient.id) as { stock_qty: number }).stock_qty;
  assert.equal(afterSecond, ingredient.stock_qty);
  teardown(dir, db);
});

test('modifier batched ingredient restores its batch on void', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.updateBusinessCapabilities(['RETAIL', 'RESTAURANT', 'PHARMACY'], '1234');
  repo.openShift(user.id, 0);
  const parent = db.prepare("SELECT id FROM catalog_items WHERE item_type='STOCKED' LIMIT 1").get() as { id: string };
  const batched = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='BATCHED' AND sku='PHM-002'").get() as { id: string; stock_qty: number };
  const batch = db.prepare('SELECT id, qty_remaining FROM item_batches WHERE item_id = ? ORDER BY expiry_date ASC LIMIT 1').get(batched.id) as { id: string; qty_remaining: number };

  const group = repo.createModifierGroup({ name: 'Extras' }, '1234');
  const mod = repo.createModifier({
    modifier_group_id: group.id,
    name: 'Extra Tablet',
    price_delta_minor: 0,
    linked_ingredient_item_id: batched.id,
    linked_ingredient_qty: 1,
  }, '1234');
  repo.setItemModifierGroups(parent.id, [group.id], '1234');

  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{
      item_id: parent.id,
      quantity: 2,
      discount_minor: 0,
      modifiers: [{ modifier_id: mod.id, modifier_name: mod.name, price_delta_minor: 0 }],
    }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });
  const usage = db.prepare('SELECT quantity, batch_id FROM order_item_ingredients WHERE order_item_id = ?').get(detail.items[0].id) as { quantity: number; batch_id: string | null };
  assert.equal(usage.batch_id, batch.id);
  assert.equal(usage.quantity, 2);
  assert.equal((db.prepare('SELECT qty_remaining FROM item_batches WHERE id=?').get(batch.id) as { qty_remaining: number }).qty_remaining, batch.qty_remaining - 2);

  repo.voidOrder(detail.order.id, '1234', 'test void');
  assert.equal((db.prepare('SELECT qty_remaining FROM item_batches WHERE id=?').get(batch.id) as { qty_remaining: number }).qty_remaining, batch.qty_remaining);
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(batched.id) as { stock_qty: number }).stock_qty, batched.stock_qty);
  teardown(dir, db);
});

test('recipe reversal on void uses the saved snapshot after the recipe changes', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.openShift(user.id, 0);
  const items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 3").all() as Array<{ id: string; stock_qty: number }>;
  const parent = items[0];
  const firstIngredient = items[1];
  const secondIngredient = items[2];

  const recipe = repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: firstIngredient.id, quantity_required: 2 }, '1234');
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: parent.id, quantity: 2, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(firstIngredient.id) as { stock_qty: number }).stock_qty, firstIngredient.stock_qty - 4);

  // Replace the recipe after the sale. Void must restore the old ingredient only.
  repo.deleteRecipe(recipe.id, '1234');
  repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: secondIngredient.id, quantity_required: 5 }, '1234');

  repo.voidOrder(detail.order.id, '1234', 'test void');
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(firstIngredient.id) as { stock_qty: number }).stock_qty, firstIngredient.stock_qty);
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(secondIngredient.id) as { stock_qty: number }).stock_qty, secondIngredient.stock_qty);
  teardown(dir, db);
});

test('recipe reversal on return uses the saved snapshot after the recipe changes', () => {
  const { dir, db, repo } = setupDb();
  const user = repo.verifyUserPin('1234');
  repo.openShift(user.id, 0);
  const items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE item_type='STOCKED' LIMIT 3").all() as Array<{ id: string; stock_qty: number }>;
  const parent = items[0];
  const firstIngredient = items[1];
  const secondIngredient = items[2];

  const recipe = repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: firstIngredient.id, quantity_required: 2 }, '1234');
  const detail = repo.completeCheckout({
    user_id: user.id,
    order_type: 'DIRECT_SALE',
    items: [{ item_id: parent.id, quantity: 2, discount_minor: 0 }],
    payments: [{ payment_method: 'CASH', amount_minor: 99999, tendered_minor: 99999 }],
  });
  const lineId = detail.items[0].id;

  repo.deleteRecipe(recipe.id, '1234');
  repo.createRecipe({ parent_item_id: parent.id, ingredient_item_id: secondIngredient.id, quantity_required: 5 }, '1234');

  repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    idempotency_key: 'return-1',
    items: [{ order_item_id: lineId, quantity: 1 }],
  });
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(firstIngredient.id) as { stock_qty: number }).stock_qty, firstIngredient.stock_qty - 2);
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(secondIngredient.id) as { stock_qty: number }).stock_qty, secondIngredient.stock_qty);

  repo.processReturn({
    original_order_id: detail.order.id,
    user_id: user.id,
    manager_pin: '1234',
    idempotency_key: 'return-2',
    items: [{ order_item_id: lineId, quantity: 1 }],
  });
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(firstIngredient.id) as { stock_qty: number }).stock_qty, firstIngredient.stock_qty);
  assert.equal((db.prepare('SELECT stock_qty FROM catalog_items WHERE id=?').get(secondIngredient.id) as { stock_qty: number }).stock_qty, secondIngredient.stock_qty);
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
