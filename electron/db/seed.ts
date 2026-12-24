import type Database from 'better-sqlite3';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FeatureFlags, VerticalPreset } from '../../src/shared/types';
import { uuidv7 } from './database';

export function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(pin: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derived = scryptSync(pin, salt, 32);
  if (keyBuffer.length !== derived.length) return false;
  return timingSafeEqual(keyBuffer, derived);
}

export const PRESET_FLAGS: Record<VerticalPreset, FeatureFlags> = {
  RETAIL: {
    barcodeFirst: true,
    showQuickGrid: true,
    enableBatchesExpiry: false,
    blockExpiredSales: false,
    requireRxForControlled: false,
    enableTableTags: false,
    enableKitchenTicket: false,
    enableStaffCommission: false,
    defaultTaxMode: 'INCLUSIVE',
    vatRegistered: true,
    defaultVatRateBps: 1600,
  },
  RESTAURANT: {
    barcodeFirst: false,
    showQuickGrid: true,
    enableBatchesExpiry: false,
    blockExpiredSales: false,
    requireRxForControlled: false,
    enableTableTags: true,
    enableKitchenTicket: true,
    enableStaffCommission: false,
    defaultTaxMode: 'INCLUSIVE',
    vatRegistered: true,
    defaultVatRateBps: 1600,
  },
  PHARMACY: {
    barcodeFirst: true,
    showQuickGrid: false,
    enableBatchesExpiry: true,
    blockExpiredSales: true,
    requireRxForControlled: true,
    enableTableTags: false,
    enableKitchenTicket: false,
    enableStaffCommission: false,
    defaultTaxMode: 'INCLUSIVE',
    vatRegistered: true,
    defaultVatRateBps: 1600,
  },
  SALON: {
    barcodeFirst: false,
    showQuickGrid: true,
    enableBatchesExpiry: false,
    blockExpiredSales: false,
    requireRxForControlled: false,
    enableTableTags: false,
    enableKitchenTicket: false,
    enableStaffCommission: true,
    defaultTaxMode: 'INCLUSIVE',
    vatRegistered: true,
    defaultVatRateBps: 1600,
  },
};

export const PRESET_BUSINESS_NAMES: Record<VerticalPreset, string> = {
  RETAIL: 'Savannah Mart Mini-Supermarket',
  RESTAURANT: 'Kibandanski Grill & Bistro',
  PHARMACY: 'Uzima Care Pharmacy',
  SALON: 'Luxe Studio Salon & Barber',
};

function offsetDaysIso(daysFromToday: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  return d.toISOString().slice(0, 10);
}

