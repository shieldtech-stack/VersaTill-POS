import type {
  CatalogItem,
  CatalogItemInput,
  FeatureFlags,
  OutletProfile,
  TaxMode,
  User,
  VerticalPreset,
  	BusinessCapability,
	BusinessConfig,
	LocalServerConfig,
	UserRole,
} from './types';
import { calculateLineTotals, sumLineTotals } from './pricing';

// ---------------------------------------------------------------------------
// Universal catalogue / item type rules
// ---------------------------------------------------------------------------

export const CATALOG_ITEM_TYPES = ['STOCKED', 'NON_STOCK', 'SERVICE', 'BATCHED'] as const;
// Extension points reserved for future catalogue capabilities. They are intentionally not
// accepted by normalizeCatalogInput until their stock/fulfilment rules are implemented.
export const PLANNED_CATALOG_ITEM_TYPES = ['COMPOSITE', 'BUNDLE'] as const;
export const CATALOG_SCOPES = ['ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON'] as const;
export const CATALOG_ROUTES = ['RECEIPT', 'KITCHEN', 'BAR'] as const;

export type NormalizedCatalogInput = {
  sku: string;
  name: string;
  category_id: string | null;
  barcode: string | null;
  generic_name: string | null;
  item_type: 'STOCKED' | 'NON_STOCK' | 'SERVICE' | 'BATCHED';
  vertical_scope: 'ALL' | VerticalPreset;
  selling_price_minor: number;
  cost_price_minor: number;
  tax_rate_bps: number;
  stock_qty: number;
  reorder_level: number;
  printer_route: 'RECEIPT' | 'KITCHEN' | 'BAR';
  is_controlled_drug: number;
  service_duration_mins: number | null;
  is_serialized: number;
  warranty_months: number;
};

export function isServiceItemType(itemType: string): boolean {
  return itemType === 'SERVICE';
}

export function isStockDeductedItemType(itemType: string): boolean {
  return itemType === 'STOCKED' || itemType === 'BATCHED';
}

export function isStockTrackedItemType(itemType: string): boolean {
  // Stocked and batched items carry a quantity. Non-stock and service items do not.
  return itemType === 'STOCKED' || itemType === 'BATCHED';
}

export function normalizeCatalogInput(input: CatalogItemInput): NormalizedCatalogInput {
  const sku = String(input.sku ?? '').trim();
  if (!sku) throw new Error('SKU is required.');
  const name = String(input.name ?? '').trim();
  if (!name) throw new Error('Item name is required.');
  if (!CATALOG_ITEM_TYPES.includes(input.item_type)) throw new Error('Invalid item type.');
  const scope = input.vertical_scope ?? 'ALL';
  if (!CATALOG_SCOPES.includes(scope)) throw new Error('Invalid vertical scope.');
  const route = input.printer_route ?? 'RECEIPT';
  if (!CATALOG_ROUTES.includes(route)) throw new Error('Invalid printer route.');

  const price = Math.round(Number(input.selling_price_minor));
  if (!Number.isFinite(price) || price < 0) throw new Error('Selling price cannot be negative.');
  const cost = Math.round(Number(input.cost_price_minor) || 0);
  if (!Number.isFinite(cost) || cost < 0) throw new Error('Cost price cannot be negative.');
  const tax = Math.round(Number(input.tax_rate_bps) || 0);
  if (!Number.isFinite(tax) || tax < 0 || tax > 10000) {
    throw new Error('Tax rate must be between 0 and 100 percent.');
  }
  const reorder = Number(input.reorder_level ?? 0);
  if (!Number.isFinite(reorder) || reorder < 0) throw new Error('Reorder level cannot be negative.');
  const stock = Number(input.stock_qty ?? 0);
  if (!Number.isFinite(stock) || stock < 0) throw new Error('Stock quantity cannot be negative.');
  const rawDuration = input.service_duration_mins;
  const duration =
    rawDuration == null || String(rawDuration).trim() === '' ? null : Math.round(Number(rawDuration));
  if (duration !== null && (!Number.isFinite(duration) || duration < 0)) {
    throw new Error('Service duration cannot be negative.');
  }
  const isSerialized = Number(input.is_serialized) ? 1 : 0;
  const warrantyMonths = Math.round(Number(input.warranty_months) || 0);
  if (!Number.isFinite(warrantyMonths) || warrantyMonths < 0) {
    throw new Error('Warranty months cannot be negative.');
  }

  return {
    sku,
    name,
    category_id: input.category_id?.trim() || null,
    barcode: input.barcode?.trim() || null,
    generic_name: input.generic_name?.trim() || null,
    item_type: input.item_type,
    vertical_scope: scope,
    selling_price_minor: price,
    cost_price_minor: cost,
    tax_rate_bps: tax,
    stock_qty: stock,
    reorder_level: reorder,
    printer_route: route,
    is_controlled_drug: Number(input.is_controlled_drug) ? 1 : 0,
    service_duration_mins: duration,
    is_serialized: isSerialized,
    warranty_months: warrantyMonths,
  };
}

