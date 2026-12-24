import { useEffect, useRef, useState } from 'react';
import { formatKes } from '../shared/pricing';
import type { CustomerDisplayState } from '../shared/types';

export default function CustomerDisplay() {
  const [state, setState] = useState<CustomerDisplayState | null>(null);
  const pushed = useRef(false);

  useEffect(() => {
    if (!window.posApi) return;
    const off = window.posApi.onCustomerDisplayUpdate((next) => {
      pushed.current = true;
      setState(next);
    });
    window.posApi
      .getCustomerDisplayState()
      .then((current) => {
        if (!pushed.current && current) setState(current);
      })
      .catch(() => {});
    return off;
  }, []);

  const lines = state?.lines ?? [];
  const paid = state?.paid ?? null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: '#0b1220',
        color: '#e2e8f0',
        display: 'flex',
        flexDirection: 'column',
        padding: 24,
        gap: 16,
        overflow: 'hidden',
      }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <div style={{ fontSize: 26, fontWeight: 700 }}>{state?.business_name ?? 'VersaTill'}</div>
        <div style={{ fontSize: 16, color: '#94a3b8' }}>{state?.branch_name ?? ''}</div>
      </header>

      {lines.length === 0 && paid && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <div style={{ fontSize: 40, fontWeight: 700, color: '#4ade80' }}>Payment complete</div>
          <div style={{ fontSize: 20, color: '#94a3b8' }}>Order {paid.order_number}</div>
          <div style={{ fontSize: 22 }}>Total {formatKes(paid.grand_total_minor)}</div>
          <div style={{ fontSize: 22 }}>Paid {formatKes(paid.amount_paid_minor)}</div>
          <div style={{ fontSize: 34, fontWeight: 700 }}>Change {formatKes(paid.change_minor)}</div>
          <div style={{ fontSize: 20, color: '#94a3b8', marginTop: 12 }}>Thank you!</div>
        </div>
      )}

      {lines.length === 0 && !paid && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <div style={{ fontSize: 40, fontWeight: 700 }}>Welcome</div>
          <div style={{ fontSize: 20, color: '#94a3b8' }}>Items will appear here as they are added.</div>
        </div>
      )}

      {lines.length > 0 && state && (
        <>
          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {lines.map((line, i) => (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr auto auto auto',
                  gap: 16,
                  alignItems: 'baseline',
                  padding: '8px 0',
                  borderBottom: '1px solid #1e293b',
                  fontSize: 22,
                }}
              >
                <span style={{ fontWeight: 600 }}>{line.name}</span>
                <span style={{ color: '#94a3b8' }}>{line.quantity} x {formatKes(line.unit_price_minor)}</span>
                <span style={{ fontWeight: 700, minWidth: 120, textAlign: 'right' }}>
                  {formatKes(line.line_total_minor)}
                </span>
              </div>
            ))}
          </div>

          <div style={{ borderTop: '2px solid #334155', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, color: '#94a3b8' }}>
              <span>Subtotal (excl. VAT)</span>
              <span>{formatKes(state.subtotal_minor)}</span>
            </div>
            {state.discount_total_minor > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, color: '#94a3b8' }}>
                <span>Discounts</span>
                <span>-{formatKes(state.discount_total_minor)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, color: '#94a3b8' }}>
              <span>VAT</span>
              <span>{formatKes(state.tax_total_minor)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 44, fontWeight: 700, marginTop: 6 }}>
              <span>Total</span>
              <span>{formatKes(state.grand_total_minor)}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
