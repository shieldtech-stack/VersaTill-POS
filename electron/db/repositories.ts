import type Database from 'better-sqlite3';
import type {
  CartLineInput,
  CatalogItem,
  CatalogItemInput,
  Category,
  CheckoutRequest,
  CreateCustomerInput,
  UpdateCustomerInput,
  Customer,
  CustomerHistory,
  CustomerLedgerEntry,
  CustomerPaymentRequest,
  Supplier,
  SupplierHistory,
  ItemBatch,
  OrderDetail,
  OrderItemRecord,
  OrderRecord,
  OrderStatus,
  OutletProfile,
  BusinessProfileInput,
  ParkOrderRequest,
  PaymentRecord,
  Shift,
  StaffCommissionSummary,
  StockAdjustmentRequest,
  TerminalContext,
  User,
  TaxMode,
  VerticalPreset,
  BusinessCapability,
  ZReportSummary,
  PayHeroConfig,
  PaymentProviderTransaction,
  PaymentProviderTransactionStatus,
  SerialUnit,
  ModifierGroup,
  Modifier,
  RecipeBom,
  CreateModifierGroupInput,
  CreateModifierInput,
  CreateRecipeInput,
} from '../../src/shared/types';
import { allocateFefoBatches, calculateLineTotals, formatKes, convertQuantityToBase, convertBaseToUom } from '../../src/shared/pricing';
import {
  normalizeCatalogInput,
  checkCreditLimit,
  validateCheckoutPayments,
  validateMpesaReference,
  requiresControlledDrugNote,
  canVoidOrder,
  validateStockAdjustment,
  isStockDeductedItemType,
  NormalizedCatalogInput,
  normalizeBusinessConfig,
  hasPermission,
  BusinessConflictError,
  checkStockAvailability,
  hasCapability,
  requireCapabilityEnabled,
} from '../../src/shared/rules';
import { getDb, uuidv7 } from './database';
import { enqueueOutbox, enqueueCustomerLedgerEvent } from './outbox';
import { PRESET_BUSINESS_NAMES, PRESET_FLAGS, seedIfEmpty, verifyPinHash } from './seed';
import {
  mergePresetFeatureFlags,
  normalizeBusinessTypes,
  normalizeCurrencyCode,
  primaryPresetFromTypes,
} from '../../src/shared/setupRules';
import { getTerminalName } from './settings';

interface RawOutletProfile {
  id: string;
  business_id: string;
  business_name: string;
  branch_name: string;
  tax_pin: string;
  phone: string;
  currency_code: string;
  receipt_header: string;
  receipt_footer: string;
  vertical_preset: VerticalPreset;
  capabilities_json: string;
  config_version: number;
  feature_flags_json: string;
  updated_at: string;
}

export function getOutletProfile(): OutletProfile {
  const db = getDb();
  const row = db.prepare('SELECT * FROM outlet_profile LIMIT 1').get() as RawOutletProfile;
  return {
    id: row.id,
    business_id: row.business_id,
    business_name: row.business_name,
    branch_name: row.branch_name,
    tax_pin: row.tax_pin,
    phone: row.phone,
    currency_code: row.currency_code,
    receipt_header: row.receipt_header ?? '',
    receipt_footer: row.receipt_footer ?? '',
    vertical_preset: row.vertical_preset,
    capabilities: (() => {
      try {
        const parsed = JSON.parse(row.capabilities_json || '[]');
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // fall through
      }
      return [row.vertical_preset];
    })(),
    config_version: Number.isInteger(row.config_version) && row.config_version > 0 ? row.config_version : 1,
    feature_flags: (() => {
      const f = JSON.parse(row.feature_flags_json) as Record<string, unknown>;
      if (typeof f.vatRegistered !== 'boolean') f.vatRegistered = true;
      if (typeof f.defaultVatRateBps !== 'number') f.defaultVatRateBps = 1600;
      return f as unknown as OutletProfile['feature_flags'];
    })(),
    updated_at: row.updated_at,
  };
}

export function switchVerticalPreset(preset: VerticalPreset, businessName?: string, managerPin?: string): OutletProfile {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'change the business preset', { entityType: 'business_profile', summary: `Switched preset to ${preset}` });
  const db = getDb();
  const now = new Date().toISOString();
  const current = getOutletProfile();
  const flags = {
    ...PRESET_FLAGS[preset],
    vatRegistered: current.feature_flags.vatRegistered,
    defaultTaxMode: current.feature_flags.defaultTaxMode,
    defaultVatRateBps: current.feature_flags.defaultVatRateBps,
  };
  const nextName = businessName?.trim() || PRESET_BUSINESS_NAMES[preset];
  const config = normalizeBusinessConfig({ version: current.config_version + 1, capabilities: [preset] });

  db.transaction(() => {
    db.prepare(`
      UPDATE outlet_profile
      SET vertical_preset = ?, capabilities_json = ?, config_version = ?, business_name = ?, feature_flags_json = ?, updated_at = ?
    `).run(
      preset,
      JSON.stringify(config.capabilities),
      config.version,
      nextName,
      JSON.stringify(flags),
      now
    );
  })();

  return getOutletProfile();
}

export function setVatConfig(
  vatRegistered: boolean,
  defaultTaxMode: TaxMode,
  defaultVatRateBps: number,
  managerPin?: string
): OutletProfile {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'change tax settings');
  const db = getDb();
  const now = new Date().toISOString();
  const profile = getOutletProfile();
  const flags = { ...profile.feature_flags, vatRegistered, defaultTaxMode, defaultVatRateBps };

  db.transaction(() => {
    db.prepare(`UPDATE outlet_profile SET feature_flags_json = ?, updated_at = ?`).run(
      JSON.stringify(flags),
      now
    );
  })();

  return getOutletProfile();
}

export function updateBusinessCapabilities(capabilities: string[], managerPin?: string): OutletProfile {
  requirePermissionPin(managerPin ?? '', 'business.configure', 'change business capabilities');
  const db = getDb();
  const now = new Date().toISOString();
  const current = getOutletProfile();
  const config = normalizeBusinessConfig({ version: current.config_version + 1, capabilities });
  const presetTypes = normalizeBusinessTypes(config.capabilities);
  const preset = presetTypes.length > 0 ? primaryPresetFromTypes(presetTypes) : current.vertical_preset;
  const flags = mergePresetFeatureFlags(presetTypes.length > 0 ? presetTypes : [current.vertical_preset], PRESET_FLAGS, {
    vatRegistered: current.feature_flags.vatRegistered,
    defaultTaxMode: current.feature_flags.defaultTaxMode,
    defaultVatRateBps: current.feature_flags.defaultVatRateBps,
  });
  db.transaction(() => {
    db.prepare(
      'UPDATE outlet_profile SET capabilities_json = ?, config_version = ?, vertical_preset = ?, feature_flags_json = ?, updated_at = ?'
    ).run(
      JSON.stringify(config.capabilities),
      config.version,
      preset,
      JSON.stringify(flags),
      now
    );
  })();
  return getOutletProfile();
}

export function requireCapability(capability: BusinessCapability | string, action: string = 'use this feature'): void {
  const profile = getOutletProfile();
  requireCapabilityEnabled(profile.capabilities, capability, action);
}

export function isCapabilityEnabledForProfile(
  capability: BusinessCapability | string
): boolean {
  return hasCapability(getOutletProfile().capabilities, capability);
}

// ---------------------------------------------------------------------------
// PayHero M-Pesa provider settings and transaction tracking.
// ---------------------------------------------------------------------------

const PAYHERO_CONFIG_KEY = 'payhero_config';
const PAYHERO_ENC_PREFIX = 'enc:';

function encodePayHeroPassword(value: string): string {
  if (!value) return '';
  return PAYHERO_ENC_PREFIX + Buffer.from(value, 'utf8').toString('base64');
}

function decodePayHeroPassword(value: unknown): string {
  const raw = String(value ?? '');
  if (!raw) return '';
  if (!raw.startsWith(PAYHERO_ENC_PREFIX)) return raw; // legacy plain text
  try {
    return Buffer.from(raw.slice(PAYHERO_ENC_PREFIX.length), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

export function getPayHeroConfigRaw(): PayHeroConfig {
  const db = getDb();
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(PAYHERO_CONFIG_KEY) as { value: string } | undefined;
  if (!row) {
    return { username: '', password: '', channelId: 0, callbackUrl: '', enabled: false };
  }
  try {
    const parsed = JSON.parse(row.value) as Partial<PayHeroConfig>;
    return {
      username: String(parsed.username ?? ''),
      password: decodePayHeroPassword(parsed.password),
      channelId: Number(parsed.channelId ?? 0) || 0,
      callbackUrl: String(parsed.callbackUrl ?? ''),
      enabled: parsed.enabled === true,
    };
  } catch {
    return { username: '', password: '', channelId: 0, callbackUrl: '', enabled: false };
  }
}

export function getPayHeroConfig(): PayHeroConfig {
  const raw = getPayHeroConfigRaw();
  return { ...raw, password: '' }; // never expose the stored password to clients
}

export function savePayHeroConfig(config: PayHeroConfig, managerPin?: string): PayHeroConfig {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'change PayHero settings');
  const db = getDb();
  const now = new Date().toISOString();
  const rawExisting = getPayHeroConfigRaw();
  const incomingPassword = String(config?.password ?? '').trim();
  const finalPassword = incomingPassword !== '' ? incomingPassword : rawExisting.password;
  const normalized: PayHeroConfig = {
    username: String(config?.username ?? '').trim(),
    password: encodePayHeroPassword(finalPassword),
    channelId: Number(config?.channelId ?? 0) || 0,
    callbackUrl: String(config?.callbackUrl ?? '').trim(),
    enabled: config?.enabled === true,
  };
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(PAYHERO_CONFIG_KEY, JSON.stringify(normalized), now);
  // Return a masked copy (never the stored secret).
  return { ...getPayHeroConfigRaw(), password: '' };
  // Note: password returned empty by design.
}

function rowToProviderTransaction(row: any): PaymentProviderTransaction {
  return {
    id: row.id,
    provider: row.provider,
    merchantReference: row.merchant_reference,
    externalReference: row.external_reference,
    providerReference: row.provider_reference,
    checkoutRequestId: row.checkout_request_id,
    phone: row.phone,
    amountMinor: row.amount_minor,
    status: row.status as PaymentProviderTransactionStatus,
    mpesaReceipt: row.mpesa_receipt,
    callbackPayload: row.callback_payload,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createProviderTransaction(input: {
  provider?: string;
  merchantReference: string;
  externalReference?: string;
  providerReference?: string;
  checkoutRequestId?: string;
  phone?: string;
  amountMinor: number;
  status?: PaymentProviderTransactionStatus;
}): PaymentProviderTransaction {
  // Reuse an existing transaction for the same merchant reference (for example one
  // created earlier by an out-of-order callback) instead of inserting a duplicate.
  const existing = getProviderTransactionByMerchantReference(input.merchantReference);
  if (existing) {
    return (
      updateProviderTransaction(existing.id, {
        providerReference: input.providerReference ?? existing.providerReference,
        checkoutRequestId: input.checkoutRequestId ?? existing.checkoutRequestId,
        phone: input.phone ?? existing.phone,
        status: existing.status === 'SUCCESS' ? 'SUCCESS' : (input.status ?? existing.status),
        externalReference: input.externalReference ?? existing.externalReference,
      }) ?? existing
    );
  }
  const db = getDb();
  const now = new Date().toISOString();
  const id = uuidv7();
  db.prepare(
    `INSERT INTO payment_provider_transactions
     (id, provider, merchant_reference, external_reference, provider_reference, checkout_request_id, phone, amount_minor, status, mpesa_receipt, callback_payload, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)`
  ).run(
    id,
    input.provider ?? 'PAYHERO',
    input.merchantReference,
    input.externalReference ?? '',
    input.providerReference ?? '',
    input.checkoutRequestId ?? '',
    input.phone ?? '',
    input.amountMinor,
    input.status ?? 'PENDING',
    now,
    now
  );
  return getProviderTransaction(id)!;
}

export function getProviderTransaction(id: string): PaymentProviderTransaction | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM payment_provider_transactions WHERE id = ?').get(id) as any;
  return row ? rowToProviderTransaction(row) : null;
}

export function getProviderTransactionByProviderReference(reference: string): PaymentProviderTransaction | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM payment_provider_transactions WHERE provider_reference = ?').get(reference) as any;
  return row ? rowToProviderTransaction(row) : null;
}

export function getProviderTransactionByMerchantReference(reference: string): PaymentProviderTransaction | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM payment_provider_transactions WHERE merchant_reference = ? ORDER BY created_at DESC LIMIT 1').get(reference) as any;
  return row ? rowToProviderTransaction(row) : null;
}

export function updateProviderTransaction(
  id: string,
  patch: Partial<Pick<PaymentProviderTransaction, 'providerReference' | 'checkoutRequestId' | 'phone' | 'status' | 'mpesaReceipt' | 'callbackPayload' | 'externalReference'>>
): PaymentProviderTransaction | null {
  const db = getDb();
  const current = getProviderTransaction(id);
  if (!current) return null;
  const now = new Date().toISOString();
  const next = {
    ...current,
    ...patch,
    updatedAt: now,
  };
  db.prepare(
    `UPDATE payment_provider_transactions
     SET provider_reference = ?, checkout_request_id = ?, phone = ?, status = ?, mpesa_receipt = ?, callback_payload = ?, external_reference = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    next.providerReference,
    next.checkoutRequestId,
    next.phone,
    next.status,
    next.mpesaReceipt,
    next.callbackPayload,
    next.externalReference,
    now,
    id
  );
  return getProviderTransaction(id);
}

export function listProviderTransactions(status: PaymentProviderTransactionStatus | 'ALL' = 'ALL'): PaymentProviderTransaction[] {
  const db = getDb();
  const rows =
    status === 'ALL'
      ? (db.prepare('SELECT * FROM payment_provider_transactions ORDER BY created_at DESC').all() as any[])
      : (db.prepare('SELECT * FROM payment_provider_transactions WHERE status = ? ORDER BY created_at DESC').all(status) as any[]);
  return rows.map(rowToProviderTransaction);
}

export function applyPayHeroCallback(payload: any): PaymentProviderTransaction | null {
  const response = payload?.response ?? {};
  const userReference = String(response?.User_Reference ?? response?.user_reference ?? '');
  const transactionReference = String(response?.Transaction_Reference ?? response?.transaction_reference ?? '');
  const mpesaReceipt = String(response?.MPESA_Reference ?? response?.mpesa_reference ?? '');
  const amount = Number(response?.Amount ?? response?.amount ?? 0);
  const amountMinor = Math.round((Number.isFinite(amount) ? amount : 0) * 100);
  const success = payload?.status === true || payload?.status === 'true' || payload?.status === 'success' || payload?.status === 'SUCCESS';
  const incomingStatus: PaymentProviderTransactionStatus = success ? 'SUCCESS' : 'FAILED';

  // Match by Pay Hero reference first, then by merchant (user) reference.
  let tx = transactionReference ? getProviderTransactionByProviderReference(transactionReference) : null;
  if (!tx && userReference) tx = getProviderTransactionByMerchantReference(userReference);

  if (!tx) {
    // Unknown callback: record a new transaction so nothing is lost.
    tx = createProviderTransaction({
      provider: 'PAYHERO',
      merchantReference: userReference || transactionReference || uuidv7(),
      externalReference: userReference,
      providerReference: transactionReference,
      phone: String(response?.Source ?? response?.source ?? ''),
      amountMinor: amountMinor > 0 ? amountMinor : 0,
      status: incomingStatus,
    });
    // Attach callback payload.
    tx = updateProviderTransaction(tx.id, {
      callbackPayload: JSON.stringify(payload ?? {}),
      mpesaReceipt: mpesaReceipt || tx.mpesaReceipt,
    });
    return tx;
  }

  // Hardening: a confirmed success is terminal and must not be downgraded by a
  // later or duplicate callback. Duplicate success callbacks are idempotent.
  let nextStatus = incomingStatus;
  if (tx.status === 'SUCCESS') nextStatus = 'SUCCESS';
  // Allow a success to upgrade a previously recorded failure (out-of-order).
  if (incomingStatus === 'SUCCESS') nextStatus = 'SUCCESS';

  // Amount reconciliation: if the callback amount differs from the recorded one,
  // keep the recorded amount and note the mismatch in the payload; do not override
  // a confirmed success.
  const amountMismatch =
    amountMinor > 0 && tx.amountMinor > 0 && amountMinor !== tx.amountMinor;

  const updated = updateProviderTransaction(tx.id, {
    providerReference: transactionReference || tx.providerReference,
    externalReference: userReference || tx.externalReference,
    phone: String(response?.Source ?? response?.source ?? tx.phone),
    status: nextStatus,
    mpesaReceipt: mpesaReceipt || tx.mpesaReceipt,
    callbackPayload: JSON.stringify({
      ...(typeof payload === 'object' && payload ? payload : {}),
      _amount_mismatch: amountMismatch,
      _received_at: new Date().toISOString(),
    }),
  });
  return updated;
}

export function updateBusinessProfile(input: BusinessProfileInput, managerPin?: string): OutletProfile {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'change the business profile', { entityType: 'business_profile', summary: 'Business profile updated' });
  const db = getDb();
  const current = getOutletProfile();
  const businessName = String(input?.business_name ?? '').trim();
  if (!businessName) throw new Error('Business name is required.');
  if (businessName.length > 80) throw new Error('Business name must be 80 characters or less.');
  const currency = normalizeCurrencyCode(input?.currency_code);
  const rawCapabilities =
    Array.isArray(input?.capabilities) && input.capabilities.length > 0
      ? input.capabilities
      : current.capabilities;
  const config = normalizeBusinessConfig({ version: current.config_version + 1, capabilities: rawCapabilities });
  const presetTypes = normalizeBusinessTypes(config.capabilities);
  const preset = presetTypes.length > 0 ? primaryPresetFromTypes(presetTypes) : current.vertical_preset;
  const flags = mergePresetFeatureFlags(presetTypes.length > 0 ? presetTypes : [current.vertical_preset], PRESET_FLAGS, {
    vatRegistered: current.feature_flags.vatRegistered,
    defaultTaxMode: current.feature_flags.defaultTaxMode,
    defaultVatRateBps: current.feature_flags.defaultVatRateBps,
  });
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE outlet_profile SET
       business_name = ?, branch_name = ?, phone = ?, tax_pin = ?, currency_code = ?,
       receipt_header = ?, receipt_footer = ?, vertical_preset = ?, capabilities_json = ?,
       feature_flags_json = ?, config_version = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    businessName,
    String(input?.branch_name ?? '').trim().slice(0, 80),
    String(input?.phone ?? '').trim().slice(0, 40),
    String(input?.tax_pin ?? '').trim().slice(0, 40),
    currency,
    String(input?.receipt_header ?? '').trim().slice(0, 200),
    String(input?.receipt_footer ?? '').trim().slice(0, 200),
    preset,
    JSON.stringify(config.capabilities),
    JSON.stringify(flags),
    config.version,
    now,
    current.id
  );
  return getOutletProfile();
}

// ---------------------------------------------------------------------------
// WO-VT-044: Restaurant modifiers and recipes/BOM.
// ---------------------------------------------------------------------------

export function listModifierGroups(): ModifierGroup[] {
  const db = getDb();
  return db.prepare('SELECT * FROM modifier_groups ORDER BY name').all() as ModifierGroup[];
}

function normalizeSelectRange(minSelect: unknown, maxSelect: unknown): { min: number; max: number } {
  const min = Math.max(0, Math.trunc(Number(minSelect ?? 0)) || 0);
  const max = Math.max(0, Math.trunc(Number(maxSelect ?? 1)) || 0);
  if (max < min) throw new Error('Maximum selections cannot be less than minimum selections.');
  return { min, max };
}

export function createModifierGroup(input: CreateModifierGroupInput, managerPin?: string): ModifierGroup {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'create a modifier group');
  const db = getDb();
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Modifier group name is required.');
  const { min, max } = normalizeSelectRange(input?.min_select, input?.max_select);
  const id = uuidv7();
  db.prepare(
    'INSERT INTO modifier_groups (id, name, min_select, max_select, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, min, max, new Date().toISOString());
  return db.prepare('SELECT * FROM modifier_groups WHERE id = ?').get(id) as ModifierGroup;
}

export function updateModifierGroup(id: string, input: CreateModifierGroupInput, managerPin?: string): ModifierGroup {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'update a modifier group');
  const db = getDb();
  const current = db.prepare('SELECT id FROM modifier_groups WHERE id = ?').get(id);
  if (!current) throw new Error('Modifier group not found.');
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Modifier group name is required.');
  const { min, max } = normalizeSelectRange(input?.min_select, input?.max_select);
  db.prepare(
    'UPDATE modifier_groups SET name = ?, min_select = ?, max_select = ? WHERE id = ?'
  ).run(name, min, max, id);
  return db.prepare('SELECT * FROM modifier_groups WHERE id = ?').get(id) as ModifierGroup;
}

export function deleteModifierGroup(id: string, managerPin?: string): void {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'delete a modifier group');
  const db = getDb();
  db.transaction(() => {
    // Keep historical order lines: clear modifier links before the cascade deletes modifiers.
    db.prepare(
      'UPDATE order_item_modifiers SET modifier_id = NULL WHERE modifier_id IN (SELECT id FROM modifiers WHERE modifier_group_id = ?)'
    ).run(id);
    db.prepare('DELETE FROM modifier_groups WHERE id = ?').run(id);
  })();
}

export function listModifiers(groupId?: string): Modifier[] {
  const db = getDb();
  if (groupId) {
    return db.prepare('SELECT * FROM modifiers WHERE modifier_group_id = ? ORDER BY name').all(groupId) as Modifier[];
  }
  return db.prepare('SELECT * FROM modifiers ORDER BY name').all() as Modifier[];
}

export function createModifier(input: CreateModifierInput, managerPin?: string): Modifier {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'create a modifier');
  const db = getDb();
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Modifier name is required.');
  const groupId = String(input?.modifier_group_id ?? '').trim();
  if (!groupId) throw new Error('Modifier group is required.');
  if (!db.prepare('SELECT id FROM modifier_groups WHERE id = ?').get(groupId)) {
    throw new Error('Modifier group not found.');
  }
  const id = uuidv7();
  db.prepare(
    'INSERT INTO modifiers (id, modifier_group_id, name, price_delta_minor, linked_ingredient_item_id, linked_ingredient_qty, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
  ).run(
    id,
    groupId,
    name,
    Math.round(Number(input?.price_delta_minor ?? 0)) || 0,
    input?.linked_ingredient_item_id ?? null,
    Number(input?.linked_ingredient_qty ?? 0),
    new Date().toISOString()
  );
  return db.prepare('SELECT * FROM modifiers WHERE id = ?').get(id) as Modifier;
}

export function updateModifier(
  id: string,
  input: Partial<CreateModifierInput> & { is_active?: number | boolean },
  managerPin?: string
): Modifier {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'update a modifier');
  const db = getDb();
  const current = db.prepare('SELECT * FROM modifiers WHERE id = ?').get(id) as Modifier | undefined;
  if (!current) throw new Error('Modifier not found.');
  const name = input?.name != null ? String(input.name).trim() : current.name;
  if (!name) throw new Error('Modifier name is required.');
  db.prepare(
    'UPDATE modifiers SET name = ?, price_delta_minor = ?, linked_ingredient_item_id = ?, linked_ingredient_qty = ?, is_active = ? WHERE id = ?'
  ).run(
    name,
    input?.price_delta_minor != null ? Math.round(Number(input.price_delta_minor)) || 0 : current.price_delta_minor,
    input?.linked_ingredient_item_id !== undefined ? (input.linked_ingredient_item_id || null) : current.linked_ingredient_item_id,
    input?.linked_ingredient_qty != null ? Number(input.linked_ingredient_qty) : current.linked_ingredient_qty,
    input?.is_active != null ? (input.is_active ? 1 : 0) : current.is_active,
    id
  );
  return db.prepare('SELECT * FROM modifiers WHERE id = ?').get(id) as Modifier;
}

export function deleteModifier(id: string, managerPin?: string): void {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'delete a modifier');
  const db = getDb();
  db.transaction(() => {
    // Keep historical order lines: the snapshot name stays, the link is cleared.
    db.prepare('UPDATE order_item_modifiers SET modifier_id = NULL WHERE modifier_id = ?').run(id);
    db.prepare('DELETE FROM modifiers WHERE id = ?').run(id);
  })();
}

export function listItemModifierGroups(itemId: string): ModifierGroup[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT mg.* FROM modifier_groups mg
       JOIN item_modifier_groups img ON img.modifier_group_id = mg.id
       WHERE img.item_id = ?
       ORDER BY mg.name`
    )
    .all(itemId) as ModifierGroup[];
}

export function setItemModifierGroups(itemId: string, groupIds: string[], managerPin?: string): void {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'link modifier groups to an item');
  const db = getDb();
  if (!db.prepare('SELECT id FROM catalog_items WHERE id = ?').get(itemId)) {
    throw new Error('Catalog item not found.');
  }
  db.transaction(() => {
    db.prepare('DELETE FROM item_modifier_groups WHERE item_id = ?').run(itemId);
    const stmt = db.prepare('INSERT INTO item_modifier_groups (item_id, modifier_group_id) VALUES (?, ?)');
    for (const gid of new Set(groupIds)) {
      stmt.run(itemId, gid);
    }
  })();
}