// ---------------------------------------------------------------------------
// Credit rules
// ---------------------------------------------------------------------------

export interface CreditCheckResult {
  ok: boolean;
  availableMinor: number;
  message?: string;
}

export function checkCreditLimit(
  creditLimitMinor: number,
  creditBalanceMinor: number,
  requestedCreditMinor: number
): CreditCheckResult {
  const availableMinor = Math.max(0, creditLimitMinor - creditBalanceMinor);
  if (requestedCreditMinor <= 0) return { ok: true, availableMinor };
  if (requestedCreditMinor > availableMinor) {
    return {
      ok: false,
      availableMinor,
      message: `Credit limit exceeded. Available credit: ${availableMinor} minor units.`,
    };
  }
  return { ok: true, availableMinor };
}

// ---------------------------------------------------------------------------
// Checkout validation rules
// ---------------------------------------------------------------------------

export function validateCheckoutPayments(
  appliedTotalMinor: number,
  grandTotalMinor: number
): string | null {
  if (appliedTotalMinor < grandTotalMinor) {
    return `Insufficient payment: applied ${appliedTotalMinor} minor units for grand total ${grandTotalMinor}.`;
  }
  return null;
}

export function validateMpesaReference(
  paymentMethod: string,
  referenceCode?: string | null
): string | null {
  if (paymentMethod === 'MPESA' && !referenceCode?.trim()) {
    return 'M-Pesa payment requires a confirmation reference code.';
  }
  return null;
}

export function requiresControlledDrugNote(
  hasControlledDrug: boolean,
  customerName?: string | null,
  notes?: string | null,
  requireRxForControlled: boolean = false
): boolean {
  if (!requireRxForControlled) return false;
  if (!hasControlledDrug) return false;
  return !customerName?.trim() && !notes?.trim();
}

// ---------------------------------------------------------------------------
// Void rules
// ---------------------------------------------------------------------------

export interface VoidEligibility {
  canVoid: boolean;
  restoresStockAndCredit: boolean;
  reason?: string;
}

export function canVoidOrder(status: string): VoidEligibility {
  if (status === 'VOIDED') {
    return { canVoid: false, restoresStockAndCredit: false, reason: 'Order is already voided.' };
  }
  const restores = status === 'COMPLETED';
  return { canVoid: true, restoresStockAndCredit: restores };
}

// ---------------------------------------------------------------------------
// Stock adjustment rules
// ---------------------------------------------------------------------------

export interface StockAdjustmentValidationInput {
  itemType: string;
  movementType: string;
  qtyDelta: number;
  batchNumber?: string | null;
  expiryDate?: string | null;
  isBatchedPharmacy: boolean;
}

export function validateStockAdjustment(input: StockAdjustmentValidationInput): string | null {
  if (input.itemType === 'SERVICE' || input.itemType === 'NON_STOCK') {
    return 'Cannot adjust stock on a non-stock or service item.';
  }
  if (input.itemType === 'BATCHED' && input.movementType === 'RESTOCK_IN') {
    if (!input.batchNumber?.trim() || !input.expiryDate?.trim()) {
      return 'Batch number and expiry date (YYYY-MM-DD) are required when restocking pharmacy items.';
    }
    if (input.qtyDelta <= 0) return 'Restock quantity must be positive.';
  }
  return null;
}