export function seedIfEmpty(db: Database.Database): void {
  const profileCount = db.prepare('SELECT COUNT(*) as cnt FROM outlet_profile').get() as { cnt: number };
  if (profileCount.cnt > 0) return;

  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    // 1. Default Outlet Profile (starts as RETAIL, switchable in-app)
    db.prepare(`
      INSERT INTO outlet_profile (
        id, business_id, business_name, branch_name, tax_pin, phone, currency_code,
        vertical_preset, capabilities_json, config_version, feature_flags_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uuidv7(),
      uuidv7(),
      PRESET_BUSINESS_NAMES.RETAIL,
      'Main Branch - Nairobi',
      'P051234567Z',
      '+254 700 123 456',
      'KES',
      'RETAIL',
      JSON.stringify(['RETAIL']),
      1,
      JSON.stringify(PRESET_FLAGS.RETAIL),
      now
    );

    // 2. Users (Demo PINs: 1234, 1111, 2222, 3333, 4444)
    const insertUser = db.prepare(`
      INSERT INTO users (id, full_name, username, pin_hash, role, commission_rate_bps, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `);

    insertUser.run(uuidv7(), 'Admin Manager', 'admin', hashPin('1234'), 'MANAGER', 0, now);
    insertUser.run(uuidv7(), 'Grace Wanjiku', 'grace', hashPin('1111'), 'CASHIER', 0, now);
    insertUser.run(uuidv7(), 'Dr. Brian Otieno', 'brian', hashPin('2222'), 'PHARMACIST', 0, now);
    insertUser.run(uuidv7(), 'Mercy Chebet', 'mercy', hashPin('3333'), 'STYLIST', 3000, now); // 30%
    insertUser.run(uuidv7(), 'Kevin Mwangi', 'kevin', hashPin('4444'), 'STYLIST', 2500, now); // 25%

    // 3. Categories
    const insertCat = db.prepare(`
      INSERT INTO categories (id, name, vertical_scope, color_hex, sort_order)
      VALUES (?, ?, ?, ?, ?)
    `);

    const catGroceries = uuidv7();
    const catBeverages = uuidv7();
    const catKitchen = uuidv7();
    const catBar = uuidv7();
    const catAntibiotics = uuidv7();
    const catOtc = uuidv7();
    const catHairServices = uuidv7();
    const catRetailBeauty = uuidv7();

    insertCat.run(catGroceries, 'Groceries & Staples', 'RETAIL', '#0f766e', 1);
    insertCat.run(catBeverages, 'Drinks & Snacks', 'RETAIL', '#0369a1', 2);
    insertCat.run(catKitchen, 'Main Grill & Meals', 'RESTAURANT', '#b45309', 3);
    insertCat.run(catBar, 'Drinks & Bar', 'RESTAURANT', '#7c2d12', 4);
    insertCat.run(catAntibiotics, 'Prescription / Rx', 'PHARMACY', '#1d4ed8', 5);
    insertCat.run(catOtc, 'OTC & Pain Relief', 'PHARMACY', '#047857', 6);
    insertCat.run(catHairServices, 'Salon & Grooming', 'SALON', '#9333ea', 7);
    insertCat.run(catRetailBeauty, 'Beauty Products', 'SALON', '#be185d', 8);

    // 4. Catalog Items (minor units: KES 65.00 = 6500)
    const insertItem = db.prepare(`
      INSERT INTO catalog_items (
        id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
        selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
        printer_route, is_controlled_drug, service_duration_mins, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);

    // --- RETAIL ITEMS ---
    insertItem.run(uuidv7(), catGroceries, 'RET-001', '6161100010011', 'Brookside Fresh Milk 500ml', null, 'STOCKED', 'RETAIL', 6500, 5200, 0, 48, 12, 'RECEIPT', 0, null, now);
    insertItem.run(uuidv7(), catGroceries, 'RET-002', '6161100010028', 'Jogoo Maize Meal 2kg', null, 'STOCKED', 'RETAIL', 16500, 14000, 0, 30, 10, 'RECEIPT', 0, null, now);
    insertItem.run(uuidv7(), catGroceries, 'RET-003', '6161100010035', 'Blue Band Margarine 500g', null, 'STOCKED', 'RETAIL', 28000, 22500, 1600, 18, 5, 'RECEIPT', 0, null, now);
    insertItem.run(uuidv7(), catGroceries, 'RET-004', '6161100010042', 'Menengai Bar Soap 1kg', null, 'STOCKED', 'RETAIL', 24000, 19500, 1600, 25, 6, 'RECEIPT', 0, null, now);
    insertItem.run(uuidv7(), catBeverages, 'RET-005', '5449000000996', 'Coca-Cola PET 500ml', null, 'STOCKED', 'RETAIL', 7000, 5000, 1600, 60, 15, 'RECEIPT', 0, null, now);

    // --- RESTAURANT ITEMS ---
    insertItem.run(uuidv7(), catKitchen, 'RES-001', null, 'Nyama Choma Platter 1/2kg', null, 'STOCKED', 'RESTAURANT', 95000, 60000, 1600, 20, 4, 'KITCHEN', 0, null, now);
    insertItem.run(uuidv7(), catKitchen, 'RES-002', null, 'Beef Pilau Special', null, 'STOCKED', 'RESTAURANT', 45000, 22000, 1600, 25, 5, 'KITCHEN', 0, null, now);
    insertItem.run(uuidv7(), catKitchen, 'RES-003', null, 'Tilapia Fry & Ugali', null, 'STOCKED', 'RESTAURANT', 75000, 43000, 1600, 15, 3, 'KITCHEN', 0, null, now);
    insertItem.run(uuidv7(), catKitchen, 'RES-004', null, 'Masala Chips', null, 'STOCKED', 'RESTAURANT', 25000, 11000, 1600, 40, 8, 'KITCHEN', 0, null, now);
    insertItem.run(uuidv7(), catBar, 'RES-005', null, 'Kenyan Masala Chai', null, 'STOCKED', 'RESTAURANT', 12000, 4000, 1600, 100, 10, 'BAR', 0, null, now);
    insertItem.run(uuidv7(), catBar, 'RES-006', null, 'Fresh Passion Juice', null, 'STOCKED', 'RESTAURANT', 20000, 7500, 1600, 30, 5, 'BAR', 0, null, now);

    // --- PHARMACY ITEMS + BATCHES ---
    const amoxId = uuidv7();
    const paraId = uuidv7();
    const cetId = uuidv7();
    const coartemId = uuidv7();

    insertItem.run(amoxId, catAntibiotics, 'PHM-001', '616400100101', 'Amoxil 500mg Caps (10s)', 'Amoxicillin', 'BATCHED', 'PHARMACY', 15000, 8500, 0, 35, 10, 'RECEIPT', 1, null, now);
    insertItem.run(paraId, catOtc, 'PHM-002', '616400100102', 'Panadol Extra (10s)', 'Paracetamol + Caffeine', 'BATCHED', 'PHARMACY', 8000, 4500, 0, 50, 15, 'RECEIPT', 0, null, now);
    insertItem.run(cetId, catOtc, 'PHM-003', '616400100103', 'Zyrtec 10mg Tabs (10s)', 'Cetirizine', 'BATCHED', 'PHARMACY', 12000, 6000, 0, 24, 8, 'RECEIPT', 0, null, now);
    insertItem.run(coartemId, catAntibiotics, 'PHM-004', '616400100104', 'Coartem 20/120mg (24s)', 'Artemether + Lumefantrine', 'BATCHED', 'PHARMACY', 35000, 21000, 0, 18, 5, 'RECEIPT', 1, null, now);

    const insertBatch = db.prepare(`
      INSERT INTO item_batches (id, item_id, batch_number, expiry_date, qty_remaining, cost_price_minor, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // Amoxil: 1 batch expiring in 18 days (FEFO priority + warning), 1 fresh batch
    insertBatch.run(uuidv7(), amoxId, 'AMX-26A', offsetDaysIso(18), 10, 8500, now);
    insertBatch.run(uuidv7(), amoxId, 'AMX-27B', offsetDaysIso(380), 25, 8500, now);

    // Panadol: fresh batch
    insertBatch.run(uuidv7(), paraId, 'PAN-901', offsetDaysIso(420), 50, 4500, now);

    // Cetirizine: 1 EXPIRED batch (to demo expiry blocking) + 1 valid batch
    insertBatch.run(uuidv7(), cetId, 'CET-OLD', offsetDaysIso(-12), 4, 6000, now);
    insertBatch.run(uuidv7(), cetId, 'CET-NEW', offsetDaysIso(240), 20, 6000, now);

    // Coartem: valid batch
    insertBatch.run(uuidv7(), coartemId, 'COA-550', offsetDaysIso(300), 18, 21000, now);

    // --- SALON & BARBERSHOP ITEMS ---
    insertItem.run(uuidv7(), catHairServices, 'SAL-001', null, 'Executive Haircut & Beard', null, 'SERVICE', 'SALON', 50000, 0, 1600, 0, 0, 'RECEIPT', 0, 30, now);
    insertItem.run(uuidv7(), catHairServices, 'SAL-002', null, 'Knotless Braids (Medium)', null, 'SERVICE', 'SALON', 350000, 0, 1600, 0, 0, 'RECEIPT', 0, 180, now);
    insertItem.run(uuidv7(), catHairServices, 'SAL-003', null, 'Gel Manicure', null, 'SERVICE', 'SALON', 120000, 0, 1600, 0, 0, 'RECEIPT', 0, 45, now);
    insertItem.run(uuidv7(), catHairServices, 'SAL-004', null, 'Deep Conditioning Steam', null, 'SERVICE', 'SALON', 150000, 0, 1600, 0, 0, 'RECEIPT', 0, 60, now);
    insertItem.run(uuidv7(), catRetailBeauty, 'SAL-005', '616900500112', 'Argan Hair Serum 100ml', null, 'STOCKED', 'SALON', 110000, 65000, 1600, 14, 3, 'RECEIPT', 0, null, now);
  });

  tx();
}