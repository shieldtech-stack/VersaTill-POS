import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  CATALOG_ITEM_TYPES,
  CATALOG_SCOPES,
  CATALOG_ROUTES,
  isServiceItemType,
  isStockDeductedItemType,
  normalizeCatalogInput,
  checkCreditLimit,
  validateCheckoutPayments,
  validateMpesaReference,
  requiresControlledDrugNote,
  canVoidOrder,
  validateStockAdjustment,
  serviceItemCreatesNoStockMovement,
  computeShiftVariance,
  computeCartTotals,
  BUSINESS_CAPABILITIES,
  normalizeBusinessConfig,
  capabilitiesFromVerticalPreset,
} from '../src/shared/rules';
import type { CatalogItemInput, OutletProfile, User } from '../src/shared/types';

describe('catalog item type helpers', () => {
  test('isServiceItemType true only for SERVICE', () => {
    assert.equal(isServiceItemType('SERVICE'), true);
    assert.equal(isServiceItemType('STOCKED'), false);
    assert.equal(isServiceItemType('BATCHED'), false);
  });

  test('isStockDeductedItemType true for STOCKED and BATCHED', () => {
    assert.equal(isStockDeductedItemType('STOCKED'), true);
    assert.equal(isStockDeductedItemType('BATCHED'), true);
    assert.equal(isStockDeductedItemType('SERVICE'), false);
  });

  test('serviceItemCreatesNoStockMovement true only for SERVICE', () => {
    assert.equal(serviceItemCreatesNoStockMovement('SERVICE'), true);
    assert.equal(serviceItemCreatesNoStockMovement('STOCKED'), false);
    assert.equal(serviceItemCreatesNoStockMovement('BATCHED'), false);
  });
});

describe('normalizeCatalogInput', () => {
  const base: CatalogItemInput = {
    sku: '  SKU-1  ',
    name: '  Widget  ',
    item_type: 'STOCKED',
    vertical_scope: 'ALL',
    selling_price_minor: 1000,
    cost_price_minor: 500,
    tax_rate_bps: 1600,
    stock_qty: 5,
    reorder_level: 2,
    printer_route: 'RECEIPT',
    is_controlled_drug: 0,
  };

  test('trims sku/name and normalizes optional fields', () => {
    const out = normalizeCatalogInput(base);
    assert.equal(out.sku, 'SKU-1');
    assert.equal(out.name, 'Widget');
    assert.equal(out.category_id, null);
    assert.equal(out.barcode, null);
    assert.equal(out.generic_name, null);
    assert.equal(out.service_duration_mins, null);
    assert.equal(out.is_controlled_drug, 0);
  });

  test('preserves a service duration when provided', () => {
    const out = normalizeCatalogInput({ ...base, item_type: 'SERVICE', service_duration_mins: 30 });
    assert.equal(out.service_duration_mins, 30);
  });

  test('clears empty service duration', () => {
    const out = normalizeCatalogInput({ ...base, item_type: 'SERVICE', service_duration_mins: '' as any });
    assert.equal(out.service_duration_mins, null);
  });

  test('rejects missing sku', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, sku: '   ' }), /SKU is required/);
  });

  test('rejects missing name', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, name: '' }), /Item name is required/);
  });

  test('rejects invalid item type', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, item_type: 'FOO' as any }), /Invalid item type/);
  });

  test('rejects invalid vertical scope', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, vertical_scope: 'NOPE' as any }), /Invalid vertical scope/);
  });

  test('rejects invalid printer route', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, printer_route: 'X' as any }), /Invalid printer route/);
  });

  test('rejects negative selling price', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, selling_price_minor: -1 }), /Selling price cannot be negative/);
  });

  test('rejects negative cost price', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, cost_price_minor: -1 }), /Cost price cannot be negative/);
  });

  test('rejects tax rate above 100 percent', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, tax_rate_bps: 10001 }), /Tax rate must be between/);
  });

  test('rejects negative reorder level', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, reorder_level: -1 }), /Reorder level cannot be negative/);
  });

  test('rejects negative stock quantity', () => {
    assert.throws(() => normalizeCatalogInput({ ...base, stock_qty: -1 }), /Stock quantity cannot be negative/);
  });

  test('rejects negative service duration', () => {
    assert.throws(
      () => normalizeCatalogInput({ ...base, item_type: 'SERVICE', service_duration_mins: -5 }),
      /Service duration cannot be negative/
    );
  });

  test('defaults scope/route/stock/reorder when omitted', () => {
    const input: CatalogItemInput = {
      sku: 'S2',
      name: 'Thing',
      vertical_scope: 'ALL',
      item_type: 'SERVICE',
      selling_price_minor: 100,
      cost_price_minor: 0,
      tax_rate_bps: 0,
      reorder_level: 0,
      printer_route: 'RECEIPT',
      is_controlled_drug: 0,
    };
    const out = normalizeCatalogInput(input);
    assert.equal(out.vertical_scope, 'ALL');
    assert.equal(out.stock_qty, 0);
  });

  test('constants include expected values', () => {
    assert.deepEqual([...CATALOG_ITEM_TYPES], ['STOCKED', 'NON_STOCK', 'SERVICE', 'BATCHED']);
    assert.ok(CATALOG_SCOPES.includes('ALL'));
    assert.ok(CATALOG_ROUTES.includes('RECEIPT'));
  });
});