export function listRecipes(parentItemId?: string): RecipeBom[] {
  const db = getDb();
  if (parentItemId) {
    return db.prepare('SELECT * FROM recipes_bom WHERE parent_item_id = ?').all(parentItemId) as RecipeBom[];
  }
  return db.prepare('SELECT * FROM recipes_bom ORDER BY parent_item_id').all() as RecipeBom[];
}

export function createRecipe(input: CreateRecipeInput, managerPin?: string): RecipeBom {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'create a recipe');
  const db = getDb();
  const parentId = String(input?.parent_item_id ?? '').trim();
  const ingredientId = String(input?.ingredient_item_id ?? '').trim();
  if (!parentId) throw new Error('Parent item is required.');
  if (!ingredientId) throw new Error('Ingredient item is required.');
  if (parentId === ingredientId) throw new Error('Ingredient cannot be the same as the parent item.');
  const qty = Number(input?.quantity_required);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity required must be greater than zero.');
  const itemStmt = db.prepare('SELECT id FROM catalog_items WHERE id = ?');
  if (!itemStmt.get(parentId)) throw new Error('Parent item not found.');
  if (!itemStmt.get(ingredientId)) throw new Error('Ingredient item not found.');
  const id = uuidv7();
  db.prepare(
    'INSERT INTO recipes_bom (id, parent_item_id, ingredient_item_id, quantity_required, uom_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, parentId, ingredientId, qty, input?.uom_id ?? null, new Date().toISOString());
  return db.prepare('SELECT * FROM recipes_bom WHERE id = ?').get(id) as RecipeBom;
}

export function deleteRecipe(id: string, managerPin?: string): void {
  requirePermissionPin(managerPin ?? '', 'catalog.manage', 'delete a recipe');
  const db = getDb();
  db.prepare('DELETE FROM recipes_bom WHERE id = ?').run(id);
}

// ---------------------------------------------------------------------------
// WO-VT-044D: ingredient deduction for recipes and linked modifier ingredients.
// Every deduction is saved in order_item_ingredients with its batch, so void
// and return reverse the exact stock that was taken, not the current recipe.
// ---------------------------------------------------------------------------
function deductIngredientStock(
  db: Database.Database,
  opts: {
    source: 'RECIPE' | 'MODIFIER';
    ingredientItemId: string;
    quantity: number;
    orderItemId: string;
    userId: string;
    orderId: string;
    now: string;
    profile: OutletProfile;
    note: string;
  }
): void {
  if (!(opts.quantity > 0)) return;
  const ingredient = db.prepare('SELECT id, item_type FROM catalog_items WHERE id = ?').get(opts.ingredientItemId) as
    | { id: string; item_type: string }
    | undefined;
  if (!ingredient || !isStockDeductedItemType(ingredient.item_type)) return;

  const updateStockStmt = db.prepare('UPDATE catalog_items SET stock_qty = stock_qty - ? WHERE id = ?');
  const updateBatchStmt = db.prepare('UPDATE item_batches SET qty_remaining = qty_remaining - ? WHERE id = ?');
  const batchesStmt = db.prepare(
    'SELECT id, item_id, batch_number, expiry_date, qty_remaining, cost_price_minor FROM item_batches WHERE item_id = ? ORDER BY expiry_date ASC'
  );
  const insertMovementStmt = db.prepare(
    `INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
     VALUES (?, ?, ?, ?, 'SALE_OUT', ?, ?, ?, ?)`
  );
  const insertUsageStmt = db.prepare(
    'INSERT INTO order_item_ingredients (id, order_item_id, source, ingredient_item_id, quantity, batch_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );

  const recordUse = (batchId: string | null, qty: number, notes: string): void => {
    insertUsageStmt.run(uuidv7(), opts.orderItemId, opts.source, ingredient.id, qty, batchId, opts.now);
    const movementId = uuidv7();
    insertMovementStmt.run(movementId, ingredient.id, batchId, opts.userId, -qty, opts.orderId, notes, opts.now);
    enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
      id: movementId,
      item_id: ingredient.id,
      batch_id: batchId,
      user_id: opts.userId,
      movement_type: 'SALE_OUT',
      qty_delta: -qty,
      notes,
      created_at: opts.now,
    });
  };

  if (ingredient.item_type === 'BATCHED' && opts.profile.feature_flags.enableBatchesExpiry) {
    const batches = batchesStmt.all(ingredient.id) as ItemBatch[];
    const allocations = allocateFefoBatches(batches, opts.quantity, opts.profile.feature_flags.blockExpiredSales);
    for (const alloc of allocations) {
      updateBatchStmt.run(alloc.qtyTaken, alloc.batchId);
      recordUse(alloc.batchId, alloc.qtyTaken, `${opts.note} (FEFO Batch ${alloc.batchNumber})`);
    }
    updateStockStmt.run(opts.quantity, ingredient.id);
  } else {
    updateStockStmt.run(opts.quantity, ingredient.id);
    recordUse(null, opts.quantity, opts.note);
  }
}

// WO-VT-044: recipe/BOM ingredient deduction on checkout.
// Called inside the completeCheckout transaction for items that have recipes.
export function deductRecipeIngredients(
  db: Database.Database,
  parentItemId: string,
  orderItemId: string,
  parentQty: number,
  userId: string,
  orderId: string,
  now: string,
  profile: OutletProfile
): void {
  const recipes = db.prepare('SELECT * FROM recipes_bom WHERE parent_item_id = ?').all(parentItemId) as RecipeBom[];
  if (recipes.length === 0) return;
  const lineNote = `Recipe ingredient for ${parentItemId} (line ${orderItemId})`;
  for (const recipe of recipes) {
    deductIngredientStock(db, {
      source: 'RECIPE',
      ingredientItemId: recipe.ingredient_item_id,
      quantity: recipe.quantity_required * parentQty,
      orderItemId,
      userId,
      orderId,
      now,
      profile,
      note: lineNote,
    });
  }
}

// WO-VT-044D: modifier linked ingredient deduction on checkout.
export function deductModifierIngredients(
  db: Database.Database,
  modifiers: ResolvedLineModifier[],
  parentQty: number,
  orderItemId: string,
  userId: string,
  orderId: string,
  now: string,
  profile: OutletProfile
): void {
  for (const modifier of modifiers) {
    if (!modifier.linked_ingredient_item_id) continue;
    deductIngredientStock(db, {
      source: 'MODIFIER',
      ingredientItemId: modifier.linked_ingredient_item_id,
      quantity: modifier.linked_ingredient_qty * parentQty,
      orderItemId,
      userId,
      orderId,
      now,
      profile,
      note: `Modifier ingredient for ${modifier.modifier_name} (line ${orderItemId})`,
    });
  }
}

interface IngredientUsageRow {
  ingredient_item_id: string;
  quantity: number;
  batch_id: string | null;
  source: string;
}

function getIngredientUsage(db: Database.Database, orderItemId: string): IngredientUsageRow[] {
  return db
    .prepare('SELECT ingredient_item_id, quantity, batch_id, source FROM order_item_ingredients WHERE order_item_id = ?')
    .all(orderItemId) as IngredientUsageRow[];
}

function ingredientLabel(source: string): string {
  return source === 'MODIFIER' ? 'modifier ingredient' : 'recipe ingredient';
}

// WO-VT-044D: give back saved ingredient stock on void or return.
function restoreIngredientUsage(
  db: Database.Database,
  usage: IngredientUsageRow,
  quantity: number,
  movementType: 'VOID_RETURN' | 'RETURN_IN',
  userId: string,
  referenceId: string,
  notes: string,
  now: string
): void {
  if (!(quantity > 0)) return;
  const ingredient = db.prepare('SELECT item_type FROM catalog_items WHERE id = ?').get(usage.ingredient_item_id) as
    | { item_type: string }
    | undefined;
  if (!ingredient || !isStockDeductedItemType(ingredient.item_type)) return;

  db.prepare('UPDATE catalog_items SET stock_qty = stock_qty + ? WHERE id = ?').run(quantity, usage.ingredient_item_id);
  if (usage.batch_id) {
    db.prepare('UPDATE item_batches SET qty_remaining = qty_remaining + ? WHERE id = ?').run(quantity, usage.batch_id);
  }
  const movementId = uuidv7();
  db.prepare(
    `INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(movementId, usage.ingredient_item_id, usage.batch_id, userId, movementType, quantity, referenceId, notes, now);
  enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
    id: movementId,
    item_id: usage.ingredient_item_id,
    batch_id: usage.batch_id,
    user_id: userId,
    movement_type: movementType,
    qty_delta: quantity,
    notes,
    created_at: now,
  });
}

export function listUsers(): User[] {
  const db = getDb();
  return db
    .prepare('SELECT id, full_name, username, role, commission_rate_bps, is_active FROM users WHERE is_active = 1 ORDER BY role, full_name')
    .all() as User[];
}

const PIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_LOGIN_MAX_FAILURES = 20;
const PIN_LOGIN_LOCKOUT_MS = 5 * 60 * 1000;
let pinLoginFailures = 0;
let pinLoginFirstFailureAt = 0;
let pinLoginLockedUntil = 0;

export function verifyUserPin(pin: string): User | null {
  const now = Date.now();
  if (pinLoginLockedUntil > now) return null;
  if (pinLoginFirstFailureAt && now - pinLoginFirstFailureAt > PIN_LOGIN_WINDOW_MS) {
    pinLoginFailures = 0;
    pinLoginFirstFailureAt = 0;
    pinLoginLockedUntil = 0;
  }

  const db = getDb();
  const rows = db
    .prepare('SELECT id, full_name, username, pin_hash, role, commission_rate_bps, is_active FROM users WHERE is_active = 1')
    .all() as Array<User & { pin_hash: string }>;

  for (const row of rows) {
    if (verifyPinHash(pin, row.pin_hash)) {
      pinLoginFailures = 0;
      pinLoginFirstFailureAt = 0;
      pinLoginLockedUntil = 0;
      return {
        id: row.id,
        full_name: row.full_name,
        username: row.username,
        role: row.role,
        commission_rate_bps: row.commission_rate_bps,
        is_active: row.is_active,
      };
    }
  }
  // Record a failed attempt and possibly lock out.
  if (pinLoginFirstFailureAt === 0) pinLoginFirstFailureAt = now;
  pinLoginFailures += 1;
  if (pinLoginFailures >= PIN_LOGIN_MAX_FAILURES) {
    pinLoginLockedUntil = now + PIN_LOGIN_LOCKOUT_MS;
  }
  return null;
}

export function getActiveShift(terminalId?: string | null): Shift | null {
  const db = getDb();
  const row = terminalId
    ? (db
        .prepare(`
          SELECT s.*, u.full_name as opened_by_name
          FROM shifts s
          JOIN users u ON u.id = s.opened_by_user_id
          WHERE s.status = 'OPEN' AND s.terminal_id = ?
          ORDER BY s.opened_at DESC
          LIMIT 1
        `)
        .get(terminalId) as Shift | undefined)
    : (db
        .prepare(`
          SELECT s.*, u.full_name as opened_by_name
          FROM shifts s
          JOIN users u ON u.id = s.opened_by_user_id
          WHERE s.status = 'OPEN'
          ORDER BY s.opened_at DESC
          LIMIT 1
        `)
        .get() as Shift | undefined);
  return row ?? null;
}

export function openShift(userId: string, openingFloatMinor: number, ctx?: TerminalContext): Shift {
  const terminalId = ctx?.terminal_id ?? null;
  const existing = getActiveShift(terminalId);
  if (existing) return existing;

  const db = getDb();
  const id = uuidv7();
  const now = new Date().toISOString();
  const terminalName = ctx?.terminal_name?.trim() || getTerminalName();

  db.transaction(() => {
    db.prepare(`
      INSERT INTO shifts (id, terminal_name, terminal_id, opened_by_user_id, opening_float_minor, status, opened_at)
      VALUES (?, ?, ?, ?, ?, 'OPEN', ?)
    `).run(id, terminalName, terminalId, userId, Math.max(0, Math.round(openingFloatMinor)), now);
  })();

  return getActiveShift(terminalId)!;
}

export function getZReportPreview(shiftId: string): ZReportSummary {
  const db = getDb();
  const shift = db
    .prepare(`
      SELECT s.*, u.full_name as opened_by_name
      FROM shifts s
      JOIN users u ON u.id = s.opened_by_user_id
      WHERE s.id = ?
    `)
    .get(shiftId) as Shift | undefined;

  if (!shift) throw new Error('Shift not found.');

  const orderTotals = db
    .prepare(`
      SELECT
        COUNT(*) as order_count,
        COALESCE(SUM(grand_total_minor), 0) as gross_sales_minor,
        COALESCE(SUM(discount_minor), 0) as discount_total_minor,
        COALESCE(SUM(tax_minor), 0) as tax_total_minor
      FROM orders
      WHERE shift_id = ? AND status = 'COMPLETED'
    `)
    .get(shiftId) as {
      order_count: number;
      gross_sales_minor: number;
      discount_total_minor: number;
      tax_total_minor: number;
    };

  const voidRow = db
    .prepare(`SELECT COUNT(*) as void_count FROM orders WHERE shift_id = ? AND status = 'VOIDED'`)
    .get(shiftId) as { void_count: number };

  const payRows = db
    .prepare(`
      SELECT p.payment_method, COALESCE(SUM(p.amount_minor), 0) as total_minor
      FROM payments p
      JOIN orders o ON o.id = p.order_id
      WHERE p.shift_id = ? AND o.status = 'COMPLETED'
      GROUP BY p.payment_method
    `)
    .all(shiftId) as Array<{ payment_method: 'CASH' | 'MPESA' | 'CARD' | 'CREDIT'; total_minor: number }>;

  let cashSalesMinor = 0;
  let mpesaSalesMinor = 0;
  let cardSalesMinor = 0;
  let creditSalesMinor = 0;
  for (const row of payRows) {
    if (row.payment_method === 'CASH') cashSalesMinor = row.total_minor;
    if (row.payment_method === 'MPESA') mpesaSalesMinor = row.total_minor;
    if (row.payment_method === 'CARD') cardSalesMinor = row.total_minor;
    if (row.payment_method === 'CREDIT') creditSalesMinor = row.total_minor;
  }

  const debtRows = db
    .prepare(`
      SELECT payment_method, COALESCE(SUM(-amount_minor), 0) as total_minor
      FROM customer_ledger
      WHERE shift_id = ? AND entry_type = 'PAYMENT'
      GROUP BY payment_method
    `)
    .all(shiftId) as Array<{ payment_method: string | null; total_minor: number }>;

  let debtCollectedMinor = 0;
  let debtCollectedCashMinor = 0;
  for (const row of debtRows) {
    debtCollectedMinor += row.total_minor;
    if (row.payment_method === 'CASH') debtCollectedCashMinor = row.total_minor;
  }

  const serviceProductSales = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN ci.item_type = 'SERVICE' THEN oi.line_total_minor ELSE 0 END), 0) as service_sales_minor,
        COALESCE(SUM(CASE WHEN ci.item_type IN ('STOCKED', 'BATCHED') THEN oi.line_total_minor ELSE 0 END), 0) as product_sales_minor
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN catalog_items ci ON ci.id = oi.item_id
      WHERE o.shift_id = ? AND o.status = 'COMPLETED'
    `)
    .get(shiftId) as { service_sales_minor: number; product_sales_minor: number };

  const staffCommissions = db
    .prepare(`
      SELECT
        oi.assigned_staff_id as staff_id,
        COALESCE(oi.assigned_staff_name, 'Unassigned') as staff_name,
        COUNT(*) as item_count,
        COALESCE(SUM(oi.line_total_minor), 0) as sales_minor,
        COALESCE(SUM(oi.commission_minor), 0) as commission_minor
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.shift_id = ? AND o.status = 'COMPLETED' AND oi.assigned_staff_id IS NOT NULL
      GROUP BY oi.assigned_staff_id, oi.assigned_staff_name
      ORDER BY commission_minor DESC
    `)
    .all(shiftId) as StaffCommissionSummary[];

  const refundRow = db
    .prepare(`
      SELECT COALESCE(SUM(rf.amount_minor), 0) as total_minor
      FROM return_refunds rf
      JOIN order_returns r ON r.id = rf.return_id
      WHERE r.shift_id = ? AND r.status = 'COMPLETED' AND rf.payment_method = 'CASH'
    `)
    .get(shiftId) as { total_minor: number };
  const cashRefundsMinor = refundRow.total_minor;

  const cashMovementRows = db
    .prepare(`
      SELECT direction, COALESCE(SUM(amount_minor), 0) as total_minor
      FROM cash_movements
      WHERE shift_id = ? AND method = 'CASH'
      GROUP BY direction
    `)
    .all(shiftId) as Array<{ direction: 'IN' | 'OUT'; total_minor: number }>;
  let drawerCashInMinor = 0;
  let drawerCashOutMinor = 0;
  for (const row of cashMovementRows) {
    if (row.direction === 'IN') drawerCashInMinor = row.total_minor;
    if (row.direction === 'OUT') drawerCashOutMinor = row.total_minor;
  }

  const expenseTotals = db
    .prepare(`
      SELECT
        COALESCE(SUM(amount_minor), 0) as total_minor,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH' THEN amount_minor ELSE 0 END), 0) as cash_total_minor
      FROM expenses
      WHERE shift_id = ?
    `)
    .get(shiftId) as { total_minor: number; cash_total_minor: number };

  const expectedCashMinor =
    shift.opening_float_minor +
    cashSalesMinor +
    debtCollectedCashMinor -
    cashRefundsMinor +
    drawerCashInMinor -
    drawerCashOutMinor;

  return {
    shift,
    order_count: orderTotals.order_count,
    void_count: voidRow.void_count,
    gross_sales_minor: orderTotals.gross_sales_minor,
    discount_total_minor: orderTotals.discount_total_minor,
    tax_total_minor: orderTotals.tax_total_minor,
    cash_sales_minor: cashSalesMinor,
    mpesa_sales_minor: mpesaSalesMinor,
    card_sales_minor: cardSalesMinor,
    credit_sales_minor: creditSalesMinor,
    service_sales_minor: serviceProductSales.service_sales_minor,
    product_sales_minor: serviceProductSales.product_sales_minor,
    debt_collected_minor: debtCollectedMinor,
    debt_collected_cash_minor: debtCollectedCashMinor,
    cash_refunds_minor: cashRefundsMinor,
    drawer_cash_in_minor: drawerCashInMinor,
    drawer_cash_out_minor: drawerCashOutMinor,
    expenses_total_minor: expenseTotals.total_minor,
    cash_expenses_minor: expenseTotals.cash_total_minor,
    expected_cash_minor: expectedCashMinor,
    staff_commissions: staffCommissions,
  };
}

