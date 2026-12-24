import type { PayHeroConfig, PaymentProviderTransaction, PaymentProviderTransactionStatus } from '../../src/shared/types';

export interface InitiateStkPushInput {
  amountMinor: number;
  phone: string;
  merchantReference: string;
  customerName?: string;
  callbackUrl?: string;
}

export interface InitiateStkPushResult {
  success: boolean;
  status: PaymentProviderTransactionStatus;
  reference: string; // PayHero reference
  checkoutRequestId: string;
  raw: any;
  error?: string;
}

function normalizePhone(phone: string): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length === 12) return '0' + digits.slice(3);
  if (digits.length === 9) return '0' + digits;
  return digits;
}

function basicAuthHeader(username: string, password: string): string {
  return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
}

export async function initiateStkPush(
  config: PayHeroConfig,
  input: InitiateStkPushInput
): Promise<InitiateStkPushResult> {
  if (!config.enabled) {
    return { success: false, status: 'FAILED', reference: '', checkoutRequestId: '', raw: null, error: 'PayHero is not enabled.' };
  }
  if (!config.username || !config.password || !config.channelId) {
    return { success: false, status: 'FAILED', reference: '', checkoutRequestId: '', raw: null, error: 'PayHero credentials are not configured.' };
  }
  const amount = Math.round((input.amountMinor ?? 0) / 100);
  if (amount <= 0) {
    return { success: false, status: 'FAILED', reference: '', checkoutRequestId: '', raw: null, error: 'Amount must be greater than zero.' };
  }
  const phone = normalizePhone(input.phone);
  if (!/^0\d{9}$/.test(phone)) {
    return { success: false, status: 'FAILED', reference: '', checkoutRequestId: '', raw: null, error: 'Phone number must be a valid Kenyan number.' };
  }
  const body: any = {
    amount,
    phone_number: phone,
    channel_id: config.channelId,
    provider: 'm-pesa',
    external_reference: input.merchantReference,
  };
  if (input.customerName) body.customer_name = input.customerName;
  const callbackUrl = input.callbackUrl || config.callbackUrl;
  if (callbackUrl) body.callback_url = callbackUrl;

  try {
    const res = await fetch('https://backend.payhero.co.ke/api/v2/payments', {
      method: 'POST',
      headers: {
        Authorization: basicAuthHeader(config.username, config.password),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, status: 'FAILED', reference: '', checkoutRequestId: '', raw: data, error: data?.message || `PayHero request failed (${res.status}).` };
    }
    const reference = String(data?.reference ?? '');
    const checkoutRequestId = String(data?.CheckoutRequestID ?? '');
    const queued = data?.status === 'QUEUED' || data?.success === true;
    return {
      success: queued,
      status: queued ? 'QUEUED' : 'FAILED',
      reference,
      checkoutRequestId,
      raw: data,
      error: queued ? undefined : (data?.message || 'PayHero did not queue the request.'),
    };
  } catch (err) {
    return { success: false, status: 'FAILED', reference: '', checkoutRequestId: '', raw: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface QueryStatusResult {
  success: boolean;
  status: PaymentProviderTransactionStatus;
  mpesaReceipt: string;
  raw: any;
  error?: string;
}

export async function queryTransactionStatus(config: PayHeroConfig, reference: string): Promise<QueryStatusResult> {
  if (!config.enabled) {
    return { success: false, status: 'FAILED', mpesaReceipt: '', raw: null, error: 'PayHero is not enabled.' };
  }
  if (!reference) {
    return { success: false, status: 'FAILED', mpesaReceipt: '', raw: null, error: 'Reference is required.' };
  }
  try {
    const url = `https://backend.payhero.co.ke/api/v2/transaction-status?reference=${encodeURIComponent(reference)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: basicAuthHeader(config.username, config.password) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { success: false, status: 'FAILED', mpesaReceipt: '', raw: data, error: data?.message || `Status query failed (${res.status}).` };
    }
    const rawStatus = String(data?.status ?? '').toUpperCase();
    let status: PaymentProviderTransactionStatus = 'PENDING';
    if (rawStatus === 'SUCCESS') status = 'SUCCESS';
    else if (rawStatus === 'FAILED') status = 'FAILED';
    else if (rawStatus === 'QUEUED') status = 'QUEUED';
    const mpesaReceipt = String(data?.provider_reference ?? data?.third_party_reference ?? '');
    return { success: rawStatus === 'SUCCESS', status, mpesaReceipt, raw: data };
  } catch (err) {
    return { success: false, status: 'FAILED', mpesaReceipt: '', raw: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export function parsePayHeroCallback(payload: any): {
  success: boolean;
  status: PaymentProviderTransactionStatus;
  mpesaReceipt: string;
  amount: number;
  phone: string;
  userReference: string;
  transactionReference: string;
} {
  const response = payload?.response ?? {};
  const success = payload?.status === true || payload?.status === 'true' || payload?.status === 'success' || payload?.status === 'SUCCESS';
  return {
    success,
    status: success ? 'SUCCESS' : 'FAILED',
    mpesaReceipt: String(response?.MPESA_Reference ?? response?.mpesa_reference ?? ''),
    amount: Number(response?.Amount ?? response?.amount ?? 0),
    phone: String(response?.Source ?? response?.source ?? ''),
    userReference: String(response?.User_Reference ?? response?.user_reference ?? ''),
    transactionReference: String(response?.Transaction_Reference ?? response?.transaction_reference ?? ''),
  };
}