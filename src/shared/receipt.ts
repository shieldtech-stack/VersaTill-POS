import type { OrderDetail, OutletProfile } from './types';
import { formatKes } from './pricing';

function esc(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    return '&quot;';
  });
}

const RECEIPT_STYLE = `
  * { box-sizing: border-box; }
  body { font-family: 'Courier New', monospace; font-size: 12px; margin: 0; padding: 8px; width: 72mm; color: #000; }
  h1 { font-size: 15px; margin: 0 0 2px; text-align: center; }
  .sub { text-align: center; font-size: 11px; margin-bottom: 6px; }
  .meta { font-size: 11px; margin: 4px 0; }
  .row { display: flex; justify-content: space-between; gap: 8px; }
  .sep { border-top: 1px dashed #000; margin: 6px 0; }
  .item { margin: 3px 0; }
  .item-sub { font-size: 10px; padding-left: 8px; }
  .total { font-weight: bold; font-size: 14px; }
  .center { text-align: center; }
  .stamp { font-size: 10px; text-align: center; margin-top: 6px; }
`;

export function buildReceiptHtml(
  profile: OutletProfile,
  detail: OrderDetail,
  options?: { reprint?: boolean; provisionalFiscal?: boolean }
): string {
  const { order, items, payments } = detail;
  const itemRows = items
    .map(
      (item) => `
        <div class="item">
          <div>${esc(item.item_name)}</div>
          <div class="row item-sub">
            <span>${item.quantity} x ${formatKes(item.unit_price_minor)}${
              item.discount_minor > 0 ? ` (-${formatKes(item.discount_minor)})` : ''
            }</span>
            <span>${formatKes(item.line_total_minor)}</span>
          </div>
          ${item.batch_number ? `<div class="item-sub">Batch: ${esc(item.batch_number)}</div>` : ''}
          ${(item.modifiers ?? []).map((m) => `<div class="item-sub">+ ${esc(m.modifier_name)}${m.price_delta_minor ? ` (${formatKes(m.price_delta_minor)})` : ''}</div>`).join('')}
          ${item.assigned_staff_name ? `<div class="item-sub">Staff: ${esc(item.assigned_staff_name)}</div>` : ''}
          ${item.notes ? `<div class="item-sub">Note: ${esc(item.notes)}</div>` : ''}
        </div>`
    )
    .join('');

  const paymentRows = payments
    .map(
      (p) => `
        <div class="row">
          <span>${esc(p.payment_method)}${p.reference_code ? ` (${esc(p.reference_code)})` : ''}</span>
          <span>${formatKes(p.amount_minor)}</span>
        </div>`
    )
    .join('');

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Receipt</title><style>${RECEIPT_STYLE}</style></head>
<body>
  <h1>${esc(profile.business_name)}</h1>
  <div class="sub">${esc(profile.branch_name)}</div>
  <div class="sub">${esc(profile.phone)}</div>
  ${profile.receipt_header ? `<div class="sub">${esc(profile.receipt_header)}</div>` : ''}
  ${profile.tax_pin ? `<div class="sub">PIN: ${esc(profile.tax_pin)}</div>` : ''}
  <div class="sep"></div>
  <div class="meta row"><span>Receipt</span><span>${esc(order.order_number)}</span></div>
  <div class="meta row"><span>Date</span><span>${esc((order.completed_at ?? order.created_at).replace('T', ' ').slice(0, 19))}</span></div>
  <div class="meta row"><span>Cashier</span><span>${esc(order.cashier_name ?? '')}</span></div>
  ${order.table_tag ? `<div class="meta row"><span>Table</span><span>${esc(order.table_tag)}</span></div>` : ''}
  ${order.customer_name ? `<div class="meta row"><span>Customer</span><span>${esc(order.customer_name)}</span></div>` : ''}
  <div class="sep"></div>
  ${itemRows}
  <div class="sep"></div>
  <div class="row"><span>Subtotal</span><span>${formatKes(order.subtotal_minor)}</span></div>
  ${order.discount_minor > 0 ? `<div class="row"><span>Discount</span><span>-${formatKes(order.discount_minor)}</span></div>` : ''}
  <div class="row"><span>Tax (VAT)</span><span>${formatKes(order.tax_minor)}</span></div>
  <div class="row total"><span>TOTAL</span><span>${formatKes(order.grand_total_minor)}</span></div>
  <div class="sep"></div>
  ${paymentRows}
  ${order.change_minor > 0 ? `<div class="row"><span>Change</span><span>${formatKes(order.change_minor)}</span></div>` : ''}
  <div class="sep"></div>
  ${profile.receipt_footer ? `<div class="center">${esc(profile.receipt_footer)}</div>` : ''}
  ${options?.reprint ? '<div class="stamp">*** REPRINT ***</div>' : ''}
  ${options?.provisionalFiscal ? '<div class="stamp">FISCAL_PENDING - provisional receipt</div>' : ''}
</body></html>`;
}

export function buildKitchenTicketHtml(
  profile: OutletProfile,
  detail: OrderDetail,
  route: string
): string {
  const pending = detail.items.filter(
    (i) => i.kitchen_status === 'PENDING' && (i.printer_route ?? 'KITCHEN') === route
  );
  const rows = pending
    .map(
      (item) => `
        <div class="item">
          <div class="row"><span>${item.quantity} x ${esc(item.item_name)}</span></div>
          ${(item.modifiers ?? []).map((m) => `<div class="item-sub">+ ${esc(m.modifier_name)}${m.price_delta_minor ? ` (${formatKes(m.price_delta_minor)})` : ''}</div>`).join('')}
          ${item.notes ? `<div class="item-sub">** ${esc(item.notes)} **</div>` : ''}
        </div>`
    )
    .join('');

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Kitchen Ticket</title><style>${RECEIPT_STYLE}</style></head>
<body>
  <h1>${route === 'BAR' ? 'BAR TICKET' : 'KITCHEN TICKET'}</h1>
  <div class="sub">${esc(profile.business_name)}</div>
  <div class="sep"></div>
  <div class="meta row"><span>Order</span><span>${esc(detail.order.order_number)}</span></div>
  ${detail.order.table_tag ? `<div class="meta row"><span>Table</span><span>${esc(detail.order.table_tag)}</span></div>` : ''}
  <div class="meta row"><span>Time</span><span>${esc(new Date().toISOString().slice(11, 19))}</span></div>
  <div class="sep"></div>
  ${rows || '<div class="center">No pending items</div>'}
  <div class="sep"></div>
</body></html>`;
}