export function closeShift(
  shiftId: string,
  closedByUserId: string,
  countedCashMinor: number,
  countedFloatMinor: number,
  ctx?: TerminalContext
): ZReportSummary {
  const db = getDb();
  const preview = getZReportPreview(shiftId);
  if (preview.shift.status === 'CLOSED') throw new Error('Shift is already closed.');
  if (ctx?.terminal_id && preview.shift.terminal_id && preview.shift.terminal_id !== ctx.terminal_id) {
    throw new BusinessConflictError('This shift belongs to another terminal.', 'SHIFT_TERMINAL_MISMATCH');
  }
  if (!Number.isFinite(countedCashMinor) || countedCashMinor < 0) {
    throw new Error('Enter the cash counted in the drawer.');
  }
  if (!Number.isFinite(countedFloatMinor) || countedFloatMinor < 0) {
    throw new Error('Enter the float counted.');
  }

  const counted = Math.round(countedCashMinor);
  const countedFloat = Math.round(countedFloatMinor);
  if (countedFloat > counted) {
    throw new Error('Float count cannot be more than the cash counted in the drawer.');
  }
  const variance = counted - preview.expected_cash_minor;
  const now = new Date().toISOString();

  db.transaction(() => {
    db.prepare(`
      UPDATE shifts
      SET closed_by_user_id = ?, expected_cash_minor = ?, counted_cash_minor = ?,
          counted_float_minor = ?, variance_minor = ?, status = 'CLOSED', closed_at = ?
      WHERE id = ?
    `).run(closedByUserId, preview.expected_cash_minor, counted, countedFloat, variance, now, shiftId);
  })();

  return getZReportPreview(shiftId);
}

export function listCategories(verticalFilter?: VerticalPreset | 'ALL'): Category[] {
  const db = getDb();
  if (!verticalFilter || verticalFilter === 'ALL') {
    return db.prepare('SELECT id, name, vertical_scope, color_hex FROM categories ORDER BY sort_order').all() as Category[];
  }
  return db
    .prepare("SELECT id, name, vertical_scope, color_hex FROM categories WHERE vertical_scope IN ('ALL', ?) ORDER BY sort_order")
    .all(verticalFilter) as Category[];
}

export function createCategory(
  name: string,
  verticalScope: string,
  colorHex: string | null,
  managerPin: string
): Category {
  const db = getDb();
  requirePermissionPin(managerPin, 'catalog.manage', 'add categories');
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('Category name is required.');
  const scope = String(verticalScope ?? 'ALL').trim().toUpperCase();
  if (!['ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON'].includes(scope)) {
    throw new Error('Invalid category scope.');
  }
  const color = String(colorHex ?? '').trim() || '#334155';
  const id = uuidv7();
  const sortOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories').get() as { n: number }).n;

  db.transaction(() => {
    const dupe = db
      .prepare('SELECT 1 FROM categories WHERE lower(name) = lower(?) AND vertical_scope = ?')
      .get(cleanName, scope);
    if (dupe) throw new Error(`Category "${cleanName}" already exists.`);
    db.prepare('INSERT INTO categories (id, name, vertical_scope, color_hex, sort_order) VALUES (?, ?, ?, ?, ?)').run(
      id,
      cleanName,
      scope,
      color,
      sortOrder
    );
    const created = db
      .prepare('SELECT id, name, vertical_scope, color_hex, sort_order FROM categories WHERE id = ?')
      .get(id) as { id: string; name: string; vertical_scope: string; color_hex: string; sort_order: number };
    enqueueOutbox(db, 'CATEGORY', id, 'INSERT', {
      id: created.id,
      name: created.name,
      vertical_scope: created.vertical_scope,
      color_hex: created.color_hex,
      sort_order: created.sort_order,
    });
  })();

  return db.prepare('SELECT id, name, vertical_scope, color_hex FROM categories WHERE id = ?').get(id) as Category;
}

export function deleteCategory(id: string, managerPin: string): void {
  const db = getDb();
  requirePermissionPin(managerPin, 'catalog.manage', 'remove categories');
  db.transaction(() => {
    const exists = db.prepare('SELECT 1 FROM categories WHERE id = ?').get(id);
    if (!exists) throw new Error('Category not found.');
    const inUse = db.prepare('SELECT 1 FROM catalog_items WHERE category_id = ?').get(id);
    if (inUse) throw new Error('Category is used by catalog items.');
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  })();
}

export function listCatalog(verticalFilter?: VerticalPreset | 'ALL'): CatalogItem[] {
  const db = getDb();
  const sql =
    !verticalFilter || verticalFilter === 'ALL'
      ? `SELECT i.*, c.name as category_name
         FROM catalog_items i
         LEFT JOIN categories c ON c.id = i.category_id
         WHERE i.is_active = 1
         ORDER BY i.name`
      : `SELECT i.*, c.name as category_name
         FROM catalog_items i
         LEFT JOIN categories c ON c.id = i.category_id
         WHERE i.is_active = 1 AND i.vertical_scope IN ('ALL', ?)
         ORDER BY i.name`;

  const items = (
    !verticalFilter || verticalFilter === 'ALL' ? db.prepare(sql).all() : db.prepare(sql).all(verticalFilter)
  ) as CatalogItem[];

  const batches = db
    .prepare('SELECT id, item_id, batch_number, expiry_date, qty_remaining, cost_price_minor FROM item_batches ORDER BY expiry_date ASC')
    .all() as ItemBatch[];

  const batchMap = new Map<string, ItemBatch[]>();
  for (const b of batches) {
    const arr = batchMap.get(b.item_id) ?? [];
    arr.push(b);
    batchMap.set(b.item_id, arr);
  }

  return items.map((item) => ({
    ...item,
    batches: batchMap.get(item.id) ?? [],
  }));
}

function generateNextOrderNumber(db: Database.Database): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `ORD-${datePart}-`;
  const rows = db
    .prepare('SELECT order_number FROM orders WHERE order_number LIKE ?')
    .all(`${prefix}%`) as Array<{ order_number: string }>;
  let max = 0;
  for (const row of rows) {
    const suffix = Number(row.order_number.slice(prefix.length));
    if (Number.isInteger(suffix) && suffix > max) max = suffix;
  }
  // The server allocates order numbers for routed sales. Using the highest suffix
  // keeps the sequence unique even if an older order row is missing.
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

export function getOrderDetail(orderId: string): OrderDetail | null {
  const db = getDb();
  const order = db
    .prepare(`
      SELECT o.*, u.full_name as cashier_name
      FROM orders o
      JOIN users u ON u.id = o.user_id
      WHERE o.id = ?
    `)
    .get(orderId) as OrderRecord | undefined;

  if (!order) return null;

    const items = db
    .prepare(`
      SELECT oi.*, b.batch_number, b.expiry_date, ci.printer_route
      FROM order_items oi
      JOIN catalog_items ci ON ci.id = oi.item_id
      LEFT JOIN item_batches b ON b.id = oi.batch_id
      WHERE oi.order_id = ?
    `)
    .all(orderId) as OrderItemRecord[];

  // Populate modifiers for each order item (WO-VT-044)
  const modStmt = db.prepare('SELECT modifier_id, modifier_name, price_delta_minor FROM order_item_modifiers WHERE order_item_id = ?');
  for (const item of items) {
    item.modifiers = modStmt.all(item.id) as Array<{ modifier_id: string | null; modifier_name: string; price_delta_minor: number }>;
  }

  const payments = db
    .prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at ASC')
    .all(orderId) as PaymentRecord[];

  return { order, items, payments };
}

export function listOrders(status?: OrderStatus | 'ALL', shiftId?: string): OrderRecord[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: string[] = [];

  if (status && status !== 'ALL') {
    clauses.push('o.status = ?');
    params.push(status);
  }
  if (shiftId) {
    clauses.push('o.shift_id = ?');
    params.push(shiftId);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`
      SELECT o.*, u.full_name as cashier_name
      FROM orders o
      JOIN users u ON u.id = o.user_id
      ${where}
      ORDER BY o.created_at DESC
      LIMIT 150
    `)
    .all(...params) as OrderRecord[];
}

interface StaffRow {
  id: string;
  full_name: string;
  commission_rate_bps: number;
}

interface ResolvedLineModifier {
  modifier_id: string | null;
  modifier_name: string;
  price_delta_minor: number;
  linked_ingredient_item_id: string | null;
  linked_ingredient_qty: number;
}

interface ResolvedCartLine {
  line: CartLineInput;
  catalogItem: CatalogItem;
  staff: StaffRow | null;
  uomId: string | null;
  conversionFactor: number;
  baseQuantity: number;
  unitPriceMinor: number;
  modifiers: ResolvedLineModifier[];
  modifierDeltaMinor: number;
}

function resolveLineUom(
  db: Database.Database,
  catalogItem: CatalogItem,
  line: CartLineInput
): { uomId: string | null; conversionFactor: number; baseQuantity: number; unitPriceMinor: number } {
  let conversion: { uom_id: string; conversion_factor: number; selling_price_minor: number | null } | undefined;
  if (line.uom_conversion_id) {
    conversion = db
      .prepare('SELECT uom_id, conversion_factor, selling_price_minor FROM item_uom_conversions WHERE id = ? AND item_id = ?')
      .get(line.uom_conversion_id, catalogItem.id) as typeof conversion;
    if (!conversion) throw new Error(`UOM conversion not found for ${catalogItem.name}.`);
  } else if (line.uom_id && line.uom_id !== catalogItem.base_uom_id) {
    conversion = db
      .prepare('SELECT uom_id, conversion_factor, selling_price_minor FROM item_uom_conversions WHERE item_id = ? AND uom_id = ? ORDER BY created_at ASC LIMIT 1')
      .get(catalogItem.id, line.uom_id) as typeof conversion;
    if (!conversion) throw new Error(`UOM conversion not found for ${catalogItem.name}.`);
  }
  if (!conversion) {
    return {
      uomId: null,
      conversionFactor: 1,
      baseQuantity: line.quantity,
      unitPriceMinor: catalogItem.selling_price_minor,
    };
  }
  const factor = Number(conversion.conversion_factor);
  if (!Number.isFinite(factor) || factor <= 0) throw new Error(`Invalid conversion factor for ${catalogItem.name}.`);
  const baseQuantity = convertQuantityToBase(line.quantity, factor);
  if (!allowsFractional(catalogItem) && !isWholeQuantity(baseQuantity)) {
    throw new Error(`Fractional quantities are not allowed for ${catalogItem.name}.`);
  }
  const unitPriceMinor =
    conversion.selling_price_minor != null
      ? Math.round(conversion.selling_price_minor)
      : Math.round(catalogItem.selling_price_minor * factor);
  return { uomId: conversion.uom_id, conversionFactor: factor, baseQuantity, unitPriceMinor };
}

// WO-VT-044C: trusted modifier rules. Catalog modifiers are validated here;
// names and price deltas always come from the database, not from the client.
function resolveLineModifiers(
  db: Database.Database,
  catalogItem: CatalogItem,
  line: CartLineInput,
  heldSnapshots: Array<{ modifier_name: string; price_delta_minor: number }>
): { modifiers: ResolvedLineModifier[]; modifierDeltaMinor: number } {
  const requested = line.modifiers ?? [];
  const linkedGroups = db
    .prepare(
      `SELECT mg.id, mg.name, mg.min_select, mg.max_select
       FROM modifier_groups mg
       JOIN item_modifier_groups img ON img.modifier_group_id = mg.id
       WHERE img.item_id = ?`
    )
    .all(catalogItem.id) as Array<{ id: string; name: string; min_select: number; max_select: number }>;

  const checkMin = (counts: Map<string, number>): void => {
    for (const group of linkedGroups) {
      if ((counts.get(group.id) ?? 0) < group.min_select) {
        throw new Error(`Choose at least ${group.min_select} for ${group.name} (${catalogItem.name}).`);
      }
    }
  };

  if (requested.length === 0) {
    checkMin(new Map());
    return { modifiers: [], modifierDeltaMinor: 0 };
  }

  const getModifierStmt = db.prepare('SELECT * FROM modifiers WHERE id = ?');
  const groupCounts = new Map<string, number>();
  const seenIds = new Set<string>();
  const usedSnapshots = new Set<number>();
  const resolved: ResolvedLineModifier[] = [];

  for (const entry of requested) {
    const modifierId = String(entry?.modifier_id ?? '').trim();
    if (modifierId) {
      if (seenIds.has(modifierId)) throw new Error(`Modifier selected twice for ${catalogItem.name}.`);
      seenIds.add(modifierId);
      const row = getModifierStmt.get(modifierId) as Modifier | undefined;
      if (!row) throw new Error(`Modifier not found for ${catalogItem.name}.`);
      const group = linkedGroups.find((g) => g.id === row.modifier_group_id);
      if (!group || row.is_active !== 1) {
        throw new Error(`Modifier "${row.name}" is not available for ${catalogItem.name}.`);
      }
      const count = (groupCounts.get(group.id) ?? 0) + 1;
      if (count > group.max_select) {
        throw new Error(`Choose up to ${group.max_select} for ${group.name} (${catalogItem.name}).`);
      }
      groupCounts.set(group.id, count);
      resolved.push({
        modifier_id: row.id,
        modifier_name: row.name,
        price_delta_minor: Math.round(Number(row.price_delta_minor) || 0),
        linked_ingredient_item_id: row.linked_ingredient_item_id ?? null,
        linked_ingredient_qty: Number(row.linked_ingredient_qty) || 0,
      });
      continue;
    }
    // A modifier deleted after an order was held stays as a stored snapshot.
    // Accept it only when the held order already has that exact snapshot.
    const name = String(entry?.modifier_name ?? '').trim();
    const requestedDelta = Math.round(Number(entry?.price_delta_minor) || 0);
    const snapshotIndex = heldSnapshots.findIndex(
      (s, i) =>
        !usedSnapshots.has(i) &&
        s.modifier_name === name &&
        Math.round(Number(s.price_delta_minor) || 0) === requestedDelta
    );
    if (snapshotIndex < 0) {
      throw new Error(`Modifier "${name || 'Unknown'}" is not available for ${catalogItem.name}.`);
    }
    usedSnapshots.add(snapshotIndex);
    const snapshot = heldSnapshots[snapshotIndex];
    resolved.push({
      modifier_id: null,
      modifier_name: snapshot.modifier_name,
      price_delta_minor: Math.round(Number(snapshot.price_delta_minor) || 0),
      linked_ingredient_item_id: null,
      linked_ingredient_qty: 0,
    });
  }

  checkMin(groupCounts);
  return {
    modifiers: resolved,
    modifierDeltaMinor: resolved.reduce((s, m) => s + m.price_delta_minor, 0),
  };
}

function storeLineModifiers(db: Database.Database, orderItemId: string, modifiers: ResolvedLineModifier[], now: string): void {
  const stmt = db.prepare(
    'INSERT INTO order_item_modifiers (id, order_item_id, modifier_id, modifier_name, price_delta_minor, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  for (const m of modifiers) {
    stmt.run(uuidv7(), orderItemId, m.modifier_id, m.modifier_name, m.price_delta_minor, now);
  }
}

function resolveCatalogAndStaff(
  db: Database.Database,
  items: CartLineInput[],
  existingOrderId?: string | null
): ResolvedCartLine[] {
  if (items.length === 0) throw new Error('Order must contain at least one item.');

  const getItemStmt = db.prepare('SELECT * FROM catalog_items WHERE id = ? AND is_active = 1');
  const getStaffStmt = db.prepare('SELECT id, full_name, commission_rate_bps FROM users WHERE id = ?');
  const heldSnapshots = existingOrderId
    ? (db
        .prepare(
          `SELECT oim.modifier_name, oim.price_delta_minor
           FROM order_item_modifiers oim
           JOIN order_items oi ON oi.id = oim.order_item_id
           WHERE oi.order_id = ? AND oim.modifier_id IS NULL`
        )
        .all(existingOrderId) as Array<{ modifier_name: string; price_delta_minor: number }>)
    : [];

  return items.map((line) => {
    const catalogItem = getItemStmt.get(line.item_id) as CatalogItem | undefined;
    if (!catalogItem) throw new Error(`Catalog item not found: ${line.item_id}`);
    if (line.quantity <= 0) throw new Error(`Invalid quantity for ${catalogItem.name}`);

    let staff: StaffRow | null = null;
    if (line.assigned_staff_id) {
      staff = (getStaffStmt.get(line.assigned_staff_id) as StaffRow | undefined) ?? null;
    }
    return {
      line,
      catalogItem,
      staff,
      ...resolveLineUom(db, catalogItem, line),
      ...resolveLineModifiers(db, catalogItem, line, heldSnapshots),
    };
  });
}

