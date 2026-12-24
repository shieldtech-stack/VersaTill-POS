import { useEffect, useMemo, useState } from 'react';
import { usePosStore } from '../store/posStore';
import { formatKes } from '../shared/pricing';
import type { CheckoutRequest, Customer, OrderDetail, PaymentInput, PaymentMethod } from '../shared/types';

interface PayRow {
  key: string;
  method: PaymentMethod;
  amount: string;
  tendered: string;
  ref: string;
}

function toMinor(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export default function PayModal({
  orderType,
  onClose,
  onPaid,
}: {
  orderType: CheckoutRequest['order_type'];
  onClose: () => void;
  onPaid: (detail: OrderDetail) => void;
}) {
  const store = usePosStore();
  const totals = store.getCartTotals();
  const checkoutCart = store.checkoutCart;
  const cartCount = store.cart.length;
  const grand = totals.grandTotalMinor;

  const [rows, setRows] = useState<PayRow[]>([
    {
      key: 'cash-1',
      method: 'CASH',
      amount: (grand / 100).toFixed(2),
      tendered: (grand / 100).toFixed(2),
      ref: '',
    },
  ]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [stkPromptRow, setStkPromptRow] = useState<string | null>(null);
  const [stkPhoneInput, setStkPhoneInput] = useState('');

  const hasCredit = rows.some((r) => r.method === 'CREDIT');
  const creditTotal = rows
    .filter((r) => r.method === 'CREDIT')
    .reduce((sum, r) => sum + toMinor(r.amount), 0);
  const selectedCustomer = customers.find((c) => c.id === customerId) ?? null;

  useEffect(() => {
    window.posApi
      .listCustomers()
      .then(setCustomers)
      .catch(() => {});
  }, []);

  const applied = useMemo(() => rows.reduce((sum, r) => sum + toMinor(r.amount), 0), [rows]);
  const remaining = grand - applied;

  function updateRow(key: string, patch: Partial<PayRow>) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function addRow() {
    setRows((prev) => [
      ...prev,
      {
        key: `pay-${Date.now()}-${prev.length}`,
        method: 'MPESA',
        amount: remaining > 0 ? (remaining / 100).toFixed(2) : '',
        tendered: '',
        ref: '',
      },
    ]);
  }

  function removeRow(key: string) {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  }

  function fillExact(key: string) {
    const others = rows.filter((r) => r.key !== key).reduce((sum, r) => sum + toMinor(r.amount), 0);
    const due = Math.max(0, grand - others);
    updateRow(key, { amount: (due / 100).toFixed(2) });
  }

  async function handleSubmit() {
    setError('');
    if (applied < grand) {
      setError(`Payment is short by ${formatKes(grand - applied)}.`);
      return;
    }
    if (hasCredit) {
      if (!selectedCustomer) {
        setError('Select a customer for the credit payment.');
        return;
      }
      const available = Math.max(0, selectedCustomer.credit_limit_minor - selectedCustomer.credit_balance_minor);
      if (creditTotal > available) {
        setError(`Credit limit exceeded for ${selectedCustomer.full_name}. Available credit: ${formatKes(available)}.`);
        return;
      }
    }

    const payments: PaymentInput[] = [];
    for (const row of rows) {
      const amount = toMinor(row.amount);
      if (amount <= 0) continue;
      if (row.method === 'CASH') {
        const tendered = row.tendered.trim() ? toMinor(row.tendered) : amount;
        if (tendered < amount) {
          setError('Cash tendered is less than the cash amount.');
          return;
        }
        payments.push({ payment_method: 'CASH', amount_minor: amount, tendered_minor: tendered });
      } else if (row.method === 'MPESA') {
        if (!row.ref.trim()) {
          setError('M-Pesa payment requires a confirmation reference code.');
          return;
        }
        payments.push({
          payment_method: 'MPESA',
          amount_minor: amount,
          tendered_minor: amount,
          reference_code: row.ref.trim(),
        });
      } else if (row.method === 'CREDIT') {
        payments.push({
          payment_method: 'CREDIT',
          amount_minor: amount,
          tendered_minor: amount,
        });
      } else {
        payments.push({
          payment_method: 'CARD',
          amount_minor: amount,
          tendered_minor: amount,
          reference_code: row.ref.trim() || null,
        });
      }
    }

    if (payments.length === 0) {
      setError('Add at least one payment with an amount.');
      return;
    }

    setBusy(true);
    try {
      const detail = await checkoutCart(payments, orderType, hasCredit ? customerId : null);
      onPaid(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 620, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Payment</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="pay-summary">
          <div>
            <div className="muted">Amount due ({cartCount} lines)</div>
            <div style={{ fontSize: 26, fontWeight: 700 }}>{formatKes(grand)}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="muted">Remaining</div>
            <div
              style={{
                fontSize: 22,
                fontWeight: 700,
                color: remaining > 0 ? '#fbbf24' : '#4ade80',
              }}
            >
              {formatKes(Math.max(0, remaining))}
              {remaining < 0 ? ` (+${formatKes(-remaining)} over)` : ''}
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
          {rows.map((row) => (
            <div key={row.key} className="pay-row">
              <label className="pay-field">
                <span className="pay-field-label">Method</span>
                <select
                  className="input"
                  value={row.method}
                  onChange={(e) => updateRow(row.key, { method: e.target.value as PaymentMethod })}
                >
                  <option value="CASH">Cash</option>
                  <option value="MPESA">M-Pesa</option>
                  <option value="CARD">Card</option>
                  <option value="CREDIT">Customer credit</option>
                </select>
              </label>
              <label className="pay-field">
                <span className="pay-field-label">Amount (KES)</span>
                <input
                  className="input"
                  placeholder="0.00"
                  inputMode="decimal"
                  value={row.amount}
                  onChange={(e) => updateRow(row.key, { amount: e.target.value })}
                />
              </label>
              {row.method === 'CASH' ? (
                <label className="pay-field">
                  <span className="pay-field-label">Tendered (KES)</span>
                  <input
                    className="input"
                    placeholder="Cash received"
                    inputMode="decimal"
                    value={row.tendered}
                    onChange={(e) => updateRow(row.key, { tendered: e.target.value })}
                  />
                </label>
              ) : row.method === 'CREDIT' ? (
                <div className="pay-field">
                  <span className="pay-field-label">Customer tab</span>
                </div>
              ) : (
                <label className="pay-field">
                  <span className="pay-field-label">
                    {row.method === 'MPESA' ? 'M-Pesa ref (required)' : 'Card auth code'}
                  </span>
                  <input
                    className="input"
                    placeholder={row.method === 'MPESA' ? 'e.g. QWE123' : 'Auth code'}
                    value={row.ref}
                    onChange={(e) => updateRow(row.key, { ref: e.target.value })}
                  />
                </label>
              )}
              <div className="pay-row-actions">
                {row.method === 'MPESA' && (
                  stkPromptRow === row.key ? (
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <label className="pay-field" style={{ margin: 0 }}>
                        <span className="pay-field-label">Phone</span>
                        <input
                          className="input"
                          style={{ width: 120 }}
                          placeholder="07..."
                          value={stkPhoneInput}
                          onChange={(e) => setStkPhoneInput(e.target.value)}
                          autoFocus
                        />
                      </label>
                      <button
                        className="btn small"
                        disabled={busy || !stkPhoneInput.trim()}
                        onClick={async () => {
                          setError('');
                          const amount = toMinor(row.amount);
                          if (amount <= 0) {
                            setError('Enter an amount before sending STK push.');
                            return;
                          }
                          setBusy(true);
                          let tx: any;
                          try {
                            const merchantReference = `POS-${Date.now()}`;
                            tx = await window.posApi.initiateMpesaStkPush({
                              amountMinor: amount,
                              phone: stkPhoneInput.trim(),
                              merchantReference,
                            });
                          } catch (err) {
                            setError(err instanceof Error ? err.message : String(err));
                            setBusy(false);
                            return;
                          }
                          setBusy(false);
                          setStkPromptRow(null);
                          setStkPhoneInput('');
                          setError('STK push sent. Waiting for confirmation...');
                          (async () => {
                            let confirmed: any = tx;
                            for (let i = 0; i < 30; i++) {
                              await new Promise((r) => setTimeout(r, 1000));
                              try {
                                const next = await window.posApi.getMpesaPaymentStatus(tx.providerReference || tx.id);
                                if (next) confirmed = next;
                                if (next && (next.status === 'SUCCESS' || next.status === 'FAILED')) break;
                              } catch {
                                // Keep polling; transient errors should not abort.
                              }
                            }
                            if (confirmed?.status === 'SUCCESS') {
                              updateRow(row.key, { ref: confirmed.mpesaReceipt || confirmed.providerReference });
                              setError('');
                            } else if (confirmed?.status === 'FAILED') {
                              setError('STK push failed or was cancelled.');
                            } else {
                              setError('STK push sent. Payment not yet confirmed; enter the M-Pesa receipt manually.');
                              if (confirmed?.providerReference) updateRow(row.key, { ref: confirmed.providerReference });
                            }
                          })();
                        }}
                      >
                        Send
                      </button>
                      <button
                        className="btn small"
                        onClick={() => { setStkPromptRow(null); setStkPhoneInput(''); }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() => { setStkPromptRow(row.key); setStkPhoneInput(''); }}
                      title="Send M-Pesa STK push"
                    >
                      STK push
                    </button>
                  )
                )}
              <button className="btn small" onClick={() => fillExact(row.key)} title="Fill remaining amount">
                Exact
              </button>
              <button className="btn small" onClick={() => removeRow(row.key)} disabled={rows.length === 1}>
                ✕
              </button>
            </div>
            </div>
          ))}
        </div>

        {hasCredit && (
          <div style={{ marginTop: 12 }}>
            <label className="pay-field-label" htmlFor="pay-credit-customer">
              Customer (required for credit payment)
            </label>
            <select
              id="pay-credit-customer"
              className="input"
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                setError('');
              }}
            >
              <option value="">Select customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.full_name} — owes {formatKes(c.credit_balance_minor)} / limit {formatKes(c.credit_limit_minor)}
                </option>
              ))}
            </select>
            {customers.length === 0 && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                No customers yet. Add one in Customers before using credit.
              </div>
            )}
            {selectedCustomer && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Available credit: {formatKes(Math.max(0, selectedCustomer.credit_limit_minor - selectedCustomer.credit_balance_minor))}
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={addRow}>
            + Split payment
          </button>
          {remaining > 0 && (
            <button
              className="btn"
              onClick={() =>
                setRows((prev) =>
                  prev.map((r, i) =>
                    i === 0 ? { ...r, amount: (grand / 100).toFixed(2), tendered: (grand / 100).toFixed(2) } : r
                  )
                )
              }
            >
              Reset to full amount
            </button>
          )}
        </div>

        {error && <div className="error-text">{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn active" onClick={handleSubmit} disabled={busy || cartCount === 0}>
            {busy ? 'Processing...' : `Complete Sale • ${formatKes(grand)}`}
          </button>
        </div>
      </div>
    </div>
  );
}