describe('checkCreditLimit', () => {
  test('returns available credit', () => {
    const r = checkCreditLimit(1000, 300, 0);
    assert.equal(r.ok, true);
    assert.equal(r.availableMinor, 700);
  });

  test('allows request within available credit', () => {
    const r = checkCreditLimit(1000, 300, 700);
    assert.equal(r.ok, true);
    assert.equal(r.availableMinor, 700);
  });

  test('rejects request exceeding available credit', () => {
    const r = checkCreditLimit(1000, 300, 701);
    assert.equal(r.ok, false);
    assert.match(r.message || '', /Credit limit exceeded/);
  });

  test('zero or negative request is always ok', () => {
    assert.equal(checkCreditLimit(0, 0, 0).ok, true);
    assert.equal(checkCreditLimit(0, 0, -5).ok, true);
  });

  test('available never below zero', () => {
    const r = checkCreditLimit(100, 200, 0);
    assert.equal(r.availableMinor, 0);
  });
});

describe('validateCheckoutPayments', () => {
  test('null when sufficient', () => {
    assert.equal(validateCheckoutPayments(1000, 1000), null);
    assert.equal(validateCheckoutPayments(1500, 1000), null);
  });

  test('error when insufficient', () => {
    const e = validateCheckoutPayments(900, 1000);
    assert.match(e || '', /Insufficient payment/);
  });
});

describe('validateMpesaReference', () => {
  test('requires reference for MPESA', () => {
    assert.match(validateMpesaReference('MPESA', '') || '', /confirmation reference/);
    assert.match(validateMpesaReference('MPESA', null) || '', /confirmation reference/);
    assert.equal(validateMpesaReference('MPESA', 'ABC123'), null);
  });

  test('no requirement for other methods', () => {
    assert.equal(validateMpesaReference('CASH', null), null);
    assert.equal(validateMpesaReference('CARD', ''), null);
  });
});

describe('requiresControlledDrugNote', () => {
  test('false when not required', () => {
    assert.equal(requiresControlledDrugNote(true, null, null, false), false);
  });

  test('false when no controlled drug', () => {
    assert.equal(requiresControlledDrugNote(false, null, null, true), false);
  });

  test('true when controlled drug and no customer or notes', () => {
    assert.equal(requiresControlledDrugNote(true, null, null, true), true);
    assert.equal(requiresControlledDrugNote(true, '  ', '  ', true), true);
  });

  test('false when customer or notes present', () => {
    assert.equal(requiresControlledDrugNote(true, 'John', null, true), false);
    assert.equal(requiresControlledDrugNote(true, null, 'Rx note', true), false);
  });
});

describe('canVoidOrder', () => {
  test('already voided cannot void', () => {
    const r = canVoidOrder('VOIDED');
    assert.equal(r.canVoid, false);
    assert.equal(r.restoresStockAndCredit, false);
  });

  test('completed void restores stock and credit', () => {
    const r = canVoidOrder('COMPLETED');
    assert.equal(r.canVoid, true);
    assert.equal(r.restoresStockAndCredit, true);
  });

  test('other statuses can void without restore', () => {
    const r = canVoidOrder('HELD');
    assert.equal(r.canVoid, true);
    assert.equal(r.restoresStockAndCredit, false);
  });
});

describe('validateStockAdjustment', () => {
  test('service item cannot adjust', () => {
    assert.match(
      validateStockAdjustment({ itemType: 'SERVICE', movementType: 'ADJUSTMENT', qtyDelta: 1, isBatchedPharmacy: false }) || '',
      /Cannot adjust stock on a non-stock or service item/
    );
    assert.match(
      validateStockAdjustment({ itemType: 'NON_STOCK', movementType: 'ADJUSTMENT', qtyDelta: 1, isBatchedPharmacy: false }) || '',
      /Cannot adjust stock on a non-stock or service item/
    );
  });

  test('batched restock requires batch and expiry', () => {
    const r = validateStockAdjustment({
      itemType: 'BATCHED',
      movementType: 'RESTOCK_IN',
      qtyDelta: 5,
      batchNumber: '',
      expiryDate: '',
      isBatchedPharmacy: true,
    });
    assert.match(r || '', /Batch number and expiry date/);
  });

  test('batched restock requires positive qty', () => {
    const r = validateStockAdjustment({
      itemType: 'BATCHED',
      movementType: 'RESTOCK_IN',
      qtyDelta: 0,
      batchNumber: 'B1',
      expiryDate: '2027-01-01',
      isBatchedPharmacy: true,
    });
    assert.match(r || '', /Restock quantity must be positive/);
  });

  test('valid batched restock returns null', () => {
    const r = validateStockAdjustment({
      itemType: 'BATCHED',
      movementType: 'RESTOCK_IN',
      qtyDelta: 5,
      batchNumber: 'B1',
      expiryDate: '2027-01-01',
      isBatchedPharmacy: true,
    });
    assert.equal(r, null);
  });

  test('non-batched adjustment returns null', () => {
    const r = validateStockAdjustment({
      itemType: 'STOCKED',
      movementType: 'ADJUSTMENT',
      qtyDelta: -2,
      isBatchedPharmacy: false,
    });
    assert.equal(r, null);
  });
});