export function parkOrder(req: ParkOrderRequest): OrderDetail {
  const db = getDb();
  const profile = getOutletProfile();
  const activeShift = getActiveShift();
  if (!activeShift) throw new Error('No open shift found. Open a shift before parking orders.');

  const now = new Date().toISOString();

  const orderId = db.transaction(() => {
    const resolved = resolveCatalogAndStaff(db, req.items, req.existing_order_id ?? null);
    // Capability gates: a disabled capability cannot be used even via direct IPC.
    if (req.table_tag?.trim()) requireCapability('RESTAURANT', 'use table tags');
    if (resolved.some(({ modifiers }) => modifiers.length > 0)) requireCapability('RESTAURANT', 'use item modifiers');
    if (resolved.some(({ line }) => line.assigned_staff_id)) requireCapability('SALON', 'assign staff');
    if (resolved.some(({ catalogItem }) => catalogItem.item_type === 'BATCHED')) requireCapability('PHARMACY', 'sell pharmacy items');
    if (resolved.some(({ catalogItem }) => (catalogItem.is_serialized ?? 0) === 1)) requireCapability('ELECTRONICS', 'sell serialized items');
    let targetOrderId = req.existing_order_id ?? '';

    if (targetOrderId) {
      const existing = db.prepare('SELECT id, status FROM orders WHERE id = ?').get(targetOrderId) as
        | { id: string; status: OrderStatus }
        | undefined;
      if (!existing || existing.status !== 'HELD') {
        throw new Error('Only HELD orders can be updated.');
      }
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(targetOrderId);
    } else {
      targetOrderId = uuidv7();
      const orderNumber = generateNextOrderNumber(db);
      db.prepare(`
        INSERT INTO orders (
          id, shift_id, user_id, order_number, vertical_type, order_type,
          table_tag, customer_name, customer_phone, status, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'HELD', ?, ?)
      `).run(
        targetOrderId,
        activeShift.id,
        req.user_id,
        orderNumber,
        profile.vertical_preset,
        profile.vertical_preset === 'RESTAURANT' ? 'DINE_IN' : 'DIRECT_SALE',
        req.table_tag ?? null,
        req.customer_name ?? null,
        req.customer_phone ?? null,
        req.notes ?? null,
        now
      );
    }

    let subtotalTotal = 0;
    let discountTotal = 0;
    let taxTotal = 0;
    let grandTotal = 0;

    const insertLine = db.prepare(`
      INSERT INTO order_items (
        id, order_id, item_id, batch_id, assigned_staff_id, assigned_staff_name,
        item_name, quantity, base_quantity, uom_id, unit_price_minor, discount_minor, tax_rate_bps,
        tax_amount_minor, line_total_minor, commission_minor, notes, kitchen_status
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const { line, catalogItem, staff, uomId, baseQuantity, unitPriceMinor, modifiers, modifierDeltaMinor } of resolved) {
      // Modifier price deltas apply to the line unit price (matches checkout).
      const adjustedUnitPrice = unitPriceMinor + modifierDeltaMinor;
      const calc = calculateLineTotals({
        quantity: line.quantity,
        unitPriceMinor: adjustedUnitPrice,
        discountMinor: line.discount_minor,
        taxRateBps: profile.feature_flags.vatRegistered ? catalogItem.tax_rate_bps : 0,
        taxMode: profile.feature_flags.defaultTaxMode,
        commissionRateBps: profile.feature_flags.enableStaffCommission && staff ? staff.commission_rate_bps : 0,
      });

      subtotalTotal += calc.subtotalMinor;
      discountTotal += calc.discountMinor;
      taxTotal += calc.taxAmountMinor;
      grandTotal += calc.lineTotalMinor;

      const defaultKitchenStatus =
        line.kitchen_status ??
        (profile.feature_flags.enableKitchenTicket && catalogItem.printer_route !== 'RECEIPT' ? 'PENDING' : 'NONE');

      const orderItemId = uuidv7();
      insertLine.run(
        orderItemId,
        targetOrderId,
        catalogItem.id,
        staff?.id ?? null,
        staff?.full_name ?? null,
        catalogItem.name,
        line.quantity,
        baseQuantity,
        uomId,
        unitPriceMinor,
        calc.discountMinor,
        profile.feature_flags.vatRegistered ? catalogItem.tax_rate_bps : 0,
        calc.taxAmountMinor,
        calc.lineTotalMinor,
        calc.commissionMinor,
        line.notes ?? null,
        defaultKitchenStatus
      );
      storeLineModifiers(db, orderItemId, modifiers, now);
    }

    db.prepare(`
      UPDATE orders
      SET table_tag = ?, customer_name = ?, customer_phone = ?, notes = ?,
          subtotal_minor = ?, discount_minor = ?, tax_minor = ?, grand_total_minor = ?
      WHERE id = ?
    `).run(
      req.table_tag ?? null,
      req.customer_name ?? null,
      req.customer_phone ?? null,
      req.notes ?? null,
      subtotalTotal,
      discountTotal,
      taxTotal,
      grandTotal,
      targetOrderId
    );

    enqueueOutbox(
      db,
      'ORDER',
      targetOrderId,
      req.existing_order_id ? 'UPDATE' : 'INSERT',
      getOrderDetail(targetOrderId)
    );

    return targetOrderId;
  })();

  return getOrderDetail(orderId)!;
}

export function transferTableTag(orderId: string, newTableTag: string | null, managerPin?: string): OrderDetail {
  requireManagerPin(managerPin ?? '', 'transfer a table');
  const db = getDb();
  db.transaction(() => {
    // Conflict policy (WO-VT-044): re-check order state inside the transaction.
    const order = db.prepare('SELECT id, status FROM orders WHERE id = ?').get(orderId) as { id: string; status: string } | undefined;
    if (!order) throw new Error('Order not found.');
    if (order.status === 'VOIDED') throw new BusinessConflictError('Order was voided by another terminal.', 'ORDER_VOIDED');
    if (order.status === 'COMPLETED') throw new BusinessConflictError('Order was completed by another terminal.', 'ORDER_COMPLETED');
    if (order.status !== 'OPEN' && order.status !== 'HELD') throw new Error('Order is not open or held.');
    db.prepare('UPDATE orders SET table_tag = ? WHERE id = ?').run(newTableTag ?? null, orderId);
    const detail = getOrderDetail(orderId);
    if (detail) enqueueOutbox(db, 'ORDER', orderId, 'UPDATE', detail);
  })();
  return getOrderDetail(orderId)!;
}

export function splitOrder(originalOrderId: string, itemIds: string[], newTableTag: string | null, userId: string): OrderDetail {
  if (itemIds.length === 0) throw new Error('No matching items to split.');
  const db = getDb();

  // Recalculate order totals from its line items.
  function recalcOrderTotals(orderId: string): { subtotal: number; discount: number; tax: number; grand: number } {
    const items = db.prepare('SELECT discount_minor, tax_amount_minor, line_total_minor FROM order_items WHERE order_id = ?').all(orderId) as Array<{ discount_minor: number; tax_amount_minor: number; line_total_minor: number }>;
    let discount = 0; let tax = 0; let grand = 0;
    for (const it of items) {
      discount += it.discount_minor;
      tax += it.tax_amount_minor;
      grand += it.line_total_minor;
    }
    return { subtotal: grand - tax, discount, tax, grand };
  }

  const newOrderId = db.transaction(() => {
    // Conflict policy (WO-VT-044): re-check order state and item membership inside the transaction.
    const original = db.prepare('SELECT * FROM orders WHERE id = ?').get(originalOrderId) as any;
    if (!original) throw new Error('Original order not found.');
    if (original.status === 'VOIDED') throw new BusinessConflictError('Order was voided by another terminal.', 'ORDER_VOIDED');
    if (original.status === 'COMPLETED') throw new BusinessConflictError('Order was completed by another terminal.', 'ORDER_COMPLETED');
    if (original.status !== 'HELD' && original.status !== 'OPEN') throw new Error('Only open or held orders can be split.');
    const activeShift = getActiveShift();
    if (!activeShift) throw new Error('No open shift found.');

    // Verify all requested items still belong to the original order.
    const placeholders = itemIds.map(() => '?').join(',');
    const itemsToMove = db.prepare(`SELECT id FROM order_items WHERE order_id = ? AND id IN (${placeholders})`).all(originalOrderId, ...itemIds);
    if (itemsToMove.length === 0) throw new Error('No matching items to split.');
    if (itemsToMove.length !== itemIds.length) {
      throw new BusinessConflictError('Some items were already moved or removed by another terminal.', 'ITEMS_CHANGED');
    }

    // Create new order
    const now = new Date().toISOString();
    const orderNumber = generateNextOrderNumber(db);
    const newId = uuidv7();
    db.prepare(`
      INSERT INTO orders (id, shift_id, user_id, order_number, vertical_type, order_type, table_tag, customer_id, customer_name, customer_phone, status, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'HELD', ?, ?)
    `).run(
      newId, activeShift.id, userId, orderNumber, original.vertical_type,
      original.order_type, newTableTag ?? original.table_tag, original.customer_id,
      original.customer_name, original.customer_phone, original.notes, now
    );

    // Move items
    for (const itemId of itemIds) {
      db.prepare('UPDATE order_items SET order_id = ? WHERE id = ?').run(newId, itemId);
    }

    // Recalculate both orders' totals from their line items.
    const origTotals = recalcOrderTotals(originalOrderId);
    const newTotals = recalcOrderTotals(newId);
    db.prepare(`
      UPDATE orders SET subtotal_minor = ?, discount_minor = ?, tax_minor = ?, grand_total_minor = ? WHERE id = ?
    `).run(origTotals.subtotal, origTotals.discount, origTotals.tax, origTotals.grand, originalOrderId);
    db.prepare(`
      UPDATE orders SET subtotal_minor = ?, discount_minor = ?, tax_minor = ?, grand_total_minor = ? WHERE id = ?
    `).run(newTotals.subtotal, newTotals.discount, newTotals.tax, newTotals.grand, newId);

    enqueueOutbox(db, 'ORDER', newId, 'INSERT', getOrderDetail(newId));
    enqueueOutbox(db, 'ORDER', originalOrderId, 'UPDATE', getOrderDetail(originalOrderId));

    return newId;
  })();

  return getOrderDetail(newOrderId)!;
}

export function markKitchenPrinted(orderId: string): OrderDetail {
  requireCapability('RESTAURANT', 'print kitchen tickets');
  const db = getDb();
  db.transaction(() => {
    db.prepare(`
      UPDATE order_items
      SET kitchen_status = 'PRINTED'
      WHERE order_id = ? AND kitchen_status = 'PENDING'
    `).run(orderId);
    const detail = getOrderDetail(orderId);
    if (detail) enqueueOutbox(db, 'ORDER', orderId, 'UPDATE', detail);
  })();
  return getOrderDetail(orderId)!;
}

export function completeCheckout(req: CheckoutRequest, ctx?: TerminalContext): OrderDetail {
  const db = getDb();
  const profile = getOutletProfile();
  const activeShift = getActiveShift(ctx?.terminal_id ?? null);
  if (!activeShift) throw new Error('No open shift found. Open a shift before checking out.');
  if (req.payments.length === 0) throw new Error('At least one payment entry is required.');

  const now = new Date().toISOString();

  const orderId = db.transaction(() => {
    const resolved = resolveCatalogAndStaff(db, req.items, req.existing_order_id ?? null);

    // Capability gates: a disabled capability cannot be used even via direct IPC.
    if (req.table_tag?.trim()) requireCapability('RESTAURANT', 'use table tags');
    if (resolved.some(({ modifiers }) => modifiers.length > 0)) requireCapability('RESTAURANT', 'use item modifiers');
    if (resolved.some(({ line }) => line.assigned_staff_id)) requireCapability('SALON', 'assign staff');
    if (resolved.some(({ catalogItem }) => catalogItem.item_type === 'BATCHED')) requireCapability('PHARMACY', 'sell pharmacy items');
    if (resolved.some(({ catalogItem }) => (catalogItem.is_serialized ?? 0) === 1)) requireCapability('ELECTRONICS', 'sell serialized items');

    // Server-side stock enforcement for routed sales (WO-VT-031).
    if (ctx?.enforce_stock) {
      const requiredByItem = new Map<
        string,
        { name: string; itemType: string; available: number; requested: number }
      >();
      for (const { catalogItem, baseQuantity } of resolved) {
        const current = requiredByItem.get(catalogItem.id);
        if (current) current.requested += baseQuantity;
        else {
          requiredByItem.set(catalogItem.id, {
            name: catalogItem.name,
            itemType: catalogItem.item_type,
            available: Number(catalogItem.stock_qty) || 0,
            requested: baseQuantity,
          });
        }
      }
      for (const need of requiredByItem.values()) {
        const stockError = checkStockAvailability(need.name, need.itemType, need.available, need.requested);
        if (stockError) throw new BusinessConflictError(stockError, 'OUT_OF_STOCK');
      }
    }

    // Enforce Pharmacy controlled-drug Rx check
    if (profile.feature_flags.requireRxForControlled) {
      const hasControlledDrug = resolved.some(({ catalogItem }) => catalogItem.is_controlled_drug === 1);
      if (requiresControlledDrugNote(hasControlledDrug, req.customer_name, req.notes, profile.feature_flags.requireRxForControlled)) {
        throw new Error('Controlled/Rx medication requires Patient Name or Prescription Note before checkout.');
      }
    }

    // Resolve the customer (needed for credit / debtor payments)
    let customer: Customer | null = null;
    if (req.customer_id) {
      const found = getDerivedCustomer(db, req.customer_id);
      customer = found && found.is_active === 1 ? found : null;
      if (!customer) throw new Error('Customer not found.');
    }
    const creditTotal = req.payments
      .filter((p) => p.payment_method === 'CREDIT')
      .reduce((sum, p) => sum + Math.max(0, Math.round(p.amount_minor)), 0);
    if (creditTotal > 0) {
      if (!customer) throw new Error('Select a customer for credit payments.');
      const creditCheck = checkCreditLimit(customer.credit_limit_minor, customer.credit_balance_minor, creditTotal);
      if (!creditCheck.ok) {
        throw new BusinessConflictError(
          `Credit limit exceeded for ${customer.full_name}. Available credit: ${formatKes(creditCheck.availableMinor)}.`,
          'CREDIT_LIMIT'
        );
      }
    }
    const orderCustomerName = req.customer_name?.trim() || customer?.full_name || null;
    const orderCustomerPhone = req.customer_phone?.trim() || customer?.phone || null;

    let targetOrderId = req.existing_order_id ?? '';
    if (targetOrderId) {
      const existing = db.prepare('SELECT id, status FROM orders WHERE id = ?').get(targetOrderId) as
        | { id: string; status: OrderStatus }
        | undefined;
      if (!existing || existing.status !== 'HELD') {
        throw new Error('Referenced held order is no longer open.');
      }
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(targetOrderId);
    } else {
      targetOrderId = uuidv7();
      const orderNumber = generateNextOrderNumber(db);
      db.prepare(`
        INSERT INTO orders (
          id, shift_id, user_id, terminal_id, order_number, vertical_type, order_type,
          table_tag, customer_id, customer_name, customer_phone, status, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)
      `).run(
        targetOrderId,
        activeShift.id,
        req.user_id,
        ctx?.terminal_id ?? activeShift.terminal_id ?? null,
        orderNumber,
        profile.vertical_preset,
        req.order_type,
        req.table_tag ?? null,
        customer?.id ?? null,
        orderCustomerName,
        orderCustomerPhone,
        req.notes?.trim() || null,
        now
      );
    }

    let subtotalTotal = 0;
    let discountTotal = 0;
    let taxTotal = 0;
    let grandTotal = 0;

    const getBatchesStmt = db.prepare(
      'SELECT id, item_id, batch_number, expiry_date, qty_remaining, cost_price_minor FROM item_batches WHERE item_id = ? ORDER BY expiry_date ASC'
    );
    const updateBatchStmt = db.prepare('UPDATE item_batches SET qty_remaining = qty_remaining - ? WHERE id = ?');
    const updateStockStmt = db.prepare('UPDATE catalog_items SET stock_qty = stock_qty - ? WHERE id = ?');
    const insertMovementStmt = db.prepare(`
      INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
      VALUES (?, ?, ?, ?, 'SALE_OUT', ?, ?, ?, ?)
    `);
    const insertOrderItemStmt = db.prepare(`
      INSERT INTO order_items (
        id, order_id, item_id, batch_id, assigned_staff_id, assigned_staff_name,
        item_name, quantity, base_quantity, uom_id, unit_price_minor, discount_minor, tax_rate_bps,
        tax_amount_minor, line_total_minor, commission_minor, notes, kitchen_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const { line, catalogItem, staff, uomId, conversionFactor, baseQuantity, unitPriceMinor, modifiers, modifierDeltaMinor } of resolved) {
      // Serial number validation for serialized items.
      if ((catalogItem.is_serialized ?? 0) === 1) {
        const serials = (line.serial_numbers ?? []).map((s) => String(s ?? '').trim()).filter(Boolean);
        if (serials.length !== Math.round(baseQuantity)) {
          throw new Error(`Serial number required for each unit of ${catalogItem.name}.`);
        }
        const seen = new Set<string>();
        for (const s of serials) {
          if (seen.has(s)) throw new Error(`Duplicate serial number ${s} for ${catalogItem.name}.`);
          seen.add(s);
          const su = db.prepare('SELECT id, status FROM serial_units WHERE item_id = ? AND serial_number = ?').get(catalogItem.id, s) as { id: string; status: string } | undefined;
          if (!su) throw new Error(`Serial ${s} not found for ${catalogItem.name}.`);
          if (su.status !== 'IN_STOCK') throw new Error(`Serial ${s} is not in stock.`);
        }
      }
      const staffCommissionBps =
        profile.feature_flags.enableStaffCommission && staff ? staff.commission_rate_bps : 0;
      // Modifier price deltas apply to every line, including batched lines (WO-VT-044).
      const adjustedUnitPrice = unitPriceMinor + modifierDeltaMinor;

      if (catalogItem.item_type === 'BATCHED' && profile.feature_flags.enableBatchesExpiry) {
        const batches = getBatchesStmt.all(catalogItem.id) as ItemBatch[];
        const allocations = allocateFefoBatches(
          batches,
          baseQuantity,
          profile.feature_flags.blockExpiredSales
        );

        let discountRemaining = Math.max(0, Math.round(line.discount_minor));

        allocations.forEach((alloc, idx) => {
          const isLast = idx === allocations.length - 1;
          const sliceDiscount = isLast
            ? discountRemaining
            : Math.round((line.discount_minor * alloc.qtyTaken) / baseQuantity);
          discountRemaining = Math.max(0, discountRemaining - sliceDiscount);
          const lineQty = conversionFactor === 1 ? alloc.qtyTaken : convertBaseToUom(alloc.qtyTaken, conversionFactor);

          const calc = calculateLineTotals({
            quantity: lineQty,
            unitPriceMinor: adjustedUnitPrice,
            discountMinor: sliceDiscount,
            taxRateBps: profile.feature_flags.vatRegistered ? catalogItem.tax_rate_bps : 0,
            taxMode: profile.feature_flags.defaultTaxMode,
            commissionRateBps: staffCommissionBps,
          });

          subtotalTotal += calc.subtotalMinor;
          discountTotal += calc.discountMinor;
          taxTotal += calc.taxAmountMinor;
          grandTotal += calc.lineTotalMinor;

          const orderItemId = uuidv7();
          insertOrderItemStmt.run(
            orderItemId,
            targetOrderId,
            catalogItem.id,
            alloc.batchId,
            staff?.id ?? null,
            staff?.full_name ?? null,
            catalogItem.name,
            lineQty,
            alloc.qtyTaken,
            uomId,
            unitPriceMinor,
            calc.discountMinor,
            catalogItem.tax_rate_bps,
            calc.taxAmountMinor,
            calc.lineTotalMinor,
            calc.commissionMinor,
            line.notes ?? null,
            'NONE'
          );
          storeLineModifiers(db, orderItemId, modifiers, now);
          deductModifierIngredients(db, modifiers, alloc.qtyTaken, orderItemId, req.user_id, targetOrderId, now, profile);

          updateBatchStmt.run(alloc.qtyTaken, alloc.batchId);
          updateStockStmt.run(alloc.qtyTaken, catalogItem.id);
          const movementId = uuidv7();
          insertMovementStmt.run(
            movementId,
            catalogItem.id,
            alloc.batchId,
            req.user_id,
            -alloc.qtyTaken,
            targetOrderId,
            `FEFO Batch ${alloc.batchNumber}`,
            now
          );
          enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
            id: movementId,
            item_id: catalogItem.id,
            batch_id: alloc.batchId,
            user_id: req.user_id,
            movement_type: 'SALE_OUT',
            qty_delta: -alloc.qtyTaken,
            notes: `FEFO Batch ${alloc.batchNumber}`,
            created_at: now,
          });
          deductRecipeIngredients(db, catalogItem.id, orderItemId, alloc.qtyTaken, req.user_id, targetOrderId, now, profile);
        });
      } else {
        const calc = calculateLineTotals({
          quantity: line.quantity,
          unitPriceMinor: adjustedUnitPrice,
          discountMinor: line.discount_minor,
          taxRateBps: profile.feature_flags.vatRegistered ? catalogItem.tax_rate_bps : 0,
          taxMode: profile.feature_flags.defaultTaxMode,
          commissionRateBps: staffCommissionBps,
        });

        subtotalTotal += calc.subtotalMinor;
        discountTotal += calc.discountMinor;
        taxTotal += calc.taxAmountMinor;
        grandTotal += calc.lineTotalMinor;

        const orderItemId = uuidv7();
        insertOrderItemStmt.run(
          orderItemId,
          targetOrderId,
          catalogItem.id,
          null,
          staff?.id ?? null,
          staff?.full_name ?? null,
          catalogItem.name,
          line.quantity,
          baseQuantity,
          uomId,
          unitPriceMinor,
          calc.discountMinor,
          catalogItem.tax_rate_bps,
          calc.taxAmountMinor,
          calc.lineTotalMinor,
          calc.commissionMinor,
          line.notes ?? null,
          line.kitchen_status ?? 'NONE'
        );
        storeLineModifiers(db, orderItemId, modifiers, now);
        deductModifierIngredients(db, modifiers, baseQuantity, orderItemId, req.user_id, targetOrderId, now, profile);

        // Mark serialized units as sold.
        if ((catalogItem.is_serialized ?? 0) === 1) {
          const serials = (line.serial_numbers ?? []).map((s) => String(s ?? '').trim()).filter(Boolean);
          const warrantyExpiry = catalogItem.warranty_months
            ? new Date(new Date(now).getTime() + catalogItem.warranty_months * 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
            : null;
          for (const s of serials) {
            db.prepare(
              `UPDATE serial_units SET status = 'SOLD', order_id = ?, order_item_id = ?, customer_id = ?, sold_at = ?, warranty_expiry = ? WHERE item_id = ? AND serial_number = ?`
            ).run(targetOrderId, orderItemId, req.customer_id ?? null, now, warrantyExpiry, catalogItem.id, s);
          }
        }

        if (isStockDeductedItemType(catalogItem.item_type)) {
          updateStockStmt.run(baseQuantity, catalogItem.id);
          const movementId = uuidv7();
          insertMovementStmt.run(
            movementId,
            catalogItem.id,
            null,
            req.user_id,
            -baseQuantity,
            targetOrderId,
            'Sale deduction',
            now
          );
          enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
            id: movementId,
            item_id: catalogItem.id,
            batch_id: null,
            user_id: req.user_id,
            movement_type: 'SALE_OUT',
            qty_delta: -baseQuantity,
            notes: 'Sale deduction',
            created_at: now,
          });
        }
        // Recipe/BOM ingredient deduction (WO-VT-044)
        deductRecipeIngredients(db, catalogItem.id, orderItemId, baseQuantity, req.user_id, targetOrderId, now, profile);
      }
    }

    // Validate & record split payments
    const appliedTotal = req.payments.reduce((sum, p) => sum + Math.round(p.amount_minor), 0);
    const paymentError = validateCheckoutPayments(appliedTotal, grandTotal);
    if (paymentError) throw new Error(paymentError);

    let totalChangeMinor = 0;
    let totalTenderedMinor = 0;

    const insertPaymentStmt = db.prepare(`
      INSERT INTO payments (id, order_id, shift_id, payment_method, amount_minor, tendered_minor, change_minor, reference_code, customer_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertLedgerStmt = db.prepare(`
      INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, reference_id, reference_code, payment_method, shift_id, user_id, notes, created_at)
      VALUES (?, ?, 'CREDIT_SALE', ?, ?, NULL, NULL, ?, ?, ?, ?)
    `);
    let creditAppliedTotal = 0;

    for (const p of req.payments) {
      const amount = Math.round(p.amount_minor);
      const tendered = Math.max(amount, Math.round(p.tendered_minor));
      const change = p.payment_method === 'CASH' ? tendered - amount : 0;

      const mpesaError = validateMpesaReference(p.payment_method, p.reference_code);
      if (mpesaError) throw new Error(mpesaError);

      totalTenderedMinor += tendered;
      totalChangeMinor += change;

      const customerId = p.payment_method === 'CREDIT' ? (customer?.id ?? null) : null;
      insertPaymentStmt.run(
        uuidv7(),
        targetOrderId,
        activeShift.id,
        p.payment_method,
        amount,
        tendered,
        change,
        p.reference_code?.trim() || null,
        customerId,
        now
      );

      if (p.payment_method === 'CREDIT' && customer && amount > 0) {
        const ledgerId = uuidv7();
        insertLedgerStmt.run(
          ledgerId,
          customer.id,
          amount,
          targetOrderId,
          activeShift.id,
          req.user_id,
          'Credit sale',
          now
        );
        enqueueCustomerLedgerEvent(db, {
          id: ledgerId,
          customer_id: customer.id,
          customer_name: customer.full_name,
          entry_type: 'CREDIT_SALE',
          amount_minor: amount,
          reference_id: targetOrderId,
          reference_code: null,
          payment_method: null,
          shift_id: activeShift.id,
          user_id: req.user_id,
          notes: 'Credit sale',
          created_at: now,
        });
        creditAppliedTotal += amount;
      }
    }

    if (creditAppliedTotal > 0 && customer) {
      syncCustomerBalance(db, customer.id);
    }

    db.prepare(`
      UPDATE orders
      SET order_type = ?, table_tag = ?, customer_id = ?, customer_name = ?, customer_phone = ?, notes = ?,
          terminal_id = COALESCE(?, terminal_id),
          status = 'COMPLETED', subtotal_minor = ?, discount_minor = ?, tax_minor = ?,
          grand_total_minor = ?, amount_paid_minor = ?, change_minor = ?, completed_at = ?
      WHERE id = ?
    `).run(
      req.order_type,
      req.table_tag ?? null,
      customer?.id ?? null,
      orderCustomerName,
      orderCustomerPhone,
      req.notes?.trim() || null,
      ctx?.terminal_id ?? null,
      subtotalTotal,
      discountTotal,
      taxTotal,
      grandTotal,
      totalTenderedMinor,
      totalChangeMinor,
      now,
      targetOrderId
    );

    enqueueOutbox(
      db,
      'ORDER',
      targetOrderId,
      req.existing_order_id ? 'UPDATE' : 'INSERT',
      getOrderDetail(targetOrderId)
    );

    return targetOrderId;
  })();

  return getOrderDetail(orderId)!;
}

export function voidOrder(orderId: string, managerPin: string, reason: string): OrderDetail {
  const manager = requirePermissionPin(managerPin, 'order.void', 'void an order', { entityType: 'order', entityId: orderId, summary: `Voided order ${orderId}` });

  const db = getDb();
  const now = new Date().toISOString();

  db.transaction(() => {
    const detail = getOrderDetail(orderId);
    if (!detail) throw new Error('Order not found.');
    const hasReturns = (db.prepare('SELECT COUNT(*) as c FROM order_returns WHERE original_order_id = ?').get(orderId) as { c: number }).c > 0;
    if (hasReturns) throw new Error('Order has returns and cannot be voided.');
    const voidEligibility = canVoidOrder(detail.order.status);
    if (!voidEligibility.canVoid) throw new Error(voidEligibility.reason ?? 'Order cannot be voided.');

    const wasCompleted = voidEligibility.restoresStockAndCredit;

    db.prepare(`
      UPDATE orders
      SET status = 'VOIDED', notes = COALESCE(notes || ' | ', '') || ?
      WHERE id = ?
    `).run(`VOIDED by ${manager.full_name}: ${reason}`, orderId);

    if (wasCompleted) {
      // Reverse any customer credit used on this order. The ledger is the source of truth.
      const insertCreditAdj = db.prepare(`
        INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, reference_id, reference_code, payment_method, shift_id, user_id, notes, created_at)
        VALUES (?, ?, 'ADJUSTMENT', ?, ?, NULL, NULL, ?, ?, ?, ?)
      `);
      const affectedCustomerIds = new Set<string>();
      for (const p of detail.payments) {
        if (p.payment_method !== 'CREDIT' || !p.customer_id) continue;
        affectedCustomerIds.add(p.customer_id);
        const notes = `Void of order ${detail.order.order_number}: ${reason}`;
        const ledgerId = uuidv7();
        insertCreditAdj.run(
          ledgerId,
          p.customer_id,
          -p.amount_minor,
          orderId,
          detail.order.shift_id,
          manager.id,
          notes,
          now
        );
        enqueueCustomerLedgerEvent(db, {
          id: ledgerId,
          customer_id: p.customer_id,
          entry_type: 'ADJUSTMENT',
          amount_minor: -p.amount_minor,
          reference_id: orderId,
          reference_code: null,
          payment_method: null,
          shift_id: detail.order.shift_id,
          user_id: manager.id,
          notes,
          created_at: now,
        });
      }
      for (const customerId of affectedCustomerIds) {
        syncCustomerBalance(db, customerId);
      }

      const restoreStock = db.prepare('UPDATE catalog_items SET stock_qty = stock_qty + ? WHERE id = ?');
      const restoreBatch = db.prepare('UPDATE item_batches SET qty_remaining = qty_remaining + ? WHERE id = ?');
      const insertMove = db.prepare(`
        INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
        VALUES (?, ?, ?, ?, 'VOID_RETURN', ?, ?, ?, ?)
      `);
      const itemTypeStmt = db.prepare('SELECT item_type FROM catalog_items WHERE id = ?');

      for (const line of detail.items) {
        const meta = itemTypeStmt.get(line.item_id) as { item_type: string };
        if (!isStockDeductedItemType(meta.item_type)) continue;

        const restoreQty = line.base_quantity ?? line.quantity;
        restoreStock.run(restoreQty, line.item_id);
        if (line.batch_id) {
          restoreBatch.run(restoreQty, line.batch_id);
        }
        const movementId = uuidv7();
        insertMove.run(
          movementId,
          line.item_id,
          line.batch_id,
          manager.id,
          restoreQty,
          orderId,
          `Void return: ${reason}`,
          now
        );
        enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
          id: movementId,
          item_id: line.item_id,
          batch_id: line.batch_id,
          user_id: manager.id,
          movement_type: 'VOID_RETURN',
          qty_delta: restoreQty,
          notes: `Void return: ${reason}`,
          created_at: now,
        });
      }
      // Restore recipe and modifier ingredient stock from the saved checkout snapshot (WO-VT-044D).
      for (const line of detail.items) {
        for (const usage of getIngredientUsage(db, line.id)) {
          restoreIngredientUsage(
            db,
            usage,
            usage.quantity,
            'VOID_RETURN',
            manager.id,
            orderId,
            `Void return (${ingredientLabel(usage.source)}): ${reason}`,
            now
          );
        }
      }

      // Restore serialized units to stock.
      db.prepare(
        `UPDATE serial_units SET status = 'IN_STOCK', order_id = NULL, order_item_id = NULL, customer_id = NULL, sold_at = NULL, warranty_expiry = NULL WHERE order_id = ?`
      ).run(orderId);
    }

    enqueueOutbox(db, 'ORDER', orderId, 'UPDATE', getOrderDetail(orderId));
  })();

  return getOrderDetail(orderId)!;
}

export function adjustStock(req: StockAdjustmentRequest, managerPin?: string): CatalogItem {
  const pin = managerPin ?? (req as StockAdjustmentRequest & { manager_pin?: string; managerPin?: string }).manager_pin ?? (req as StockAdjustmentRequest & { managerPin?: string }).managerPin;
  requirePermissionPin(pin ?? '', 'stock.adjust', 'adjust stock', { entityType: 'catalog_item', entityId: req.item_id, summary: `Stock adjustment for item ${req.item_id}` });
  const db = getDb();
  const now = new Date().toISOString();

  db.transaction(() => {
    const item = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(req.item_id) as CatalogItem | undefined;
    if (!item) throw new Error('Item not found.');
    if (item.item_type === 'BATCHED') requireCapability('PHARMACY', 'adjust pharmacy stock');
    const stockAdjError = validateStockAdjustment({
      itemType: item.item_type,
      movementType: req.movement_type,
      qtyDelta: req.qty_delta,
      batchNumber: req.batch_number,
      expiryDate: req.expiry_date,
      isBatchedPharmacy: item.item_type === 'BATCHED',
    });
    if (stockAdjError) throw new Error(stockAdjError);

    let batchId: string | null = null;
    if (item.item_type === 'BATCHED' && req.movement_type === 'RESTOCK_IN') {
      const existingBatch = db
        .prepare('SELECT id FROM item_batches WHERE item_id = ? AND batch_number = ?')
        .get(item.id, req.batch_number!.trim()) as { id: string } | undefined;

      if (existingBatch) {
        batchId = existingBatch.id;
        db.prepare('UPDATE item_batches SET qty_remaining = qty_remaining + ? WHERE id = ?').run(req.qty_delta, batchId);
      } else {
        batchId = uuidv7();
        db.prepare(`
          INSERT INTO item_batches (id, item_id, batch_number, expiry_date, qty_remaining, cost_price_minor, received_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          batchId,
          item.id,
          req.batch_number!.trim(),
          req.expiry_date!.trim(),
          req.qty_delta,
          req.cost_price_minor ?? item.cost_price_minor,
          now
        );
      }
    }

    db.prepare('UPDATE catalog_items SET stock_qty = stock_qty + ? WHERE id = ?').run(req.qty_delta, item.id);
    const movementId = uuidv7();
    db.prepare(`
      INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `).run(movementId, item.id, batchId, req.user_id, req.movement_type, req.qty_delta, req.notes ?? 'Manual adjustment', now);
    enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
      id: movementId,
      item_id: item.id,
      batch_id: batchId,
      user_id: req.user_id,
      movement_type: req.movement_type,
      qty_delta: req.qty_delta,
      notes: req.notes ?? 'Manual adjustment',
      created_at: now,
    });
  })();

  const updated = listCatalog('ALL').find((i) => i.id === req.item_id);
  if (!updated) throw new Error('Failed to load updated item.');
  return updated;
}

