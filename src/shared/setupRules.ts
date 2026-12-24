import type { FeatureFlags, TaxMode, VerticalPreset } from './types';

// First-run business setup rules (WO-VT-040). Pure functions used by the
// setup controller, repositories and tests.

export const SETUP_PRESETS: VerticalPreset[] = ['RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON'];

export const PRESET_CHOICES: Array<{ value: VerticalPreset; label: string; hint: string }> = [
  { value: 'RETAIL', label: 'Retail shop', hint: 'Barcodes, quick item grid and stock.' },
  { value: 'RESTAURANT', label: 'Restaurant or bar', hint: 'Table tags and kitchen/bar tickets.' },
  { value: 'PHARMACY', label: 'Pharmacy', hint: 'Batches, expiry checks and controlled drug note.' },
  { value: 'SALON', label: 'Salon or services', hint: 'Staff commission on service sales.' },
];

export const DEFAULT_CURRENCY_CODE = 'KES';
export const DEFAULT_VAT_RATE_BPS = 1600;
export const DEFAULT_RECEIPT_FOOTER = 'Thank you for shopping with us!';

export function normalizeBusinessTypes(input: unknown): VerticalPreset[] {
  const raw = Array.isArray(input) ? input : [];
  const picked = new Set<string>();
  for (const value of raw) {
    const next = String(value ?? '').trim().toUpperCase();
    if ((SETUP_PRESETS as string[]).includes(next)) picked.add(next);
  }
  return SETUP_PRESETS.filter((preset) => picked.has(preset));
}

export function primaryPresetFromTypes(types: VerticalPreset[]): VerticalPreset {
  return types[0] ?? 'RETAIL';
}

export function normalizeCurrencyCode(value: unknown): string {
  const code = String(value ?? '').trim().toUpperCase() || DEFAULT_CURRENCY_CODE;
  if (!/^[A-Z]{3}$/.test(code)) throw new Error('Currency code must be 3 letters, for example KES.');
  return code;
}

export function normalizeTaxSettings(input: {
  vat_registered?: unknown;
  default_tax_mode?: unknown;
  default_vat_rate_bps?: unknown;
}): { vatRegistered: boolean; defaultTaxMode: TaxMode; defaultVatRateBps: number } {
  const vatRegistered = input.vat_registered === true;
  const defaultTaxMode: TaxMode = input.default_tax_mode === 'EXCLUSIVE' ? 'EXCLUSIVE' : 'INCLUSIVE';
  const rate = Number(input.default_vat_rate_bps ?? DEFAULT_VAT_RATE_BPS);
  if (!Number.isInteger(rate) || rate < 0 || rate > 10000) {
    throw new Error('VAT rate must be between 0 and 100 percent.');
  }
  return { vatRegistered, defaultTaxMode, defaultVatRateBps: rate };
}

/**
 * Combined business types share one set of feature flags.
 * A feature that any selected type needs is switched on.
 */
export function mergePresetFeatureFlags(
  types: VerticalPreset[],
  presetFlags: Record<VerticalPreset, FeatureFlags>,
  tax: { vatRegistered: boolean; defaultTaxMode: TaxMode; defaultVatRateBps: number }
): FeatureFlags {
  const list = types.length > 0 ? types : (['RETAIL'] as VerticalPreset[]);
  const merged: FeatureFlags = { ...presetFlags[list[0]] };
  for (const type of list) {
    const flags = presetFlags[type];
    merged.barcodeFirst = merged.barcodeFirst || flags.barcodeFirst;
    merged.showQuickGrid = merged.showQuickGrid || flags.showQuickGrid;
    merged.enableBatchesExpiry = merged.enableBatchesExpiry || flags.enableBatchesExpiry;
    merged.blockExpiredSales = merged.blockExpiredSales || flags.blockExpiredSales;
    merged.requireRxForControlled = merged.requireRxForControlled || flags.requireRxForControlled;
    merged.enableTableTags = merged.enableTableTags || flags.enableTableTags;
    merged.enableKitchenTicket = merged.enableKitchenTicket || flags.enableKitchenTicket;
    merged.enableStaffCommission = merged.enableStaffCommission || flags.enableStaffCommission;
  }
  merged.vatRegistered = tax.vatRegistered;
  merged.defaultTaxMode = tax.defaultTaxMode;
  merged.defaultVatRateBps = tax.defaultVatRateBps;
  return merged;
}
