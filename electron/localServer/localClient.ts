import crypto from 'node:crypto';
import type {
  CatalogItem,
  CheckoutRequest,
  Customer,
  CustomerPaymentRequest,
  OrderDetail,
  OrderRecord,
  OrderStatus,
  ReturnDetail,
  ReturnRequest,
  Shift,
  StockAdjustmentRequest,
  ZReportSummary,
} from '../../src/shared/types';
import { getStoredClient, type StoredClientConfig } from './localServerController';

// Client side of the local business server (WO-VT-031).
// When routing is on, the listed write operations go to the business server.
// Each write carries an Idempotency-Key so a retry after a lost response cannot
// create a second sale, payment, return or stock movement.

const REQUEST_TIMEOUT_MS = 15000;
const MAX_WRITE_ATTEMPTS = 2;
const RETRY_DELAY_MS = 150;

export function isClientRoutingEnabled(): boolean {
  const stored = getStoredClient();
  return !!(stored && stored.route_transactions && stored.url && stored.api_token);
}

function requireStored(): StoredClientConfig {
  const stored = getStoredClient();
  if (!stored) {
    throw new Error('This till is not registered with a business server. Register it in Settings, Business server.');
  }
  if (!stored.route_transactions) {
    throw new Error('This till is not set to send transactions to the business server.');
  }
  return stored;
}

function connectionError(): Error {
  return new Error(
    'Cannot reach the business server. Check the server address and the network, then try again. The operation is not confirmed.'
  );
}

interface ServerResponse {
  status: number;
  ok: boolean;
  body: Record<string, unknown> | null;
}

async function requestOnce(
  stored: StoredClientConfig,
  method: string,
  path: string,
  body?: unknown,
  idempotencyKey?: string
): Promise<ServerResponse> {
  const headers: Record<string, string> = { authorization: `Bearer ${stored.api_token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const res = await fetch(`${stored.url}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ok: res.ok, body: parsed };
}

function errorFromResponse(response: ServerResponse): Error {
  if (response.status === 401) {
    return new Error(
      'This terminal is not registered on the business server. Register it again in Settings, Business server.'
    );
  }
  const message =
    response.body && typeof response.body.error === 'string'
      ? response.body.error
      : `Business server returned ${response.status}.`;
  return new Error(message);
}

async function requestRead(
  method: string,
  path: string,
  options?: { allowNotFound?: boolean }
): Promise<Record<string, unknown> | null> {
  const stored = requireStored();
  let response: ServerResponse;
  try {
    response = await requestOnce(stored, method, path);
  } catch {
    throw connectionError();
  }
  if (options?.allowNotFound && response.status === 404) return null;
  if (!response.ok) throw errorFromResponse(response);
  return response.body ?? {};
}

async function requestWrite(method: string, path: string, body: unknown): Promise<Record<string, unknown>> {
  const stored = requireStored();
  const idempotencyKey = crypto.randomUUID();
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    let response: ServerResponse;
    try {
      // Reuse the same key on every attempt. A retry after a lost response
      // returns the stored result instead of running the operation twice.
      response = await requestOnce(stored, method, path, body, idempotencyKey);
    } catch (err) {
      lastError = err;
      if (attempt < MAX_WRITE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        continue;
      }
      throw connectionError();
    }
    if (response.status >= 500 && attempt < MAX_WRITE_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      continue;
    }
    if (!response.ok) throw errorFromResponse(response);
    return response.body ?? {};
  }
  throw lastError instanceof Error ? lastError : connectionError();
}

// ---------------------------------------------------------------------------
// Sales, refunds, stock, customer payments and shifts
// ---------------------------------------------------------------------------

export async function completeCheckout(req: CheckoutRequest): Promise<OrderDetail> {
  const body = await requestWrite('POST', '/api/v1/sales', req);
  const order = body.order as OrderDetail | undefined;
  if (!order) throw new Error('The business server returned an invalid sale response.');
  return order;
}