export function requireManagerPin(managerPin: string, action = 'perform this action'): User {
  const manager = verifyUserPin(String(managerPin ?? '').trim());
  if (!manager || manager.role !== 'MANAGER') {
    throw new Error(`Manager PIN required to ${action}.`);
  }
  return manager;
}

export function verifyPermissionPin(pin: string, permission: import('../../src/shared/rules').Permission): User | null {
  const user = verifyUserPin(String(pin ?? '').trim());
  if (!user || !hasPermission(user.role, permission)) return null;
  return user;
}

export interface AuditEntry {
  actorUserId?: string | null;
  actorName?: string;
  actorRole?: string;
  action: string;
  permission?: string;
  entityType?: string | null;
  entityId?: string | null;
  summary?: string;
  details?: unknown;
}

export function recordAudit(entry: AuditEntry): void {
  const db = getDb();
  const id = uuidv7();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_log (id, actor_user_id, actor_name, actor_role, action, permission, entity_type, entity_id, summary, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    entry.actorUserId ?? null,
    entry.actorName ?? '',
    entry.actorRole ?? '',
    entry.action,
    entry.permission ?? '',
    entry.entityType ?? null,
    entry.entityId ?? null,
    entry.summary ?? entry.action,
    entry.details != null ? JSON.stringify(entry.details) : null,
    now
  );
}

export function listAuditLog(limit = 200, actorUserId?: string, action?: string): import('../../src/shared/types').AuditLogEntry[] {
  const db = getDb();
  const where: string[] = [];
  const params: unknown[] = [];
  if (actorUserId) {
    where.push('actor_user_id = ?');
    params.push(actorUserId);
  }
  if (action) {
    where.push('action = ?');
    params.push(action);
  }
  let sql = 'SELECT * FROM audit_log';
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);
  return db.prepare(sql).all(...params) as import('../../src/shared/types').AuditLogEntry[];
}

export function requirePermissionPin(
  pin: string,
  permission: import('../../src/shared/rules').Permission,
  action = 'perform this action',
  audit?: { entityType?: string | null; entityId?: string | null; summary?: string; details?: unknown }
): User {
  const user = verifyPermissionPin(pin, permission);
  if (!user) throw new Error(`Manager PIN required to ${action}.`);
  try {
    recordAudit({
      actorUserId: user.id,
      actorName: user.full_name,
      actorRole: user.role,
      action,
      permission,
      entityType: audit?.entityType ?? null,
      entityId: audit?.entityId ?? null,
      summary: audit?.summary ?? action,
      details: audit?.details,
    });
  } catch {
    // Audit must never block the business action.
  }
  return user;
}

function catalogOutboxPayload(item: CatalogItem): Record<string, unknown> {
  return {
    id: item.id,
    category_id: item.category_id,
    sku: item.sku,
    barcode: item.barcode,
    name: item.name,
    generic_name: item.generic_name,
    item_type: item.item_type,
    vertical_scope: item.vertical_scope,
    selling_price_minor: item.selling_price_minor,
    cost_price_minor: item.cost_price_minor,
    tax_rate_bps: item.tax_rate_bps,
    stock_qty: item.stock_qty,
    reorder_level: item.reorder_level,
    printer_route: item.printer_route,
    is_controlled_drug: item.is_controlled_drug,
    service_duration_mins: item.service_duration_mins,
    is_active: item.is_active,
  };
}

function getCatalogItemById(id: string): CatalogItem {
  const item = listCatalog('ALL').find((i) => i.id === id);
  if (!item) throw new Error('Catalog item not found.');
  return item;
}

function assertCategoryExists(db: Database.Database, categoryId: string | null): void {
  if (!categoryId) return;
  const row = db.prepare('SELECT 1 FROM categories WHERE id = ?').get(categoryId);
  if (!row) throw new Error('Selected category was not found.');
}

function skuPrefixForPreset(preset: string): string {
  switch (preset) {
    case 'RETAIL':
      return 'RET';
    case 'PHARMACY':
      return 'PHM';
    case 'RESTAURANT':
      return 'RST';
    case 'SALON':
      return 'SLN';
    default:
      return 'ITM';
  }
}