export function serviceItemCreatesNoStockMovement(itemType: string): boolean {
  return itemType === 'SERVICE';
}

// ---------------------------------------------------------------------------
// Shift rules
// ---------------------------------------------------------------------------

export function computeShiftVariance(expectedCashMinor: number, countedCashMinor: number): number {
  return countedCashMinor - expectedCashMinor;
}

// ---------------------------------------------------------------------------
// Business profile and capability configuration
// ---------------------------------------------------------------------------

export const BUSINESS_CAPABILITIES = [
  'RETAIL',
  'RESTAURANT',
  'PHARMACY',
  'SALON',
  'SERVICES',
  'ELECTRONICS',
  'CYBER',
] as const;

export const BUSINESS_CONFIG_VERSION = 1;

export function isBusinessCapability(value: string): value is BusinessCapability {
  return (BUSINESS_CAPABILITIES as readonly string[]).includes(value);
}

export function normalizeBusinessConfig(input: {
  version?: number;
  capabilities?: string[] | null;
}): BusinessConfig {
  const version = Number(input.version ?? BUSINESS_CONFIG_VERSION);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error('Business configuration version must be a positive integer.');
  }
  const raw = Array.isArray(input.capabilities) ? input.capabilities : [];
  const capabilities: BusinessCapability[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const cap = String(value ?? '').trim().toUpperCase();
    if (!cap) continue;
    if (!isBusinessCapability(cap)) throw new Error(`Unsupported business capability: ${cap}.`);
    if (seen.has(cap)) continue;
    seen.add(cap);
    capabilities.push(cap as BusinessCapability);
  }
  if (capabilities.length === 0) throw new Error('At least one business capability is required.');
  validateCapabilityCombination(capabilities);
  return { version, capabilities };
}

export function capabilitiesFromVerticalPreset(preset: VerticalPreset): BusinessCapability[] {
  return [preset as BusinessCapability];
}

// ---------------------------------------------------------------------------
// Capability / module registry (WO-VT-041)
// ---------------------------------------------------------------------------

export interface CapabilityDefinition {
  id: BusinessCapability;
  label: string;
  description: string;
  dependencies: BusinessCapability[];
  conflicts: BusinessCapability[];
}

export const CAPABILITY_REGISTRY: CapabilityDefinition[] = [
  { id: 'RETAIL', label: 'Retail', description: 'Sell physical stock items with barcodes and a quick item grid.', dependencies: [], conflicts: [] },
  { id: 'RESTAURANT', label: 'Restaurant / bar', description: 'Table tags and kitchen or bar ticket printing.', dependencies: [], conflicts: [] },
  { id: 'PHARMACY', label: 'Pharmacy', description: 'Batches, expiry checks and controlled-drug notes.', dependencies: [], conflicts: [] },
  { id: 'SALON', label: 'Salon / services', description: 'Staff assignment and commission on service sales.', dependencies: [], conflicts: [] },
  { id: 'SERVICES', label: 'General services', description: 'Service catalogue entries without stock deduction.', dependencies: [], conflicts: [] },
  { id: 'ELECTRONICS', label: 'Electronics & repair', description: 'Serial numbers and warranty tracking for electronics.', dependencies: ['RETAIL'], conflicts: [] },
  { id: 'CYBER', label: 'Cyber cafe', description: 'Service charging for printing, copying and similar tasks.', dependencies: ['SERVICES'], conflicts: [] },
];

// Aliases for alternate import names.
export const CAPABILITY_DEFINITIONS = CAPABILITY_REGISTRY;
export const CAPABILITIES = CAPABILITY_REGISTRY;
export const capabilityRegistry = CAPABILITY_REGISTRY;

export function getCapabilityDefinition(id: BusinessCapability | string): CapabilityDefinition | undefined {
  const key = String(id ?? '').trim().toUpperCase();
  return CAPABILITY_REGISTRY.find((entry) => entry.id === key);
}

