import fs from 'node:fs/promises';
import net from 'node:net';
import type { OrderDetail, OutletProfile } from '../../src/shared/types';
import { formatKes } from '../../src/shared/pricing';

const ESC = 0x1b;
const GS = 0x1d;

function ascii(value: string): string {
  return value
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2022/g, '*')
    .replace(/\u00d7/g, 'x')
    .replace(/[\r\n]+/g, ' ')
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '?');
}

/**
 * Builds an ESC/POS byte buffer for thermal receipt printers.
 * Supports text styling, 80mm/58mm widths, QR codes, paper cut and cash drawer kick.
 */
export class EscPosBuilder {
  private readonly chunks: Buffer[] = [];

  constructor(readonly width: number = 42) {
    this.raw([ESC, 0x40]); // ESC @ initialize printer
  }

  raw(bytes: number[] | Buffer): this {
    this.chunks.push(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    return this;
  }

  text(value: string): this {
    this.chunks.push(Buffer.from(`${ascii(value)}\n`, 'ascii'));
    return this;
  }

  left(): this {
    return this.raw([ESC, 0x61, 0x00]);
  }

  center(): this {
    return this.raw([ESC, 0x61, 0x01]);
  }

  bold(on: boolean): this {
    return this.raw([ESC, 0x45, on ? 1 : 0]);
  }

  doubleSize(on: boolean): this {
    return this.raw([GS, 0x21, on ? 0x11 : 0x00]);
  }

  separator(): this {
    return this.text('-'.repeat(this.width));
  }

  row(left: string, right: string): this {
    const l = ascii(left);
    const r = ascii(right);
    if (l.length + r.length + 1 > this.width) {
      this.text(l);
      this.text(r.padStart(this.width));
      return this;
    }
    return this.text(l + ' '.repeat(this.width - l.length - r.length) + r);
  }

  feed(lines = 1): this {
    return this.raw([ESC, 0x64, Math.max(0, Math.min(255, lines))]);
  }

  cut(): this {
    return this.raw([GS, 0x56, 0x42, 0x00]); // GS V B 0 partial cut with feed
  }

  kickDrawer(): this {
    return this.raw([ESC, 0x70, 0x00, 0x19, 0xfa]); // ESC p 0 25 250
  }

  qr(value: string): this {
    const data = Buffer.from(value, 'utf8');
    const len = data.length + 3;
    this.raw([GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00]); // model 2
    this.raw([GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, 6]); // module size 6
    this.raw([GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31]); // error correction M
    this.raw(
      Buffer.concat([
        Buffer.from([GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30]),
        data,
      ])
    );
    this.raw([GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30]); // print symbol
    return this;
  }

  build(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

export function buildReceiptEscPos(
  profile: OutletProfile,
  detail: OrderDetail,
  options: {
    reprint?: boolean;
    drawerKick?: boolean;
    width?: number;
    qrData?: string;
  } = {}
): Buffer {
  const { order, items, payments } = detail;
  const b = new EscPosBuilder(options.width ?? 42);

  b.center().bold(true);
  if (profile.business_name.length <= 20) b.doubleSize(true);
  b.text(profile.business_name).doubleSize(false).bold(false);
  b.text(profile.branch_name).text(profile.phone);
  if (profile.receipt_header) b.text(profile.receipt_header);
  if (profile.tax_pin) b.text(`PIN: ${profile.tax_pin}`);

  b.left().separator();
  b.row('Receipt', order.order_number);
  b.row('Date', (order.completed_at ?? order.created_at).replace('T', ' ').slice(0, 19));
  b.row('Cashier', order.cashier_name ?? '');
  if (order.table_tag) b.row('Table', order.table_tag);
  if (order.customer_name) b.row('Customer', order.customer_name);
  b.separator();

  for (const item of items) {
    b.bold(true).text(item.item_name).bold(false);
    b.row(
      `  ${item.quantity} x ${formatKes(item.unit_price_minor)}${
        item.discount_minor > 0 ? ` (-${formatKes(item.discount_minor)})` : ''
      }`,
      formatKes(item.line_total_minor)
    );
    if (item.batch_number) b.text(`  Batch: ${item.batch_number}`);
    if (item.assigned_staff_name) b.text(`  Staff: ${item.assigned_staff_name}`);
    if (item.notes) b.text(`  Note: ${item.notes}`);
  }

  b.separator();
  b.row('Subtotal', formatKes(order.subtotal_minor));
  if (order.discount_minor > 0) b.row('Discount', `-${formatKes(order.discount_minor)}`);
  b.row('Tax (VAT)', formatKes(order.tax_minor));
  b.bold(true).row('TOTAL', formatKes(order.grand_total_minor)).bold(false);
  b.separator();

  for (const p of payments) {
    b.row(
      `${p.payment_method}${p.reference_code ? ` (${p.reference_code})` : ''}`,
      formatKes(p.amount_minor)
    );
  }
  if (order.change_minor > 0) b.row('Change', formatKes(order.change_minor));

  b.separator();
  if (profile.receipt_footer) b.center().text(profile.receipt_footer);
  if (options.reprint) b.text('*** REPRINT ***');
  if (options.qrData) b.feed(1).qr(options.qrData);
  b.left().feed(3).cut();
  if (options.drawerKick) b.kickDrawer();

  return b.build();
}

export function buildKitchenTicketEscPos(
  profile: OutletProfile,
  detail: OrderDetail,
  route: string,
  options: { width?: number } = {}
): Buffer {
  const pending = detail.items.filter(
    (item) => item.kitchen_status === 'PENDING' && (item.printer_route ?? 'KITCHEN') === route
  );
  const b = new EscPosBuilder(options.width ?? 42);

  b.center().bold(true).doubleSize(true).text(route === 'BAR' ? 'BAR TICKET' : 'KITCHEN TICKET');
  b.doubleSize(false).text(profile.business_name).bold(false);
  b.left().separator();
  b.row('Order', detail.order.order_number);
  if (detail.order.table_tag) b.row('Table', detail.order.table_tag);
  b.row('Time', new Date().toISOString().slice(11, 19));
  b.separator();

  if (pending.length === 0) {
    b.center().text('No pending items').left();
  }
  for (const item of pending) {
    b.bold(true).text(`${item.quantity} x ${item.item_name}`).bold(false);
    if (item.modifiers && item.modifiers.length > 0) {
      for (const m of item.modifiers) {
        b.text(`  + ${m.modifier_name}${m.price_delta_minor ? ` (${formatKes(m.price_delta_minor)})` : ''}`);
      }
    }
    if (item.notes) b.text(`  ** ${item.notes} **`);
  }

  b.separator().feed(3).cut();
  return b.build();
}

export async function sendEscPosLan(
  host: string,
  port: number,
  data: Buffer,
  timeoutMs = 5000
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(
      () => finish(new Error(`Printer at ${host}:${port} did not respond within ${Math.round(timeoutMs / 1000)}s.`)),
      timeoutMs
    );

    socket.once('connect', () => {
      socket.write(data, (err) => {
        if (err) finish(err);
        else socket.end(() => finish());
      });
    });
    // Keep the error listener attached so a socket error after cleanup cannot go unhandled.
    socket.on('error', (err) => finish(new Error(`Could not reach printer at ${host}:${port}: ${err.message}`)));
  });
}

export async function sendEscPosSerial(serialPath: string, data: Buffer): Promise<void> {
  const raw = serialPath.trim();
  if (!raw) throw new Error('Serial printer path is not set.');
  const target = /^COM\d+$/i.test(raw) ? `\\\\.\\${raw.toUpperCase()}` : raw;
  const handle = await fs.open(target, 'w');
  try {
    await handle.write(data);
  } finally {
    await handle.close();
  }
}