function nextCatalogSku(db: Database.Database, preset: string): string {
  const prefix = skuPrefixForPreset(preset);
  const rows = db.prepare("SELECT sku FROM catalog_items WHERE sku LIKE ?").all(`${prefix}-%`) as Array<{ sku: string }>;
  let max = 0;
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  for (const row of rows) {
    const match = row.sku.match(pattern);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

export function createCatalogItem(input: CatalogItemInput, managerPin: string): CatalogItem {
  const db = getDb();
  requirePermissionPin(managerPin, 'catalog.manage', 'add or edit catalog items');
  const profile = getOutletProfile();
  const scopePreset = input.vertical_scope && input.vertical_scope !== 'ALL' ? input.vertical_scope : profile.vertical_preset;
  const inputWithSku =
    input.sku && String(input.sku).trim()
      ? input
      : { ...input, sku: nextCatalogSku(db, scopePreset) };
  const norm = normalizeCatalogInput(inputWithSku);
  if (norm.item_type === 'BATCHED') requireCapability('PHARMACY', 'add pharmacy items');
  if (norm.printer_route === 'KITCHEN' || norm.printer_route === 'BAR') requireCapability('RESTAURANT', 'use kitchen or bar printing');
  if (norm.is_serialized) requireCapability('ELECTRONICS', 'add serialized items');
  const id = uuidv7();
  const now = new Date().toISOString();

  db.transaction(() => {
    const dupe = db.prepare('SELECT 1 FROM catalog_items WHERE lower(sku) = lower(?)').get(norm.sku);
    if (dupe) throw new Error(`SKU "${norm.sku}" already exists.`);
    assertCategoryExists(db, norm.category_id);

    db.prepare(`
      INSERT INTO catalog_items (
        id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
        selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
        printer_route, is_controlled_drug, service_duration_mins, is_serialized, warranty_months, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      id,
      norm.category_id,
      norm.sku,
      norm.barcode,
      norm.name,
      norm.generic_name,
      norm.item_type,
      norm.vertical_scope,
      norm.selling_price_minor,
      norm.cost_price_minor,
      norm.tax_rate_bps,
      norm.stock_qty,
      norm.reorder_level,
      norm.printer_route,
      norm.is_controlled_drug,
      norm.service_duration_mins,
      norm.is_serialized,
      norm.warranty_months,
      now
    );
    const created = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id) as CatalogItem;
    enqueueOutbox(db, 'CATALOG_ITEM', id, 'INSERT', catalogOutboxPayload(created));
  })();

  return getCatalogItemById(id);
}

export function updateCatalogItem(
  id: string,
  input: CatalogItemInput,
  managerPin: string
): CatalogItem {
  const db = getDb();
  requirePermissionPin(managerPin, 'catalog.manage', 'add or edit catalog items');
  const norm = normalizeCatalogInput(input);
  if (norm.item_type === 'BATCHED') requireCapability('PHARMACY', 'edit pharmacy items');
  if (norm.printer_route === 'KITCHEN' || norm.printer_route === 'BAR') requireCapability('RESTAURANT', 'use kitchen or bar printing');
  if (norm.is_serialized) requireCapability('ELECTRONICS', 'edit serialized items');

  db.transaction(() => {
    const existing = db.prepare('SELECT id, stock_qty FROM catalog_items WHERE id = ?').get(id) as
      | { id: string; stock_qty: number }
      | undefined;
    if (!existing) throw new Error('Catalog item not found.');
    const dupe = db
      .prepare('SELECT 1 FROM catalog_items WHERE lower(sku) = lower(?) AND id <> ?')
      .get(norm.sku, id);
    if (dupe) throw new Error(`SKU "${norm.sku}" already exists.`);
    assertCategoryExists(db, norm.category_id);

    // Stock quantity changes go through stock movements, not catalog edits.
    db.prepare(`
      UPDATE catalog_items SET
        category_id = ?, sku = ?, barcode = ?, name = ?, generic_name = ?, item_type = ?,
        vertical_scope = ?, selling_price_minor = ?, cost_price_minor = ?, tax_rate_bps = ?,
        reorder_level = ?, printer_route = ?, is_controlled_drug = ?, service_duration_mins = ?,
        is_serialized = ?, warranty_months = ?
      WHERE id = ?
    `).run(
      norm.category_id,
      norm.sku,
      norm.barcode,
      norm.name,
      norm.generic_name,
      norm.item_type,
      norm.vertical_scope,
      norm.selling_price_minor,
      norm.cost_price_minor,
      norm.tax_rate_bps,
      norm.reorder_level,
      norm.printer_route,
      norm.is_controlled_drug,
      norm.service_duration_mins,
      norm.is_serialized,
      norm.warranty_months,
      id
    );
    const updated = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id) as CatalogItem;
    enqueueOutbox(db, 'CATALOG_ITEM', id, 'UPDATE', catalogOutboxPayload(updated));
  })();

  return getCatalogItemById(id);
}

export function setCatalogItemActive(id: string, active: boolean, managerPin: string): CatalogItem {
  const db = getDb();
  requirePermissionPin(managerPin, 'catalog.manage', 'activate or deactivate catalog items');

  db.transaction(() => {
    const existing = db.prepare('SELECT id FROM catalog_items WHERE id = ?').get(id) as { id: string } | undefined;
    if (!existing) throw new Error('Catalog item not found.');
    db.prepare('UPDATE catalog_items SET is_active = ?, updated_at = ? WHERE id = ?').run(
      active ? 1 : 0,
      new Date().toISOString(),
      id
    );
    const updated = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id) as CatalogItem;
    enqueueOutbox(db, 'CATALOG_ITEM', id, 'UPDATE', catalogOutboxPayload(updated));
  })();

  return getCatalogItemById(id);
}

export function deactivateCatalogItem(id: string, managerPin: string): CatalogItem {
  return setCatalogItemActive(id, false, managerPin);
}

// WO-VT-042: serial number / IMEI management.
export function listSerialUnits(itemId?: string): SerialUnit[] {
  const db = getDb();
  if (itemId) {
    return db.prepare('SELECT * FROM serial_units WHERE item_id = ? ORDER BY created_at DESC').all(itemId) as SerialUnit[];
  }
  return db.prepare('SELECT * FROM serial_units ORDER BY created_at DESC').all() as SerialUnit[];
}

export function createSerialUnit(input: { item_id: string; serial_number: string; notes?: string | null }, managerPin: string): SerialUnit {
  requirePermissionPin(managerPin, 'catalog.manage', 'add serial numbers');
  const db = getDb();
  const item = db.prepare('SELECT id, is_serialized FROM catalog_items WHERE id = ?').get(input.item_id) as { id: string; is_serialized: number } | undefined;
  if (!item) throw new Error('Catalog item not found.');
  if ((item.is_serialized ?? 0) !== 1) throw new Error('Item is not serialized.');
  requireCapability('ELECTRONICS', 'manage serial numbers');
  const serial = String(input.serial_number ?? '').trim();
  if (!serial) throw new Error('Serial number is required.');
  const id = uuidv7();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO serial_units (id, item_id, serial_number, status, notes, created_at) VALUES (?, ?, ?, \'IN_STOCK\', ?, ?)'
  ).run(id, input.item_id, serial, input.notes ?? null, now);
  return db.prepare('SELECT * FROM serial_units WHERE id = ?').get(id) as SerialUnit;
}

export function deleteSerialUnit(id: string, managerPin: string): void {
  requirePermissionPin(managerPin, 'catalog.manage', 'delete serial numbers');
  const db = getDb();
  requireCapability('ELECTRONICS', 'manage serial numbers');
  const row = db.prepare('SELECT id, status FROM serial_units WHERE id = ?').get(id) as { id: string; status: string } | undefined;
  if (!row) throw new Error('Serial unit not found.');
  if (row.status !== 'IN_STOCK') throw new Error('Only in-stock serial units can be deleted.');
  db.prepare('DELETE FROM serial_units WHERE id = ?').run(id);
}

const CUSTOMER_SELECT_WITH_BALANCE = `
  SELECT c.*,
    COALESCE((SELECT SUM(l.amount_minor) FROM customer_ledger l WHERE l.customer_id = c.id), 0) AS credit_balance_minor
  FROM customers c
`;

function getCustomerBalanceMinor(db: Database.Database, customerId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(amount_minor), 0) as balance FROM customer_ledger WHERE customer_id = ?')
    .get(customerId) as { balance: number };
  return row.balance;
}

function syncCustomerBalance(db: Database.Database, customerId: string): number {
  const balance = getCustomerBalanceMinor(db, customerId);
  db.prepare('UPDATE customers SET credit_balance_minor = ? WHERE id = ?').run(balance, customerId);
  return balance;
}

function getDerivedCustomer(db: Database.Database, id: string): Customer | null {
  const row = db.prepare(`${CUSTOMER_SELECT_WITH_BALANCE} WHERE c.id = ?`).get(id) as Customer | undefined;
  return row ?? null;
}

export function listCustomers(): Customer[] {
  const db = getDb();
  return db
    .prepare(`${CUSTOMER_SELECT_WITH_BALANCE} WHERE c.is_active = 1 ORDER BY c.full_name`)
    .all() as Customer[];
}

export function getCustomer(id: string): Customer | null {
  return getDerivedCustomer(getDb(), id);
}

export function getCustomerBalance(customerId: string): number {
  return getCustomerBalanceMinor(getDb(), customerId);
}

/**
 * Rebuild the stored customer balance projection from ledger entries (WO-VT-032).
 * Returns how many customer rows changed.
 */
export function rebuildCustomerBalance(customerId?: string): { updated: number } {
  const db = getDb();
  let updated = 0;
  db.transaction(() => {
    const rows = (
      customerId
        ? db.prepare('SELECT id FROM customers WHERE id = ?').all(customerId)
        : db.prepare('SELECT id FROM customers').all()
    ) as Array<{ id: string }>;
    for (const row of rows) {
      const before = (
        db.prepare('SELECT credit_balance_minor AS b FROM customers WHERE id = ?').get(row.id) as { b: number }
      ).b;
      const after = syncCustomerBalance(db, row.id);
      if (before !== after) updated += 1;
    }
  })();
  return { updated };
}

export function createCustomer(input: CreateCustomerInput): Customer {
  const db = getDb();
  const fullName = input.full_name?.trim();
  if (!fullName) throw new Error('Customer name is required.');
  const limit = Math.round(Number(input.credit_limit_minor) || 0);
  if (!Number.isFinite(limit) || limit < 0) throw new Error('Credit limit cannot be negative.');
  const code = input.customer_code?.trim() || null;
  const id = uuidv7();
  db.transaction(() => {
    if (code) {
      const dupe = db.prepare('SELECT 1 FROM customers WHERE lower(customer_code) = lower(?)').get(code);
      if (dupe) throw new Error(`Customer code "${code}" already exists.`);
    }
    db.prepare(`
      INSERT INTO customers (id, customer_code, full_name, phone, email, address, credit_limit_minor, credit_balance_minor, notes, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?)
    `).run(
      id,
      code,
      fullName,
      input.phone?.trim() || null,
      input.email?.trim() || null,
      input.address?.trim() || null,
      limit,
      input.notes?.trim() || null,
      new Date().toISOString()
    );
    const created = getDerivedCustomer(db, id)!;
    enqueueOutbox(db, 'CUSTOMER', id, 'INSERT', created);
  })();
  return getDerivedCustomer(db, id)!;
}

export function updateCustomer(id: string, input: UpdateCustomerInput): Customer {
  const db = getDb();
  db.transaction(() => {
    const existing = getDerivedCustomer(db, id);
    if (!existing) throw new Error('Customer not found.');
    const fullName = input.full_name != null ? input.full_name.trim() : existing.full_name;
    if (!fullName) throw new Error('Customer name is required.');
    const code = input.customer_code !== undefined
      ? (input.customer_code == null ? null : input.customer_code.trim() || null)
      : existing.customer_code;
    if (code) {
      const dupe = db.prepare('SELECT 1 FROM customers WHERE lower(customer_code) = lower(?) AND id <> ?').get(code, id);
      if (dupe) throw new Error(`Customer code "${code}" already exists.`);
    }
    const limit = input.credit_limit_minor !== undefined
      ? Math.round(Number(input.credit_limit_minor))
      : existing.credit_limit_minor;
    if (!Number.isFinite(limit) || limit < 0) throw new Error('Credit limit cannot be negative.');
    const phone = input.phone !== undefined ? (input.phone == null ? null : input.phone.trim() || null) : existing.phone;
    const email = input.email !== undefined ? (input.email == null ? null : input.email.trim() || null) : existing.email;
    const address = input.address !== undefined ? (input.address == null ? null : input.address.trim() || null) : existing.address;
    const notes = input.notes !== undefined ? (input.notes == null ? null : input.notes.trim() || null) : existing.notes;
    // Credit balance is derived from the ledger and is never overwritten by an edit.
    db.prepare(`
      UPDATE customers
      SET customer_code = ?, full_name = ?, phone = ?, email = ?, address = ?, credit_limit_minor = ?, notes = ?
      WHERE id = ?
    `).run(code, fullName, phone, email, address, limit, notes, id);
    const updated = getDerivedCustomer(db, id)!;
    enqueueOutbox(db, 'CUSTOMER', id, 'UPDATE', updated);
  })();
  return getDerivedCustomer(db, id)!;
}

export function searchCustomers(query: string): Customer[] {
  const db = getDb();
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return listCustomers();
  const like = `%${q}%`;
  return db
    .prepare(`${CUSTOMER_SELECT_WITH_BALANCE}
      WHERE c.is_active = 1 AND (
        lower(c.full_name) LIKE ? OR lower(COALESCE(c.phone, '')) LIKE ? OR
        lower(COALESCE(c.email, '')) LIKE ? OR lower(COALESCE(c.customer_code, '')) LIKE ?
      )
      ORDER BY c.full_name`)
    .all(like, like, like, like) as Customer[];
}

export function listCustomerLedger(customerId: string): CustomerLedgerEntry[] {
  const db = getDb();
  return db
    .prepare('SELECT * FROM customer_ledger WHERE customer_id = ? ORDER BY created_at DESC, id DESC')
    .all(customerId) as CustomerLedgerEntry[];
}

export function getCustomerHistory(customerId: string): CustomerHistory | null {
  const db = getDb();
  const customer = getDerivedCustomer(db, customerId);
  if (!customer) return null;
  const ledger = listCustomerLedger(customerId);
  const ledgerBalance = ledger.reduce((sum, entry) => sum + entry.amount_minor, 0);
  const orders = db
    .prepare(`
      SELECT o.*, u.full_name as cashier_name
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id
      WHERE o.customer_id = ?
         OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.customer_id = ?)
      ORDER BY o.created_at DESC
    `)
    .all(customerId, customerId) as OrderRecord[];
  const returns = db
    .prepare(`
      SELECT r.*
      FROM order_returns r
      WHERE r.original_order_id IN (
        SELECT o.id FROM orders o
        WHERE o.customer_id = ? OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.customer_id = ?)
      ) OR r.id IN (SELECT rf.return_id FROM return_refunds rf WHERE rf.customer_id = ?)
      ORDER BY r.created_at DESC
    `)
    .all(customerId, customerId, customerId) as ReturnRecord[];
  const payments = ledger.filter((entry) => entry.entry_type === 'PAYMENT');
  return {
    customer,
    balance_minor: ledgerBalance,
    ledger,
    orders,
    returns,
    payments,
  };
}

export function recordCustomerPayment(req: CustomerPaymentRequest, ctx?: TerminalContext): Customer {
  const db = getDb();
  const amount = Math.round(req.amount_minor);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a payment amount greater than zero.');
  const method = req.payment_method;
  if (method !== 'CASH' && method !== 'MPESA' && method !== 'CARD') {
    throw new Error('Invalid payment method.');
  }
  const ref = req.reference_code?.trim() || null;
  if (method === 'MPESA' && !ref) {
    throw new Error('M-Pesa payment requires a confirmation reference code.');
  }
  const payingUser = db.prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(req.user_id) as { id: string } | undefined;
  if (!payingUser) throw new Error('Recording user not found or inactive.');

  db.transaction(() => {
    const customer = db.prepare('SELECT id FROM customers WHERE id = ? AND is_active = 1').get(req.customer_id) as
      | { id: string }
      | undefined;
    if (!customer) throw new Error('Customer not found.');
    const currentBalance = getCustomerBalanceMinor(db, customer.id);
    if (currentBalance <= 0) throw new Error('Customer has no outstanding balance.');
    if (amount > currentBalance) {
      throw new Error(`Amount is more than the outstanding balance of ${formatKes(currentBalance)}.`);
    }
    const activeShift = getActiveShift(ctx?.terminal_id ?? null);
    if (!activeShift) throw new Error('No open shift found. Open a shift before recording payments.');

    const paidAt = new Date().toISOString();
    const notes = req.notes?.trim() || null;
    const ledgerId = uuidv7();
    db.prepare(`
      INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, reference_id, reference_code, payment_method, shift_id, user_id, notes, created_at)
      VALUES (?, ?, 'PAYMENT', ?, NULL, ?, ?, ?, ?, ?, ?)
    `).run(
      ledgerId,
      customer.id,
      -amount,
      ref,
      method,
      activeShift.id,
      req.user_id,
      notes,
      paidAt
    );
    enqueueCustomerLedgerEvent(db, {
      id: ledgerId,
      customer_id: customer.id,
      entry_type: 'PAYMENT',
      amount_minor: -amount,
      reference_id: null,
      reference_code: ref,
      payment_method: method,
      shift_id: activeShift.id,
      user_id: req.user_id,
      notes,
      created_at: paidAt,
    });
    syncCustomerBalance(db, customer.id);
  })();

  return getDerivedCustomer(db, req.customer_id)!;
}

export function resetDemoDatabase(managerPin?: string): { ok: boolean } {
  requirePermissionPin(managerPin ?? '', 'database.reset', 'reset the demo database');
  const db = getDb();
  db.exec(`
    DELETE FROM sync_outbox;
    DELETE FROM business_transactions;
    DELETE FROM business_terminals;
    DELETE FROM app_settings WHERE key IN ('users_push_v1', 'local_server_pairing_code', 'sync_stock_conflicts');
    DELETE FROM stock_movements;
    DELETE FROM customer_ledger;
    DELETE FROM payments;
    DELETE FROM order_items;
    DELETE FROM orders;
    DELETE FROM item_batches;
    DELETE FROM catalog_items;
    DELETE FROM categories;
    DELETE FROM customers;
    DELETE FROM shifts;
    DELETE FROM users;
    DELETE FROM outlet_profile;
  `);
  seedIfEmpty(db);
  return { ok: true };
}
// ---------------------------------------------------------------------------
// Partial returns / refunds / credit notes foundation (WO-VT-020)
// ---------------------------------------------------------------------------

import type {
  ReturnRequest,
  ReturnDetail,
  ReturnRecord,
  ReturnItemRecord,
  ReturnRefundRecord,
  CreditNoteRecord,
} from '../../src/shared/types';

function normalizeReturnRequest(req: any): {
  originalOrderId: string;
  userId: string;
  managerPin: string;
  reason: string | null;
  refundMethod: string;
  refunds: Array<{ payment_method: string; amount_minor: number; tendered_minor: number; reference_code: string | null; customer_id: string | null }>;
  idempotencyKey: string;
  items: Array<{ orderItemId: string; quantity: number }>;
} {
  const originalOrderId =
    req?.original_order_id ?? req?.originalOrderId ?? req?.order_id ?? req?.orderId;
  if (!originalOrderId) throw new Error('Original order id is required.');

  const userId = req?.user_id ?? req?.userId ?? req?.user ?? null;
  if (!userId) throw new Error('User id is required.');

  const managerPin = String(req?.manager_pin ?? req?.managerPin ?? req?.pin ?? '').trim();

  const reason = req?.reason != null ? String(req.reason).trim() || null : null;

  const refundMethodRaw = req?.refund_method ?? req?.refundMethod ?? null;
  const refundMethod = refundMethodRaw ? String(refundMethodRaw).toUpperCase() : 'CASH';

  const itemsInput: any[] =
    req?.items ?? req?.return_items ?? req?.returnItems ?? [];
  if (!Array.isArray(itemsInput) || itemsInput.length === 0) {
    throw new Error('At least one return line is required.');
  }

  const items = itemsInput.map((it: any) => {
    const orderItemId = it?.order_item_id ?? it?.orderItemId ?? it?.id ?? it?.order_item;
    if (!orderItemId) throw new Error('Return line must reference an original order item.');
    const qty = Number(it?.quantity ?? it?.qty ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('Return quantity must be positive.');
    return { orderItemId: String(orderItemId), quantity: qty };
  });

  let idempotencyKey = req?.idempotency_key ?? req?.idempotencyKey ?? null;
  if (!idempotencyKey) {
    const parts = items
      .map((it) => `${it.orderItemId}:${it.quantity}`)
      .sort()
      .join(',');
    idempotencyKey = `return:${originalOrderId}:${parts}`;
  }

  const refundsInput = req?.refunds;
  let refunds: Array<{ payment_method: string; amount_minor: number; tendered_minor: number; reference_code: string | null; customer_id: string | null }> = [];
  if (Array.isArray(refundsInput) && refundsInput.length > 0) {
    refunds = refundsInput.map((p: any) => {
      const method = String(p?.payment_method ?? p?.paymentMethod ?? refundMethod).toUpperCase();
      const amount = Math.round(Number(p?.amount_minor ?? p?.amountMinor ?? 0));
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Refund amount cannot be negative.');
      const tendered = Math.round(Number(p?.tendered_minor ?? p?.tenderedMinor ?? amount));
      return {
        payment_method: method,
        amount_minor: amount,
        tendered_minor: tendered,
        reference_code: p?.reference_code ?? p?.referenceCode ?? null,
        customer_id: p?.customer_id ?? p?.customerId ?? null,
      };
    });
  }

  return {
    originalOrderId: String(originalOrderId),
    userId: String(userId),
    managerPin,
    reason,
    refundMethod,
    refunds,
    idempotencyKey: String(idempotencyKey),
    items,
  };
}

function loadReturnDetail(db: Database.Database, returnId: string): ReturnDetail {
  const ret = db.prepare('SELECT * FROM order_returns WHERE id = ?').get(returnId) as any;
  const items = db.prepare('SELECT * FROM order_return_items WHERE return_id = ?').all(returnId) as any[];
  const refunds = db.prepare('SELECT * FROM return_refunds WHERE return_id = ?').all(returnId) as any[];
  const cn = db.prepare('SELECT * FROM credit_notes WHERE return_id = ?').get(returnId) as any;
  return {
    return: {
      id: ret.id,
      return_number: ret.return_number,
      original_order_id: ret.original_order_id,
      shift_id: ret.shift_id,
      user_id: ret.user_id,
      status: ret.status,
      reason: ret.reason,
      refund_method: ret.refund_method,
      total_minor: ret.total_minor,
      tax_minor: ret.tax_minor,
      discount_minor: ret.discount_minor,
      idempotency_key: ret.idempotency_key,
      created_at: ret.created_at,
      completed_at: ret.completed_at,
    },
    items: items.map((r: any) => ({
      id: r.id,
      return_id: r.return_id,
      original_order_item_id: r.original_order_item_id,
      item_id: r.item_id,
      batch_id: r.batch_id,
      quantity: r.quantity,
      unit_price_minor: r.unit_price_minor,
      discount_minor: r.discount_minor,
      tax_rate_bps: r.tax_rate_bps,
      tax_amount_minor: r.tax_amount_minor,
      line_total_minor: r.line_total_minor,
      created_at: r.created_at,
    })),
    refunds: refunds.map((r: any) => ({
      id: r.id,
      return_id: r.return_id,
      payment_method: r.payment_method,
      amount_minor: r.amount_minor,
      tendered_minor: r.tendered_minor,
      reference_code: r.reference_code,
      customer_id: r.customer_id,
      created_at: r.created_at,
    })),
    credit_note: {
      id: cn.id,
      note_number: cn.note_number,
      return_id: cn.return_id,
      original_order_id: cn.original_order_id,
      status: cn.status,
      total_minor: cn.total_minor,
      tax_minor: cn.tax_minor,
      created_at: cn.created_at,
    },
  };
}

export function processReturn(req: any, ctx?: TerminalContext): ReturnDetail {
  const norm = normalizeReturnRequest(req);
  const db = getDb();

  // Idempotency: if a return with this key exists, return it without side effects.
  const existing = db.prepare('SELECT id FROM order_returns WHERE idempotency_key = ?').get(norm.idempotencyKey) as { id: string } | undefined;
  if (existing) {
    return loadReturnDetail(db, existing.id);
  }

  // Permission check.
  requirePermissionPin(norm.managerPin, 'order.refund', 'process a return');

  const now = new Date().toISOString();

  const returnId = db.transaction(() => {
    const detail = getOrderDetail(norm.originalOrderId);
    if (!detail) throw new Error('Original order not found.');
    if (detail.order.status !== 'COMPLETED') throw new Error('Only completed orders can be returned.');

    // Resolve active shift.
    const activeShift = getActiveShift(ctx?.terminal_id ?? null);
    const shiftId = activeShift?.id ?? detail.order.shift_id;

    // Map original order items.
    const originalItemsById = new Map(detail.items.map((it) => [it.id, it]));

    // Validate quantities against prior returns.
    for (const rl of norm.items) {
      const orig = originalItemsById.get(rl.orderItemId);
      if (!orig) throw new Error(`Original order item not found: ${rl.orderItemId}`);
      const alreadyReturned = (
        db
          .prepare(
            `SELECT COALESCE(SUM(quantity), 0) as q FROM order_return_items WHERE original_order_item_id = ?`
          )
          .get(rl.orderItemId) as { q: number }
      ).q;
      const remaining = orig.quantity - alreadyReturned;
      if (rl.quantity > remaining + 1e-9) {
        throw new Error(
          `Return quantity ${rl.quantity} exceeds remaining ${remaining} for ${orig.item_name}.`
        );
      }
    }

    // Compute returned line monetary values (proportional).
    const returnLines: Array<{
      original: any;
      quantity: number;
      discount_minor: number;
      tax_amount_minor: number;
      line_total_minor: number;
    }> = [];
    let totalMinor = 0;
    let taxMinor = 0;
    let discountMinor = 0;

    for (const rl of norm.items) {
      const orig = originalItemsById.get(rl.orderItemId)!;
      const ratio = orig.quantity > 0 ? rl.quantity / orig.quantity : 0;
      const lineDiscount = Math.round(orig.discount_minor * ratio);
      const lineTax = Math.round(orig.tax_amount_minor * ratio);
      const lineTotal = Math.round(orig.line_total_minor * ratio);
      returnLines.push({
        original: orig,
        quantity: rl.quantity,
        discount_minor: lineDiscount,
        tax_amount_minor: lineTax,
        line_total_minor: lineTotal,
      });
      totalMinor += lineTotal;
      taxMinor += lineTax;
      discountMinor += lineDiscount;
    }

    // Generate return number.
    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const cntRow = db.prepare('SELECT COUNT(*) as c FROM order_returns WHERE return_number LIKE ?').get(`RET-${datePart}-%`) as { c: number };
    const returnNumber = `RET-${datePart}-${String(cntRow.c + 1).padStart(4, '0')}`;

    const newReturnId = uuidv7();

    db.prepare(`
      INSERT INTO order_returns (
        id, return_number, original_order_id, shift_id, user_id, status, reason,
        refund_method, total_minor, tax_minor, discount_minor, idempotency_key,
        created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      newReturnId,
      returnNumber,
      norm.originalOrderId,
      shiftId,
      norm.userId,
      norm.reason,
      norm.refundMethod,
      totalMinor,
      taxMinor,
      discountMinor,
      norm.idempotencyKey,
      now,
      now
    );

    // Insert return items + restore stock.
    const itemTypeStmt = db.prepare('SELECT item_type FROM catalog_items WHERE id = ?');
    const restoreStock = db.prepare('UPDATE catalog_items SET stock_qty = stock_qty + ? WHERE id = ?');
    const restoreBatch = db.prepare('UPDATE item_batches SET qty_remaining = qty_remaining + ? WHERE id = ?');
    const insertMove = db.prepare(`INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at) VALUES (?, ?, ?, ?, 'RETURN_IN', ?, ?, ?, ?)`);

    for (const rl of returnLines) {
      const orig = rl.original;
      const returnItemId = uuidv7();
      db.prepare(`
        INSERT INTO order_return_items (
          id, return_id, original_order_item_id, item_id, batch_id, quantity,
          unit_price_minor, discount_minor, tax_rate_bps, tax_amount_minor,
          line_total_minor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        returnItemId,
        newReturnId,
        orig.id,
        orig.item_id,
        orig.batch_id,
        rl.quantity,
        orig.unit_price_minor,
        rl.discount_minor,
        orig.tax_rate_bps,
        rl.tax_amount_minor,
        rl.line_total_minor,
        now
      );

            const meta = itemTypeStmt.get(orig.item_id) as { item_type: string };
      const baseQty =
        orig.base_quantity != null && orig.quantity > 0
          ? Math.round(orig.base_quantity * (rl.quantity / orig.quantity) * 1e6) / 1e6
          : rl.quantity;
      if (isStockDeductedItemType(meta.item_type)) {
        restoreStock.run(baseQty, orig.item_id);
        if (orig.batch_id) {
          restoreBatch.run(baseQty, orig.batch_id);
        }
        const movementId = uuidv7();
        insertMove.run(
          movementId,
          orig.item_id,
          orig.batch_id,
          norm.userId,
          baseQty,
          newReturnId,
          `Return ${returnNumber} of order ${detail.order.order_number}`,
          now
        );
        enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
          id: movementId,
          item_id: orig.item_id,
          batch_id: orig.batch_id,
          user_id: norm.userId,
          movement_type: 'RETURN_IN',
          qty_delta: baseQty,
          notes: `Return ${returnNumber}`,
          created_at: now,
        });
      }
      // Restore recipe and modifier ingredient stock from the saved checkout snapshot (WO-VT-044D).
      const origBaseQty = orig.base_quantity != null && orig.quantity > 0 ? orig.base_quantity : orig.quantity;
      const returnFraction = origBaseQty > 0 ? Math.min(1, baseQty / origBaseQty) : 0;
      for (const usage of getIngredientUsage(db, orig.id)) {
        const restoreQty = Math.round(usage.quantity * returnFraction * 1e6) / 1e6;
        restoreIngredientUsage(
          db,
          usage,
          restoreQty,
          'RETURN_IN',
          norm.userId,
          newReturnId,
          `Return ${returnNumber} ${ingredientLabel(usage.source)}`,
          now
        );
      }
    }

    // Customer for a credit refund: the order customer, or the customer on a credit payment.
    const orderCustomerId =
      detail.order.customer_id ??
      detail.payments.find((p: any) => p.payment_method === 'CREDIT' && p.customer_id)?.customer_id ??
      null;

    // Refunds: use provided split refunds or a single refund for the full return total.
    const refundsToRecord: Array<{
      payment_method: string;
      amount_minor: number;
      tendered_minor: number;
      reference_code: string | null;
      customer_id: string | null;
    }> =
      norm.refunds.length > 0
        ? norm.refunds.map((r: any) => ({ ...r }))
        : [
            {
              payment_method: norm.refundMethod,
              amount_minor: totalMinor,
              tendered_minor: totalMinor,
              reference_code: null,
              customer_id: null,
            },
          ];

    // Resolve and validate every refund before recording anything.
    for (const r of refundsToRecord) {
      if (!Number.isFinite(r.amount_minor) || r.amount_minor < 0) {
        throw new Error('Refund amount cannot be negative.');
      }
      if (!['CASH', 'MPESA', 'CARD', 'CREDIT'].includes(r.payment_method)) {
        throw new Error(`Unsupported refund method: ${r.payment_method}.`);
      }
      if (r.payment_method === 'CREDIT') {
        r.customer_id = r.customer_id ?? orderCustomerId;
        if (!r.customer_id) throw new Error('A customer is required for credit refunds.');
      } else {
        r.customer_id = null;
      }
    }
    const refundSum = refundsToRecord.reduce((sum, r) => sum + r.amount_minor, 0);
    if (refundSum !== totalMinor) {
      throw new Error(`Refund total ${refundSum} does not match return total ${totalMinor}.`);
    }

    for (const rf of refundsToRecord) {
      const customerId = rf.customer_id;
      db.prepare(`
        INSERT INTO return_refunds (id, return_id, payment_method, amount_minor, tendered_minor, reference_code, customer_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(uuidv7(), newReturnId, rf.payment_method, rf.amount_minor, rf.tendered_minor, rf.reference_code, customerId, now);

      // Customer account credit adjustment. The ledger is the source of truth.
      if (rf.payment_method === 'CREDIT' && customerId) {
        const ledgerId = uuidv7();
        const notes = `Return ${returnNumber}`;
        db.prepare(`
          INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, reference_id, reference_code, payment_method, shift_id, user_id, notes, created_at)
          VALUES (?, ?, 'ADJUSTMENT', ?, ?, NULL, ?, ?, ?, ?, ?)
        `).run(ledgerId, customerId, -rf.amount_minor, newReturnId, rf.payment_method, shiftId, norm.userId, notes, now);
        enqueueCustomerLedgerEvent(db, {
          id: ledgerId,
          customer_id: customerId,
          entry_type: 'ADJUSTMENT',
          amount_minor: -rf.amount_minor,
          reference_id: newReturnId,
          reference_code: null,
          payment_method: rf.payment_method,
          shift_id: shiftId,
          user_id: norm.userId,
          notes,
          created_at: now,
        });
        syncCustomerBalance(db, customerId);
      }
    }

    // Credit note.
    const cnCount = db.prepare('SELECT COUNT(*) as c FROM credit_notes WHERE note_number LIKE ?').get(`CN-${datePart}-%`) as { c: number };
    const noteNumber = `CN-${datePart}-${String(cnCount.c + 1).padStart(4, '0')}`;
    db.prepare(`
      INSERT INTO credit_notes (id, note_number, return_id, original_order_id, status, total_minor, tax_minor, created_at)
      VALUES (?, ?, ?, ?, 'ISSUED', ?, ?, ?)
    `).run(uuidv7(), noteNumber, newReturnId, norm.originalOrderId, totalMinor, taxMinor, now);

    return newReturnId;
  })();

  return loadReturnDetail(db, returnId);
}

export function returnOrder(req: any): ReturnDetail { return processReturn(req); }
export function createReturn(req: any): ReturnDetail { return processReturn(req); }
export function refundOrder(req: any): ReturnDetail { return processReturn(req); }
export function processRefund(req: any): ReturnDetail { return processReturn(req); }
export function returnItems(req: any): ReturnDetail { return processReturn(req); }
export function returnSale(req: any): ReturnDetail { return processReturn(req); }

export function getReturnDetail(id: string): ReturnDetail | null {
  const db = getDb();
  const row = db.prepare('SELECT id FROM order_returns WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) return null;
  return loadReturnDetail(db, id);
}

export function listReturns(originalOrderId?: string): ReturnDetail[] {
  const db = getDb();
  const rows = originalOrderId
    ? db.prepare('SELECT id FROM order_returns WHERE original_order_id = ?').all(originalOrderId)
    : db.prepare('SELECT id FROM order_returns').all();
  return (rows as { id: string }[]).map((r) => loadReturnDetail(db, r.id));
}
// ---------------------------------------------------------------------------
// Stocktake and inventory reconciliation foundation (WO-VT-021)
// ---------------------------------------------------------------------------

import type {
  StocktakeDetail,
  StocktakeLine,
  StocktakeSession,
  StartStocktakeRequest,
  RecordStocktakeCountRequest,
  FinaliseStocktakeRequest,
} from '../../src/shared/types';

function loadStocktakeDetail(db: Database.Database, sessionId: string): StocktakeDetail {
  const session = db.prepare('SELECT * FROM stocktake_sessions WHERE id = ?').get(sessionId) as any;
  const lines = db.prepare('SELECT * FROM stocktake_lines WHERE session_id = ?').all(sessionId) as any[];
  return {
    session: {
      id: session.id,
      status: session.status,
      started_by_user_id: session.started_by_user_id,
      finalised_by_user_id: session.finalised_by_user_id,
      category_id: session.category_id,
      notes: session.notes,
      started_at: session.started_at,
      finalised_at: session.finalised_at,
    },
    lines: lines.map((l: any) => ({
      id: l.id,
      session_id: l.session_id,
      item_id: l.item_id,
      system_qty: l.system_qty,
      counted_qty: l.counted_qty,
      variance_qty: l.variance_qty,
      status: l.status,
      counted_by_user_id: l.counted_by_user_id,
      counted_at: l.counted_at,
      notes: l.notes,
    })),
  };
}

export function startStocktake(req: any): StocktakeDetail {
  const db = getDb();
  const userId = req?.user_id ?? req?.userId;
  if (!userId) throw new Error('User id is required.');
  const categoryId = req?.category_id ?? req?.categoryId ?? null;
  const itemIds = req?.item_ids ?? req?.itemIds ?? null;
  const notes = req?.notes != null ? String(req.notes).trim() || null : null;
  const now = new Date().toISOString();

  const sessionId = db.transaction(() => {
    const open = db.prepare("SELECT id FROM stocktake_sessions WHERE status = 'OPEN'").get() as { id: string } | undefined;
    if (open) throw new Error('A stocktake session is already open.');

    const id = uuidv7();
    db.prepare(`
      INSERT INTO stocktake_sessions (id, status, started_by_user_id, category_id, notes, started_at)
      VALUES (?, 'OPEN', ?, ?, ?, ?)
    `).run(id, userId, categoryId, notes, now);

    let items: { id: string; stock_qty: number }[] = [];
    if (Array.isArray(itemIds) && itemIds.length > 0) {
      const stmt = db.prepare('SELECT id, stock_qty FROM catalog_items WHERE id = ? AND is_active = 1');
      items = itemIds.map((iid) => stmt.get(iid) as { id: string; stock_qty: number }).filter(Boolean);
    } else if (categoryId) {
      items = db.prepare('SELECT id, stock_qty FROM catalog_items WHERE is_active = 1 AND category_id = ?').all(categoryId) as any[];
    } else {
      items = db.prepare("SELECT id, stock_qty FROM catalog_items WHERE is_active = 1 AND item_type IN ('STOCKED','BATCHED')").all() as any[];
    }

    const insertLine = db.prepare(`
      INSERT INTO stocktake_lines (id, session_id, item_id, system_qty, status)
      VALUES (?, ?, ?, ?, 'PENDING')
    `);
    for (const it of items) {
      insertLine.run(uuidv7(), id, it.id, it.stock_qty);
    }

    return id;
  })();

  return loadStocktakeDetail(db, sessionId);
}

export function recordStocktakeCount(req: any): StocktakeDetail {
  const db = getDb();
  const sessionId = req?.session_id ?? req?.sessionId;
  const itemId = req?.item_id ?? req?.itemId;
  const countedQty = Number(req?.counted_qty ?? req?.countedQty);
  const userId = req?.user_id ?? req?.userId;
  if (!sessionId || !itemId) throw new Error('Session and item are required.');
  if (!Number.isFinite(countedQty) || countedQty < 0) throw new Error('Counted quantity cannot be negative.');
  if (!userId) throw new Error('User id is required.');

  const now = new Date().toISOString();
  db.transaction(() => {
    const session = db.prepare("SELECT status FROM stocktake_sessions WHERE id = ?").get(sessionId) as { status: string } | undefined;
    if (!session) throw new Error('Stocktake session not found.');
    if (session.status !== 'OPEN') throw new Error('Stocktake session is not open.');

    const line = db.prepare('SELECT system_qty FROM stocktake_lines WHERE session_id = ? AND item_id = ?').get(sessionId, itemId) as { system_qty: number } | undefined;
    if (!line) throw new Error('Item is not part of this stocktake.');

    db.prepare(`
      UPDATE stocktake_lines
      SET counted_qty = ?, variance_qty = ?, status = 'COUNTED', counted_by_user_id = ?, counted_at = ?, notes = ?
      WHERE session_id = ? AND item_id = ?
    `).run(countedQty, countedQty - line.system_qty, userId, now, req?.notes ?? null, sessionId, itemId);
  })();

  return loadStocktakeDetail(db, sessionId);
}

export function finaliseStocktake(req: any): StocktakeDetail {
  const db = getDb();
  const sessionId = req?.session_id ?? req?.sessionId;
  const userId = req?.user_id ?? req?.userId;
  const managerPin = String(req?.manager_pin ?? req?.managerPin ?? req?.pin ?? '').trim();
  if (!sessionId) throw new Error('Session id is required.');
  if (!userId) throw new Error('User id is required.');

  requirePermissionPin(managerPin, 'stock.adjust', 'finalise a stocktake');

  const now = new Date().toISOString();
  db.transaction(() => {
    const session = db.prepare("SELECT status FROM stocktake_sessions WHERE id = ?").get(sessionId) as { status: string } | undefined;
    if (!session) throw new Error('Stocktake session not found.');
    if (session.status !== 'OPEN') throw new Error('Stocktake session is not open.');

    const lines = db.prepare('SELECT * FROM stocktake_lines WHERE session_id = ?').all(sessionId) as any[];
    if (lines.length === 0) throw new Error('Stocktake has no lines.');
    for (const l of lines) {
      if (l.counted_qty === null) throw new Error('All items must be counted before finalising.');
    }

    const itemTypeStmt = db.prepare('SELECT item_type FROM catalog_items WHERE id = ?');
    const updateStock = db.prepare('UPDATE catalog_items SET stock_qty = ? WHERE id = ?');
    const insertMove = db.prepare(`
      INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
      VALUES (?, ?, ?, ?, 'STOCKTAKE_ADJUSTMENT', ?, ?, ?, ?)
    `);

    for (const l of lines) {
      const current = db.prepare('SELECT stock_qty FROM catalog_items WHERE id = ?').get(l.item_id) as { stock_qty: number };
      if (current.stock_qty !== l.system_qty) {
        throw new Error(`Stock changed during count for item ${l.item_id}; review required.`);
      }
      const variance = l.counted_qty - l.system_qty;
      if (variance !== 0) {
        const meta = itemTypeStmt.get(l.item_id) as { item_type: string };
        if (meta.item_type === 'SERVICE' || meta.item_type === 'NON_STOCK') continue;
        updateStock.run(l.counted_qty, l.item_id);
        const movementId = uuidv7();
        insertMove.run(
          movementId,
          l.item_id,
          null,
          userId,
          variance,
          sessionId,
          'Stocktake adjustment',
          now
        );
        enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
          id: movementId,
          item_id: l.item_id,
          batch_id: null,
          user_id: userId,
          movement_type: 'STOCKTAKE_ADJUSTMENT',
          qty_delta: variance,
          notes: 'Stocktake adjustment',
          created_at: now,
        });
      }
      db.prepare('UPDATE stocktake_lines SET variance_qty = ? WHERE id = ?').run(variance, l.id);
    }

    db.prepare(`
      UPDATE stocktake_sessions
      SET status = 'FINALISED', finalised_by_user_id = ?, finalised_at = ?
      WHERE id = ?
    `).run(userId, now, sessionId);
  })();

  return loadStocktakeDetail(db, sessionId);
}

export function cancelStocktake(sessionId: string, userId?: string, managerPin?: string): StocktakeDetail {
  const db = getDb();
  db.transaction(() => {
    const session = db.prepare("SELECT status FROM stocktake_sessions WHERE id = ?").get(sessionId) as { status: string } | undefined;
    if (!session) throw new Error('Stocktake session not found.');
    if (session.status !== 'OPEN') throw new Error('Only open sessions can be cancelled.');
    db.prepare("UPDATE stocktake_sessions SET status = 'CANCELLED' WHERE id = ?").run(sessionId);
  })();
  return loadStocktakeDetail(db, sessionId);
}

export function getStocktakeDetail(sessionId: string): StocktakeDetail | null {
  const db = getDb();
  const row = db.prepare('SELECT id FROM stocktake_sessions WHERE id = ?').get(sessionId) as { id: string } | undefined;
  if (!row) return null;
  return loadStocktakeDetail(db, sessionId);
}

export function listStocktakeSessions(): StocktakeDetail[] {
  const db = getDb();
  const rows = db.prepare('SELECT id FROM stocktake_sessions ORDER BY started_at DESC').all() as { id: string }[];
  return rows.map((r) => loadStocktakeDetail(db, r.id));
}
// ---------------------------------------------------------------------------
// Suppliers and purchase receiving foundation (WO-VT-022)
// ---------------------------------------------------------------------------

function nowIso() { return new Date().toISOString(); }

export function createSupplier(input: any, managerPin?: string): any {
  const db = getDb();
  requirePermissionPin(String(managerPin ?? '').trim(), 'stock.adjust', 'create a supplier');
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Supplier name is required.');
  const code = input?.supplier_code != null ? String(input.supplier_code).trim() || null : null;
  if (code) {
    const dupe = db.prepare('SELECT 1 FROM suppliers WHERE lower(supplier_code) = lower(?)').get(code);
    if (dupe) throw new Error(`Supplier code "${code}" already exists.`);
  }
  const id = uuidv7();
  const now = nowIso();
  db.prepare(`
    INSERT INTO suppliers (id, supplier_code, name, contact_name, phone, email, address, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    id,
    code,
    name,
    input?.contact_name != null ? String(input.contact_name).trim() || null : null,
    input?.phone != null ? String(input.phone).trim() || null : null,
    input?.email != null ? String(input.email).trim() || null : null,
    input?.address != null ? String(input.address).trim() || null : null,
    now,
    now
  );
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
}

export function updateSupplier(id: string, input: any, managerPin?: string): any {
  const db = getDb();
  requirePermissionPin(String(managerPin ?? '').trim(), 'stock.adjust', 'update a supplier');
  const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as any;
  if (!existing) throw new Error('Supplier not found.');
  const name = input?.name != null ? String(input.name).trim() : existing.name;
  if (!name) throw new Error('Supplier name is required.');
  const code = input?.supplier_code !== undefined
    ? (input.supplier_code == null ? null : String(input.supplier_code).trim() || null)
    : existing.supplier_code;
  if (code) {
    const dupe = db.prepare('SELECT 1 FROM suppliers WHERE lower(supplier_code) = lower(?) AND id <> ?').get(code, id);
    if (dupe) throw new Error(`Supplier code "${code}" already exists.`);
  }
  const now = nowIso();
  db.prepare(`
    UPDATE suppliers
    SET supplier_code = ?, name = ?, contact_name = ?, phone = ?, email = ?, address = ?, updated_at = ?
    WHERE id = ?
  `).run(
    code,
    name,
    input?.contact_name !== undefined ? (input.contact_name == null ? null : String(input.contact_name).trim() || null) : existing.contact_name,
    input?.phone !== undefined ? (input.phone == null ? null : String(input.phone).trim() || null) : existing.phone,
    input?.email !== undefined ? (input.email == null ? null : String(input.email).trim() || null) : existing.email,
    input?.address !== undefined ? (input.address == null ? null : String(input.address).trim() || null) : existing.address,
    now,
    id
  );
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
}

export function deactivateSupplier(id: string, managerPin?: string): any {
  const db = getDb();
  requirePermissionPin(String(managerPin ?? '').trim(), 'stock.adjust', 'deactivate a supplier');
  const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as any;
  if (!existing) throw new Error('Supplier not found.');
  const now = nowIso();
  db.prepare('UPDATE suppliers SET is_active = 0, updated_at = ? WHERE id = ?').run(now, id);
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
}

export function listSuppliers(activeOnly?: boolean): any[] {
  const db = getDb();
  if (activeOnly) {
    return db.prepare('SELECT * FROM suppliers WHERE is_active = 1 ORDER BY name ASC').all();
  }
  return db.prepare('SELECT * FROM suppliers ORDER BY name ASC').all();
}

export function getSupplier(id: string): Supplier | null {
  const db = getDb();
  return (db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as Supplier | undefined) ?? null;
}

export function searchSuppliers(query: string): Supplier[] {
  const db = getDb();
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return listSuppliers();
  const like = `%${q}%`;
  return db
    .prepare(`
      SELECT * FROM suppliers
      WHERE lower(name) LIKE ? OR lower(COALESCE(supplier_code, '')) LIKE ? OR
        lower(COALESCE(contact_name, '')) LIKE ? OR lower(COALESCE(phone, '')) LIKE ? OR
        lower(COALESCE(email, '')) LIKE ?
      ORDER BY name ASC
    `)
    .all(like, like, like, like, like) as Supplier[];
}

export function getSupplierHistory(supplierId: string): SupplierHistory | null {
  const db = getDb();
  const supplier = getSupplier(supplierId);
  if (!supplier) return null;
  const purchases = listPurchases(supplierId);
  const totals = db
    .prepare(`
      SELECT
        COALESCE(SUM(pl.quantity * pl.unit_cost_minor), 0) as total_purchased_minor,
        COALESCE(SUM(pl.received_qty * pl.unit_cost_minor), 0) as total_received_minor
      FROM purchase_lines pl
      JOIN purchases p ON p.id = pl.purchase_id
      WHERE p.supplier_id = ? AND p.status <> 'CANCELLED'
    `)
    .get(supplierId) as { total_purchased_minor: number; total_received_minor: number };
  return {
    supplier,
    purchases,
    purchase_count: purchases.length,
    last_purchase_at: purchases.length > 0 ? purchases[0].purchase.created_at : null,
    total_purchased_minor: totals.total_purchased_minor,
    total_received_minor: totals.total_received_minor,
  };
}

export function createPurchase(req: any): any {
  const db = getDb();
  const supplierId = req?.supplier_id ?? req?.supplierId;
  const userId = req?.user_id ?? req?.userId;
  if (!supplierId) throw new Error('Supplier is required.');
  if (!userId) throw new Error('User id is required.');
  const supplier = db.prepare('SELECT id FROM suppliers WHERE id = ?').get(supplierId) as { id: string } | undefined;
  if (!supplier) throw new Error('Supplier not found.');
  const linesInput = Array.isArray(req?.lines) ? req.lines : [];
  if (linesInput.length === 0) throw new Error('At least one purchase line is required.');

  const now = nowIso();
  const purchaseId = db.transaction(() => {
    const ref = req?.reference != null ? String(req.reference).trim() || null : null;
    if (ref) {
      const dup = db.prepare('SELECT id FROM purchases WHERE supplier_id = ? AND reference = ?').get(supplierId, ref) as { id: string } | undefined;
      if (dup) throw new Error('Duplicate supplier reference.');
    }
    const id = uuidv7();
    db.prepare(`
      INSERT INTO purchases (id, supplier_id, reference, status, notes, created_by_user_id, created_at, updated_at)
      VALUES (?, ?, ?, 'DRAFT', ?, ?, ?, ?)
    `).run(id, supplierId, ref, req?.notes != null ? String(req.notes).trim() || null : null, userId, now, now);

    const insertLine = db.prepare(`
      INSERT INTO purchase_lines (id, purchase_id, item_id, quantity, received_qty, uom_id, conversion_factor, unit_cost_minor, notes)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)
    `);
    for (const l of linesInput) {
      const itemId = l?.item_id ?? l?.itemId;
      const qty = Number(l?.quantity);
      const cost = Number(l?.unit_cost_minor ?? l?.unitCostMinor);
      if (!itemId) throw new Error('Item is required for each line.');
      const item = db.prepare('SELECT id, base_uom_id FROM catalog_items WHERE id = ?').get(itemId) as
        | { id: string; base_uom_id: string | null }
        | undefined;
      if (!item) throw new Error('Catalog item not found.');
      if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantity must be greater than zero.');
      if (!Number.isFinite(cost) || cost < 0) throw new Error('Unit cost cannot be negative.');

      let uomId = (l?.uom_id ?? l?.uomId ?? null) as string | null;
      let conversionFactor = 1;
      const conversionId = l?.uom_conversion_id ?? l?.uomConversionId;
      if (conversionId) {
        const conv = db
          .prepare('SELECT uom_id, conversion_factor FROM item_uom_conversions WHERE id = ? AND item_id = ?')
          .get(conversionId, itemId) as { uom_id: string; conversion_factor: number } | undefined;
        if (!conv) throw new Error('UOM conversion not found for purchase line.');
        uomId = conv.uom_id;
        conversionFactor = Number(conv.conversion_factor);
      } else if (uomId && uomId !== item.base_uom_id) {
        const conv = db
          .prepare('SELECT conversion_factor FROM item_uom_conversions WHERE item_id = ? AND uom_id = ? ORDER BY created_at ASC LIMIT 1')
          .get(itemId, uomId) as { conversion_factor: number } | undefined;
        if (!conv) throw new Error('UOM conversion not found for purchase line.');
        conversionFactor = Number(conv.conversion_factor);
      }
      if (!Number.isFinite(conversionFactor) || conversionFactor <= 0) {
        throw new Error('Invalid UOM conversion factor for purchase line.');
      }
      insertLine.run(
        uuidv7(),
        id,
        itemId,
        qty,
        uomId,
        conversionFactor,
        Math.round(cost),
        l?.notes != null ? String(l.notes).trim() || null : null
      );
    }
    return id;
  })();

  return loadPurchaseDetail(db, purchaseId);
}

function loadPurchaseDetail(db: any, purchaseId: string): any {
  const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(purchaseId) as any;
  const lines = db.prepare('SELECT * FROM purchase_lines WHERE purchase_id = ?').all(purchaseId) as any[];
  return {
    purchase: {
      id: purchase.id,
      supplier_id: purchase.supplier_id,
      reference: purchase.reference,
      status: purchase.status,
      notes: purchase.notes,
      created_by_user_id: purchase.created_by_user_id,
      created_at: purchase.created_at,
      updated_at: purchase.updated_at,
    },
    lines: lines.map((l: any) => ({
      id: l.id,
      purchase_id: l.purchase_id,
      item_id: l.item_id,
      quantity: l.quantity,
      received_qty: l.received_qty,
      uom_id: l.uom_id,
      conversion_factor: l.conversion_factor,
      unit_cost_minor: l.unit_cost_minor,
      notes: l.notes,
    })),
  };
}

export function getPurchaseDetail(id: string): any {
  const db = getDb();
  const row = db.prepare('SELECT id FROM purchases WHERE id = ?').get(id) as { id: string } | undefined;
  if (!row) return null;
  return loadPurchaseDetail(db, id);
}

export function listPurchases(supplierId?: string): any[] {
  const db = getDb();
  const rows = supplierId
    ? db.prepare('SELECT id FROM purchases WHERE supplier_id = ? ORDER BY created_at DESC').all(supplierId)
    : db.prepare('SELECT id FROM purchases ORDER BY created_at DESC').all();
  return (rows as { id: string }[]).map((r) => loadPurchaseDetail(db, r.id));
}

export function receivePurchase(req: any): any {
  const db = getDb();
  const purchaseId = req?.purchase_id ?? req?.purchaseId;
  const userId = req?.user_id ?? req?.userId;
  const managerPin = String(req?.manager_pin ?? req?.managerPin ?? req?.pin ?? '').trim();
  if (!purchaseId) throw new Error('Purchase id is required.');
  if (!userId) throw new Error('User id is required.');
  requirePermissionPin(managerPin, 'stock.adjust', 'receive a purchase');

  const now = nowIso();
  db.transaction(() => {
    const purchase = db.prepare('SELECT status FROM purchases WHERE id = ?').get(purchaseId) as { status: string } | undefined;
    if (!purchase) throw new Error('Purchase not found.');
    if (purchase.status === 'CANCELLED' || purchase.status === 'RECEIVED') {
      if (purchase.status === 'CANCELLED') throw new Error('Purchase is cancelled.');
    }

    const lines = db.prepare('SELECT * FROM purchase_lines WHERE purchase_id = ?').all(purchaseId) as any[];
    const requested = Array.isArray(req?.lines) && req.lines.length > 0 ? req.lines : null;

    const receiveMap = new Map<string, number>();
    if (requested) {
      for (const r of requested) {
        const lineId = r?.line_id ?? r?.lineId;
        const qty = Number(r?.quantity);
        if (!lineId) throw new Error('Line id is required.');
        if (!Number.isFinite(qty) || qty < 0) throw new Error('Receive quantity cannot be negative.');
        receiveMap.set(lineId, (receiveMap.get(lineId) ?? 0) + qty);
      }
    } else {
      for (const l of lines) {
        receiveMap.set(l.id, l.quantity - l.received_qty);
      }
    }

    for (const l of lines) {
      const toReceive = receiveMap.get(l.id) ?? 0;
      if (toReceive <= 0) continue;
      const outstanding = l.quantity - l.received_qty;
      if (toReceive > outstanding + 1e-9) throw new Error('Receive quantity exceeds outstanding quantity.');
      const newReceived = l.received_qty + toReceive;
      db.prepare('UPDATE purchase_lines SET received_qty = ? WHERE id = ?').run(newReceived, l.id);

      if (toReceive > 0) {
        const item = db.prepare('SELECT item_type FROM catalog_items WHERE id = ?').get(l.item_id) as { item_type: string };
        if (item.item_type !== 'SERVICE' && item.item_type !== 'NON_STOCK') {
          const baseQty = convertQuantityToBase(toReceive, Number(l.conversion_factor ?? 1));
          db.prepare('UPDATE catalog_items SET stock_qty = stock_qty + ? WHERE id = ?').run(baseQty, l.item_id);
          const movementId = uuidv7();
          db.prepare(`
            INSERT INTO stock_movements (id, item_id, batch_id, user_id, movement_type, qty_delta, reference_id, notes, created_at)
            VALUES (?, ?, ?, ?, 'PURCHASE_IN', ?, ?, ?, ?)
          `).run(movementId, l.item_id, null, userId, baseQty, purchaseId, 'Purchase receiving', now);
          enqueueOutbox(db, 'STOCK_MOVEMENT', movementId, 'INSERT', {
            id: movementId,
            item_id: l.item_id,
            batch_id: null,
            user_id: userId,
            movement_type: 'PURCHASE_IN',
            qty_delta: baseQty,
            notes: 'Purchase receiving',
            created_at: now,
          });
        }
      }
    }

    // update status
    const updatedLines = db.prepare('SELECT quantity, received_qty FROM purchase_lines WHERE purchase_id = ?').all(purchaseId) as any[];
    const allReceived = updatedLines.every((l: any) => l.received_qty >= l.quantity - 1e-9);
    const anyReceived = updatedLines.some((l: any) => l.received_qty > 0);
    const newStatus = allReceived ? 'RECEIVED' : (anyReceived ? 'PARTIAL' : 'DRAFT');
    db.prepare('UPDATE purchases SET status = ?, updated_at = ? WHERE id = ?').run(newStatus, now, purchaseId);
  })();

  return loadPurchaseDetail(db, purchaseId);
}

export function cancelPurchase(purchaseId: string, managerPin: string): any {
  const db = getDb();
  requirePermissionPin(String(managerPin ?? '').trim(), 'stock.adjust', 'cancel a purchase');
  db.transaction(() => {
    const purchase = db.prepare('SELECT status FROM purchases WHERE id = ?').get(purchaseId) as { status: string } | undefined;
    if (!purchase) throw new Error('Purchase not found.');
    if (purchase.status !== 'DRAFT') throw new Error('Only draft purchases can be cancelled.');
    const now = nowIso();
    db.prepare("UPDATE purchases SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(now, purchaseId);
  })();
  return loadPurchaseDetail(db, purchaseId);
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Units of measure and item variants (WO-VT-023)
// ---------------------------------------------------------------------------

export function listUnitsOfMeasure(): any[] {
  const db = getDb();
  return db.prepare('SELECT * FROM units_of_measure ORDER BY name ASC').all();
}

export function getUnitOfMeasure(id: string): any {
  const db = getDb();
  return db.prepare('SELECT * FROM units_of_measure WHERE id = ?').get(id) ?? null;
}

export function getDefaultUnit(): any {
  const db = getDb();
  let row = db.prepare('SELECT * FROM units_of_measure ORDER BY created_at ASC LIMIT 1').get();
  if (!row) {
    const id = 'uom-piece';
    db.prepare('INSERT OR IGNORE INTO units_of_measure (id, name, symbol, created_at) VALUES (?, ?, ?, ?)').run(id, 'Piece', 'pcs', new Date().toISOString());
    row = db.prepare('SELECT * FROM units_of_measure WHERE id = ?').get(id);
  }
  return row;
}

export function createUnitOfMeasure(input: any): any {
  const db = getDb();
  const name = String(input?.name ?? '').trim();
  if (!name) throw new Error('Unit name is required.');
  const symbol = String(input?.symbol ?? '').trim() || name.slice(0, 3).toLowerCase();
  const id = input?.id ? String(input.id) : uuidv7();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO units_of_measure (id, name, symbol, created_at) VALUES (?, ?, ?, ?)').run(id, name, symbol, now);
  return db.prepare('SELECT * FROM units_of_measure WHERE id = ?').get(id);
}

export function listUomConversions(itemId?: string): any[] {
  const db = getDb();
  if (itemId) return db.prepare('SELECT * FROM item_uom_conversions WHERE item_id = ?').all(itemId);
  return db.prepare('SELECT * FROM item_uom_conversions').all();
}

export function createUomConversion(input: any): any {
  const db = getDb();
  const itemId = input?.item_id;
  if (!itemId) throw new Error('Item id is required.');
  const item = db.prepare('SELECT id FROM catalog_items WHERE id = ?').get(itemId) as { id: string } | undefined;
  if (!item) throw new Error('Catalog item not found.');
  const factor = Number(input?.conversion_factor);
  if (!Number.isFinite(factor) || factor <= 0) throw new Error('Conversion factor must be greater than zero.');
  let uomId = input?.uom_id as string | undefined;
  if (!uomId) {
    const uomName = String(input?.uom_name ?? '').trim();
    if (!uomName) throw new Error('Unit of measure is required.');
    const found = db
      .prepare('SELECT id FROM units_of_measure WHERE lower(name) = lower(?) OR lower(symbol) = lower(?)')
      .get(uomName, uomName) as { id: string } | undefined;
    uomId = found ? found.id : createUnitOfMeasure({ name: uomName, symbol: input?.symbol }).id;
  }
  const unit = db.prepare('SELECT id FROM units_of_measure WHERE id = ?').get(uomId);
  if (!unit) throw new Error('Unit not found.');
  const id = input?.id ? String(input.id) : uuidv7();
  const now = new Date().toISOString();
  const barcode = input?.barcode != null ? String(input.barcode).trim() || null : null;
  const price = input?.selling_price_minor != null ? Math.round(Number(input.selling_price_minor)) : null;
  db.prepare(
    'INSERT INTO item_uom_conversions (id, item_id, uom_id, conversion_factor, barcode, selling_price_minor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, itemId, uomId, factor, barcode, price, now);
  return db.prepare('SELECT * FROM item_uom_conversions WHERE id = ?').get(id);
}

export function updateUomConversion(id: string, input: any): any {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM item_uom_conversions WHERE id = ?').get(id) as any;
  if (!existing) throw new Error('Conversion not found.');
  const factor = input?.conversion_factor != null ? Number(input.conversion_factor) : existing.conversion_factor;
  if (!Number.isFinite(factor) || factor <= 0) throw new Error('Conversion factor must be greater than zero.');
  const barcode = input?.barcode !== undefined ? (input.barcode == null ? null : String(input.barcode).trim() || null) : existing.barcode;
  const price = input?.selling_price_minor !== undefined
    ? (input.selling_price_minor == null ? null : Math.round(Number(input.selling_price_minor)))
    : existing.selling_price_minor;
  db.prepare('UPDATE item_uom_conversions SET conversion_factor = ?, barcode = ?, selling_price_minor = ? WHERE id = ?').run(
    factor, barcode, price, id
  );
  return db.prepare('SELECT * FROM item_uom_conversions WHERE id = ?').get(id);
}

export function deleteUomConversion(id: string): { ok: boolean } {
  const db = getDb();
  db.prepare('DELETE FROM item_uom_conversions WHERE id = ?').run(id);
  return { ok: true };
}

export function convertToBaseQuantity(qty: number, conversionFactor: number): number {
  return convertQuantityToBase(qty, conversionFactor);
}

export function allowsFractional(item: any): boolean {
  return !!Number(item?.allow_fractional) || Number(item?.qty_precision ?? 0) > 0;
}

export function isWholeQuantity(value: number): boolean {
  return Math.abs(Number(value) - Math.round(Number(value))) < 1e-9;
}

export function listVariants(itemId?: string): any[] {
  const db = getDb();
  if (itemId) return db.prepare('SELECT * FROM item_variants WHERE item_id = ? ORDER BY variant_name ASC').all(itemId);
  return db.prepare('SELECT * FROM item_variants ORDER BY variant_name ASC').all();
}

export function getVariant(id: string): any {
  const db = getDb();
  return db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id) ?? null;
}

export function createVariant(input: any): any {
  const db = getDb();
  const itemId = input?.item_id;
  if (!itemId) throw new Error('Item id is required.');
  const parent = db.prepare('SELECT id FROM catalog_items WHERE id = ?').get(itemId);
  if (!parent) throw new Error('Catalog item not found.');
  const variantName = String(input?.variant_name ?? '').trim();
  if (!variantName) throw new Error('Variant name is required.');
  const sku = String(input?.sku ?? '').trim();
  if (!sku) throw new Error('SKU is required.');
  const dupe = db.prepare('SELECT 1 FROM item_variants WHERE lower(sku) = lower(?)').get(sku);
  if (dupe) throw new Error(`SKU "${sku}" already exists.`);
  const barcode = input?.barcode != null ? String(input.barcode).trim() || null : null;
  const cost = Math.round(Number(input?.cost_price_minor ?? 0) || 0);
  const price = Math.round(Number(input?.selling_price_minor ?? 0) || 0);
  const stock = Number(input?.stock_qty ?? 0);
  const id = input?.id ? String(input.id) : uuidv7();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO item_variants (id, item_id, variant_name, sku, barcode, cost_price_minor, selling_price_minor, stock_qty, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(id, itemId, variantName, sku, barcode, cost, price, stock, now, now);
  return db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id);
}

export function updateVariant(id: string, input: any): any {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id) as any;
  if (!existing) throw new Error('Variant not found.');
  const variantName = input?.variant_name != null ? String(input.variant_name).trim() : existing.variant_name;
  if (!variantName) throw new Error('Variant name is required.');
  const sku = input?.sku != null ? String(input.sku).trim() : existing.sku;
  if (!sku) throw new Error('SKU is required.');
  const dupe = db.prepare('SELECT 1 FROM item_variants WHERE lower(sku) = lower(?) AND id <> ?').get(sku, id);
  if (dupe) throw new Error(`SKU "${sku}" already exists.`);
  const barcode = input?.barcode !== undefined ? (input.barcode == null ? null : String(input.barcode).trim() || null) : existing.barcode;
  const cost = input?.cost_price_minor != null ? Math.round(Number(input.cost_price_minor)) : existing.cost_price_minor;
  const price = input?.selling_price_minor != null ? Math.round(Number(input.selling_price_minor)) : existing.selling_price_minor;
  const stock = input?.stock_qty != null ? Number(input.stock_qty) : existing.stock_qty;
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE item_variants SET variant_name = ?, sku = ?, barcode = ?, cost_price_minor = ?, selling_price_minor = ?, stock_qty = ?, updated_at = ? WHERE id = ?'
  ).run(variantName, sku, barcode, cost, price, stock, now, id);
  return db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id);
}

export function setVariantActive(id: string, active: boolean): any {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id);
  if (!existing) throw new Error('Variant not found.');
  db.prepare('UPDATE item_variants SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, new Date().toISOString(), id);
  return db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id);
}

export function deactivateVariant(id: string): any {
  return setVariantActive(id, false);
}

// ---------------------------------------------------------------------------
// Cash movements and basic expenses (WO-VT-024)
// ---------------------------------------------------------------------------

const CASH_METHODS = ['CASH', 'BANK', 'MPESA', 'CARD', 'OTHER'];

function normalizeCashMethod(value: any): string {
  const method = String(value ?? 'CASH').trim().toUpperCase() || 'CASH';
  if (!CASH_METHODS.includes(method)) throw new Error(`Unsupported cash method: ${method}.`);
  return method;
}

function resolveCashShiftId(db: Database.Database, requested?: string | null): string | null {
  if (requested) {
    const shift = db.prepare('SELECT id, status FROM shifts WHERE id = ?').get(requested) as
      | { id: string; status: string }
      | undefined;
    if (!shift) throw new Error('Shift not found.');
    if (shift.status !== 'OPEN') throw new Error('Cannot record a cash movement on a closed shift.');
    return shift.id;
  }
  return getActiveShift()?.id ?? null;
}

function requireActiveUser(db: Database.Database, userId: any): string {
  if (!userId) throw new Error('User id is required.');
  const user = db.prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(userId);
  if (!user) throw new Error('Recording user not found or inactive.');
  return String(userId);
}

export function recordCashMovement(req: any): any {
  const db = getDb();
  const userId = requireActiveUser(db, req?.user_id ?? req?.userId);
  const shiftId = resolveCashShiftId(db, req?.shift_id ?? req?.shiftId ?? null);
  const rawDirection = String(req?.direction ?? req?.movement_type ?? req?.type ?? '').trim().toUpperCase();
  const direction =
    rawDirection === 'IN' || rawDirection === 'CASH_IN'
      ? 'IN'
      : rawDirection === 'OUT' || rawDirection === 'CASH_OUT'
        ? 'OUT'
        : '';
  if (!direction) throw new Error('Cash movement direction must be IN or OUT.');
  const category = String(req?.category ?? req?.reason ?? 'OTHER').trim().toUpperCase() || 'OTHER';
  const method = normalizeCashMethod(req?.method ?? req?.account ?? 'CASH');
  const amount = Math.round(Number(req?.amount_minor ?? req?.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Cash movement amount must be greater than zero.');
  const referenceCode = req?.reference_code != null ? String(req.reference_code).trim() || null : null;
  const notes = req?.notes != null ? String(req.notes).trim() || null : null;
  const id = uuidv7();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO cash_movements (id, shift_id, user_id, direction, category, method, amount_minor, reference_code, notes, expense_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).run(id, shiftId, userId, direction, category, method, amount, referenceCode, notes, now);
  return db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(id);
}

export function getCashMovement(id: string): any {
  const db = getDb();
  return db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(id) ?? null;
}

export function listCashMovements(shiftId?: string): any[] {
  const db = getDb();
  if (shiftId) {
    return db.prepare('SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY created_at DESC, id DESC').all(shiftId);
  }
  return db.prepare('SELECT * FROM cash_movements ORDER BY created_at DESC, id DESC').all();
}

export function recordExpense(req: any): any {
  const db = getDb();
  const userId = requireActiveUser(db, req?.user_id ?? req?.userId);
  const shiftId = resolveCashShiftId(db, req?.shift_id ?? req?.shiftId ?? null);
  const amount = Math.round(Number(req?.amount_minor ?? req?.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Expense amount must be greater than zero.');
  const category = String(req?.category ?? 'OTHER').trim().toUpperCase() || 'OTHER';
  const description = req?.description != null
    ? String(req.description).trim() || null
    : req?.notes != null
      ? String(req.notes).trim() || null
      : null;
  const paymentMethod = normalizeCashMethod(req?.payment_method ?? req?.method ?? 'CASH');
  const referenceCode = req?.reference_code != null ? String(req.reference_code).trim() || null : null;
  const id = uuidv7();
  const movementId = uuidv7();
  const now = new Date().toISOString();

  db.transaction(() => {
    db.prepare(`
      INSERT INTO expenses (id, shift_id, user_id, category, description, amount_minor, payment_method, reference_code, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, shiftId, userId, category, description, amount, paymentMethod, referenceCode, now);
    db.prepare(`
      INSERT INTO cash_movements (id, shift_id, user_id, direction, category, method, amount_minor, reference_code, notes, expense_id, created_at)
      VALUES (?, ?, ?, 'OUT', 'EXPENSE', ?, ?, ?, ?, ?, ?)
    `).run(movementId, shiftId, userId, paymentMethod, amount, referenceCode, description, id, now);
  })();

  const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as any;
  return { ...expense, cash_movement_id: movementId };
}