export function capabilityDependencies(id: BusinessCapability | string): BusinessCapability[] {
  return getCapabilityDefinition(id)?.dependencies ?? [];
}

export function capabilityConflicts(id: BusinessCapability | string): BusinessCapability[] {
  return getCapabilityDefinition(id)?.conflicts ?? [];
}

export function hasCapability(
  capabilities: BusinessCapability[] | string[] | null | undefined,
  capability: BusinessCapability | string
): boolean {
  if (!Array.isArray(capabilities)) return false;
  const target = String(capability ?? '').trim().toUpperCase();
  return capabilities.map((value) => String(value).trim().toUpperCase()).includes(target);
}

export function isCapabilityEnabled(
  profile: Pick<OutletProfile, 'capabilities'> | null | undefined,
  capability: BusinessCapability | string
): boolean {
  return hasCapability(profile?.capabilities, capability);
}

export function validateCapabilityCombination(capabilities: BusinessCapability[] | string[]): void {
  const list = Array.isArray(capabilities) ? capabilities : [];
  const normalized = list.map((value) => String(value ?? '').trim().toUpperCase()) as BusinessCapability[];
  const set = new Set(normalized);

  // Unknown capabilities are rejected by normalizeBusinessConfig before this runs,
  // but guard here too for direct use.
  for (const cap of normalized) {
    if (!isBusinessCapability(cap)) throw new Error(`Unsupported business capability: ${cap}.`);
  }

  // Missing dependencies.
  for (const cap of normalized) {
    for (const dep of capabilityDependencies(cap)) {
      if (!set.has(dep)) {
        throw new Error(`Capability ${cap} requires ${dep}.`);
      }
    }
  }

  // Incompatible combinations.
  for (const cap of normalized) {
    for (const conflict of capabilityConflicts(cap)) {
      if (set.has(conflict)) {
        throw new Error(`Capabilities ${cap} and ${conflict} cannot be enabled together.`);
      }
    }
  }
}

// Aliases for alternate test/import names.
export const validateCapabilities = validateCapabilityCombination;
export const validateCapabilitySet = validateCapabilityCombination;
export function validateCapabilityDependencies(capabilities: BusinessCapability[] | string[]): void {
  validateCapabilityCombination(capabilities);
}

export function resolveCapabilityDependencies(
  capabilities: BusinessCapability[] | string[]
): BusinessCapability[] {
  const result = new Set<string>((capabilities ?? []).map((value) => String(value).trim().toUpperCase()));
  let changed = true;
  while (changed) {
    changed = false;
    for (const cap of [...result]) {
      for (const dep of capabilityDependencies(cap)) {
        if (!result.has(dep)) {
          result.add(dep);
          changed = true;
        }
      }
    }
  }
  return [...result] as BusinessCapability[];
}

export function capabilityLabel(id: BusinessCapability | string): string {
  return getCapabilityDefinition(id)?.label ?? String(id);
}

export function capabilityDescription(id: BusinessCapability | string): string {
  return getCapabilityDefinition(id)?.description ?? '';
}

export function requireCapabilityEnabled(
  capabilities: BusinessCapability[] | string[] | null | undefined,
  capability: BusinessCapability | string,
  action: string = 'use this feature'
): void {
  if (!hasCapability(capabilities, capability)) {
    throw new Error(`Capability ${String(capability).toUpperCase()} is not enabled. Enable it in business settings to ${action}.`);
  }
}


// ---------------------------------------------------------------------------
// Local business server config (WO-VT-030)
// ---------------------------------------------------------------------------

export const DEFAULT_LOCAL_SERVER_HOST = '0.0.0.0';
export const DEFAULT_LOCAL_SERVER_PORT = 8788;

function isValidIpv4(value: string): boolean {
  const parts = value.split('.');
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  );
}