describe('computeShiftVariance', () => {
  test('counted minus expected', () => {
    assert.equal(computeShiftVariance(1000, 1200), 200);
    assert.equal(computeShiftVariance(1000, 900), -100);
  });
});

describe('computeCartTotals', () => {
  const profile: Pick<OutletProfile, 'feature_flags'> = {
    feature_flags: {
      barcodeFirst: true,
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

  test('empty cart yields zeros', () => {
    const r = computeCartTotals({ cart: [], profile, users: [] });
    assert.deepEqual(r, {
      subtotalMinor: 0,
      discountTotalMinor: 0,
      taxTotalMinor: 0,
      grandTotalMinor: 0,
      commissionTotalMinor: 0,
    });
  });

  test('single line inclusive vat', () => {
    const r = computeCartTotals({
      cart: [
        {
          item: { selling_price_minor: 1000, tax_rate_bps: 1600 },
          quantity: 2,
          discountMinor: 0,
          assignedStaffId: null,
        },
      ],
      profile,
      users: [],
    });
    assert.equal(r.grandTotalMinor, 2000);
    assert.ok(r.taxTotalMinor > 0);
  });

  test('commission applied when staff assigned and enabled', () => {
    const users: Pick<User, 'id' | 'commission_rate_bps'>[] = [{ id: 'u1', commission_rate_bps: 1000 }];
    const r = computeCartTotals({
      cart: [
        {
          item: { selling_price_minor: 1000, tax_rate_bps: 0 },
          quantity: 1,
          discountMinor: 0,
          assignedStaffId: 'u1',
        },
      ],
      profile,
      users,
    });
    assert.equal(r.commissionTotalMinor, 100); // 10% of 1000
  });

  test('no commission when staff commission disabled', () => {
    const p = { feature_flags: { ...profile.feature_flags, enableStaffCommission: false } };
    const users: Pick<User, 'id' | 'commission_rate_bps'>[] = [{ id: 'u1', commission_rate_bps: 1000 }];
    const r = computeCartTotals({
      cart: [
        {
          item: { selling_price_minor: 1000, tax_rate_bps: 0 },
          quantity: 1,
          discountMinor: 0,
          assignedStaffId: 'u1',
        },
      ],
      profile: p,
      users,
    });
    assert.equal(r.commissionTotalMinor, 0);
  });

  test('vat zero when not vat registered', () => {
    const p = { feature_flags: { ...profile.feature_flags, vatRegistered: false } };
    const r = computeCartTotals({
      cart: [
        {
          item: { selling_price_minor: 1000, tax_rate_bps: 1600 },
          quantity: 1,
          discountMinor: 0,
          assignedStaffId: null,
        },
      ],
      profile: p,
      users: [],
    });
    assert.equal(r.taxTotalMinor, 0);
  });

  test('modifier price deltas change the unit price', () => {
    const r = computeCartTotals({
      cart: [
        {
          item: { selling_price_minor: 1000, tax_rate_bps: 0 },
          quantity: 2,
          discountMinor: 0,
          assignedStaffId: null,
          modifiers: [{ price_delta_minor: 50 }, { price_delta_minor: 25 }],
        },
      ],
      profile,
      users: [],
    });
    assert.equal(r.grandTotalMinor, 2150);
  });
});

describe('business config', () => {
  test('capabilitiesFromVerticalPreset returns preset capability', () => {
    assert.deepEqual(capabilitiesFromVerticalPreset('RETAIL'), ['RETAIL']);
  });

  test('normalizeBusinessConfig defaults version and validates capabilities', () => {
    const cfg = normalizeBusinessConfig({ capabilities: ['retail', 'services'] });
    assert.equal(cfg.version, 1);
    assert.deepEqual(cfg.capabilities, ['RETAIL', 'SERVICES']);
  });

  test('normalizeBusinessConfig rejects unknown capability', () => {
    assert.throws(() => normalizeBusinessConfig({ capabilities: ['NOPE'] }), /Unsupported business capability/);
  });

  test('normalizeBusinessConfig rejects empty capabilities', () => {
    assert.throws(() => normalizeBusinessConfig({ capabilities: [] }), /At least one business capability/);
  });

  test('normalizeBusinessConfig rejects invalid version', () => {
    assert.throws(() => normalizeBusinessConfig({ version: 0, capabilities: ['RETAIL'] }), /positive integer/);
  });

  test('BUSINESS_CAPABILITIES contains expected values', () => {
    assert.ok(BUSINESS_CAPABILITIES.includes('RETAIL'));
    assert.ok(BUSINESS_CAPABILITIES.includes('SERVICES'));
  });
});