export function listExpenses(shiftId?: string): any[] {
  const db = getDb();
  if (shiftId) {
    return db.prepare('SELECT * FROM expenses WHERE shift_id = ? ORDER BY created_at DESC, id DESC').all(shiftId);
  }
  return db.prepare('SELECT * FROM expenses ORDER BY created_at DESC, id DESC').all();
}

export function getExpenseSummary(shiftId?: string): any {
  const db = getDb();
  const where = shiftId ? 'WHERE shift_id = ?' : '';
  const params = shiftId ? [shiftId] : [];
  const totals = db.prepare(`
    SELECT
      COUNT(*) as expense_count,
      COALESCE(SUM(amount_minor), 0) as total_minor,
      COALESCE(SUM(CASE WHEN payment_method = 'CASH' THEN amount_minor ELSE 0 END), 0) as cash_total_minor,
      COALESCE(SUM(CASE WHEN payment_method <> 'CASH' THEN amount_minor ELSE 0 END), 0) as non_cash_total_minor
    FROM expenses ${where}
  `).get(...params) as { expense_count: number; total_minor: number; cash_total_minor: number; non_cash_total_minor: number };
  const byCategory = db.prepare(`
    SELECT category, COUNT(*) as count, COALESCE(SUM(amount_minor), 0) as total_minor
    FROM expenses ${where}
    GROUP BY category
    ORDER BY total_minor DESC
  `).all(...params);
  const byMethod = db.prepare(`
    SELECT payment_method, COUNT(*) as count, COALESCE(SUM(amount_minor), 0) as total_minor
    FROM expenses ${where}
    GROUP BY payment_method
    ORDER BY total_minor DESC
  `).all(...params);
  return {
    expense_count: totals.expense_count,
    total_minor: totals.total_minor,
    cash_total_minor: totals.cash_total_minor,
    non_cash_total_minor: totals.non_cash_total_minor,
    by_category: byCategory,
    by_method: byMethod,
  };
}