export function normalizeLocalServerConfig(input: {
  enabled?: boolean;
  host?: string;
  port?: number;
  enforce_stock?: boolean;
}): LocalServerConfig {
  const enabled = input.enabled === true;
  const host = String(input.host ?? '').trim() || DEFAULT_LOCAL_SERVER_HOST;
  if (host !== 'localhost' && !isValidIpv4(host)) {
    throw new Error('Server host must be a valid IPv4 address or localhost.');
  }
  const port = Math.floor(Number(input.port ?? DEFAULT_LOCAL_SERVER_PORT));
  if (!Number.isFinite(port) || port < 1024 || port > 65535) {
    throw new Error('Server port must be between 1024 and 65535.');
  }
  return { enabled, host, port, enforce_stock: input.enforce_stock !== false };
}

// A business-rule conflict that a server should report as HTTP 409.
export class BusinessConflictError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'BusinessConflictError';
    this.code = code;
  }
}

// Server-side stock enforcement for routed sales (WO-VT-031).
export function checkStockAvailability(
  itemName: string,
  itemType: string,
  availableQty: number,
  requestedQty: number
): string | null {
  if (!isStockDeductedItemType(itemType)) return null;
  if (requestedQty > availableQty + 1e-9) {
    const available = Number((Number(availableQty) || 0).toFixed(3));
    const requested = Number((Number(requestedQty) || 0).toFixed(3));
    return `Not enough stock for ${itemName}. Available: ${available}, requested: ${requested}.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Permission model (WO-VT-013)
// ---------------------------------------------------------------------------

export type Permission =
  | 'catalog.manage'
  | 'stock.adjust'
  | 'order.void'
  | 'order.refund'
  | 'customer.credit.manage'
  | 'settings.manage'
  | 'business.configure'
  | 'database.reset'
  | 'database.restore';

export const ALL_PERMISSIONS: Permission[] = [
  'catalog.manage',
  'stock.adjust',
  'order.void',
  'order.refund',
  'customer.credit.manage',
  'settings.manage',
  'business.configure',
  'database.reset',
  'database.restore',
];

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  MANAGER: ALL_PERMISSIONS,
  CASHIER: [],
  PHARMACIST: [],
  STYLIST: [],
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[role] ?? []).includes(permission);
}

// ---------------------------------------------------------------------------
// Cart totals (extracted from posStore.getCartTotals)
// ---------------------------------------------------------------------------

export interface CartLineForTotals {
  item: Pick<CatalogItem, 'selling_price_minor' | 'tax_rate_bps'>;
  quantity: number;
  discountMinor: number;
  assignedStaffId: string | null;
  modifiers?: Array<{ price_delta_minor?: number | null }> | null;
}

export interface CartTotalsInput {
  cart: CartLineForTotals[];
  profile: Pick<OutletProfile, 'feature_flags'> | null;
  users: Pick<User, 'id' | 'commission_rate_bps'>[];
}

export function computeCartTotals(input: CartTotalsInput): {
  subtotalMinor: number;
  discountTotalMinor: number;
  taxTotalMinor: number;
  grandTotalMinor: number;
  commissionTotalMinor: number;
} {
  const taxMode = input.profile?.feature_flags.defaultTaxMode ?? 'INCLUSIVE';
  const enableCommission = input.profile?.feature_flags.enableStaffCommission ?? false;
  const vatRegistered = input.profile?.feature_flags.vatRegistered ?? true;

  const lineCalcs = input.cart.map((line) => {
    const staff =
      enableCommission && line.assignedStaffId
        ? input.users.find((u) => u.id === line.assignedStaffId)
        : undefined;

    const modifierDelta = (line.modifiers ?? []).reduce(
      (sum, m) => sum + Math.round(Number(m.price_delta_minor) || 0),
      0
    );

    return calculateLineTotals({
      quantity: line.quantity,
      unitPriceMinor: line.item.selling_price_minor + modifierDelta,
      discountMinor: line.discountMinor,
      taxRateBps: vatRegistered ? line.item.tax_rate_bps : 0,
      taxMode,
      commissionRateBps: staff?.commission_rate_bps ?? 0,
    });
  });

  return sumLineTotals(lineCalcs);
}
