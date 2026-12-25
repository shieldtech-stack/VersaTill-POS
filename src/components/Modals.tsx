import { useEffect, useState } from 'react';
import { usePosStore } from '../store/posStore';
import { formatKes } from '../shared/pricing';
import { isStockDeductedItemType, CAPABILITY_REGISTRY, capabilityDependencies, capabilityLabel, capabilityDescription, hasCapability } from '../shared/rules';
import type {
  BusinessCapability,
  BackupFileInfo,
  BackupStatus,
  CashMethod,
  CashMovement,
  CatalogItem,
  CatalogItemInput,
  AuditLogEntry,
  Category,
  Customer,
  CustomerHistory,
  Supplier,
  SupplierHistory,
  Expense,
  ExpenseSummary,
  CustomerLedgerEntry,
  LocalClientConfig,
  LocalServerConfig,
  LocalServerStatus,
  OrderDetail,
  OrderRecord,
  RegisteredTerminal,
  SerialUnit,
  RemoteServicesStatus,
  PrinterConfig,
  PrinterMode,
  PrinterTargetConfig,
  SyncConfig,
  TaxMode,
  SyncStatus,
  VerticalPreset,
  ZReportSummary,
  ModifierGroup,
  Modifier,
  RecipeBom,
} from '../shared/types';

/* -------------------------------------------------------------------------- */
/*                               PIN Dialog                                   */
/* -------------------------------------------------------------------------- */

// Electron does not support window.prompt, so ask for a manager PIN in the app.
export function PinDialog({
  message,
  onCancel,
  onConfirm,
}: {
  message: string;
  onCancel: () => void;
  onConfirm: (pin: string) => void;
}) {
  const [pin, setPin] = useState('');
  return (
    <div className="modal-overlay" onClick={(e) => { e.stopPropagation(); onCancel(); }}>
      <div className="modal-card" style={{ width: 360, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0, fontSize: 16 }}>Manager PIN</h2>
        </div>
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          {message}
        </p>
        <input
          className="input"
          type="password"
          inputMode="numeric"
          autoFocus
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && pin) onConfirm(pin);
            if (e.key === 'Escape') onCancel();
          }}
        />
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn active" disabled={!pin} onClick={() => onConfirm(pin)}>
            Confirm
          </button>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// Ask for a manager PIN and show the dialog. Cancel gives null.
export function useManagerPin() {
  const [ask, setAsk] = useState<{ message: string; resolve: (pin: string | null) => void } | null>(null);
  function askManagerPin(message: string): Promise<string | null> {
    return new Promise((resolve) => setAsk({ message, resolve }));
  }
  const finish = (pin: string | null) => {
    if (!ask) return;
    ask.resolve(pin);
    setAsk(null);
  };
  const pinDialog = ask ? (
    <PinDialog message={ask.message} onCancel={() => finish(null)} onConfirm={finish} />
  ) : null;
  return { askManagerPin, pinDialog };
}

/* -------------------------------------------------------------------------- */
/*                               Receipt Modal                                */
/* -------------------------------------------------------------------------- */