export async function voidOrder(orderId: string, managerPin: string, reason: string): Promise<OrderDetail> {
  const body = await requestWrite('POST', `/api/v1/sales/${encodeURIComponent(orderId)}/void`, {
    manager_pin: managerPin,
    reason,
  });
  const order = body.order as OrderDetail | undefined;
  if (!order) throw new Error('The business server returned an invalid void response.');
  return order;
}

export async function processReturn(req: ReturnRequest): Promise<ReturnDetail> {
  const orderId = req.original_order_id ?? req.originalOrderId ?? req.order_id ?? req.orderId;
  if (!orderId) throw new Error('Original order id is required.');
  const body = await requestWrite('POST', `/api/v1/sales/${encodeURIComponent(String(orderId))}/returns`, req);
  const detail = body.return as ReturnDetail | undefined;
  if (!detail) throw new Error('The business server returned an invalid return response.');
  return detail;
}

export async function adjustStock(req: StockAdjustmentRequest, managerPin?: string): Promise<CatalogItem> {
  const payload: Record<string, unknown> = { ...req };
  if (managerPin) payload.manager_pin = managerPin;
  const body = await requestWrite('POST', '/api/v1/stock/movements', payload);
  const item = body.item as CatalogItem | undefined;
  if (!item) throw new Error('The business server returned an invalid stock response.');
  return item;
}

export async function recordCustomerPayment(req: CustomerPaymentRequest): Promise<Customer> {
  const body = await requestWrite(
    'POST',
    `/api/v1/customers/${encodeURIComponent(req.customer_id)}/payments`,
    req
  );
  const customer = body.customer as Customer | undefined;
  if (!customer) throw new Error('The business server returned an invalid payment response.');
  return customer;
}

export async function openShift(userId: string, openingFloatMinor: number): Promise<Shift> {
  const body = await requestWrite('POST', '/api/v1/shifts', {
    user_id: userId,
    opening_float_minor: openingFloatMinor,
  });
  const shift = body.shift as Shift | undefined;
  if (!shift) throw new Error('The business server returned an invalid shift response.');
  return shift;
}

export async function closeShift(
  shiftId: string,
  closedByUserId: string,
  countedCashMinor: number,
  countedFloatMinor: number
): Promise<ZReportSummary> {
  const body = await requestWrite('POST', `/api/v1/shifts/${encodeURIComponent(shiftId)}/close`, {
    user_id: closedByUserId,
    counted_cash_minor: countedCashMinor,
    counted_float_minor: countedFloatMinor,
  });
  const zreport = body.zreport as ZReportSummary | undefined;
  if (!zreport) throw new Error('The business server returned an invalid shift close response.');
  return zreport;
}

export async function getActiveShift(): Promise<Shift | null> {
  const body = await requestRead('GET', '/api/v1/shifts/active');
  return (body?.shift as Shift | null | undefined) ?? null;
}

export async function getZReportPreview(shiftId: string): Promise<ZReportSummary> {
  const body = await requestRead('GET', `/api/v1/shifts/${encodeURIComponent(shiftId)}/z-report`);
  const zreport = body?.zreport as ZReportSummary | undefined;
  if (!zreport) throw new Error('The business server returned an invalid Z-report response.');
  return zreport;
}

export async function getOrderDetail(orderId: string): Promise<OrderDetail | null> {
  const body = await requestRead('GET', `/api/v1/sales/${encodeURIComponent(orderId)}`, { allowNotFound: true });
  return (body?.order as OrderDetail | undefined) ?? null;
}

export async function listOrders(
  status?: OrderStatus | 'ALL',
  shiftId?: string
): Promise<OrderRecord[]> {
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (shiftId) params.set('shift_id', shiftId);
  params.set('limit', '100');
  const body = await requestRead('GET', `/api/v1/orders?${params.toString()}`);
  return (body?.orders as OrderRecord[] | undefined) ?? [];
}