// --- WO-VT-046: salon appointment scheduling and visit history ---

export interface AppointmentInput {
  customer_id?: string | null;
  staff_id?: string | null;
  service_item_id?: string | null;
  scheduled_at: string;
  duration_mins?: number;
  notes?: string | null;
}

export interface AppointmentRecord {
  id: string;
  customer_id: string | null;
  staff_id: string | null;
  service_item_id: string | null;
  scheduled_at: string;
  duration_mins: number;
  status: 'BOOKED' | 'CHECKED_IN' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  notes: string | null;
  order_id: string | null;
  created_at: string;
  updated_at: string;
}

export function createAppointment(input: AppointmentInput): AppointmentRecord {
  const db = getDb();
  const id = uuidv7();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO appointments (id, customer_id, staff_id, service_item_id, scheduled_at, duration_mins, status, notes, order_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'BOOKED', ?, NULL, ?, ?)
  `).run(
    id,
    input.customer_id ?? null,
    input.staff_id ?? null,
    input.service_item_id ?? null,
    input.scheduled_at,
    input.duration_mins ?? 30,
    input.notes?.trim() || null,
    now,
    now
  );
  return getAppointment(id)!;
}

export function getAppointment(id: string): AppointmentRecord | null {
  const db = getDb();
  return (db.prepare('SELECT * FROM appointments WHERE id = ?').get(id) as AppointmentRecord | undefined) ?? null;
}

export function listAppointments(opts?: { from?: string; to?: string; status?: string }): AppointmentRecord[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (opts?.from) { clauses.push('scheduled_at >= ?'); params.push(opts.from); }
  if (opts?.to) { clauses.push('scheduled_at <= ?'); params.push(opts.to); }
  if (opts?.status) { clauses.push('status = ?'); params.push(opts.status); }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
  return db.prepare(`SELECT * FROM appointments ${where} ORDER BY scheduled_at ASC`).all(...params) as AppointmentRecord[];
}

export function updateAppointmentStatus(id: string, status: AppointmentRecord['status'], orderId?: string | null): AppointmentRecord | null {
  const db = getDb();
  const now = new Date().toISOString();
  if (orderId !== undefined) {
    db.prepare('UPDATE appointments SET status = ?, order_id = ?, updated_at = ? WHERE id = ?').run(status, orderId, now, id);
  } else {
    db.prepare('UPDATE appointments SET status = ?, updated_at = ? WHERE id = ?').run(status, now, id);
  }
  return getAppointment(id);
}

export function cancelAppointment(id: string): AppointmentRecord | null {
  return updateAppointmentStatus(id, 'CANCELLED');
}

export function deleteAppointment(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM appointments WHERE id = ?').run(id);
}

export function linkAppointmentToOrder(appointmentId: string, orderId: string): void {
  updateAppointmentStatus(appointmentId, 'COMPLETED', orderId);
}

export interface CustomerVisit {
  order_id: string;
  order_number: number;
  completed_at: string | null;
  grand_total_minor: number;
  items: Array<{ item_name: string; quantity: number; assigned_staff_name: string | null; commission_minor: number }>;
}

export function getCustomerVisitHistory(customerId: string, limit = 50): CustomerVisit[] {
  const db = getDb();
  const orders = db.prepare(`
    SELECT id, order_number, completed_at, grand_total_minor
    FROM orders
    WHERE customer_id = ? AND status = 'COMPLETED'
    ORDER BY completed_at DESC
    LIMIT ?
  `).all(customerId, limit) as Array<{ id: string; order_number: number; completed_at: string | null; grand_total_minor: number }>;
  const itemStmt = db.prepare(`
    SELECT item_name, quantity, assigned_staff_name, commission_minor
    FROM order_items WHERE order_id = ?
  `);
  return orders.map((o) => ({
    order_id: o.id,
    order_number: o.order_number,
    completed_at: o.completed_at,
    grand_total_minor: o.grand_total_minor,
    items: itemStmt.all(o.id) as CustomerVisit['items'],
  }));
}