export function ReceiptModal({
  detail,
  onClose,
}: {
  detail: OrderDetail;
  onClose: () => void;
}) {
  const profile = usePosStore((s) => s.profile);
  const [printStatus, setPrintStatus] = useState('');

  if (!profile) return null;

  async function print() {
    if (!profile) return;
    setPrintStatus('Sending to printer...');
    const res = await window.posApi.printReceipt(detail.order.id, false);
    setPrintStatus(res.ok ? 'Printed.' : `Print failed: ${res.error ?? 'unknown error'}`);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 460, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Sale Complete</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="receipt-preview">
          <div style={{ fontWeight: 700 }}>{profile.business_name}</div>
          <div className="muted">{detail.order.order_number} • {detail.order.order_type}</div>
          <div className="sep-line" />
          {detail.items.map((item) => (
            <div key={item.id}>
              <div className="receipt-line">
                <span>
                  {item.quantity} x {item.item_name}
                  {item.batch_number ? ` [${item.batch_number}]` : ''}
                </span>
                <span>{formatKes(item.line_total_minor)}</span>
              </div>
              {(item.modifiers ?? []).map((m, idx) => (
                <div key={idx} className="receipt-line muted" style={{ fontSize: 12, paddingLeft: 12 }}>
                  <span>+ {m.modifier_name}</span>
                  {m.price_delta_minor !== 0 && <span>{formatKes(m.price_delta_minor)}</span>}
                </div>
              ))}
            </div>
          ))}
          <div className="sep-line" />
          <div className="receipt-line">
            <span>Subtotal</span>
            <span>{formatKes(detail.order.subtotal_minor)}</span>
          </div>
          <div className="receipt-line">
            <span>Tax</span>
            <span>{formatKes(detail.order.tax_minor)}</span>
          </div>
          <div className="receipt-line" style={{ fontWeight: 700 }}>
            <span>Total</span>
            <span>{formatKes(detail.order.grand_total_minor)}</span>
          </div>
          {detail.payments.map((p) => (
            <div key={p.id} className="receipt-line">
              <span>
                {p.payment_method === 'CREDIT' ? 'Customer credit' : p.payment_method}
                {p.reference_code ? ` (${p.reference_code})` : ''}
              </span>
              <span>{formatKes(p.amount_minor)}</span>
            </div>
          ))}
          {detail.order.change_minor > 0 && (
            <div className="receipt-line" style={{ fontWeight: 700, color: '#4ade80' }}>
              <span>Change</span>
              <span>{formatKes(detail.order.change_minor)}</span>
            </div>
          )}
        </div>
        {printStatus && <div className="muted" style={{ marginTop: 8 }}>{printStatus}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
          <button className="btn active" onClick={print}>
            Print Receipt
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                             Held Orders Modal                              */
/* -------------------------------------------------------------------------- */

export function HeldOrdersModal({ onClose }: { onClose: () => void }) {
  const heldOrders = usePosStore((s) => s.heldOrders);
  const loadHeldOrder = usePosStore((s) => s.loadHeldOrder);
  const refreshCatalogAndHeld = usePosStore((s) => s.refreshCatalogAndHeld);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [transferOrderId, setTransferOrderId] = useState<string | null>(null);
  const [transferTable, setTransferTable] = useState('');
  const [transferPin, setTransferPin] = useState('');
  const [busy, setBusy] = useState(false);

  async function resume(id: string) {
    try {
      await loadHeldOrder(id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleTransfer() {
    if (!transferOrderId) return;
    setError('');
    setMessage('');
    if (!transferPin.trim()) {
      setError('Enter the manager PIN to move a table.');
      return;
    }
    setBusy(true);
    try {
      const updated = await window.posApi.transferTableTag(
        transferOrderId,
        transferTable.trim() || null,
        transferPin.trim()
      );
      await refreshCatalogAndHeld();
      setMessage(`Order ${updated.order.order_number} moved to ${updated.order.table_tag ?? 'no table'}.`);
      setTransferOrderId(null);
      setTransferTable('');
      setTransferPin('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 640, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Held Orders ({heldOrders.length})</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        {error && <div className="error-text">{error}</div>}
        {message && <div style={{ color: '#4ade80', fontSize: 13, marginBottom: 8 }}>{message}</div>}
        {heldOrders.length === 0 ? (
          <div className="muted" style={{ padding: 12 }}>No held orders.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Table</th>
                <th>Customer</th>
                <th>Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {heldOrders.map((o) => (
                <tr key={o.id}>
                  <td><code>{o.order_number}</code></td>
                  <td>{o.table_tag ?? '—'}</td>
                  <td>{o.customer_name ?? '—'}</td>
                  <td>{formatKes(o.grand_total_minor)}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button className="btn small active" onClick={() => resume(o.id)}>
                      Recall
                    </button>
                    <button
                      className="btn small"
                      onClick={() => {
                        setTransferOrderId(o.id);
                        setTransferTable(o.table_tag ?? '');
                        setTransferPin('');
                        setError('');
                        setMessage('');
                      }}
                    >
                      Move table
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {transferOrderId && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="field-label">Move order to another table</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                className="input small-input"
                placeholder="New table (e.g. T4)"
                value={transferTable}
                onChange={(e) => setTransferTable(e.target.value)}
              />
              <input
                className="input small-input"
                type="password"
                placeholder="Manager PIN"
                value={transferPin}
                onChange={(e) => setTransferPin(e.target.value)}
              />
              <button className="btn small active" onClick={handleTransfer} disabled={busy}>
                Move
              </button>
              <button className="btn small" onClick={() => setTransferOrderId(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                               Orders Modal                                 */
/* -------------------------------------------------------------------------- */

export function OrdersModal({ onClose }: { onClose: () => void }) {
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [shiftOnly, setShiftOnly] = useState(false);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [managerPin, setManagerPin] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [printNote, setPrintNote] = useState('');
  const [returnQtys, setReturnQtys] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnPin, setReturnPin] = useState('');
  const [returnRefundMethod, setReturnRefundMethod] = useState<'CASH' | 'MPESA' | 'CARD' | 'CREDIT' | 'STORE_CREDIT' | 'ACCOUNT_CREDIT'>('CASH');
  const [returnNote, setReturnNote] = useState('');
  const [splitSelection, setSplitSelection] = useState<Record<string, boolean>>({});
  const [splitTable, setSplitTable] = useState('');
  const [splitNote, setSplitNote] = useState('');
  const [splitBusy, setSplitBusy] = useState(false);
  const activeShift = usePosStore((s) => s.activeShift);
  const activeUser = usePosStore((s) => s.activeUser);
  const refreshCatalogAndHeld = usePosStore((s) => s.refreshCatalogAndHeld);

  async function load() {
    const list = await window.posApi.listOrders('ALL', shiftOnly && activeShift ? activeShift.id : undefined);
    setOrders(list);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shiftOnly]);

  async function openDetail(id: string) {
    setError('');
    setPrintNote('');
    const d = await window.posApi.getOrderDetail(id);
    setDetail(d);
    setManagerPin('');
    setReason('');
    setReturnQtys({});
    setReturnReason('');
    setReturnPin('');
    setReturnNote('');
    setSplitSelection({});
    setSplitTable('');
    setSplitNote('');
  }

  async function handleVoid() {
    if (!detail) return;
    setError('');
    try {
      const updated = await window.posApi.voidOrder(detail.order.id, managerPin, reason || 'No reason given');
      setDetail(updated);
      setManagerPin('');
      setReason('');
      await refreshCatalogAndHeld();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleReturn() {
    if (!detail || !activeUser) return;
    setError('');
    setReturnNote('');
    const items = detail.items
      .map((i) => ({ order_item_id: i.id, quantity: Number(returnQtys[i.id] || '0') }))
      .filter((i) => Number.isFinite(i.quantity) && i.quantity > 0);
    if (items.length === 0) {
      setError('Enter a quantity to return.');
      return;
    }
    try {
      const updated = await window.posApi.processReturn({
        original_order_id: detail.order.id,
        user_id: activeUser.id,
        manager_pin: returnPin,
        reason: returnReason || 'Return',
        refund_method: returnRefundMethod,
        items,
      });
      setReturnNote(`Return ${updated.return.return_number} processed.`);
      setReturnQtys({});
      setReturnPin('');
      setReturnReason('');
      await refreshCatalogAndHeld();
      await load();
      const d = await window.posApi.getOrderDetail(detail.order.id);
      setDetail(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function reprint() {
    if (!detail) return;
    const res = await window.posApi.printReceipt(detail.order.id, true);
    setPrintNote(res.ok ? 'Reprint sent to printer.' : `Print failed: ${res.error ?? 'unknown error'}`);
  }

  async function handleSplit() {
    if (!detail || !activeUser) return;
    setError('');
    setSplitNote('');
    const itemIds = detail.items.filter((i) => splitSelection[i.id]).map((i) => i.id);
    if (itemIds.length === 0) {
      setError('Tick at least one item to split.');
      return;
    }
    if (itemIds.length >= detail.items.length) {
      setError('Leave at least one item on the original order.');
      return;
    }
    setSplitBusy(true);
    try {
      const newOrder = await window.posApi.splitOrder(
        detail.order.id,
        itemIds,
        splitTable.trim() || null,
        activeUser.id
      );
      setSplitNote(`Split into order ${newOrder.order.order_number} (${formatKes(newOrder.order.grand_total_minor)}).`);
      setSplitSelection({});
      setSplitTable('');
      await refreshCatalogAndHeld();
      await load();
      const updated = await window.posApi.getOrderDetail(detail.order.id);
      setDetail(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSplitBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 900, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Orders</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" checked={shiftOnly} onChange={(e) => setShiftOnly(e.target.checked)} />
              Current shift only
            </label>
            <button className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: detail ? '1.1fr 1fr' : '1fr', gap: 16 }}>
          <div style={{ maxHeight: 480, overflow: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr
                    key={o.id}
                    onClick={() => openDetail(o.id)}
                    style={{ cursor: 'pointer', background: detail?.order.id === o.id ? '#0f172a' : undefined }}
                  >
                    <td>
                      <code>{o.order_number}</code>
                      <div className="muted" style={{ fontSize: 11 }}>{o.created_at.replace('T', ' ').slice(0, 19)}</div>
                    </td>
                    <td>{o.order_type}</td>
                    <td>
                      <span className={`badge status-${o.status.toLowerCase()}`}>{o.status}</span>
                    </td>
                    <td>{formatKes(o.grand_total_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {orders.length === 0 && <div className="muted" style={{ padding: 12 }}>No orders yet.</div>}
          </div>

          {detail && (
            <div className="card" style={{ margin: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>{detail.order.order_number}</strong>
                <span className={`badge status-${detail.order.status.toLowerCase()}`}>{detail.order.status}</span>
              </div>
              <div className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>
                {detail.order.cashier_name} • {detail.order.created_at.replace('T', ' ').slice(0, 19)}
                {detail.order.table_tag ? ` • Table ${detail.order.table_tag}` : ''}
              </div>
              {detail.items.map((item) => (
                <div key={item.id} className="receipt-line">
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {(detail.order.status === 'HELD' || detail.order.status === 'OPEN') && (
                      <input
                        type="checkbox"
                        checked={!!splitSelection[item.id]}
                        title="Select for split"
                        onChange={(e) => setSplitSelection((s) => ({ ...s, [item.id]: e.target.checked }))}
                      />
                    )}
                    <span>
                      {item.quantity} x {item.item_name}
                      {item.batch_number ? ` [${item.batch_number}]` : ''}
                      {(item.modifiers ?? []).length > 0 && (
                        <span className="muted">
                          {' '}• {(item.modifiers ?? []).map((m) => `+ ${m.modifier_name}`).join(', ')}
                        </span>
                      )}
                    </span>
                  </span>
                  <span>{formatKes(item.line_total_minor)}</span>
                </div>
              ))}
              <div className="sep-line" />
              <div className="receipt-line" style={{ fontWeight: 700 }}>
                <span>Total</span>
                <span>{formatKes(detail.order.grand_total_minor)}</span>
              </div>
              {detail.payments.map((p) => (
                <div key={p.id} className="receipt-line">
                  <span>
                    {p.payment_method}
                    {p.reference_code ? ` (${p.reference_code})` : ''}
                  </span>
                  <span>{formatKes(p.amount_minor)}</span>
                </div>
              ))}

              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button className="btn small" onClick={reprint}>
                  Reprint Receipt
                </button>
              </div>
              {printNote && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{printNote}</div>}

              {detail.order.status !== 'VOIDED' && (
                <div style={{ marginTop: 12, borderTop: '1px solid #334155', paddingTop: 10 }}>
                  <div className="field-label">Void order (manager PIN required)</div>
                  <div style={{ display: 'grid', gap: 6 }}>
                    <input
                      className="input"
                      type="password"
                      placeholder="Manager PIN"
                      value={managerPin}
                      onChange={(e) => setManagerPin(e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Reason"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                    <button className="btn danger" onClick={handleVoid} disabled={!managerPin}>
                      Void Order
                    </button>
                  </div>
                </div>
              )}
              {detail.order.status === 'COMPLETED' && (
                <div style={{ marginTop: 12, borderTop: '1px solid #334155', paddingTop: 10 }}>
                  <div className="field-label">Return items (manager PIN required)</div>
                  {detail.items.map((item) => (
                    <div key={item.id} className="receipt-line" style={{ fontSize: 12 }}>
                      <span>{item.item_name} (sold {item.quantity})</span>
                      <input
                        className="input"
                        style={{ width: 70 }}
                        inputMode="decimal"
                        placeholder="0"
                        value={returnQtys[item.id] ?? ''}
                        onChange={(e) => setReturnQtys((q) => ({ ...q, [item.id]: e.target.value }))}
                      />
                    </div>
                  ))}
                  <select
                    className="input"
                    style={{ marginTop: 6 }}
                    value={returnRefundMethod}
                    onChange={(e) => setReturnRefundMethod(e.target.value as 'CASH' | 'MPESA' | 'CARD' | 'CREDIT' | 'STORE_CREDIT' | 'ACCOUNT_CREDIT')}
                  >
                    <option value="CASH">Refund cash</option>
                    <option value="MPESA">Refund M-Pesa</option>
                    <option value="CARD">Refund card</option>
                    <option value="CREDIT">Refund to account credit</option>
                  </select>
                  <input
                    className="input"
                    style={{ marginTop: 6 }}
                    type="password"
                    placeholder="Manager PIN"
                    value={returnPin}
                    onChange={(e) => setReturnPin(e.target.value)}
                  />
                  <input
                    className="input"
                    style={{ marginTop: 6 }}
                    placeholder="Reason"
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                  />
                  <button className="btn active" style={{ marginTop: 8 }} onClick={handleReturn} disabled={!returnPin}>
                    Process Return
                  </button>
                  {returnNote && <div style={{ color: '#4ade80', fontSize: 12, marginTop: 6 }}>{returnNote}</div>}
                </div>
              )}
              {(detail.order.status === 'HELD' || detail.order.status === 'OPEN') && (
                <div style={{ marginTop: 12, borderTop: '1px solid #334155', paddingTop: 10 }}>
                  <div className="field-label">Split bill</div>
                  <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                    Tick the items to move to a new order.
                  </div>
                  <input
                    className="input"
                    placeholder="New table tag (optional)"
                    value={splitTable}
                    onChange={(e) => setSplitTable(e.target.value)}
                  />
                  <button className="btn active" style={{ marginTop: 8 }} onClick={handleSplit} disabled={splitBusy}>
                    Split selected items
                  </button>
                  {splitNote && <div style={{ color: '#4ade80', fontSize: 12, marginTop: 6 }}>{splitNote}</div>}
                </div>
              )}
              {error && <div className="error-text">{error}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                Stock Modal                                 */
/* -------------------------------------------------------------------------- */

export function StockModal({ onClose }: { onClose: () => void }) {
  const activeUser = usePosStore((s) => s.activeUser);
  const profile = usePosStore((s) => s.profile);
  const refreshCatalogAndHeld = usePosStore((s) => s.refreshCatalogAndHeld);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [movementType, setMovementType] = useState<'RESTOCK_IN' | 'ADJUSTMENT'>('RESTOCK_IN');
  const [qty, setQty] = useState('10');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [notes, setNotes] = useState('');
  const [managerPin, setManagerPin] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function load() {
    if (!profile) return;
    const list = await window.posApi.listCatalog(profile.vertical_preset);
    setItems(list);
    setSelectedId((prev) => (list.some((i) => i.id === prev) ? prev : (list[0]?.id ?? '')));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.vertical_preset]);

  const selected = items.find((i) => i.id === selectedId) ?? null;

  async function handleAdjust() {
    if (!selected || !activeUser) return;
    setError('');
    setMessage('');
    const magnitude = Math.abs(Number(qty));
    if (!Number.isFinite(magnitude) || magnitude <= 0) {
      setError('Enter a non-zero quantity.');
      return;
    }
    const delta = movementType === 'ADJUSTMENT' && Number(qty) < 0 ? -magnitude : magnitude;
    try {
      await window.posApi.adjustStock(
        {
          item_id: selected.id,
          user_id: activeUser.id,
          movement_type: movementType,
          qty_delta: delta,
          notes: notes.trim() || undefined,
          batch_number: selected.item_type === 'BATCHED' && movementType === 'RESTOCK_IN' ? batchNumber : undefined,
          expiry_date: selected.item_type === 'BATCHED' && movementType === 'RESTOCK_IN' ? expiryDate : undefined,
        },
        managerPin.trim()
      );
      setMessage(`${selected.name}: stock changed by ${delta > 0 ? '+' : ''}${delta}.`);
      setNotes('');
      setBatchNumber('');
      setExpiryDate('');
      await load();
      await refreshCatalogAndHeld();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 860, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Stock & Batches</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 16 }}>
          <div style={{ maxHeight: 480, overflow: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Stock</th>
                  <th>Reorder</th>
                </tr>
              </thead>
              <tbody>
                {items
                  .filter((i) => isStockDeductedItemType(i.item_type))
                  .map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      style={{
                        cursor: 'pointer',
                        background: selectedId === item.id ? '#0f172a' : undefined,
                      }}
                    >
                      <td>
                        <strong>{item.name}</strong>
                        <div className="muted" style={{ fontSize: 11 }}>{item.sku} • {item.item_type}</div>
                      </td>
                      <td style={{ color: item.stock_qty <= item.reorder_level ? '#fbbf24' : undefined }}>
                        {item.stock_qty}
                      </td>
                      <td>{item.reorder_level}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          <div>
            {selected ? (
              <>
                <div style={{ fontWeight: 700 }}>{selected.name}</div>
                <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                  {selected.sku} • {selected.item_type} • Stock: {selected.stock_qty}
                </div>
                {selected.batches && selected.batches.length > 0 && (
                  <div style={{ marginBottom: 10 }}>
                    {selected.batches.map((b) => (
                      <div key={b.id} className="receipt-line" style={{ fontSize: 12 }}>
                        <span>{b.batch_number} (exp {b.expiry_date})</span>
                        <span>{b.qty_remaining}</span>
                      </div>
                    ))}
                  </div>
                )}
                <label className="field-label">Movement</label>
                <select
                  className="input"
                  value={movementType}
                  onChange={(e) => setMovementType(e.target.value as 'RESTOCK_IN' | 'ADJUSTMENT')}
                >
                  <option value="RESTOCK_IN">Restock in (+)</option>
                  <option value="ADJUSTMENT">Adjustment (+/-)</option>
                </select>
                <label className="field-label" style={{ marginTop: 8 }}>
                  Quantity {movementType === 'ADJUSTMENT' ? '(use negative to reduce)' : ''}
                </label>
                <input className="input" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
                {selected.item_type === 'BATCHED' && movementType === 'RESTOCK_IN' && (
                  <>
                    <label className="field-label" style={{ marginTop: 8 }}>Batch number</label>
                    <input
                      className="input"
                      value={batchNumber}
                      onChange={(e) => setBatchNumber(e.target.value)}
                      placeholder="e.g. AMX-27C"
                    />
                    <label className="field-label" style={{ marginTop: 8 }}>Expiry date (YYYY-MM-DD)</label>
                    <input
                      className="input"
                      type="date"
                      value={expiryDate}
                      onChange={(e) => setExpiryDate(e.target.value)}
                    />
                  </>
                )}
                <label className="field-label" style={{ marginTop: 8 }}>Manager PIN (required)</label>
                <input className="input" type="password" value={managerPin} onChange={(e) => setManagerPin(e.target.value)} />
                <label className="field-label" style={{ marginTop: 8 }}>Notes</label>
                <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
                {error && <div className="error-text">{error}</div>}
                {message && <div style={{ color: '#4ade80', fontSize: 13, marginTop: 6 }}>{message}</div>}
                <button className="btn active" style={{ marginTop: 10 }} onClick={handleAdjust}>
                  Apply Stock Movement
                </button>
              </>
            ) : (
              <div className="muted">Select an item.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                               Catalog Modal                                */
/* -------------------------------------------------------------------------- */

export function CatalogModal({ onClose }: { onClose: () => void }) {
  const profile = usePosStore((s) => s.profile);
  const refreshCatalogAndHeld = usePosStore((s) => s.refreshCatalogAndHeld);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryScope, setNewCategoryScope] = useState<'ALL' | VerticalPreset>('ALL');
  const [newCategoryColor, setNewCategoryColor] = useState('#334155');
  const [categoryBusy, setCategoryBusy] = useState(false);

  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [itemType, setItemType] = useState<'STOCKED' | 'NON_STOCK' | 'SERVICE' | 'BATCHED'>('STOCKED');
  const [scope, setScope] = useState<'ALL' | VerticalPreset>('ALL');
  const [price, setPrice] = useState('0');
  const [cost, setCost] = useState('0');
  const [taxBps, setTaxBps] = useState('0');
  const [reorder, setReorder] = useState('5');
  const [stock, setStock] = useState('0');
  const [barcode, setBarcode] = useState('');
  const [genericName, setGenericName] = useState('');
  const [printerRoute, setPrinterRoute] = useState<'RECEIPT' | 'KITCHEN' | 'BAR'>('RECEIPT');
  const [controlled, setControlled] = useState(false);
  const [serialized, setSerialized] = useState(false);
  const [warrantyMonths, setWarrantyMonths] = useState('0');
  const [duration, setDuration] = useState('');
  const [serials, setSerials] = useState<SerialUnit[]>([]);
  const [newSerial, setNewSerial] = useState('');
  const [managerPin, setManagerPin] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    if (!profile) return;
    const [list, cats] = await Promise.all([
      window.posApi.listCatalog('ALL'),
      window.posApi.listCategories('ALL'),
    ]);
    setItems(list);
    setCategories(cats);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.vertical_preset]);

  async function handleCreateCategory() {
    setError('');
    setMessage('');
    const pin = managerPin.trim();
    if (!pin) {
      setError('Enter a manager PIN to add a category.');
      return;
    }
    if (!newCategoryName.trim()) {
      setError('Category name is required.');
      return;
    }
    setCategoryBusy(true);
    try {
      await window.posApi.createCategory(newCategoryName.trim(), newCategoryScope, newCategoryColor, pin);
      setNewCategoryName('');
      setMessage('Added category.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCategoryBusy(false);
    }
  }

  async function handleDeleteCategory(id: string) {
    setError('');
    setMessage('');
    const pin = managerPin.trim();
    if (!pin) {
      setError('Enter a manager PIN to remove a category.');
      return;
    }
    setCategoryBusy(true);
    try {
      await window.posApi.deleteCategory(id, pin);
      setMessage('Removed category.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCategoryBusy(false);
    }
  }

  function beginCreate() {
    setEditingId(null);
    setSku('');
    setName('');
    setCategoryId('');
    setItemType('STOCKED');
    setScope('ALL');
    setPrice('0');
    setCost('0');
    setTaxBps('0');
    setReorder('5');
    setStock('0');
    setBarcode('');
    setGenericName('');
    setPrinterRoute('RECEIPT');
    setControlled(false);
    setSerialized(false);
    setWarrantyMonths('0');
    setDuration('');
    setSerials([]);
    setNewSerial('');
    setMessage('');
    setError('');
  }

  function beginEdit(item: CatalogItem) {
    setEditingId(item.id);
    setSku(item.sku);
    setName(item.name);
    setCategoryId(item.category_id ?? '');
    setItemType(item.item_type);
    setScope(item.vertical_scope);
    setPrice(String(item.selling_price_minor / 100));
    setCost(String(item.cost_price_minor / 100));
    setTaxBps(String(item.tax_rate_bps));
    setReorder(String(item.reorder_level));
    setStock(String(item.stock_qty));
    setBarcode(item.barcode ?? '');
    setGenericName(item.generic_name ?? '');
    setPrinterRoute(item.printer_route);
    setControlled(item.is_controlled_drug === 1);
    setSerialized((item.is_serialized ?? 0) === 1);
    setWarrantyMonths(String(item.warranty_months ?? 0));
    setDuration(item.service_duration_mins != null ? String(item.service_duration_mins) : '');
    if ((item.is_serialized ?? 0) === 1) {
      window.posApi.listSerialUnits(item.id).then(setSerials).catch(() => setSerials([]));
    } else {
      setSerials([]);
    }
    setMessage('');
    setError('');
  }

  async function handleSave() {
    setError('');
    setMessage('');
    const pin = managerPin.trim();
    if (!pin) {
      setError('Enter a manager PIN to save catalog changes.');
      return;
    }
    if (!name.trim()) {
      setError('Item name is required.');
      return;
    }
    if (editingId && !sku.trim()) {
      setError('SKU is required when editing an item.');
      return;
    }
    const priceMinor = Math.round(Number(price) * 100);
    const costMinor = Math.round(Number(cost) * 100);
    const reorderQty = Number(reorder);
    const stockQty = Number(stock);
    const durationMins = duration.trim() === '' ? null : Number(duration);
    if (
      !Number.isFinite(priceMinor) ||
      !Number.isFinite(costMinor) ||
      !Number.isFinite(reorderQty) ||
      !Number.isFinite(stockQty) ||
      (durationMins !== null && !Number.isFinite(durationMins))
    ) {
      setError('Check the price, cost, stock, reorder and duration values.');
      return;
    }
    const payload: CatalogItemInput = {
      sku: sku.trim(),
      name: name.trim(),
      category_id: categoryId || null,
      barcode: barcode.trim() || null,
      generic_name: genericName.trim() || null,
      item_type: itemType,
      vertical_scope: scope,
      selling_price_minor: priceMinor,
      cost_price_minor: costMinor,
      tax_rate_bps: Number(taxBps),
      stock_qty: stockQty,
      reorder_level: reorderQty,
      printer_route: printerRoute,
      is_controlled_drug: controlled ? 1 : 0,
      service_duration_mins: itemType === 'SERVICE' ? durationMins : null,
      is_serialized: serialized ? 1 : 0,
      warranty_months: Number(warrantyMonths) || 0,
    };
    setBusy(true);
    try {
      const wasEdit = editingId !== null;
      const saved = wasEdit
        ? await window.posApi.updateCatalogItem(editingId, payload, pin)
        : await window.posApi.createCatalogItem(payload, pin);
      setEditingId(saved.id);
      setManagerPin('');
      setMessage(`${wasEdit ? 'Saved' : 'Added'} ${saved.name}.`);
      if (saved.is_serialized) {
        const list = await window.posApi.listSerialUnits(saved.id);
        setSerials(list);
      } else {
        setSerials([]);
      }
      await load();
      await refreshCatalogAndHeld();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 980, maxWidth: '97vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Catalog Items</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.1fr', gap: 16 }}>
          <div>
            <button className="btn small" style={{ marginBottom: 8 }} onClick={beginCreate}>
              + New item
            </button>
            <div style={{ maxHeight: 470, overflow: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Price</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr
                      key={item.id}
                      style={{ background: editingId === item.id ? '#0f172a' : undefined }}
                    >
                      <td>
                        <strong>{item.name}</strong>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {item.sku} • {item.item_type} • {item.vertical_scope}
                        </div>
                      </td>
                      <td>{formatKes(item.selling_price_minor)}</td>
                      <td>
                        <button className="btn small" onClick={() => beginEdit(item)}>
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>
              {editingId ? 'Edit item' : 'New item'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div style={{ gridColumn: '1 / -1' }}>
                <label className="field-label">Item name</label>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div>
                <label className="field-label">SKU (optional for new items)</label>
                <input className="input" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="Leave blank to auto-generate" />
              </div>
              <div>
                <label className="field-label">Barcode</label>
                <input className="input" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
              </div>
              <div>
                <label className="field-label">Category</label>
                <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">No category</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label className="field-label">Add category</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder="Category name"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                  />
                  <select
                    className="input"
                    style={{ width: 150 }}
                    value={newCategoryScope}
                    onChange={(e) => setNewCategoryScope(e.target.value as 'ALL' | VerticalPreset)}
                  >
                    <option value="ALL">All</option>
                    <option value="RETAIL">Retail</option>
                    <option value="RESTAURANT">Restaurant</option>
                    <option value="PHARMACY">Pharmacy</option>
                    <option value="SALON">Salon</option>
                  </select>
                  <input
                    type="color"
                    value={newCategoryColor}
                    onChange={(e) => setNewCategoryColor(e.target.value)}
                    style={{ width: 40, height: 34, padding: 2, border: '1px solid #334155', borderRadius: 6, background: '#0f172a' }}
                  />
                  <button className="btn small active" disabled={categoryBusy} onClick={() => void handleCreateCategory()}>
                    Add
                  </button>
                </div>
                {categories.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {categories.map((cat) => (
                      <span key={cat.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 6, background: '#0f172a', border: '1px solid #334155', fontSize: 12 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 3, background: cat.color_hex }} />
                        {cat.name}
                        <button
                          className="btn small"
                          style={{ padding: '0 4px', minWidth: 0 }}
                          disabled={categoryBusy}
                          onClick={() => void handleDeleteCategory(cat.id)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label className="field-label">Generic name</label>
                <input className="input" value={genericName} onChange={(e) => setGenericName(e.target.value)} />
              </div>
              <div>
                <label className="field-label">Item type</label>
                <select
                  className="input"
                  value={itemType}
                  onChange={(e) => setItemType(e.target.value as 'STOCKED' | 'NON_STOCK' | 'SERVICE' | 'BATCHED')}
                >
                  <option value="STOCKED">Stocked</option>
                  <option value="NON_STOCK">Non-stock</option>
                  <option value="SERVICE">Service</option>
                  <option value="BATCHED">Batched</option>
                </select>
              </div>
              <div>
                <label className="field-label">Vertical scope</label>
                <select
                  className="input"
                  value={scope}
                  onChange={(e) => setScope(e.target.value as 'ALL' | VerticalPreset)}
                >
                  <option value="ALL">All</option>
                  <option value="RETAIL">Retail</option>
                  <option value="RESTAURANT">Restaurant</option>
                  <option value="PHARMACY">Pharmacy</option>
                  <option value="SALON">Salon</option>
                </select>
              </div>
              <div>
                <label className="field-label">Selling price (KES)</label>
                <input
                  className="input"
                  inputMode="decimal"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Cost price (KES)</label>
                <input
                  className="input"
                  inputMode="decimal"
                  value={cost}
                  onChange={(e) => setCost(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">VAT</label>
                <select className="input" value={taxBps} onChange={(e) => setTaxBps(e.target.value)}>
                  <option value="0">No VAT</option>
                  <option value="1600">16%</option>
                </select>
              </div>
              <div>
                <label className="field-label">Reorder level</label>
                <input
                  className="input"
                  inputMode="decimal"
                  value={reorder}
                  onChange={(e) => setReorder(e.target.value)}
                />
              </div>
              {!editingId && (
                <div>
                  <label className="field-label">Opening stock</label>
                  <input
                    className="input"
                    inputMode="decimal"
                    value={stock}
                    onChange={(e) => setStock(e.target.value)}
                  />
                </div>
              )}
              <div>
                <label className="field-label">Printer route</label>
                <select
                  className="input"
                  value={printerRoute}
                  onChange={(e) => setPrinterRoute(e.target.value as 'RECEIPT' | 'KITCHEN' | 'BAR')}
                >
                  <option value="RECEIPT">Receipt</option>
                  <option value="KITCHEN">Kitchen</option>
                  <option value="BAR">Bar</option>
                </select>
              </div>
              {itemType === 'SERVICE' && (
                <div>
                  <label className="field-label">Service minutes</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                  />
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  id="catalog-controlled"
                  type="checkbox"
                  checked={controlled}
                  onChange={(e) => setControlled(e.target.checked)}
                />
                <label htmlFor="catalog-controlled" className="muted" style={{ fontSize: 13 }}>
                  Controlled / Rx drug
                </label>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  id="catalog-serialized"
                  type="checkbox"
                  checked={serialized}
                  onChange={(e) => setSerialized(e.target.checked)}
                />
                <label htmlFor="catalog-serialized" className="muted" style={{ fontSize: 13 }}>
                  Serialized item (track serial / IMEI)
                </label>
              </div>
              {serialized && (
                <div>
                  <label className="field-label">Warranty (months)</label>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={warrantyMonths}
                    onChange={(e) => setWarrantyMonths(e.target.value)}
                  />
                </div>
              )}
              {editingId && serialized && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="field-label">Serial numbers (in stock)</label>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <input
                      className="input"
                      placeholder="New serial / IMEI"
                      value={newSerial}
                      onChange={(e) => setNewSerial(e.target.value)}
                    />
                    <button
                      className="btn small"
                      disabled={!newSerial.trim() || !managerPin.trim()}
                      onClick={async () => {
                        setError('');
                        try {
                          await window.posApi.createSerialUnit({ item_id: editingId, serial_number: newSerial.trim() }, managerPin.trim());
                          setNewSerial('');
                          const list = await window.posApi.listSerialUnits(editingId);
                          setSerials(list);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      Add
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {serials.map((s) => (
                      <span key={s.id} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {s.serial_number} ({s.status})
                        {s.status === 'IN_STOCK' && (
                          <button
                            className="btn small"
                            style={{ padding: '0 4px' }}
                            onClick={async () => {
                              try {
                                await window.posApi.deleteSerialUnit(s.id, managerPin.trim());
                                const list = await window.posApi.listSerialUnits(editingId);
                                setSerials(list);
                              } catch (err) {
                                setError(err instanceof Error ? err.message : String(err));
                              }
                            }}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                    {serials.length === 0 && <span className="muted" style={{ fontSize: 12 }}>No serials yet.</span>}
                  </div>
                </div>
              )}
              <div style={{ gridColumn: '1 / -1' }}>
                <label className="field-label">Manager PIN (required to save)</label>
                <input
                  className="input"
                  type="password"
                  inputMode="numeric"
                  placeholder="Manager PIN"
                  value={managerPin}
                  onChange={(e) => setManagerPin(e.target.value)}
                />
              </div>
            </div>
            {editingId && (
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                Stock changes use Stock &amp; Batches so movement history stays correct.
              </div>
            )}
            {error && <div className="error-text">{error}</div>}
            {message && <div style={{ color: '#4ade80', fontSize: 13, marginTop: 6 }}>{message}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button className="btn active" onClick={handleSave} disabled={busy}>
                {busy ? 'Saving...' : editingId ? 'Save changes' : 'Add item'}
              </button>
              {editingId && (
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={async () => {
                    if (!editingId) return;
                    const pin = managerPin.trim();
                    if (!pin) {
                      setError('Enter a manager PIN to deactivate an item.');
                      return;
                    }
                    setBusy(true);
                    setError('');
                    setMessage('');
                    try {
                      const saved = await window.posApi.deactivateCatalogItem(editingId, pin);
                      setManagerPin('');
                      setMessage(`${saved.name} deactivated.`);
                      await load();
                      await refreshCatalogAndHeld();
                      beginCreate();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Deactivate item
                </button>
              )}
              <button className="btn" onClick={beginCreate} disabled={busy}>
                Clear form
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                              Customers Modal                               */
/* -------------------------------------------------------------------------- */

export function CustomersModal({ onClose }: { onClose: () => void }) {
  const activeUser = usePosStore((s) => s.activeUser);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [ledger, setLedger] = useState<CustomerLedgerEntry[]>([]);
  const [history, setHistory] = useState<CustomerHistory | null>(null);
  const [search, setSearch] = useState('');

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newLimit, setNewLimit] = useState('0');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'CASH' | 'MPESA' | 'CARD'>('CASH');
  const [payRef, setPayRef] = useState('');
  const [payError, setPayError] = useState('');
  const [payMessage, setPayMessage] = useState('');

  async function loadCustomers(preferId?: string, query = search) {
    const list = query.trim()
      ? await window.posApi.searchCustomers(query)
      : await window.posApi.listCustomers();
    setCustomers(list);
    setSelectedId((prev) => {
      const wanted = preferId ?? prev;
      return list.some((c) => c.id === wanted) ? wanted : (list[0]?.id ?? '');
    });
  }

  useEffect(() => {
    loadCustomers().catch((err) => setError(err instanceof Error ? err.message : String(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setLedger([]);
      setHistory(null);
      return;
    }
    window.posApi
      .getCustomerHistory(selectedId)
      .then((h) => {
        setHistory(h);
        setLedger(h?.ledger ?? []);
      })
      .catch(() => {
        setHistory(null);
        setLedger([]);
      });
  }, [selectedId, customers]);

  const selected = customers.find((c) => c.id === selectedId) ?? null;

  function toMinor(value: string): number {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }

  async function handleCreate() {
    setError('');
    setMessage('');
    if (!newName.trim()) {
      setError('Enter the customer name.');
      return;
    }
    try {
      const created = await window.posApi.createCustomer({
        customer_code: newCode.trim() || null,
        full_name: newName.trim(),
        phone: newPhone.trim() || null,
        email: newEmail.trim() || null,
        address: newAddress.trim() || null,
        credit_limit_minor: toMinor(newLimit || '0'),
      });
      setNewCode('');
      setNewName('');
      setNewPhone('');
      setNewEmail('');
      setNewAddress('');
      setNewLimit('0');
      setSearch('');
      setMessage(`Customer ${created.full_name} added.`);
      await loadCustomers(created.id, '');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleReceivePayment() {
    if (!selected || !activeUser) return;
    setPayError('');
    setPayMessage('');
    const amount = toMinor(payAmount);
    if (amount <= 0) {
      setPayError('Enter a payment amount greater than zero.');
      return;
    }
    try {
      const updated = await window.posApi.recordCustomerPayment({
        customer_id: selected.id,
        user_id: activeUser.id,
        amount_minor: amount,
        payment_method: payMethod,
        reference_code: payMethod === 'CASH' ? null : payRef.trim() || null,
      });
      setPayAmount('');
      setPayRef('');
      setPayMessage(`Payment recorded. ${updated.full_name} now owes ${formatKes(updated.credit_balance_minor)}.`);
      await loadCustomers(updated.id);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 920, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Customers & Credit</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 16 }}>
          <div>
            <input
              className="input"
              style={{ marginBottom: 8 }}
              placeholder="Search by name, code, phone or email"
              value={search}
              onChange={(e) => {
                const v = e.target.value;
                setSearch(v);
                loadCustomers(undefined, v).catch((err) => setError(err instanceof Error ? err.message : String(err)));
              }}
            />
            <div style={{ maxHeight: 320, overflow: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Owes</th>
                    <th>Limit</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedId(c.id)}
                      style={{
                        cursor: 'pointer',
                        background: selectedId === c.id ? '#0f172a' : undefined,
                      }}
                    >
                      <td>
                        <strong>{c.full_name}</strong>
                        {c.customer_code && <span className="muted" style={{ fontSize: 11 }}> • {c.customer_code}</span>}
                        {c.phone && <div className="muted" style={{ fontSize: 11 }}>{c.phone}</div>}
                      </td>
                      <td style={{ color: c.credit_balance_minor > 0 ? '#fbbf24' : undefined }}>
                        {formatKes(c.credit_balance_minor)}
                      </td>
                      <td>{formatKes(c.credit_limit_minor)}</td>
                    </tr>
                  ))}
                  {customers.length === 0 && (
                    <tr>
                      <td colSpan={3} className="muted">
                        No customers yet. Add one below.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: 14, borderTop: '1px solid #334155', paddingTop: 10 }}>
              <div className="field-label" style={{ marginTop: 0 }}>Add customer</div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    className="input"
                    placeholder="Customer code (optional)"
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                  />
                  <input
                    className="input"
                    placeholder="Full name (required)"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    className="input"
                    placeholder="Phone"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                  />
                  <input
                    className="input"
                    placeholder="Email (optional)"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                  />
                </div>
                <input
                  className="input"
                  placeholder="Address (optional)"
                  value={newAddress}
                  onChange={(e) => setNewAddress(e.target.value)}
                />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span className="field-label" style={{ marginTop: 0 }}>
                      Credit limit (KES)
                    </span>
                    <input
                      className="input"
                      inputMode="decimal"
                      placeholder="Credit limit (KES)"
                      value={newLimit}
                      onChange={(e) => setNewLimit(e.target.value)}
                    />
                  </label>
                </div>
              </div>
              {error && <div className="error-text">{error}</div>}
              {message && <div style={{ color: '#4ade80', fontSize: 13, marginTop: 6 }}>{message}</div>}
              <button className="btn active" style={{ marginTop: 10 }} onClick={handleCreate}>
                Add Customer
              </button>
            </div>
          </div>

          <div>
            {selected ? (
              <>
                <div style={{ fontWeight: 700 }}>
                  {selected.full_name}
                  {selected.customer_code ? ` (${selected.customer_code})` : ''}
                </div>
                <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                  Owes {formatKes(selected.credit_balance_minor)} • Limit {formatKes(selected.credit_limit_minor)} •
                  Available {formatKes(Math.max(0, selected.credit_limit_minor - selected.credit_balance_minor))}
                </div>
                {(selected.phone || selected.email || selected.address) && (
                  <div className="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                    {[selected.phone, selected.email, selected.address].filter(Boolean).join(' • ')}
                  </div>
                )}
                {history && (
                  <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                    History: {history.orders.length} sale(s), {history.returns.length} return(s),{' '}
                    {history.payments.length} payment(s). Ledger balance {formatKes(history.balance_minor)}.
                  </div>
                )}

                <div className="field-label">Receive payment</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    className="input"
                    inputMode="decimal"
                    placeholder="Amount (KES)"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                  />
                  <select
                    className="input"
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as 'CASH' | 'MPESA' | 'CARD')}
                  >
                    <option value="CASH">Cash</option>
                    <option value="MPESA">M-Pesa</option>
                    <option value="CARD">Card</option>
                  </select>
                </div>
                {payMethod !== 'CASH' && (
                  <input
                    className="input"
                    style={{ marginTop: 8 }}
                    placeholder={payMethod === 'MPESA' ? 'M-Pesa ref (required)' : 'Card auth code'}
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                  />
                )}
                {payError && <div className="error-text">{payError}</div>}
                {payMessage && <div style={{ color: '#4ade80', fontSize: 13, marginTop: 6 }}>{payMessage}</div>}
                <button
                  className="btn active"
                  style={{ marginTop: 10 }}
                  onClick={handleReceivePayment}
                  disabled={selected.credit_balance_minor <= 0}
                >
                  Record Payment
                </button>

                {history && history.orders.length > 0 && (
                  <>
                    <div className="field-label">Recent sales</div>
                    <div style={{ maxHeight: 90, overflow: 'auto', marginBottom: 6 }}>
                      {history.orders.slice(0, 8).map((o) => (
                        <div key={o.id} className="receipt-line" style={{ fontSize: 12 }}>
                          <span>
                            {o.order_number}
                            <span className="muted"> • {o.created_at.slice(0, 10)}</span>
                          </span>
                          <span>{formatKes(o.grand_total_minor)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {history && history.returns.length > 0 && (
                  <>
                    <div className="field-label">Recent returns</div>
                    <div style={{ maxHeight: 80, overflow: 'auto', marginBottom: 6 }}>
                      {history.returns.slice(0, 8).map((r) => (
                        <div key={r.id} className="receipt-line" style={{ fontSize: 12 }}>
                          <span>
                            {r.return_number}
                            <span className="muted"> • {r.created_at.slice(0, 10)}</span>
                          </span>
                          <span>{formatKes(r.total_minor)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                <div className="field-label" style={{ marginTop: 16 }}>
                  Ledger ({ledger.length})
                </div>
                <div style={{ maxHeight: 220, overflow: 'auto' }}>
                  {ledger.length === 0 && <div className="muted">No entries yet.</div>}
                  {ledger.map((entry) => (
                    <div key={entry.id} className="receipt-line" style={{ fontSize: 12 }}>
                      <span>
                        {entry.entry_type === 'CREDIT_SALE'
                          ? 'Credit sale'
                          : entry.entry_type === 'PAYMENT'
                            ? `Payment (${entry.payment_method ?? ''})`
                            : 'Adjustment / void'}
                        {entry.reference_code ? ` • ${entry.reference_code}` : ''}
                        <div className="muted" style={{ fontSize: 11 }}>
                          {entry.created_at.slice(0, 16).replace('T', ' ')}
                          {entry.notes ? ` • ${entry.notes}` : ''}
                        </div>
                      </span>
                      <span style={{ color: entry.amount_minor >= 0 ? '#fbbf24' : '#4ade80' }}>
                        {entry.amount_minor >= 0 ? '+' : '−'}
                        {formatKes(Math.abs(entry.amount_minor))}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="muted">Select a customer, or add one on the left.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                              Suppliers Modal                               */
/* -------------------------------------------------------------------------- */

export function SuppliersModal({ onClose }: { onClose: () => void }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [history, setHistory] = useState<SupplierHistory | null>(null);
  const [search, setSearch] = useState('');

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load(query = search, preferId?: string) {
    const list = query.trim()
      ? await window.posApi.searchSuppliers(query)
      : await window.posApi.listSuppliers();
    setSuppliers(list);
    setSelectedId((prev) => {
      const wanted = preferId ?? prev;
      return list.some((s) => s.id === wanted) ? wanted : (list[0]?.id ?? '');
    });
  }

  useEffect(() => {
    load('').catch((err) => setError(err instanceof Error ? err.message : String(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setHistory(null);
      return;
    }
    window.posApi
      .getSupplierHistory(selectedId)
      .then(setHistory)
      .catch(() => setHistory(null));
  }, [selectedId]);

  async function handleCreate() {
    setError('');
    setMessage('');
    if (!name.trim()) {
      setError('Enter the supplier name.');
      return;
    }
    try {
      const created = await window.posApi.createSupplier(
        {
          supplier_code: code.trim() || null,
          name: name.trim(),
          contact_name: contact.trim() || null,
          phone: phone.trim() || null,
          email: email.trim() || null,
          address: address.trim() || null,
        },
        pin.trim()
      );
      setCode('');
      setName('');
      setContact('');
      setPhone('');
      setEmail('');
      setAddress('');
      setPin('');
      setSearch('');
      setMessage(`Supplier ${created.name} added.`);
      await load('', created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const selected = suppliers.find((s) => s.id === selectedId) ?? null;

  function purchaseTotal(p: { lines: { quantity: number; unit_cost_minor: number }[] }) {
    return p.lines.reduce((sum, l) => sum + l.quantity * l.unit_cost_minor, 0);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 920, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Suppliers & Purchases</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 16 }}>
          <div>
            <input
              className="input"
              style={{ marginBottom: 8 }}
              placeholder="Search by name, code, contact or phone"
              value={search}
              onChange={(e) => {
                const v = e.target.value;
                setSearch(v);
                load(v).catch((err) => setError(err instanceof Error ? err.message : String(err)));
              }}
            />
            <div style={{ maxHeight: 300, overflow: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Supplier</th>
                    <th>Contact</th>
                    <th>Phone</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliers.map((s) => (
                    <tr
                      key={s.id}
                      onClick={() => setSelectedId(s.id)}
                      style={{ cursor: 'pointer', background: selectedId === s.id ? '#0f172a' : undefined }}
                    >
                      <td>
                        <strong>{s.name}</strong>
                        {s.supplier_code && <span className="muted" style={{ fontSize: 11 }}> • {s.supplier_code}</span>}
                      </td>
                      <td>{s.contact_name ?? '—'}</td>
                      <td>{s.phone ?? '—'}</td>
                    </tr>
                  ))}
                  {suppliers.length === 0 && (
                    <tr>
                      <td colSpan={3} className="muted">
                        No suppliers found. Add one below.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div style={{ marginTop: 14, borderTop: '1px solid #334155', paddingTop: 10 }}>
              <div className="field-label" style={{ marginTop: 0 }}>Add supplier</div>
              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8 }}>
                  <input className="input" placeholder="Code (optional)" value={code} onChange={(e) => setCode(e.target.value)} />
                  <input className="input" placeholder="Supplier name (required)" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input className="input" placeholder="Contact person" value={contact} onChange={(e) => setContact(e.target.value)} />
                  <input className="input" placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
                <input className="input" placeholder="Email (optional)" value={email} onChange={(e) => setEmail(e.target.value)} />
                <input className="input" placeholder="Address (optional)" value={address} onChange={(e) => setAddress(e.target.value)} />
                <input
                  className="input"
                  type="password"
                  placeholder="Manager PIN (needed to add)"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                />
              </div>
              {error && <div className="error-text">{error}</div>}
              {message && <div style={{ color: '#4ade80', fontSize: 13, marginTop: 6 }}>{message}</div>}
              <button className="btn active" style={{ marginTop: 10 }} onClick={handleCreate}>
                Add Supplier
              </button>
            </div>
          </div>

          <div>
            {selected ? (
              <>
                <div style={{ fontWeight: 700 }}>
                  {selected.name}
                  {selected.supplier_code ? ` (${selected.supplier_code})` : ''}
                </div>
                <div className="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                  {[selected.contact_name, selected.phone, selected.email, selected.address].filter(Boolean).join(' • ') || 'No contact details.'}
                </div>
                {history && (
                  <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
                    Purchases: {history.purchase_count} • Purchased {formatKes(history.total_purchased_minor)} • Received{' '}
                    {formatKes(history.total_received_minor)}
                    {history.last_purchase_at ? ` • Last ${history.last_purchase_at.slice(0, 10)}` : ''}
                  </div>
                )}
                <div className="field-label">Purchase history</div>
                <div style={{ maxHeight: 360, overflow: 'auto' }}>
                  {!history || history.purchases.length === 0 ? (
                    <div className="muted">No purchases for this supplier yet.</div>
                  ) : (
                    history.purchases.map((p) => (
                      <div key={p.purchase.id} className="receipt-line" style={{ fontSize: 12 }}>
                        <span>
                          {p.purchase.reference || p.purchase.id.slice(0, 8)}
                          <div className="muted" style={{ fontSize: 11 }}>
                            {p.purchase.created_at.slice(0, 10)} • {p.purchase.status} • {p.lines.length} line(s)
                          </div>
                        </span>
                        <span>{formatKes(purchaseTotal(p))}</span>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="muted">Select a supplier, or add one on the left.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                               Shift Modal                                  */
/* -------------------------------------------------------------------------- */

export function ShiftModal({
  onClose,
  onClosed,
  signOutMode = false,
  dismissible = true,
}: {
  onClose: () => void;
  onClosed: () => void;
  signOutMode?: boolean;
  dismissible?: boolean;
}) {
  const activeShift = usePosStore((s) => s.activeShift);
  const activeUser = usePosStore((s) => s.activeUser);
  const [report, setReport] = useState<ZReportSummary | null>(null);
  const [counted, setCounted] = useState('');
  const [countedFloat, setCountedFloat] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (activeShift) {
      window.posApi.getZReportPreview(activeShift.id).then(setReport).catch(() => {});
    }
  }, [activeShift]);

  const cashMinor = counted.trim() !== '' ? Math.round(Number(counted) * 100) : null;
  const floatMinor = countedFloat.trim() !== '' ? Math.round(Number(countedFloat) * 100) : null;
  const cashValid = cashMinor !== null && Number.isFinite(cashMinor) && cashMinor >= 0;
  const floatValid = floatMinor !== null && Number.isFinite(floatMinor) && floatMinor >= 0;
  const countsReady = cashValid && floatValid;
  const mismatch = countsReady && floatMinor! > cashMinor!;

  async function handleClose() {
    if (!activeShift || !activeUser || !report || !cashValid || !floatValid || mismatch) return;
    setBusy(true);
    setError('');
    try {
      await window.posApi.closeShift(activeShift.id, activeUser.id, cashMinor!, floatMinor!);
      onClosed();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={dismissible ? onClose : undefined}>
      <div className="modal-card" style={{ width: 580, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>
            {signOutMode ? 'Close Shift & Sign Out' : dismissible ? 'X / Z Report' : 'Close Shift Required'}
          </h2>
          {dismissible && (
            <button className="btn" onClick={onClose}>
              {signOutMode ? 'Cancel' : 'Close'}
            </button>
          )}
        </div>
        {!dismissible && activeShift && (
          <div className="muted" style={{ fontSize: 13 }}>
            This shift was opened by <strong>{activeShift.opened_by_name ?? 'another cashier'}</strong>. Count the cash in
            the drawer and the float to close the shift before you continue.
          </div>
        )}
        {signOutMode && (
          <div className="muted" style={{ fontSize: 13 }}>
            Sign out is allowed only after the shift is closed. Count the cash in the drawer and the float.
          </div>
        )}
        {!report ? (
          <div className="muted">Loading shift report...</div>
        ) : (
          <>
            <div className="report-grid">
              <div><span className="muted">Orders</span><strong>{report.order_count}</strong></div>
              <div><span className="muted">Voids</span><strong>{report.void_count}</strong></div>
              <div><span className="muted">Gross sales</span><strong>{formatKes(report.gross_sales_minor)}</strong></div>
              <div><span className="muted">Discounts</span><strong>{formatKes(report.discount_total_minor)}</strong></div>
              <div><span className="muted">Tax (VAT)</span><strong>{formatKes(report.tax_total_minor)}</strong></div>
              <div><span className="muted">Cash sales</span><strong>{formatKes(report.cash_sales_minor)}</strong></div>
              <div><span className="muted">M-Pesa sales</span><strong>{formatKes(report.mpesa_sales_minor)}</strong></div>
              <div><span className="muted">Card sales</span><strong>{formatKes(report.card_sales_minor)}</strong></div>
              <div><span className="muted">Credit sales</span><strong>{formatKes(report.credit_sales_minor)}</strong></div>
              <div><span className="muted">Debt collected</span><strong>{formatKes(report.debt_collected_minor)}</strong></div>
              <div><span className="muted">Cash refunds</span><strong>-{formatKes(report.cash_refunds_minor)}</strong></div>
              <div><span className="muted">Drawer cash in</span><strong>{formatKes(report.drawer_cash_in_minor)}</strong></div>
              <div><span className="muted">Drawer cash out</span><strong>-{formatKes(report.drawer_cash_out_minor)}</strong></div>
              <div><span className="muted">Expenses (all)</span><strong>{formatKes(report.expenses_total_minor)}</strong></div>
              <div><span className="muted">Cash expenses</span><strong>{formatKes(report.cash_expenses_minor)}</strong></div>
              <div><span className="muted">Opening float</span><strong>{formatKes(report.shift.opening_float_minor)}</strong></div>
              <div><span className="muted">Expected cash</span><strong>{formatKes(report.expected_cash_minor)}</strong></div>
            </div>

            {report.staff_commissions.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className="field-label">Staff Commissions</div>
                {report.staff_commissions.map((c) => (
                  <div key={c.staff_id} className="receipt-line">
                    <span>{c.staff_name} ({c.item_count} lines)</span>
                    <span>{formatKes(c.commission_minor)}</span>
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: 14, borderTop: '1px solid #334155', paddingTop: 10 }}>
              <div className="field-label" style={{ marginTop: 0 }}>Shift end count (required)</div>
              <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
                Count the physical cash in the drawer. The float is the cash kept in the drawer for the next shift.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="field-label" htmlFor="shift-counted-cash">Cash in drawer (KES)</label>
                  <input
                    id="shift-counted-cash"
                    className="input"
                    inputMode="decimal"
                    placeholder="Total drawer cash"
                    value={counted}
                    onChange={(e) => {
                      setCounted(e.target.value);
                      setError('');
                    }}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="shift-counted-float">Float counted (KES)</label>
                  <input
                    id="shift-counted-float"
                    className="input"
                    inputMode="decimal"
                    placeholder="Float kept in drawer"
                    value={countedFloat}
                    onChange={(e) => {
                      setCountedFloat(e.target.value);
                      setError('');
                    }}
                  />
                </div>
              </div>
              {cashValid && (
                <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                  Drawer variance:{' '}
                  <strong style={{ color: cashMinor! - report.expected_cash_minor === 0 ? '#4ade80' : '#fbbf24' }}>
                    {formatKes(cashMinor! - report.expected_cash_minor)}
                  </strong>
                </div>
              )}
              {floatValid && (
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                  Float variance:{' '}
                  <strong
                    style={{
                      color: floatMinor! - report.shift.opening_float_minor === 0 ? '#4ade80' : '#fbbf24',
                    }}
                  >
                    {formatKes(floatMinor! - report.shift.opening_float_minor)}
                  </strong>
                </div>
              )}
              {mismatch && (
                <div className="error-text">Float count cannot be more than the cash counted in the drawer.</div>
              )}
              {error && <div className="error-text">{error}</div>}
              <button
                className="btn danger"
                style={{ marginTop: 10 }}
                onClick={handleClose}
                disabled={busy || !countsReady || mismatch}
              >
                {busy ? 'Closing...' : signOutMode ? 'Close Shift & Sign Out' : 'Close Shift (Z-Report)'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                          Shift Handover Gate                               */
/* -------------------------------------------------------------------------- */

export function ShiftHandoverGate() {
  const activeShift = usePosStore((s) => s.activeShift);
  const refreshCatalogAndHeld = usePosStore((s) => s.refreshCatalogAndHeld);
  if (!activeShift) return null;

  return (
    <ShiftModal
      dismissible={false}
      onClose={() => {}}
      onClosed={() => {
        void refreshCatalogAndHeld();
      }}
    />
  );
}

/* -------------------------------------------------------------------------- */
/*                             Settings Modal                                 */
/* -------------------------------------------------------------------------- */

type PrinterKind = 'receipt' | 'kitchen' | 'bar';
type SettingsTab = PrinterKind | 'sync' | 'tax' | 'terminal' | 'local' | 'business' | 'payments' | 'audit';

function PrinterSettingsPane({
  kind,
  title,
  hint,
  config,
  onChange,
  onSave,
}: {
  kind: PrinterKind;
  title: string;
  hint: string;
  config: PrinterTargetConfig;
  onChange: (next: PrinterTargetConfig) => void;
  onSave: () => void;
}) {
  const id = (name: string) => `printer-${kind}-${name}`;

  return (
    <div className="card" style={{ margin: 0 }}>
      <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>{title}</h3>
      <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>{hint}</p>
      <label className="field-label" htmlFor={id('mode')}>Printer mode</label>
      <select
        id={id('mode')}
        className="input"
        value={config.mode}
        onChange={(e) => onChange({ ...config, mode: e.target.value as PrinterMode })}
      >
        <option value="OS">System printer (default)</option>
        <option value="ESC_POS_LAN">ESC/POS network printer (LAN)</option>
        <option value="ESC_POS_SERIAL">ESC/POS serial printer (COM)</option>
      </select>

      {config.mode === 'ESC_POS_LAN' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 8, marginTop: 8 }}>
          <div>
            <label className="field-label" htmlFor={id('host')}>Printer IP address</label>
            <input
              id={id('host')}
              className="input"
              value={config.host}
              placeholder="192.168.1.200"
              onChange={(e) => onChange({ ...config, host: e.target.value })}
            />
          </div>
          <div>
            <label className="field-label" htmlFor={id('port')}>Port</label>
            <input
              id={id('port')}
              className="input"
              inputMode="numeric"
              value={config.port > 0 ? config.port : ''}
              placeholder="9100"
              onChange={(e) => {
                const next = Math.round(Number(e.target.value));
                onChange({ ...config, port: e.target.value === '' || !Number.isFinite(next) ? 0 : next });
              }}
            />
          </div>
        </div>
      )}

      {config.mode === 'ESC_POS_SERIAL' && (
        <>
          <label className="field-label" htmlFor={id('serial')}>Serial port</label>
          <input
            id={id('serial')}
            className="input"
            value={config.serial_path}
            placeholder="COM3"
            onChange={(e) => onChange({ ...config, serial_path: e.target.value })}
          />
        </>
      )}

      {config.mode !== 'OS' && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: kind === 'receipt' ? '1fr 1fr' : '1fr',
            gap: 8,
            marginTop: 8,
          }}
        >
          <div>
            <label className="field-label" htmlFor={id('paper')}>Paper width</label>
            <select
              id={id('paper')}
              className="input"
              value={config.paper_width}
              onChange={(e) => onChange({ ...config, paper_width: Number(e.target.value) === 32 ? 32 : 42 })}
            >
              <option value={42}>80 mm (42 columns)</option>
              <option value={32}>58 mm (32 columns)</option>
            </select>
          </div>
          {kind === 'receipt' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginTop: 22 }}>
              <input
                type="checkbox"
                checked={config.drawer_kick}
                onChange={(e) => onChange({ ...config, drawer_kick: e.target.checked })}
              />
              Open cash drawer after sale receipt
            </label>
          )}
        </div>
      )}

      <button className="btn small" style={{ marginTop: 10 }} onClick={onSave}>
        Save {kind} printer
      </button>
    </div>
  );
}

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const profile = usePosStore((s) => s.profile);
  const [printers, setPrinters] = useState<PrinterConfig | null>(null);
  const [syncCfg, setSyncCfg] = useState<SyncConfig | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [remoteStatus, setRemoteStatus] = useState<RemoteServicesStatus | null>(null);
  const [vatRegistered, setVatRegistered] = useState(true);
  const [defaultTaxMode, setDefaultTaxMode] = useState<TaxMode>('INCLUSIVE');
  const [defaultVatRateBps, setDefaultVatRateBps] = useState(1600);
  const [terminalName, setTerminalName] = useState('TILL-01');
  const [bizName, setBizName] = useState('');
  const [bizBranch, setBizBranch] = useState('');
  const [bizPhone, setBizPhone] = useState('');
  const [bizTaxPin, setBizTaxPin] = useState('');
  const [bizCurrency, setBizCurrency] = useState('KES');
  const [bizHeader, setBizHeader] = useState('');
  const [bizFooter, setBizFooter] = useState('');
  const [bizCaps, setBizCaps] = useState<BusinessCapability[]>([]);
  const { askManagerPin, pinDialog } = useManagerPin();
  const [localCfg, setLocalCfg] = useState<LocalServerConfig | null>(null);
  const [localStatus, setLocalStatus] = useState<LocalServerStatus | null>(null);
  const [localClient, setLocalClient] = useState<LocalClientConfig | null>(null);
  const [localTerminals, setLocalTerminals] = useState<RegisteredTerminal[]>([]);
  const [backupStatus, setBackupStatus] = useState<BackupStatus | null>(null);
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [phUsername, setPhUsername] = useState('');
  const [phPassword, setPhPassword] = useState('');
  const [phChannelId, setPhChannelId] = useState('');
  const [phCallbackUrl, setPhCallbackUrl] = useState('');
  const [phEnabled, setPhEnabled] = useState(false);
  const [clientUrl, setClientUrl] = useState('');
  const [clientBusinessId, setClientBusinessId] = useState('');
  const [clientPairingCode, setClientPairingCode] = useState('');
  const [tab, setTab] = useState<SettingsTab>('receipt');
  const [message, setMessage] = useState('');
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);

  useEffect(() => {
    window.posApi.getPayHeroConfig().then((c) => {
      setPhUsername(c.username);
      setPhPassword(c.password);
      setPhChannelId(String(c.channelId || ''));
      setPhCallbackUrl(c.callbackUrl);
      setPhEnabled(c.enabled);
    }).catch(() => {});
  }, []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadStatus() {
    try {
      const [nextStatus, nextRemote] = await Promise.all([
        window.posApi.getSyncStatus(),
        window.posApi.getRemoteServicesStatus(),
      ]);
      setStatus(nextStatus);
      setRemoteStatus(nextRemote);
    } catch {
      // Status reloads on the next open or action.
    }
  }

  useEffect(() => {
    if (profile?.feature_flags) {
      setVatRegistered(profile.feature_flags.vatRegistered ?? true);
      setDefaultTaxMode(profile.feature_flags.defaultTaxMode ?? 'INCLUSIVE');
      setDefaultVatRateBps(profile.feature_flags.defaultVatRateBps ?? 1600);
    }
    if (profile) {
      setBizName(profile.business_name ?? '');
      setBizBranch(profile.branch_name ?? '');
      setBizPhone(profile.phone ?? '');
      setBizTaxPin(profile.tax_pin ?? '');
      setBizCurrency(profile.currency_code ?? 'KES');
      setBizHeader(profile.receipt_header ?? '');
      setBizFooter(profile.receipt_footer ?? '');
      setBizCaps((profile.capabilities ?? []) as BusinessCapability[]);
    }
  }, [profile]);

  useEffect(() => {
    let active = true;
    Promise.all([window.posApi.getPrinterConfig(), window.posApi.getSyncConfig(), window.posApi.getTerminalName()])
      .then(([p, s, t]) => {
        if (!active) return;
        setPrinters(p);
        setSyncCfg(s);
        setTerminalName(t);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    void loadStatus();
    return () => {
      active = false;
    };
  }, []);

  async function loadLocal() {
    try {
      const [cfg, nextStatus, terminals, clientCfg, nextBackupStatus, nextBackups] = await Promise.all([
        window.posApi.getLocalServerConfig(),
        window.posApi.getLocalServerStatus(),
        window.posApi.listRegisteredTerminals(),
        window.posApi.getLocalClientConfig(),
        window.posApi.getBackupStatus(),
        window.posApi.listBackups(),
      ]);
      setLocalCfg(cfg);
      setLocalStatus(nextStatus);
      setLocalTerminals(terminals);
      setLocalClient(clientCfg);
      setBackupStatus(nextBackupStatus);
      setBackups(nextBackups);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function selectTab(next: SettingsTab) {
    setTab(next);
    setMessage('');
    setError('');
    if (next === 'local') void loadLocal();
    if (next === 'audit') {
      window.posApi.listAuditLog(200).then(setAuditLog).catch((err) => setError(err instanceof Error ? err.message : String(err)));
    }
  }

  async function saveLocalServer() {
    if (!localCfg) return;
    setMessage('');
    setError('');
    const managerPin = await askManagerPin('Manager PIN required to change business server settings');
    if (!managerPin) return;
    try {
      const saved = await window.posApi.setLocalServerConfig(localCfg, managerPin);
      setLocalCfg(saved);
      const nextStatus = await window.posApi.getLocalServerStatus();
      setLocalStatus(nextStatus);
      setLocalTerminals(await window.posApi.listRegisteredTerminals());
      if (nextStatus.last_error) {
        setError(`Saved, but the server did not start: ${nextStatus.last_error}`);
      } else {
        setMessage(saved.enabled ? 'Business server settings saved. The server is running.' : 'Business server is off.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function regeneratePairingCode() {
    setMessage('');
    setError('');
    const managerPin = await askManagerPin('Manager PIN required to change the pairing code');
    if (!managerPin) return;
    try {
      setLocalStatus(await window.posApi.regenerateLocalServerPairingCode(managerPin));
      setMessage('New pairing code saved. Old codes no longer work.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function revokeTerminal(terminalId: string, name: string) {
    setMessage('');
    setError('');
    const managerPin = await askManagerPin(`Manager PIN required to revoke ${name}`);
    if (!managerPin) return;
    try {
      setLocalTerminals(await window.posApi.revokeBusinessTerminal(terminalId, managerPin));
      await loadLocal();
      setMessage(`${name} can no longer connect.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function backupNow() {
    setMessage('');
    setError('');
    setBusy(true);
    try {
      const result = await window.posApi.createBackup();
      await loadLocal();
      setMessage(`Backup saved and verified: ${result.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function restoreBackup(backupPath: string, filename: string) {
    setMessage('');
    setError('');
    const managerPin = await askManagerPin(`Manager PIN required to restore ${filename}`);
    if (!managerPin) return;
    const confirmed = window.confirm(
      `Restore ${filename}? This replaces the current business data. A safety backup of the current data is made first.`
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await window.posApi.restoreBackup(backupPath, managerPin);
      await loadLocal();
      setMessage(
        `Backup restored from ${result.backup_filename}. Safety copy: ${result.safety_backup_filename}. Close and open the app again to load all data.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveClientRouting(enabled: boolean) {
    setMessage('');
    setError('');
    try {
      const saved = await window.posApi.setLocalClientRouting(enabled);
      setLocalClient(saved);
      setMessage(
        saved.route_transactions
          ? 'This till now sends transactions to the business server.'
          : 'This till saves transactions in its own database again.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function registerClient() {
    setMessage('');
    setError('');
    try {
      const result = await window.posApi.registerWithLocalServer({
        url: clientUrl,
        business_id: clientBusinessId,
        pairing_code: clientPairingCode,
        terminal_name: terminalName,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setMessage(result.message);
      setClientPairingCode('');
      await loadLocal();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function testConnection() {
    setMessage('');
    setError('');
    try {
      const result = await window.posApi.testLocalServerConnection({
        url: clientUrl.trim() || undefined,
        business_id: clientBusinessId.trim() || undefined,
      });
      if (result.ok) setMessage(result.message);
      else setError(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function updatePrinter(kind: PrinterKind, next: PrinterTargetConfig) {
    setPrinters((prev) => (prev ? { ...prev, [kind]: next } : prev));
  }

  async function savePrinter(kind: PrinterKind) {
    if (!printers) return;
    setMessage('');
    setError('');
    try {
      const saved = await window.posApi.setPrinterConfig(printers);
      setPrinters(saved);
      setMessage(`${kind[0].toUpperCase()}${kind.slice(1)} printer settings saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveTax() {
    setMessage('');
    setError('');
    const managerPin = await askManagerPin('Manager PIN required to change tax settings');
    if (!managerPin) return;
    try {
      await usePosStore.getState().setVatConfig(vatRegistered, defaultTaxMode, defaultVatRateBps, managerPin);
      setMessage('Tax settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveBusinessProfile() {
    setMessage('');
    setError('');
    const managerPin = await askManagerPin('Manager PIN required to change the business profile');
    if (!managerPin) return;
    try {
      const saved = await window.posApi.updateBusinessProfile(
        {
          business_name: bizName,
          branch_name: bizBranch,
          phone: bizPhone,
          tax_pin: bizTaxPin,
          currency_code: bizCurrency,
          receipt_header: bizHeader,
          receipt_footer: bizFooter,
          capabilities: bizCaps,
        },
        managerPin
      );
      await usePosStore.getState().bootstrap();
      setBizName(saved.business_name);
      setBizBranch(saved.branch_name);
      setBizPhone(saved.phone);
      setBizTaxPin(saved.tax_pin);
      setBizCurrency(saved.currency_code);
      setBizHeader(saved.receipt_header);
      setBizFooter(saved.receipt_footer);
      setBizCaps(saved.capabilities as BusinessCapability[]);
      setMessage('Business profile saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveTerminalName() {
    setMessage('');
    setError('');
    try {
      const saved = await window.posApi.setTerminalName(terminalName);
      setTerminalName(saved);
      setMessage(`Terminal name saved: ${saved}. New shifts and sync will use it.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function plainError(err: unknown): string {
    const message = err instanceof Error ? err.message : String(err);
    return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  }

  async function saveSync() {
    if (!syncCfg) return;
    setMessage('');
    setError('');
    try {
      const saved = await window.posApi.setSyncConfig(syncCfg);
      setSyncCfg(saved);
      setMessage('Sync settings saved.');
      await loadStatus();
    } catch (err) {
      setError(plainError(err));
    }
  }

  async function runSync() {
    if (!syncCfg) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await window.posApi.setSyncConfig(syncCfg);
      const next = await window.posApi.syncNow();
      setStatus(next);
      await usePosStore.getState().refreshCatalogAndHeld();
      const problem = next.last_error ?? next.last_pull_error;
      setMessage(problem ? `Sync failed: ${problem}` : 'Sync finished.');
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  }

  async function retryFailed() {
    if (!syncCfg) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await window.posApi.setSyncConfig(syncCfg);
      const next = await window.posApi.retryFailedSync();
      setStatus(next);
      setMessage(next.last_error ? `Sync failed: ${next.last_error}` : 'Failed events retried.');
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  }

  const tabs: Array<[SettingsTab, string]> = [
    ['receipt', 'Receipt printer'],
    ['kitchen', 'Kitchen printer'],
    ['bar', 'Bar printer'],
    ['business', 'Business profile'],
    ['tax', 'VAT & Tax'],
    ['terminal', 'Terminal'],
    ['local', 'Business server'],
    ['sync', 'Remote services'],
    ['payments', 'Payments'],
    ['audit', 'Audit log'],
  ];

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 640, maxWidth: '95vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Settings</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        {!printers || !syncCfg ? (
          <div className="muted">Loading settings...</div>
        ) : (
          <>
            <div className="cat-tabs">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  className={`chip ${tab === key ? 'chip-active' : ''}`}
                  onClick={() => selectTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === 'receipt' && (
              <PrinterSettingsPane
                kind="receipt"
                title="Receipt printer"
                hint="Prints sale receipts and reprints. The cash drawer kick uses this printer."
                config={printers.receipt}
                onChange={(next) => updatePrinter('receipt', next)}
                onSave={() => savePrinter('receipt')}
              />
            )}
            {tab === 'kitchen' && (
              <PrinterSettingsPane
                kind="kitchen"
                title="Kitchen printer"
                hint="Prints tickets for items routed to KITCHEN."
                config={printers.kitchen}
                onChange={(next) => updatePrinter('kitchen', next)}
                onSave={() => savePrinter('kitchen')}
              />
            )}
            {tab === 'bar' && (
              <PrinterSettingsPane
                kind="bar"
                title="Bar printer"
                hint="Prints tickets for items routed to BAR."
                config={printers.bar}
                onChange={(next) => updatePrinter('bar', next)}
                onSave={() => savePrinter('bar')}
              />
            )}
            {tab === 'business' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Business profile</h3>
                <label className="field-label" htmlFor="biz-name">Business name</label>
                <input id="biz-name" className="input" value={bizName} onChange={(e) => setBizName(e.target.value)} />
                <label className="field-label" htmlFor="biz-branch">Branch name</label>
                <input id="biz-branch" className="input" value={bizBranch} onChange={(e) => setBizBranch(e.target.value)} />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div>
                    <label className="field-label" htmlFor="biz-phone">Phone</label>
                    <input id="biz-phone" className="input" value={bizPhone} onChange={(e) => setBizPhone(e.target.value)} />
                  </div>
                  <div>
                    <label className="field-label" htmlFor="biz-tax-pin">KRA PIN</label>
                    <input id="biz-tax-pin" className="input" value={bizTaxPin} onChange={(e) => setBizTaxPin(e.target.value)} />
                  </div>
                </div>
                <label className="field-label" htmlFor="biz-currency" style={{ marginTop: 8 }}>Currency code (3 letters)</label>
                <input
                  id="biz-currency"
                  className="input"
                  style={{ width: 120 }}
                  value={bizCurrency}
                  maxLength={3}
                  onChange={(e) => setBizCurrency(e.target.value.toUpperCase())}
                />
                <label className="field-label" htmlFor="biz-header" style={{ marginTop: 8 }}>Receipt header line</label>
                <input id="biz-header" className="input" value={bizHeader} onChange={(e) => setBizHeader(e.target.value)} />
                <label className="field-label" htmlFor="biz-footer" style={{ marginTop: 8 }}>Receipt footer line</label>
                <input id="biz-footer" className="input" value={bizFooter} onChange={(e) => setBizFooter(e.target.value)} />
                <label className="field-label" style={{ marginTop: 8 }}>Business capabilities</label>
                <p className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>
                  Turn a capability on or off. Disabling keeps existing data but hides its workflows.
                </p>
                <div style={{ display: 'grid', gap: 6 }}>
                  {CAPABILITY_REGISTRY.map((def) => {
                    const checked = bizCaps.includes(def.id);
                    const deps = capabilityDependencies(def.id);
                    const missingDeps = deps.filter((dep) => !bizCaps.includes(dep));
                    const canToggleOn = missingDeps.length === 0;
                    return (
                      <label key={def.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && !canToggleOn}
                          onChange={(e) =>
                            setBizCaps((prev) =>
                              e.target.checked ? [...prev, def.id] : prev.filter((c) => c !== def.id)
                            )
                          }
                        />
                        <span>
                          <strong>{capabilityLabel(def.id)}</strong>
                          <span className="muted" style={{ marginLeft: 6, fontSize: 12 }}>
                            {capabilityDescription(def.id)}
                          </span>
                          {deps.length > 0 && (
                            <span className="muted" style={{ display: 'block', fontSize: 11, marginTop: 2 }}>
                              Requires: {deps.join(', ')}
                              {!canToggleOn && !checked ? ` (enable ${missingDeps.join(', ')} first)` : ''}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <div style={{ marginTop: 10 }}>
                  <button className="btn small active" onClick={saveBusinessProfile}>
                    Save business profile
                  </button>
                </div>
              </div>
            )}
            {tab === 'payments' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>PayHero M-Pesa</h3>
                <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
                  Configure PayHero to send M-Pesa STK push prompts. Sales are recorded only after a confirmed payment.
                  The callback URL must be a public HTTPS address that PayHero can reach; on a single till without a public address, polling is used instead.
                </p>
                <label className="field-label">Enabled</label>
                <input type="checkbox" checked={phEnabled} onChange={(e) => setPhEnabled(e.target.checked)} />
                <label className="field-label">API username</label>
                <input className="input" value={phUsername} onChange={(e) => setPhUsername(e.target.value)} />
                <label className="field-label">API password</label>
                <input className="input" type="password" value={phPassword} onChange={(e) => setPhPassword(e.target.value)} placeholder="Leave blank to keep the existing password" />
                <label className="field-label">Channel ID</label>
                <input className="input" value={phChannelId} onChange={(e) => setPhChannelId(e.target.value)} />
                <label className="field-label">Callback URL (public HTTPS)</label>
                <input className="input" value={phCallbackUrl} onChange={(e) => setPhCallbackUrl(e.target.value)} placeholder="https://your-domain/payhero/callback" />
                <div style={{ marginTop: 10 }}>
                  <button
                    className="btn active"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      setMessage('');
                      try {
                        const pin = (await askManagerPin('Manager PIN required to change PayHero settings')) || '';
                        const saved = await window.posApi.savePayHeroConfig(
                          {
                            username: phUsername,
                            password: phPassword,
                            channelId: Number(phChannelId) || 0,
                            callbackUrl: phCallbackUrl,
                            enabled: phEnabled,
                          },
                          pin
                        );
                        setPhUsername(saved.username);
                        setPhPassword(saved.password);
                        setPhChannelId(String(saved.channelId || ''));
                        setPhCallbackUrl(saved.callbackUrl);
                        setPhEnabled(saved.enabled);
                        setMessage('PayHero settings saved.');
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Save
                  </button>
                </div>
              </div>
            )}
            {tab === 'audit' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Audit log</h3>
                <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
                  Recent manager actions on this till.
                </p>
                <button className="btn small" onClick={() => window.posApi.listAuditLog(200).then(setAuditLog).catch((err) => setError(err instanceof Error ? err.message : String(err)))}>
                  Refresh
                </button>
                <div style={{ maxHeight: 360, overflow: 'auto', marginTop: 10 }}>
                  {auditLog.length === 0 ? (
                    <div className="muted">No audit entries yet.</div>
                  ) : (
                    <table style={{ width: '100%', fontSize: 12 }}>
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Who</th>
                          <th>Action</th>
                          <th>Entity</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditLog.map((e) => (
                          <tr key={e.id}>
                            <td>{new Date(e.created_at).toLocaleString()}</td>
                            <td>{e.actor_name || e.actor_user_id || '—'}</td>
                            <td>{e.action}</td>
                            <td>{e.entity_type ? `${e.entity_type}${e.entity_id ? ' ' + e.entity_id.slice(0, 8) : ''}` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
            {tab === 'tax' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>VAT & Tax</h3>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={vatRegistered}
                    onChange={(e) => setVatRegistered(e.target.checked)}
                  />
                  Business is VAT registered (charge VAT)
                </label>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>
                  Turn this off for businesses below the VAT threshold. VAT will not be charged.
                </p>
                <label className="field-label" htmlFor="tax-mode">Tax mode</label>
                <select
                  id="tax-mode"
                  className="input"
                  value={defaultTaxMode}
                  onChange={(e) => setDefaultTaxMode(e.target.value as TaxMode)}
                >
                  <option value="INCLUSIVE">VAT inclusive (prices include VAT)</option>
                  <option value="EXCLUSIVE">VAT exclusive (VAT added on top)</option>
                </select>
                <label className="field-label" htmlFor="vat-rate" style={{ marginTop: 8 }}>
                  Default VAT rate (basis points, e.g. 1600 = 16%)
                </label>
                <input
                  id="vat-rate"
                  className="input"
                  inputMode="numeric"
                  value={defaultVatRateBps}
                  onChange={(e) => {
                    const next = Math.round(Number(e.target.value));
                    setDefaultVatRateBps(Number.isFinite(next) ? next : 0);
                  }}
                />
                <div style={{ marginTop: 10 }}>
                  <button className="btn small active" onClick={saveTax}>
                    Save tax settings
                  </button>
                </div>
              </div>
            )}
            {tab === 'terminal' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Terminal</h3>
                <label className="field-label" htmlFor="terminal-name">
                  Terminal name
                </label>
                <input
                  id="terminal-name"
                  className="input"
                  value={terminalName}
                  placeholder="TILL-01"
                  onChange={(e) => setTerminalName(e.target.value)}
                />
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>
                  Give each till a different name, for example TILL-01 and TILL-02. The owner portal uses this name to
                  show which user is logged in at each till. New shifts, pushes and presence updates use the saved name.
                </p>
                <button className="btn small active" onClick={saveTerminalName}>
                  Save terminal name
                </button>
              </div>
            )}
            {tab === 'local' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Business server (LAN)</h3>
                <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
                  Use one computer as the local business server. Other tills on the same network connect to it. This is
                  optional. Local sales work without this server and without internet.
                </p>
                {!localCfg || !localStatus ? (
                  <div className="muted">Loading business server settings...</div>
                ) : (
                  <>
                    <label htmlFor="local-enabled" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <input
                        id="local-enabled"
                        type="checkbox"
                        checked={localCfg.enabled}
                        onChange={(e) => setLocalCfg({ ...localCfg, enabled: e.target.checked })}
                      />
                      Run the business server on this computer
                    </label>
                    <label className="field-label" htmlFor="local-host">
                      Bind address
                    </label>
                    <input
                      id="local-host"
                      className="input"
                      value={localCfg.host}
                      placeholder="0.0.0.0"
                      onChange={(e) => setLocalCfg({ ...localCfg, host: e.target.value })}
                    />
                    <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>
                      0.0.0.0 lets other devices on the local network connect. 127.0.0.1 allows this computer only.
                    </p>
                    <label className="field-label" htmlFor="local-port">
                      Port
                    </label>
                    <input
                      id="local-port"
                      className="input"
                      value={localCfg.port}
                      inputMode="numeric"
                      onChange={(e) => {
                        const next = Math.round(Number(e.target.value));
                        setLocalCfg({ ...localCfg, port: Number.isFinite(next) ? next : localCfg.port });
                      }}
                    />
                    <label
                      htmlFor="local-enforce-stock"
                      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginTop: 10 }}
                    >
                      <input
                        id="local-enforce-stock"
                        type="checkbox"
                        checked={localCfg.enforce_stock}
                        onChange={(e) => setLocalCfg({ ...localCfg, enforce_stock: e.target.checked })}
                      />
                      Block sales when stock is not enough
                    </label>
                    <div style={{ marginTop: 10 }}>
                      <button className="btn small active" onClick={saveLocalServer}>
                        Save server settings
                      </button>
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
                      Status: {localStatus.running ? 'Running' : 'Stopped'}.
                      {localStatus.last_error ? ` Error: ${localStatus.last_error}` : ''}
                    </div>
                    {localStatus.running && localStatus.urls.length > 0 && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        Server addresses: {localStatus.urls.join(', ')}
                      </div>
                    )}
                    <div className="muted" style={{ fontSize: 12 }}>
                      Business ID: {localStatus.business_id} | Pairing code: {localStatus.pairing_code}
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <button className="btn small" onClick={regeneratePairingCode}>
                        New pairing code
                      </button>
                    </div>
                    <p className="muted" style={{ fontSize: 12, margin: '8px 0 10px' }}>
                      A new terminal needs the server address, the business ID and this pairing code. Keep the code
                      private. A new code stops old codes from working.
                    </p>
                    {localTerminals.length > 0 && (
                      <div style={{ marginBottom: 10 }}>
                        {localTerminals.map((t) => (
                          <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                            <span>
                              {t.terminal_name} - {t.is_active ? 'active' : 'revoked'}
                              {t.last_seen_at ? `, last seen ${t.last_seen_at.replace('T', ' ').slice(0, 19)}` : ''}
                            </span>
                            {t.is_active === 1 && (
                              <button className="btn small" onClick={() => revokeTerminal(t.id, t.terminal_name)}>
                                Revoke
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    <h3 style={{ margin: '12px 0 8px', fontSize: 15 }}>Backups</h3>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {backupStatus?.last_success_at
                        ? `Last verified backup: ${backupStatus.last_success_at.replace('T', ' ').slice(0, 19)} (${backupStatus.last_backup_filename}).`
                        : 'No verified backup yet.'}
                      {backupStatus?.last_error ? ` Last error: ${backupStatus.last_error}` : ''}
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <button className="btn small active" onClick={() => void backupNow()} disabled={busy}>
                        Back up now
                      </button>
                    </div>
                    {backups.length > 0 && (
                      <div style={{ marginTop: 8 }}>
                        {backups.slice(0, 5).map((b) => (
                          <div key={b.path} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                            <span>
                              {b.filename} - {Math.max(1, Math.round(b.size_bytes / 1024))} KB,{' '}
                              {b.modified_at.replace('T', ' ').slice(0, 19)}
                              {b.kind === 'pre-restore' ? ' (safety copy)' : ''}
                            </span>
                            <button
                              className="btn small"
                              onClick={() => void restoreBackup(b.path, b.filename)}
                              disabled={busy}
                            >
                              Restore
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>
                      Backups are saved in {backupStatus?.backup_dir ?? 'the backups folder'}. A backup is checked before
                      it is reported as saved. Restore replaces the business data and needs a Manager PIN. A safety copy
                      of the current data is made before a restore.
                    </p>
                    <h3 style={{ margin: '12px 0 8px', fontSize: 15 }}>Connect this till to a business server</h3>
                    <label className="field-label" htmlFor="client-url">
                      Business server URL
                    </label>
                    <input
                      id="client-url"
                      className="input"
                      placeholder="http://192.168.1.10:8788"
                      value={clientUrl}
                      onChange={(e) => setClientUrl(e.target.value)}
                    />
                    <label className="field-label" htmlFor="client-business">
                      Business ID
                    </label>
                    <input
                      id="client-business"
                      className="input"
                      value={clientBusinessId}
                      onChange={(e) => setClientBusinessId(e.target.value)}
                    />
                    <label className="field-label" htmlFor="client-code">
                      Pairing code
                    </label>
                    <input
                      id="client-code"
                      className="input"
                      value={clientPairingCode}
                      onChange={(e) => setClientPairingCode(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                      <button className="btn small active" onClick={registerClient}>
                        Register this terminal
                      </button>
                      <button className="btn small" onClick={testConnection}>
                        Test connection
                      </button>
                    </div>
                    {localClient?.registered && (
                      <>
                        <label
                          htmlFor="client-routing"
                          style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginTop: 10 }}
                        >
                          <input
                            id="client-routing"
                            type="checkbox"
                            checked={localClient.route_transactions}
                            onChange={(e) => void saveClientRouting(e.target.checked)}
                          />
                          Send sales, returns, stock, customer payments and shifts to this server
                        </label>
                        <p className="muted" style={{ fontSize: 12, margin: '6px 0 10px' }}>
                          Connected as {localClient.terminal_name} to {localClient.url}. This till must use the same users,
                          items and customers as the business server.
                        </p>
                      </>
                    )}
                  </>
                )}
              </div>
            )}
            {tab === 'sync' && (
              <div className="card" style={{ margin: 0 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>Remote services (optional)</h3>
                <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
                  Remote services send data off this computer. They are off by default. Local sales, refunds and reports
                  work without them and do not wait for them. The local business server on your network is separate and
                  is set up in the Business server tab.
                </p>
                {remoteStatus && (
                  <div style={{ marginBottom: 12 }}>
                    {remoteStatus.features.map((f) => (
                      <div key={f.id} style={{ fontSize: 12, marginBottom: 4 }}>
                        <strong>{f.label}</strong>: {f.state_label}. <span className="muted">{f.purpose}</span>
                      </div>
                    ))}
                    <div className="muted" style={{ fontSize: 12 }}>
                      {remoteStatus.note}
                    </div>
                  </div>
                )}
                <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Cloud sync</h4>
                <label htmlFor="sync-enabled" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input
                    id="sync-enabled"
                    type="checkbox"
                    checked={syncCfg.enabled}
                    onChange={(e) => setSyncCfg({ ...syncCfg, enabled: e.target.checked })}
                  />
                  Enable cloud sync (send data to the remote server)
                </label>
                <label className="field-label" htmlFor="sync-url">Remote service URL</label>
                <input
                  id="sync-url"
                  className="input"
                  placeholder="https://pos.example.com"
                  value={syncCfg.url}
                  onChange={(e) => setSyncCfg({ ...syncCfg, url: e.target.value })}
                />
                <label className="field-label" htmlFor="sync-token">Access token</label>
                <input
                  id="sync-token"
                  className="input"
                  type="password"
                  value={syncCfg.token}
                  onChange={(e) => setSyncCfg({ ...syncCfg, token: e.target.value })}
                />
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
                  When off, the till keeps events in its local queue and sends nothing. A server on the internet must use
                  https://. Any server on the network needs an access token. The token is not shown in status or logs.
                </p>
                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button className="btn small" onClick={saveSync}>
                    Save sync
                  </button>
                  <button
                    className="btn small active"
                    onClick={runSync}
                    disabled={busy || !syncCfg.enabled || !syncCfg.url.trim()}
                  >
                    {busy ? 'Syncing...' : 'Sync now'}
                  </button>
                  {status && status.dead_letter > 0 && (
                    <button
                      className="btn small"
                      onClick={retryFailed}
                      disabled={busy || !syncCfg.enabled || !syncCfg.url.trim()}
                    >
                      Retry failed ({status.dead_letter})
                    </button>
                  )}
                </div>
                {status && (
                  <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
                    Queue: {status.pending} pending, {status.in_flight} sending, {status.synced} synced, {status.dead_letter} failed.
                    {status.last_success_at ? ` Last push: ${status.last_success_at.replace('T', ' ').slice(0, 19)}.` : ''}
                    {status.last_pull_at ? ` Last pull: ${status.last_pull_at.replace('T', ' ').slice(0, 19)}.` : ''}
                    {status.last_error ? ` Push error: ${status.last_error}` : ''}
                    {status.last_pull_error ? ` Pull error: ${status.last_pull_error}` : ''}
                    {status.stock_conflicts > 0
                      ? ` ${status.stock_conflicts} stock conflict(s) on the server need review.`
                      : ''}
                  </div>
                )}
              </div>
            )}

            {message && <div style={{ color: '#4ade80', fontSize: 13 }}>{message}</div>}
            {error && <div className="error-text">{error}</div>}
          </>
        )}
      </div>
      {pinDialog}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                              Stocktake Modal                                */
/* -------------------------------------------------------------------------- */

export function StocktakeModal({ onClose }: { onClose: () => void }) {
  const activeUser = usePosStore((s) => s.activeUser);
  const refreshCatalogAndHeld = usePosStore((s) => s.refreshCatalogAndHeld);
  const [session, setSession] = useState<any | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [managerPin, setManagerPin] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function start() {
    if (!activeUser) return;
    setError('');
    setMessage('');
    setLoading(true);
    try {
      const detail = await window.posApi.startStocktake({ user_id: activeUser.id });
      setSession(detail);
      const initial: Record<string, string> = {};
      for (const l of detail.lines) initial[l.item_id] = String(l.system_qty);
      setCounts(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function recordCount(itemId: string) {
    if (!session || !activeUser) return;
    setError('');
    try {
      const detail = await window.posApi.recordStocktakeCount({
        session_id: session.session.id,
        item_id: itemId,
        counted_qty: Number(counts[itemId] ?? 0),
        user_id: activeUser.id,
      });
      setSession(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function finalise() {
    if (!session || !activeUser) return;
    setError('');
    setMessage('');
    try {
      const detail = await window.posApi.finaliseStocktake({
        session_id: session.session.id,
        user_id: activeUser.id,
        manager_pin: managerPin.trim(),
      });
      setSession(detail);
      setMessage('Stocktake finalised.');
      await refreshCatalogAndHeld();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function cancel() {
    if (!session) return;
    try {
      const detail = await window.posApi.cancelStocktake(session.session.id, activeUser?.id);
      setSession(detail);
      setMessage('Stocktake cancelled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 900, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Stocktake</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        {error && <div style={{ color: 'crimson', marginBottom: 8 }}>{error}</div>}
        {message && <div style={{ color: 'green', marginBottom: 8 }}>{message}</div>}

        {!session && (
          <div>
            <p>Start a new stocktake session to count stock.</p>
            <button className="btn primary" onClick={start} disabled={loading}>
              {loading ? 'Starting…' : 'Start stocktake'}
            </button>
          </div>
        )}

        {session && (
          <div>
            <div style={{ marginBottom: 8 }}>
              Status: <strong>{session.session.status}</strong>
            </div>
            <div style={{ maxHeight: 420, overflow: 'auto' }}>
              <table style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>System</th>
                    <th>Counted</th>
                    <th>Variance</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {session.lines.map((l: any) => (
                    <tr key={l.id}>
                      <td>{l.item_id}</td>
                      <td>{l.system_qty}</td>
                      <td>
                        <input
                          style={{ width: 80 }}
                          value={counts[l.item_id] ?? ''}
                          onChange={(e) => setCounts((prev) => ({ ...prev, [l.item_id]: e.target.value }))}
                          disabled={session.session.status !== 'OPEN'}
                        />
                      </td>
                      <td>{l.variance_qty ?? '-'}</td>
                      <td>
                        {session.session.status === 'OPEN' && (
                          <button className="btn small" onClick={() => recordCount(l.item_id)}>
                            Save
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {session.session.status === 'OPEN' && (
              <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  placeholder="Manager PIN"
                  value={managerPin}
                  onChange={(e) => setManagerPin(e.target.value)}
                />
                <button className="btn primary" onClick={finalise}>
                  Finalise
                </button>
                <button className="btn" onClick={cancel}>
                  Cancel
                </button>
              </div>
            )}
            {session.session.status !== 'OPEN' && (
              <div style={{ marginTop: 12 }}>
                <button className="btn" onClick={() => setSession(null)}>
                  New stocktake
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                               Cash Modal                                   */
/* -------------------------------------------------------------------------- */

const CASH_METHOD_OPTIONS: CashMethod[] = ['CASH', 'BANK', 'MPESA', 'CARD', 'OTHER'];

export function CashModal({ onClose }: { onClose: () => void }) {
  const activeShift = usePosStore((s) => s.activeShift);
  const activeUser = usePosStore((s) => s.activeUser);
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [summary, setSummary] = useState<ExpenseSummary | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const [moveKind, setMoveKind] = useState('PETTY_CASH_IN');
  const [moveMethod, setMoveMethod] = useState<CashMethod>('CASH');
  const [moveAmount, setMoveAmount] = useState('');
  const [moveReference, setMoveReference] = useState('');
  const [moveNotes, setMoveNotes] = useState('');

  const [expenseCategory, setExpenseCategory] = useState('SUPPLIES');
  const [expenseDescription, setExpenseDescription] = useState('');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseMethod, setExpenseMethod] = useState<CashMethod>('CASH');
  const [expenseReference, setExpenseReference] = useState('');

  async function refresh() {
    if (!activeShift) return;
    try {
      const [nextMovements, nextExpenses, nextSummary] = await Promise.all([
        window.posApi.listCashMovements(activeShift.id),
        window.posApi.listExpenses(activeShift.id),
        window.posApi.getExpenseSummary(activeShift.id),
      ]);
      setMovements(nextMovements);
      setExpenses(nextExpenses);
      setSummary(nextSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeShift?.id]);

  function parseAmount(value: string): number {
    const amount = Math.round(Number(value) * 100);
    return Number.isFinite(amount) ? amount : 0;
  }

  async function saveMovement() {
    if (!activeUser) return;
    setError('');
    setMessage('');
    const amountMinor = parseAmount(moveAmount);
    if (amountMinor <= 0) {
      setError('Enter an amount greater than zero.');
      return;
    }
    const [category, directionCode] = moveKind.split('_');
    const direction = directionCode === 'IN' ? 'IN' : 'OUT';
    try {
      await window.posApi.recordCashMovement({
        user_id: activeUser.id,
        shift_id: activeShift?.id ?? null,
        direction,
        category: moveKind === 'PETTY_CASH_IN' ? 'PETTY_CASH' : moveKind === 'CASH_DEPOSIT_OUT' ? 'CASH_DEPOSIT' : moveKind === 'CASH_WITHDRAWAL_OUT' ? 'CASH_WITHDRAWAL' : category,
        method: moveMethod,
        amount_minor: amountMinor,
        reference_code: moveReference.trim() || null,
        notes: moveNotes.trim() || null,
      });
      setMoveAmount('');
      setMoveReference('');
      setMoveNotes('');
      setMessage('Cash movement recorded.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveExpense() {
    if (!activeUser) return;
    setError('');
    setMessage('');
    const amountMinor = parseAmount(expenseAmount);
    if (amountMinor <= 0) {
      setError('Enter an expense amount greater than zero.');
      return;
    }
    try {
      await window.posApi.recordExpense({
        user_id: activeUser.id,
        shift_id: activeShift?.id ?? null,
        category: expenseCategory,
        description: expenseDescription.trim() || null,
        amount_minor: amountMinor,
        payment_method: expenseMethod,
        reference_code: expenseReference.trim() || null,
      });
      setExpenseAmount('');
      setExpenseDescription('');
      setExpenseReference('');
      setMessage('Expense recorded.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 920, maxWidth: '96vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Cash Movements &amp; Expenses</h2>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        {error && <div className="error-text">{error}</div>}
        {message && <div style={{ color: '#4ade80', marginBottom: 8 }}>{message}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
          <section>
            <h3 style={{ marginTop: 0 }}>Cash movement</h3>
            <div className="field-label">Type</div>
            <select className="input" value={moveKind} onChange={(e) => setMoveKind(e.target.value)}>
              <option value="PETTY_CASH_IN">Petty cash in</option>
              <option value="CASH_DEPOSIT_OUT">Cash deposit (out)</option>
              <option value="CASH_WITHDRAWAL_OUT">Cash withdrawal (out)</option>
              <option value="OTHER_IN">Other cash in</option>
              <option value="OTHER_OUT">Other cash out</option>
            </select>
            <div className="field-label" style={{ marginTop: 8 }}>Method</div>
            <select className="input" value={moveMethod} onChange={(e) => setMoveMethod(e.target.value as CashMethod)}>
              {CASH_METHOD_OPTIONS.map((m) => (
                <option key={m} value={m}>{m === 'CASH' ? 'CASH (drawer)' : m}</option>
              ))}
            </select>
            <div className="field-label" style={{ marginTop: 8 }}>Amount (KES)</div>
            <input className="input" inputMode="decimal" value={moveAmount} onChange={(e) => setMoveAmount(e.target.value)} placeholder="0.00" />
            <div className="field-label" style={{ marginTop: 8 }}>Reference</div>
            <input className="input" value={moveReference} onChange={(e) => setMoveReference(e.target.value)} placeholder="Optional reference" />
            <div className="field-label" style={{ marginTop: 8 }}>Notes / reason</div>
            <input className="input" value={moveNotes} onChange={(e) => setMoveNotes(e.target.value)} placeholder="Reason for movement" />
            <button className="btn primary" style={{ marginTop: 10 }} onClick={saveMovement}>Record movement</button>
          </section>

          <section>
            <h3 style={{ marginTop: 0 }}>Expense</h3>
            <div className="field-label">Category</div>
            <select className="input" value={expenseCategory} onChange={(e) => setExpenseCategory(e.target.value)}>
              {['SUPPLIES', 'TRANSPORT', 'UTILITIES', 'RENT', 'SALARIES', 'REPAIRS', 'OTHER'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <div className="field-label" style={{ marginTop: 8 }}>Description</div>
            <input className="input" value={expenseDescription} onChange={(e) => setExpenseDescription(e.target.value)} placeholder="What was bought or paid" />
            <div className="field-label" style={{ marginTop: 8 }}>Payment method</div>
            <select className="input" value={expenseMethod} onChange={(e) => setExpenseMethod(e.target.value as CashMethod)}>
              {CASH_METHOD_OPTIONS.map((m) => (
                <option key={m} value={m}>{m === 'CASH' ? 'CASH (drawer)' : m}</option>
              ))}
            </select>
            <div className="field-label" style={{ marginTop: 8 }}>Amount (KES)</div>
            <input className="input" inputMode="decimal" value={expenseAmount} onChange={(e) => setExpenseAmount(e.target.value)} placeholder="0.00" />
            <div className="field-label" style={{ marginTop: 8 }}>Reference</div>
            <input className="input" value={expenseReference} onChange={(e) => setExpenseReference(e.target.value)} placeholder="Optional reference" />
            <button className="btn primary" style={{ marginTop: 10 }} onClick={saveExpense}>Record expense</button>
          </section>
        </div>

        <div style={{ marginTop: 18, borderTop: '1px solid #334155', paddingTop: 10 }}>
          {summary && (
            <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>
              Expenses: {summary.expense_count} • Total {formatKes(summary.total_minor)} • Cash {formatKes(summary.cash_total_minor)} • Non-cash {formatKes(summary.non_cash_total_minor)}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
            <div>
              <div className="field-label">Cash movements this shift</div>
              <div style={{ maxHeight: 180, overflow: 'auto' }}>
                {movements.length === 0 && <div className="muted">No cash movements yet.</div>}
                {movements.map((m) => (
                  <div key={m.id} className="receipt-line">
                    <span>{m.direction === 'IN' ? '+' : '-'}{formatKes(m.amount_minor)} • {m.category} • {m.method}</span>
                    <span className="muted">{m.notes ?? ''}</span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="field-label">Expenses this shift</div>
              <div style={{ maxHeight: 180, overflow: 'auto' }}>
                {expenses.length === 0 && <div className="muted">No expenses yet.</div>}
                {expenses.map((e) => (
                  <div key={e.id} className="receipt-line">
                    <span>{formatKes(e.amount_minor)} • {e.category} • {e.payment_method}</span>
                    <span className="muted">{e.description ?? ''}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                          Line Modifiers Modal                              */
/* -------------------------------------------------------------------------- */

type SelectedModifier = {
  modifier_id: string | null;
  modifier_name: string;
  price_delta_minor: number;
};

export function LineModifiersModal({
  itemId,
  itemName,
  selected,
  onSave,
  onClose,
}: {
  itemId: string;
  itemName: string;
  selected: SelectedModifier[];
  onSave: (modifiers: SelectedModifier[]) => void;
  onClose: () => void;
}) {
  const [groups, setGroups] = useState<Array<{ group: ModifierGroup; modifiers: Modifier[] }>>([]);
  const [chosen, setChosen] = useState<string[]>(selected.map((m) => m.modifier_id ?? '').filter(Boolean));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const list = await window.posApi.listItemModifierGroups(itemId);
        const withModifiers = await Promise.all(
          list.map(async (group) => ({
            group,
            modifiers: (await window.posApi.listModifiers(group.id)).filter((m) => m.is_active === 1),
          }))
        );
        if (active) setGroups(withModifiers);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [itemId]);

  function toggle(group: ModifierGroup, modifier: Modifier) {
    setError('');
    if (chosen.includes(modifier.id)) {
      setChosen(chosen.filter((id) => id !== modifier.id));
      return;
    }
    const entry = groups.find((g) => g.group.id === group.id);
    const count = entry ? entry.modifiers.filter((m) => chosen.includes(m.id)).length : 0;
    if (count >= group.max_select) {
      setError(`Choose up to ${group.max_select} for ${group.name}.`);
      return;
    }
    setChosen([...chosen, modifier.id]);
  }

  function handleSave() {
    for (const { group, modifiers } of groups) {
      const count = modifiers.filter((m) => chosen.includes(m.id)).length;
      if (count < group.min_select) {
        setError(`Choose at least ${group.min_select} for ${group.name}.`);
        return;
      }
    }
    const picked: SelectedModifier[] = groups.flatMap(({ modifiers }) =>
      modifiers
        .filter((m) => chosen.includes(m.id))
        .map((m) => ({ modifier_id: m.id, modifier_name: m.name, price_delta_minor: m.price_delta_minor }))
    );
    // Keep modifiers loaded from a held order that have no catalog id.
    onSave([...selected.filter((m) => !m.modifier_id), ...picked]);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" style={{ width: 520, maxWidth: '95vw', maxHeight: '90vh', overflow: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Modifiers — {itemName}</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
        {loading && <div className="muted">Loading...</div>}
        {!loading && groups.length === 0 && (
          <div className="muted">No modifier groups are linked to this item.</div>
        )}
        {groups.map(({ group, modifiers }) => (
          <div key={group.id} style={{ marginBottom: 12 }}>
            <div className="field-label">
              {group.name}{' '}
              <span className="muted" style={{ fontWeight: 400 }}>
                (min {group.min_select}, max {group.max_select})
              </span>
            </div>
            {modifiers.length === 0 && <div className="muted">No modifiers.</div>}
            {modifiers.map((m) => (
              <label key={m.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
                <input type="checkbox" checked={chosen.includes(m.id)} onChange={() => toggle(group, m)} />
                <span>{m.name}</span>
                {m.price_delta_minor !== 0 && (
                  <span className="muted">
                    {m.price_delta_minor > 0 ? '+' : '-'}
                    {formatKes(Math.abs(m.price_delta_minor))}
                  </span>
                )}
              </label>
            ))}
          </div>
        ))}
        {error && <div className="error-text">{error}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn active" onClick={handleSave} disabled={loading}>
            Save Modifiers
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                       Modifiers and Recipes Modal                          */
/* -------------------------------------------------------------------------- */

export function ModifiersRecipesModal({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<'modifiers' | 'recipes'>('modifiers');
  const [managerPin, setManagerPin] = useState('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  // Modifier groups and modifiers
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [modifiers, setModifiers] = useState<Modifier[]>([]);
  const [groupName, setGroupName] = useState('');
  const [minSelect, setMinSelect] = useState('0');
  const [maxSelect, setMaxSelect] = useState('1');
  const [editingModifierId, setEditingModifierId] = useState<string | null>(null);
  const [modName, setModName] = useState('');
  const [modPrice, setModPrice] = useState('0');

  // Item links
  const [linkItemId, setLinkItemId] = useState('');
  const [linkedGroupIds, setLinkedGroupIds] = useState<string[]>([]);

  // Recipes
  const [recipeParentId, setRecipeParentId] = useState('');
  const [recipes, setRecipes] = useState<RecipeBom[]>([]);
  const [ingredientId, setIngredientId] = useState('');
  const [recipeQty, setRecipeQty] = useState('1');

  function fail(err: unknown) {
    setError(err instanceof Error ? err.message : String(err));
  }

  async function loadGroups() {
    const list = await window.posApi.listModifierGroups();
    setGroups(list);
    setSelectedGroupId((prev) => (list.some((g) => g.id === prev) ? prev : (list[0]?.id ?? '')));
  }

  useEffect(() => {
    void (async () => {
      try {
        const [allItems] = await Promise.all([window.posApi.listCatalog('ALL'), loadGroups()]);
        setItems(allItems);
      } catch (err) {
        fail(err);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const group = groups.find((g) => g.id === selectedGroupId);
    if (!group) {
      setModifiers([]);
      setGroupName('');
      return;
    }
    setGroupName(group.name);
    setMinSelect(String(group.min_select));
    setMaxSelect(String(group.max_select));
    setEditingModifierId(null);
    void window.posApi.listModifiers(group.id).then(setModifiers).catch(fail);
  }, [selectedGroupId, groups]);

  useEffect(() => {
    if (!linkItemId) {
      setLinkedGroupIds([]);
      return;
    }
    void window.posApi
      .listItemModifierGroups(linkItemId)
      .then((list) => setLinkedGroupIds(list.map((g) => g.id)))
      .catch(fail);
  }, [linkItemId]);

  useEffect(() => {
    if (!recipeParentId) {
      setRecipes([]);
      return;
    }
    void window.posApi.listRecipes(recipeParentId).then(setRecipes).catch(fail);
  }, [recipeParentId]);

  async function run(action: (pinValue: string) => Promise<void>) {
    setError('');
    setMessage('');
    if (!managerPin.trim()) {
      setError('Enter the manager PIN to make changes.');
      return;
    }
    setBusy(true);
    try {
      await action(managerPin.trim());
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function createGroup() {
    await run(async (pinValue) => {
      const group = await window.posApi.createModifierGroup({ name: 'New group', min_select: 0, max_select: 1 }, pinValue);
      await loadGroups();
      setSelectedGroupId(group.id);
      setMessage(`Created group "${group.name}".`);
    });
  }

  async function saveGroup() {
    if (!selectedGroupId) return;
    await run(async (pinValue) => {
      const updated = await window.posApi.updateModifierGroup(
        selectedGroupId,
        { name: groupName.trim(), min_select: Number(minSelect) || 0, max_select: Number(maxSelect) || 0 },
        pinValue
      );
      await loadGroups();
      setMessage(`Saved group "${updated.name}".`);
    });
  }

  async function deleteGroup() {
    if (!selectedGroupId) return;
    if (!window.confirm('Delete this modifier group and its modifiers? Old order lines keep their modifier names.')) return;
    await run(async (pinValue) => {
      await window.posApi.deleteModifierGroup(selectedGroupId, pinValue);
      setSelectedGroupId('');
      await loadGroups();
      setMessage('Modifier group deleted.');
    });
  }

  async function saveModifier() {
    if (!selectedGroupId) return;
    const wasEditing = editingModifierId !== null;
    await run(async (pinValue) => {
      const delta = Math.round((Number(modPrice) || 0) * 100);
      if (editingModifierId) {
        await window.posApi.updateModifier(editingModifierId, { name: modName.trim(), price_delta_minor: delta }, pinValue);
      } else {
        await window.posApi.createModifier(
          { modifier_group_id: selectedGroupId, name: modName.trim(), price_delta_minor: delta },
          pinValue
        );
      }
      setEditingModifierId(null);
      setModName('');
      setModPrice('0');
      setModifiers(await window.posApi.listModifiers(selectedGroupId));
      setMessage(wasEditing ? 'Modifier updated.' : 'Modifier added.');
    });
  }

  async function removeModifier(id: string) {
    await run(async (pinValue) => {
      await window.posApi.deleteModifier(id, pinValue);
      if (selectedGroupId) setModifiers(await window.posApi.listModifiers(selectedGroupId));
      setMessage('Modifier deleted.');
    });
  }

  async function saveLinks() {
    if (!linkItemId) return;
    await run(async (pinValue) => {
      await window.posApi.setItemModifierGroups(linkItemId, linkedGroupIds, pinValue);
      setMessage('Item modifier groups saved.');
    });
  }

  function addRecipe() {
    if (!recipeParentId || !ingredientId) {
      setError('Select a parent item and an ingredient.');
      return;
    }
    void run(async (pinValue) => {
      await window.posApi.createRecipe(
        { parent_item_id: recipeParentId, ingredient_item_id: ingredientId, quantity_required: Number(recipeQty) },
        pinValue
      );
      setRecipes(await window.posApi.listRecipes(recipeParentId));
      setMessage('Recipe ingredient added.');
    });
  }

  function removeRecipe(id: string) {
    void run(async (pinValue) => {
      await window.posApi.deleteRecipe(id, pinValue);
      if (recipeParentId) setRecipes(await window.posApi.listRecipes(recipeParentId));
      setMessage('Recipe ingredient removed.');
    });
  }

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) ?? null;
  const ingredientOptions = items.filter((i) => i.id !== recipeParentId);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 920, maxWidth: '96vw', maxHeight: '92vh', overflow: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 style={{ margin: 0 }}>Modifiers & Recipes</h2>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
          <button className={`btn small ${tab === 'modifiers' ? 'active' : ''}`} onClick={() => setTab('modifiers')}>
            Modifiers
          </button>
          <button className={`btn small ${tab === 'recipes' ? 'active' : ''}`} onClick={() => setTab('recipes')}>
            Recipes
          </button>
          <input
            className="input small-input"
            style={{ marginLeft: 'auto', width: 200 }}
            type="password"
            placeholder="Manager PIN for changes"
            value={managerPin}
            onChange={(e) => setManagerPin(e.target.value)}
          />
        </div>
        {error && <div className="error-text">{error}</div>}
        {message && <div style={{ color: '#4ade80', fontSize: 13, marginBottom: 8 }}>{message}</div>}

        {tab === 'modifiers' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 18 }}>
            <div>
              <div className="field-label">Modifier groups</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                {groups.map((g) => (
                  <button
                    key={g.id}
                    className={`chip ${selectedGroupId === g.id ? 'chip-active' : ''}`}
                    onClick={() => setSelectedGroupId(g.id)}
                  >
                    {g.name}
                  </button>
                ))}
                <button className="btn small" onClick={createGroup} disabled={busy}>
                  + New group
                </button>
              </div>
              {selectedGroup ? (
                <>
                  <label className="field-label">Group name</label>
                  <input className="input" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <div style={{ flex: 1 }}>
                      <label className="field-label">Min select</label>
                      <input className="input" inputMode="numeric" value={minSelect} onChange={(e) => setMinSelect(e.target.value)} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label className="field-label">Max select</label>
                      <input className="input" inputMode="numeric" value={maxSelect} onChange={(e) => setMaxSelect(e.target.value)} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <button className="btn small active" onClick={saveGroup} disabled={busy}>
                      Save group
                    </button>
                    <button className="btn small danger" onClick={deleteGroup} disabled={busy}>
                      Delete group
                    </button>
                  </div>
                </>
              ) : (
                <div className="muted">No modifier groups yet. Create one to start.</div>
              )}

              <div className="field-label" style={{ marginTop: 16 }}>
                Link groups to an item
              </div>
              <select className="input" value={linkItemId} onChange={(e) => setLinkItemId(e.target.value)}>
                <option value="">Select item...</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
              {linkItemId && (
                <>
                  <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
                    {groups.map((g) => (
                      <label key={g.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={linkedGroupIds.includes(g.id)}
                          onChange={(e) =>
                            setLinkedGroupIds((prev) =>
                              e.target.checked ? [...prev, g.id] : prev.filter((id) => id !== g.id)
                            )
                          }
                        />
                        {g.name}
                      </label>
                    ))}
                    {groups.length === 0 && <div className="muted">Create a group first.</div>}
                  </div>
                  <button className="btn small active" style={{ marginTop: 8 }} onClick={saveLinks} disabled={busy}>
                    Save item groups
                  </button>
                </>
              )}
            </div>

            <div>
              <div className="field-label">
                {selectedGroup ? `Modifiers in "${selectedGroup.name}"` : 'Modifiers'}
              </div>
              {!selectedGroup && <div className="muted">Select a group.</div>}
              {selectedGroup && (
                <>
                  <div style={{ maxHeight: 240, overflow: 'auto', marginBottom: 8 }}>
                    {modifiers.length === 0 && <div className="muted">No modifiers in this group.</div>}
                    {modifiers.map((m) => (
                      <div key={m.id} className="receipt-line" style={{ fontSize: 13 }}>
                        <span>
                          {m.name}
                          {m.price_delta_minor !== 0 && (
                            <span className="muted">
                              {' '}
                              ({m.price_delta_minor > 0 ? '+' : '-'}
                              {formatKes(Math.abs(m.price_delta_minor))})
                            </span>
                          )}
                        </span>
                        <span style={{ display: 'flex', gap: 6 }}>
                          <button
                            className="btn small"
                            onClick={() => {
                              setEditingModifierId(m.id);
                              setModName(m.name);
                              setModPrice(String(m.price_delta_minor / 100));
                            }}
                          >
                            Edit
                          </button>
                          <button className="btn small danger" onClick={() => removeModifier(m.id)} disabled={busy}>
                            ✕
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                  <label className="field-label">{editingModifierId ? 'Edit modifier' : 'Add modifier'}</label>
                  <input
                    className="input"
                    placeholder="Name (e.g. Extra cheese)"
                    value={modName}
                    onChange={(e) => setModName(e.target.value)}
                  />
                  <label className="field-label" style={{ marginTop: 6 }}>
                    Price change (KES)
                  </label>
                  <input
                    className="input"
                    inputMode="decimal"
                    value={modPrice}
                    onChange={(e) => setModPrice(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button className="btn small active" onClick={saveModifier} disabled={busy || !modName.trim()}>
                      {editingModifierId ? 'Save modifier' : 'Add modifier'}
                    </button>
                    {editingModifierId && (
                      <button
                        className="btn small"
                        onClick={() => {
                          setEditingModifierId(null);
                          setModName('');
                          setModPrice('0');
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {tab === 'recipes' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 18 }}>
            <div>
              <div className="field-label">Menu item</div>
              <select className="input" value={recipeParentId} onChange={(e) => setRecipeParentId(e.target.value)}>
                <option value="">Select item...</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                Recipe ingredients are deducted from stock when this item is sold.
              </div>
            </div>
            <div>
              <div className="field-label">Ingredients</div>
              {!recipeParentId && <div className="muted">Select an item to see its recipe.</div>}
              {recipeParentId && (
                <>
                  <div style={{ maxHeight: 260, overflow: 'auto', marginBottom: 8 }}>
                    {recipes.length === 0 && <div className="muted">No recipe ingredients yet.</div>}
                    {recipes.map((r) => (
                      <div key={r.id} className="receipt-line" style={{ fontSize: 13 }}>
                        <span>
                          {items.find((i) => i.id === r.ingredient_item_id)?.name ?? r.ingredient_item_id} ×{' '}
                          {r.quantity_required}
                        </span>
                        <button className="btn small danger" onClick={() => removeRecipe(r.id)} disabled={busy}>
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                  <label className="field-label">Add ingredient</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <select
                      className="input"
                      style={{ flex: 1 }}
                      value={ingredientId}
                      onChange={(e) => setIngredientId(e.target.value)}
                    >
                      <option value="">Select ingredient...</option>
                      {ingredientOptions.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name}
                        </option>
                      ))}
                    </select>
                    <input
                      className="input"
                      style={{ width: 90 }}
                      inputMode="decimal"
                      placeholder="Qty"
                      value={recipeQty}
                      onChange={(e) => setRecipeQty(e.target.value)}
                    />
                    <button className="btn small active" onClick={addRecipe} disabled={busy || !ingredientId}>
                      Add
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
