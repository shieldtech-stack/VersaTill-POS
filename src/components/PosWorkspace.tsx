import { useEffect, useMemo, useRef, useState } from 'react';
import { usePosStore } from '../store/posStore';
import { formatKes } from '../shared/pricing';
import { isCapabilityEnabled, isStockDeductedItemType } from '../shared/rules';
import type { CheckoutRequest, CatalogItem, OrderDetail, SyncStatus, VerticalPreset } from '../shared/types';
import FullScreenButton from './FullScreenButton';
import PayModal from './PayModal';
import { CashModal, CatalogModal, CustomersModal, HeldOrdersModal, LineModifiersModal, ModifiersRecipesModal, OrdersModal, ReceiptModal, SettingsModal, ShiftModal, StockModal, StocktakeModal, SuppliersModal, useManagerPin } from './Modals';

type ModalKind = 'pay' | 'held' | 'orders' | 'stock' | 'stocktake' | 'cash' | 'catalog-items' | 'customers' | 'suppliers' | 'shift' | 'signout' | 'settings' | 'receipt' | 'menu' | null;

const VERTICALS: VerticalPreset[] = ['RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON'];

function QtyInput({ value, onCommit }: { value: number; onCommit: (qty: number) => void }) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  function commit() {
    const q = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(q) && q > 0) {
      if (q !== value) onCommit(q);
      setDraft(String(q));
    } else {
      setDraft(String(value));
    }
  }

  return (
    <input
      className="input qty-input"
      inputMode="decimal"
      value={draft}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        const q = Number(next);
        if (next.trim() !== '' && Number.isFinite(q) && q > 0 && q !== value) onCommit(q);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(String(value));
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export default function PosWorkspace() {
  const store = usePosStore();
  const {
    profile,
    activeUser,
    activeShift,
    users,
    categories,
    catalog,
    heldOrders,
    cart,
    existingOrderId,
    tableTag,
    customerName,
    customerPhone,
    orderNotes,
    lastCompletedOrder,
    addToCart,
    updateCartQty,
    updateCartDiscount,
    assignLineStaff,
    updateLineNotes,
    updateLineSerials,
    updateLineModifiers,
    removeCartLine,
    setCartMeta,
    clearCart,
    parkCurrentOrder,
    refreshCatalogAndHeld,
    switchVertical,
    logout,
  } = store;

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [modal, setModal] = useState<ModalKind>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [modifierLineId, setModifierLineId] = useState<string | null>(null);
  const { askManagerPin, pinDialog } = useManagerPin();
  const searchRef = useRef<HTMLInputElement>(null);

  const flags = profile?.feature_flags;
  const isRestaurant = isCapabilityEnabled(profile, 'RESTAURANT');
  const totals = store.getCartTotals();

  const pendingKitchenCount = cart.filter((l) => l.kitchenStatus === 'PENDING').length;

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((item) => {
      if (categoryFilter !== 'ALL' && item.category_id !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode ?? '').toLowerCase().includes(q) ||
        (item.generic_name ?? '').toLowerCase().includes(q)
      );
    });
  }, [catalog, categoryFilter, search]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        if (cart.length > 0) handleHold();
      } else if (e.key === 'F12') {
        e.preventDefault();
        if (cart.length > 0) openPay();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.length]);

  useEffect(() => {
    let active = true;
    const load = () => {
      window.posApi
        .getSyncStatus()
        .then((status) => {
          if (active) setSyncStatus(status);
        })
        .catch(() => {});
    };
    void load();
    const timer = setInterval(load, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [modal]);

  useEffect(() => {
    let active = true;
    window.posApi
      .isCustomerDisplayOpen()
      .then((open) => {
        if (active) setDisplayOpen(open);
      })
      .catch(() => {});
    const off = window.posApi.onCustomerDisplayChange((open) => setDisplayOpen(open));
    return () => {
      active = false;
      off();
    };
  }, []);

  const subtotalMinor = totals.subtotalMinor;
  const discountTotalMinor = totals.discountTotalMinor;
  const taxTotalMinor = totals.taxTotalMinor;
  const grandTotalMinor = totals.grandTotalMinor;

  useEffect(() => {
    if (!profile) return;
    const paid =
      cart.length === 0 && lastCompletedOrder
        ? {
            order_number: lastCompletedOrder.order.order_number,
            grand_total_minor: lastCompletedOrder.order.grand_total_minor,
            amount_paid_minor: lastCompletedOrder.order.amount_paid_minor,
            change_minor: lastCompletedOrder.order.change_minor,
          }
        : null;
    window.posApi.updateCustomerDisplay({
      business_name: profile.business_name,
      branch_name: profile.branch_name,
      lines: cart.map((line) => {
        const unitPrice = line.item.selling_price_minor + line.modifiers.reduce((s, m) => s + m.price_delta_minor, 0);
        return {
          name: line.item.name,
          quantity: line.quantity,
          unit_price_minor: unitPrice,
          line_total_minor: Math.max(
            0,
            Math.round(unitPrice * line.quantity) - line.discountMinor
          ),
        };
      }),
      subtotal_minor: subtotalMinor,
      discount_total_minor: discountTotalMinor,
      tax_total_minor: taxTotalMinor,
      grand_total_minor: grandTotalMinor,
      paid,
    });
  }, [profile, cart, lastCompletedOrder, subtotalMinor, discountTotalMinor, taxTotalMinor, grandTotalMinor]);

  async function toggleCustomerDisplay() {
    setError('');
    try {
      const open = displayOpen
        ? await window.posApi.closeCustomerDisplay()
        : await window.posApi.openCustomerDisplay();
      setDisplayOpen(open);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function resolveOrderType(): CheckoutRequest['order_type'] {
    if (!profile) return 'DIRECT_SALE';
    if (profile.vertical_preset === 'RESTAURANT') return tableTag.trim() ? 'DINE_IN' : 'TAKEAWAY';
    if (profile.vertical_preset === 'SALON') return 'SERVICE_CHECKOUT';
    return 'DIRECT_SALE';
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return;
    const q = search.trim().toLowerCase();
    if (!q) return;
    const exact = catalog.find(
      (i) => (i.barcode ?? '').toLowerCase() === q || i.sku.toLowerCase() === q
    );
    const target = exact ?? (filteredCatalog.length === 1 ? filteredCatalog[0] : null);
    if (target) {
      addToCart(target);
      setSearch('');
      setInfo(`Added ${target.name}`);
    } else if (filteredCatalog.length === 0) {
      setInfo(`No item matches "${search.trim()}"`);
    }
  }

  function openPay() {
    setError('');
    setInfo('');
    setModal('pay');
  }

  async function handleHold() {
    if (cart.length === 0) return;
    setBusy(true);
    setError('');
    try {
      await parkCurrentOrder();
      setInfo('Order held. Use Held Orders to recall it.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSendKitchen() {
    if (!profile || cart.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const detail = await parkCurrentOrder();
      const routes = Array.from(
        new Set(detail.items.filter((i) => i.kitchen_status === 'PENDING').map((i) => i.printer_route ?? 'KITCHEN'))
      );
      for (const route of routes) {
        const res = await window.posApi.printKitchenTicket(detail.order.id, route);
        if (!res.ok) throw new Error(res.error ?? `Failed to print ${route} ticket.`);
      }
      await window.posApi.markKitchenPrinted(detail.order.id);
      await refreshCatalogAndHeld();
      setInfo(`Sent ${routes.join(' & ')} ticket(s) for ${detail.order.order_number}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePresetChange(preset: VerticalPreset) {
    setError('');
    setInfo('');
    const managerPin = await askManagerPin('Manager PIN required to change business preset');
    if (!managerPin) return;
    try {
      await switchVertical(preset, managerPin);
      setCategoryFilter('ALL');
      setSearch('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!profile || !activeUser || !activeShift) return null;

  const staffCandidates = users.filter((u) => u.role === 'STYLIST' || u.role === 'CASHIER');

  return (
    <div className="pos-shell">
      {/* Header */}
      <header className="pos-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="login-logo small">VT</div>
          <div>
            <div style={{ fontWeight: 700 }}>{profile.business_name}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {profile.branch_name} • {activeShift.terminal_name} • Shift float {formatKes(activeShift.opening_float_minor)}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            className="input small-select"
            value={profile.vertical_preset}
            onChange={(e) => handlePresetChange(e.target.value as VerticalPreset)}
            title="Switch vertical preset"
          >
            {VERTICALS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <button className="btn small" onClick={() => setModal('held')}>
            Held ({heldOrders.length})
          </button>
          <button className="btn small" onClick={() => setModal('orders')}>
            Orders
          </button>
          <button className="btn small" onClick={() => setModal('stock')}>
            Stock
          </button>
          <button className="btn small" onClick={() => setModal('stocktake')}>
            Stocktake
          </button>
          <button className="btn small" onClick={() => setModal('cash')}>
            Cash / Expenses
          </button>
          <button className="btn small" onClick={() => setModal('catalog-items')}>
            Catalog
          </button>
          {isRestaurant && (
            <button className="btn small" onClick={() => setModal('menu')}>
              Modifiers & Recipes
            </button>
          )}
          <button className="btn small" onClick={() => setModal('customers')}>
            Customers
          </button>
          <button className="btn small" onClick={() => setModal('suppliers')}>
            Suppliers
          </button>
          <button className="btn small" onClick={() => setModal('shift')}>
            Z-Report
          </button>
          {syncStatus?.configured && (
            <button className="btn small" onClick={() => setModal('settings')} title="Sync queue status">
              Sync {syncStatus.pending + syncStatus.in_flight} pending
            </button>
          )}
          <button
            className="btn small"
            onClick={toggleCustomerDisplay}
            title="Open or close the customer display window"
          >
            {displayOpen ? 'Hide Customer Display' : 'Customer Display'}
          </button>
          <button className="btn small" onClick={() => setModal('settings')}>
            Settings
          </button>
          <FullScreenButton />
          <span className="badge">
            {activeUser.full_name} ({activeUser.role})
          </span>
          <button className="btn small" onClick={() => setModal('signout')} title="Close the shift and sign out">
            Sign Out
          </button>
        </div>
      </header>

      {(error || info) && (
        <div className={`banner ${error ? 'banner-error' : 'banner-info'}`}>
          <span>{error || info}</span>
          <button
            className="btn small"
            onClick={() => {
              setError('');
              setInfo('');
            }}
          >
            ✕
          </button>
        </div>
      )}

      <div className="pos-body">
        {/* Catalog side */}
        <section className="pos-catalog">
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              ref={searchRef}
              className="input"
              style={{ flex: 1, fontSize: 16 }}
              placeholder={
                flags?.barcodeFirst
                  ? 'Scan barcode or search (F2)...'
                  : profile.vertical_preset === 'PHARMACY'
                    ? 'Search brand or generic name...'
                    : 'Search items (F2)...'
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              autoFocus
            />
            {existingOrderId && (
              <span className="badge" style={{ alignSelf: 'center', borderColor: '#f59e0b', color: '#fbbf24' }}>
                Editing held order
              </span>
            )}
          </div>

          <div className="cat-tabs">
            <button
              className={`chip ${categoryFilter === 'ALL' ? 'chip-active' : ''}`}
              onClick={() => setCategoryFilter('ALL')}
            >
              All ({catalog.length})
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                className={`chip ${categoryFilter === cat.id ? 'chip-active' : ''}`}
                style={categoryFilter === cat.id ? { borderColor: cat.color_hex } : undefined}
                onClick={() => setCategoryFilter(cat.id)}
              >
                {cat.name}
              </button>
            ))}
          </div>

          <div className="item-grid">
            {filteredCatalog.map((item) => {
              const tracksStock = isStockDeductedItemType(item.item_type);
              const outOfStock =
                tracksStock && flags?.enableBatchesExpiry
                  ? (item.batches ?? []).filter((b) => b.qty_remaining > 0).reduce((s, b) => s + b.qty_remaining, 0) <= 0
                  : tracksStock && item.stock_qty <= 0;
              const lowStock = !outOfStock && tracksStock && item.stock_qty <= item.reorder_level;
              return (
                <button
                  key={item.id}
                  className={`item-card ${outOfStock ? 'item-out' : ''}`}
                  onClick={() => addToCart(item)}
                  title={item.sku}
                >
                  <div className="item-name">{item.name}</div>
                  {item.generic_name && <div className="item-sub">{item.generic_name}</div>}
                  <div className="item-price">{formatKes(item.selling_price_minor)}</div>
                  <div className="item-meta">
                    {item.item_type === 'SERVICE' ? (
                      <span>{item.service_duration_mins} min</span>
                    ) : item.item_type === 'NON_STOCK' ? (
                      <span>Non-stock</span>
                    ) : (
                      <span style={{ color: outOfStock ? '#f87171' : lowStock ? '#fbbf24' : '#94a3b8' }}>
                        {outOfStock ? 'Out of stock' : `Stock ${item.stock_qty}`}
                      </span>
                    )}
                    {item.is_controlled_drug === 1 && <span className="badge rx">Rx</span>}
                    {item.printer_route !== 'RECEIPT' && <span className="badge">{item.printer_route}</span>}
                  </div>
                  {item.item_type === 'BATCHED' && item.batches && item.batches.length > 0 && (
                    <div className="batch-line">
                      FEFO: {item.batches[0].batch_number} ({item.batches[0].expiry_date})
                    </div>
                  )}
                </button>
              );
            })}
          </div>
          {filteredCatalog.length === 0 && (
            <div className="muted" style={{ padding: 20, textAlign: 'center' }}>
              No items match your search.
            </div>
          )}
        </section>

        {/* Cart side */}
        <aside className="pos-cart">
          <div className="cart-top">
            {flags?.enableTableTags && (
              <input
                className="input"
                placeholder="Table tag (e.g. T4)"
                value={tableTag}
                onChange={(e) => setCartMeta({ tableTag: e.target.value })}
              />
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                placeholder="Customer name"
                value={customerName}
                onChange={(e) => setCartMeta({ customerName: e.target.value })}
              />
              <input
                className="input"
                placeholder="Phone"
                value={customerPhone}
                onChange={(e) => setCartMeta({ customerPhone: e.target.value })}
              />
            </div>
            <input
              className="input"
              placeholder="Order notes / prescription details"
              value={orderNotes}
              onChange={(e) => setCartMeta({ orderNotes: e.target.value })}
            />
          </div>

          <div className="cart-lines">
            {cart.length === 0 && (
              <div className="muted" style={{ textAlign: 'center', padding: 30 }}>
                Cart is empty. Tap an item or scan a barcode.
              </div>
            )}
            {cart.map((line) => {
              const modifierDelta = line.modifiers.reduce((s, m) => s + m.price_delta_minor, 0);
              const lineTotal = Math.max(
                0,
                Math.round((line.item.selling_price_minor + modifierDelta) * line.quantity) - line.discountMinor
              );
              return (
                <div key={line.localId} className="cart-line">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{line.item.name}</div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {formatKes(line.item.selling_price_minor)} each
                        {flags?.vatRegistered && line.item.tax_rate_bps > 0 ? ` • VAT ${line.item.tax_rate_bps / 100}%` : ''}
                        {line.kitchenStatus !== 'NONE' && ` • ${line.kitchenStatus}`}
                      </div>
                      {line.modifiers.length > 0 && (
                        <div className="muted" style={{ fontSize: 12 }}>
                          {line.modifiers
                            .map((m) => `+ ${m.modifier_name}${m.price_delta_minor ? ` (${formatKes(m.price_delta_minor)})` : ''}`)
                            .join(', ')}
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right', fontWeight: 700 }}>{formatKes(lineTotal)}</div>
                  </div>
                  <div className="cart-line-controls">
                    <button className="btn small" onClick={() => updateCartQty(line.localId, line.quantity - 1)} disabled={(line.item.is_serialized ?? 0) === 1}>
                      −
                    </button>
                    <QtyInput
                      value={line.quantity}
                      onCommit={(q) => updateCartQty(line.localId, q)}
                    />
                    <button className="btn small" onClick={() => updateCartQty(line.localId, line.quantity + 1)} disabled={(line.item.is_serialized ?? 0) === 1}>
                      +
                    </button>
                    <input
                      className="input small-input"
                      inputMode="decimal"
                      placeholder="Disc (KES)"
                      value={line.discountMinor ? (line.discountMinor / 100).toString() : ''}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        updateCartDiscount(line.localId, Number.isFinite(v) ? Math.round(v * 100) : 0);
                      }}
                    />
                    <button className="btn small danger" onClick={() => removeCartLine(line.localId)}>
                      ✕
                    </button>
                  </div>
                  {isRestaurant && (
                    <div className="cart-line-extra">
                      <button className="btn small" onClick={() => setModifierLineId(line.localId)}>
                        {line.modifiers.length > 0 ? 'Edit modifiers' : 'Modifiers'}
                      </button>
                    </div>
                  )}
                  {(line.item.is_serialized ?? 0) === 1 && (
                    <div className="cart-line-extra">
                      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                        <span className="muted">Serial / IMEI</span>
                        <input
                          className="input small-input"
                          value={(line.serialNumbers ?? [])[0] ?? ''}
                          onChange={(e) => updateLineSerials(line.localId, [e.target.value])}
                          placeholder="Enter serial number"
                        />
                      </label>
                    </div>
                  )}
                  {flags?.enableStaffCommission && (
                    <div className="cart-line-extra">
                      <select
                        className="input small-input"
                        value={line.assignedStaffId ?? ''}
                        onChange={(e) => assignLineStaff(line.localId, e.target.value || null)}
                      >
                        <option value="">Assign staff...</option>
                        {staffCandidates.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.full_name} ({u.commission_rate_bps / 100}%)
                          </option>
                        ))}
                      </select>
                      <input
                        className="input small-input"
                        placeholder="Note"
                        value={line.notes}
                        onChange={(e) => updateLineNotes(line.localId, e.target.value)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="cart-totals">
            <div className="receipt-line">
              <span className="muted">Subtotal (excl. VAT)</span>
              <span>{formatKes(totals.subtotalMinor)}</span>
            </div>
            {totals.discountTotalMinor > 0 && (
              <div className="receipt-line">
                <span className="muted">Discounts</span>
                <span>-{formatKes(totals.discountTotalMinor)}</span>
              </div>
            )}
            <div className="receipt-line">
              <span className="muted">{flags?.vatRegistered ? `VAT (${flags?.defaultTaxMode})` : 'VAT (not registered)'}</span>
              <span>{formatKes(totals.taxTotalMinor)}</span>
            </div>
            {flags?.enableStaffCommission && totals.commissionTotalMinor > 0 && (
              <div className="receipt-line">
                <span className="muted">Commission estimate</span>
                <span>{formatKes(totals.commissionTotalMinor)}</span>
              </div>
            )}
            <div className="cart-grand">
              <span>Total</span>
              <span>{formatKes(totals.grandTotalMinor)}</span>
            </div>

            <div className="cart-actions">
              <button className="btn" onClick={handleHold} disabled={cart.length === 0 || busy}>
                Hold (F4)
              </button>
              {flags?.enableKitchenTicket && (
                <button
                  className="btn"
                  onClick={handleSendKitchen}
                  disabled={cart.length === 0 || busy || pendingKitchenCount === 0}
                  title="Save order and print pending kitchen/bar tickets"
                >
                  Send Kitchen ({pendingKitchenCount})
                </button>
              )}
              <button className="btn" onClick={clearCart} disabled={cart.length === 0 || busy}>
                Clear
              </button>
            </div>
            <button
              className="btn active pay-btn"
              onClick={openPay}
              disabled={cart.length === 0 || busy}
            >
              Pay {formatKes(totals.grandTotalMinor)} (F12)
            </button>
          </div>
        </aside>
      </div>

      {/* Modals */}
      {modal === 'pay' && (
        <PayModal
          orderType={resolveOrderType()}
          onClose={() => setModal(null)}
          onPaid={(_detail: OrderDetail) => {
            setModal('receipt');
          }}
        />
      )}
      {modal === 'receipt' && lastCompletedOrder && (
        <ReceiptModal detail={lastCompletedOrder} onClose={() => setModal(null)} />
      )}
      {modal === 'held' && <HeldOrdersModal onClose={() => setModal(null)} />}
      {modal === 'orders' && <OrdersModal onClose={() => setModal(null)} />}
             {modal === 'stock' && <StockModal onClose={() => setModal(null)} />}
       {modal === 'stocktake' && <StocktakeModal onClose={() => setModal(null)} />}
      {modal === 'cash' && <CashModal onClose={() => setModal(null)} />}
      {modal === 'catalog-items' && <CatalogModal onClose={() => setModal(null)} />}
      {modal === 'customers' && <CustomersModal onClose={() => setModal(null)} />}
      {modal === 'suppliers' && <SuppliersModal onClose={() => setModal(null)} />}
      {modal === 'settings' && <SettingsModal onClose={() => setModal(null)} />}
      {modal === 'shift' && (
        <ShiftModal
          onClose={() => setModal(null)}
          onClosed={async () => {
            setModal(null);
            await refreshCatalogAndHeld();
          }}
        />
      )}
      {modal === 'signout' && (
        <ShiftModal
          signOutMode
          onClose={() => setModal(null)}
          onClosed={() => {
            setModal(null);
            logout();
          }}
        />
      )}
      {modal === 'menu' && <ModifiersRecipesModal onClose={() => setModal(null)} />}
      {modifierLineId && (() => {
        const line = cart.find((l) => l.localId === modifierLineId);
        if (!line) return null;
        return (
          <LineModifiersModal
            itemId={line.item.id}
            itemName={line.item.name}
            selected={line.modifiers}
            onSave={(mods) => {
              updateLineModifiers(line.localId, mods);
              setModifierLineId(null);
            }}
            onClose={() => setModifierLineId(null)}
          />
        );
      })()}
      {pinDialog}
    </div>
  );
}
