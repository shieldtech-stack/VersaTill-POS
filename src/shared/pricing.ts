import type { ItemBatch, TaxMode } from './types';

export interface LineCalcInput {
  quantity: number;
  unitPriceMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxMode: TaxMode;
  commissionRateBps?: number;
}

export interface LineCalcResult {
  grossMinor: number;
  discountMinor: number;
  subtotalMinor: number;
  taxAmountMinor: number;
  lineTotalMinor: number;
  commissionMinor: number;
}

/**
 * Pure integer-cent calculation for a single line item.
 * Prevents floating-point rounding drift across VAT and commissions.
 */
export function calculateLineTotals(input: LineCalcInput): LineCalcResult {
  const qty = Math.max(0, input.quantity);
  const grossMinor = Math.round(input.unitPriceMinor * qty);
  const discountMinor = Math.min(grossMinor, Math.max(0, Math.round(input.discountMinor)));
  const netAfterDiscount = grossMinor - discountMinor;

  let subtotalMinor = netAfterDiscount;
  let taxAmountMinor = 0;
  let lineTotalMinor = netAfterDiscount;

  if (input.taxRateBps > 0) {
    if (input.taxMode === 'INCLUSIVE') {
      taxAmountMinor = Math.round((netAfterDiscount * input.taxRateBps) / (10000 + input.taxRateBps));
      subtotalMinor = netAfterDiscount - taxAmountMinor;
      lineTotalMinor = netAfterDiscount;
    } else {
      subtotalMinor = netAfterDiscount;
      taxAmountMinor = Math.round((netAfterDiscount * input.taxRateBps) / 10000);
      lineTotalMinor = subtotalMinor + taxAmountMinor;
    }
  }

  const rateBps = input.commissionRateBps ?? 0;
  const commissionMinor = rateBps > 0 ? Math.round((subtotalMinor * rateBps) / 10000) : 0;

  return {
    grossMinor,
    discountMinor,
    subtotalMinor,
    taxAmountMinor,
    lineTotalMinor,
    commissionMinor,
  };
}

export interface CartTotalsSummary {
  subtotalMinor: number;
  discountTotalMinor: number;
  taxTotalMinor: number;
  grandTotalMinor: number;
  commissionTotalMinor: number;
}

export function sumLineTotals(lines: LineCalcResult[]): CartTotalsSummary {
  return lines.reduce<CartTotalsSummary>(
    (acc, line) => ({
      subtotalMinor: acc.subtotalMinor + line.subtotalMinor,
      discountTotalMinor: acc.discountTotalMinor + line.discountMinor,
      taxTotalMinor: acc.taxTotalMinor + line.taxAmountMinor,
      grandTotalMinor: acc.grandTotalMinor + line.lineTotalMinor,
      commissionTotalMinor: acc.commissionTotalMinor + line.commissionMinor,
    }),
    {
      subtotalMinor: 0,
      discountTotalMinor: 0,
      taxTotalMinor: 0,
      grandTotalMinor: 0,
      commissionTotalMinor: 0,
    }
  );
}

export interface BatchAllocation {
  batchId: string;
  batchNumber: string;
  expiryDate: string;
  qtyTaken: number;
}

/**
 * FEFO (First Expired, First Out) allocator for Pharmacy batched inventory.
 */
export function allocateFefoBatches(
  batches: ItemBatch[],
  requestedQty: number,
  blockExpired: boolean,
  todayIso: string = new Date().toISOString().slice(0, 10)
): BatchAllocation[] {
  if (requestedQty <= 0) throw new Error('Requested quantity must be greater than zero.');

  const sorted = [...batches]
    .filter((b) => b.qty_remaining > 0)
    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));

  const eligible = blockExpired ? sorted.filter((b) => b.expiry_date >= todayIso) : sorted;

  const totalAvailable = eligible.reduce((sum, b) => sum + b.qty_remaining, 0);
  if (totalAvailable < requestedQty) {
    const expiredQty = sorted
      .filter((b) => b.expiry_date < todayIso)
      .reduce((sum, b) => sum + b.qty_remaining, 0);

    if (blockExpired && expiredQty > 0) {
      throw new Error(
        `Insufficient non-expired stock (requested ${requestedQty}, valid available ${totalAvailable}; ${expiredQty} units are expired and blocked).`
      );
    }
    throw new Error(`Insufficient batch stock (requested ${requestedQty}, available ${totalAvailable}).`);
  }

  let remaining = requestedQty;
  const allocations: BatchAllocation[] = [];

  for (const batch of eligible) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, batch.qty_remaining);
    allocations.push({
      batchId: batch.id,
      batchNumber: batch.batch_number,
      expiryDate: batch.expiry_date,
      qtyTaken: take,
    });
    remaining -= take;
  }

  return allocations;
}

export function convertQuantityToBase(qty: number, conversionFactor: number): number {
  const q = Number(qty);
  const f = Number(conversionFactor);
  if (!Number.isFinite(q) || !Number.isFinite(f)) throw new Error('Invalid quantity or factor.');
  return Math.round(q * f * 1e6) / 1e6;
}

export function convertBaseToUom(baseQty: number, conversionFactor: number): number {
  const q = Number(baseQty);
  const f = Number(conversionFactor);
  if (!Number.isFinite(q) || !Number.isFinite(f) || f === 0) throw new Error('Invalid quantity or factor.');
  return Math.round((q / f) * 1e6) / 1e6;
}

export function normalizeQuantity(value: number, precision: number = 0): number {
  const p = Math.max(0, Math.min(6, Math.round(Number(precision) || 0)));
  const scale = Math.pow(10, p);
  return Math.round(Number(value) * scale) / scale;
}

export function formatKes(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  return `${sign}KES ${(Math.abs(minor) / 100).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}