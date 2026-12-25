const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, DB_PATH } = require('./db');

const PORT = Number(process.env.CLOUD_PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const TOKEN = process.env.SYNC_TOKEN || '';
const PORTAL_USER = process.env.PORTAL_USER || 'owner';
const PORTAL_PASSWORD = process.env.PORTAL_PASSWORD || '';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const portalSessions = new Map();
const USER_ROLES = ['MANAGER', 'CASHIER', 'PHARMACIST', 'STYLIST'];

// --- Portal login rate limiting ---
const PORTAL_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const PORTAL_LOGIN_MAX_FAILURES = 5;
const PORTAL_LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const portalLoginFailures = new Map(); // key -> { count, firstAt, lockedUntil }
function portalLoginRateLimitKey(username, req) {
  const ip = (req && req.socket && req.socket.remoteAddress) || 'unknown';
  return `${String(username || '').toLowerCase()}|${ip}`;
}
function portalLoginIsLocked(key) {
  const entry = portalLoginFailures.get(key);
  if (!entry) return false;
  if (entry.lockedUntil && entry.lockedUntil > Date.now()) return true;
  if (entry.lockedUntil && entry.lockedUntil <= Date.now()) portalLoginFailures.delete(key);
  return false;
}
function portalLoginRecordFailure(key) {
  const now = Date.now();
  let entry = portalLoginFailures.get(key);
  if (!entry || now - entry.firstAt > PORTAL_LOGIN_WINDOW_MS) {
    entry = { count: 0, firstAt: now, lockedUntil: 0 };
  }
  entry.count += 1;
  if (entry.count >= PORTAL_LOGIN_MAX_FAILURES) {
    entry.lockedUntil = now + PORTAL_LOGIN_LOCKOUT_MS;
  }
  portalLoginFailures.set(key, entry);
}
function portalLoginRecordSuccess(key) {
  portalLoginFailures.delete(key);
}

function sendJson(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'access-control-allow-origin': '*',
  });
  res.end(payload);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 10 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseJson(s) {
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function checkAuth(req) {
  if (!TOKEN) return true;
  const h = req.headers['authorization'] || '';
  return h === `Bearer ${TOKEN}`;
}

function nowIso() {
  return new Date().toISOString();
}

// --- Portal auth helpers ---
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers['cookie'] || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return out;
}

function getPortalSession(req) {
  const token = parseCookies(req).vt_portal;
  if (!token) return null;
  const s = portalSessions.get(token);
  if (!s) return null;
  if (s.expiresAt <= Date.now()) {
    portalSessions.delete(token);
    return null;
  }
  return { token, username: s.username, role: s.role || 'MANAGER', userId: s.userId || null, expiresAt: s.expiresAt };
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 32).toString('hex');
  return salt + ':' + derived;
}

function validPin(value) {
  const pin = String(value == null ? '' : value).trim();
  if (!/^\d{4,8}$/.test(pin)) throw new Error('PIN must be 4 to 8 digits.');
  return pin;
}

function clampCommission(value) {
  const n = Math.round(Number(value) || 0);
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new Error('Commission must be between 0 and 100 percent.');
  return n;
}

function portalUserOut(row) {
  return {
    id: row.id,
    full_name: row.full_name,
    username: row.username,
    role: row.role,
    commission_rate_bps: row.commission_rate_bps,
    is_active: row.is_active,
  };
}

function portalUserPayload(row, pinHash) {
  const payload = portalUserOut(row);
  if (pinHash) payload.pin_hash = pinHash;
  return payload;
}

// --- Pull changes feed helpers ---
function emitPullChange(aggregateType, aggregateId, payload) {
  db.prepare(
    'INSERT INTO pull_changes (aggregate_type, aggregate_id, payload_json, created_at) VALUES (?, ?, ?, ?)'
  ).run(aggregateType, aggregateId, JSON.stringify(payload), nowIso());
}

function catalogPayload(r) {
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    category_id: r.category_id,
    barcode: r.barcode != null ? r.barcode : null,
    generic_name: r.generic_name != null ? r.generic_name : null,
    item_type: r.item_type,
    vertical_scope: r.vertical_scope,
    selling_price_minor: r.selling_price_minor,
    cost_price_minor: r.cost_price_minor,
    tax_rate_bps: r.tax_rate_bps,
    reorder_level: r.reorder_level,
    printer_route: r.printer_route,
    is_controlled_drug: r.is_controlled_drug,
    service_duration_mins: r.service_duration_mins != null ? r.service_duration_mins : null,
    is_active: r.is_active,
    stock_qty: r.stock_qty,
  };
}

function categoryPayload(r) {
  return {
    id: r.id,
    name: r.name,
    vertical_scope: r.vertical_scope,
    color_hex: r.color_hex,
    sort_order: r.sort_order,
  };
}

// --- WO-VT-032: customer ledger and stock consistency helpers ---

function ensureCloudCustomer(customerId, fullName) {
  db.prepare(
    `INSERT OR IGNORE INTO customers (id, full_name, phone, credit_limit_minor, credit_balance_minor, is_active, updated_at, payload_json)
     VALUES (?, ?, NULL, 0, 0, 1, ?, ?)`
  ).run(
    String(customerId),
    String(fullName || 'Customer'),
    nowIso(),
    JSON.stringify({ id: String(customerId), full_name: String(fullName || 'Customer') })
  );
}

function recomputeCloudCustomerBalance(customerId) {
  const agg = db
    .prepare(
      'SELECT COUNT(*) AS c, COALESCE(SUM(amount_minor), 0) AS s FROM customer_ledger_events WHERE customer_id = ?'
    )
    .get(String(customerId));
  if (!agg || Number(agg.c) === 0) return;
  db.prepare('UPDATE customers SET credit_balance_minor = ?, updated_at = ? WHERE id = ?').run(
    Math.round(Number(agg.s) || 0),
    nowIso(),
    String(customerId)
  );
}

function insertCloudLedgerEvent(ledgerId, eventId, terminal, payload, createdAt, receivedAt) {
  const customerId = String(payload.customer_id || '');
  if (!ledgerId || !customerId) return { inserted: false, customerId: '' };
  ensureCloudCustomer(customerId, payload.customer_name);
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO customer_ledger_events
         (ledger_id, event_id, customer_id, entry_type, amount_minor, reference_id, reference_code,
          payment_method, shift_id, user_id, notes, terminal, created_at, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(ledgerId),
      String(eventId || ''),
      customerId,
      String(payload.entry_type || 'ADJUSTMENT'),
      Math.round(Number(payload.amount_minor || 0)),
      payload.reference_id != null ? String(payload.reference_id) : null,
      payload.reference_code != null ? String(payload.reference_code) : null,
      payload.payment_method != null ? String(payload.payment_method) : null,
      payload.shift_id != null ? String(payload.shift_id) : null,
      payload.user_id != null ? String(payload.user_id) : null,
      payload.notes != null ? String(payload.notes) : null,
      String(terminal || 'UNKNOWN'),
      String(payload.created_at || createdAt || nowIso()),
      String(receivedAt || nowIso())
    );
  if (result.changes === 0) return { inserted: false, customerId };
  recomputeCloudCustomerBalance(customerId);
  return { inserted: true, customerId };
}

function recordStockConflict(eventId, terminal, movementId, itemId, delta, stockBefore, createdAt) {
  db.prepare(
    `INSERT OR IGNORE INTO stock_conflicts
       (id, movement_id, event_id, terminal, item_id, qty_delta, stock_before, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`
  ).run(
    crypto.randomUUID(),
    movementId,
    String(eventId || ''),
    String(terminal || 'UNKNOWN'),
    itemId,
    delta,
    Number(stockBefore) || 0,
    String(createdAt || nowIso())
  );
}

function applyStockMovementEvent(eventId, terminal, payload, createdAt) {
  const itemId = String(payload.item_id || '');
  if (!itemId) return 'SKIPPED';
  const movementId = String(payload.id || payload.movement_id || eventId);
  const delta = Number(payload.qty_delta || 0);
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO stock_movement_events
         (movement_id, event_id, item_id, qty_delta, terminal, created_at, applied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      movementId,
      String(eventId || ''),
      itemId,
      delta,
      String(terminal || 'UNKNOWN'),
      String(createdAt || nowIso()),
      nowIso()
    );
  if (inserted.changes === 0) return 'DUPLICATE';
  const item = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(itemId);
  if (!item) {
    recordStockConflict(eventId, terminal, movementId, itemId, delta, 0, createdAt);
    return 'CONFLICT';
  }
  const stockBefore = Number(item.stock_qty) || 0;
  const next = stockBefore + delta;
  if (next < -1e-9) {
    // Do not let a late or out-of-order movement make stock negative.
    // Keep the movement recorded in one OPEN conflict for review.
    recordStockConflict(eventId, terminal, movementId, itemId, delta, stockBefore, createdAt);
    return 'CONFLICT';
  }
  db.prepare('UPDATE catalog_items SET stock_qty = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), itemId);
  const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(itemId);
  if (row) emitPullChange('CATALOG_ITEM', itemId, catalogPayload(row));
  return 'APPLIED';
}

function applyCustomerProfileEvent(c) {
  const id = String(c.id);
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  const strOrNull = (value, fallback) =>
    value !== undefined ? (value == null || value === '' ? null : String(value)) : fallback;
  const snapshotBalance = Math.round(Number(c.credit_balance_minor || 0));
  if (!existing) {
    db.prepare(
      `INSERT INTO customers (id, customer_code, full_name, phone, email, address, credit_limit_minor, credit_balance_minor, notes, is_active, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      c.customer_code != null ? String(c.customer_code) : null,
      String(c.full_name || ''),
      c.phone != null ? String(c.phone) : null,
      c.email != null ? String(c.email) : null,
      c.address != null ? String(c.address) : null,
      Math.round(Number(c.credit_limit_minor || 0)),
      snapshotBalance,
      c.notes != null ? String(c.notes) : null,
      Number(c.is_active != null ? c.is_active : 1) ? 1 : 0,
      nowIso(),
      JSON.stringify(c)
    );
  } else {
    db.prepare(
      `UPDATE customers SET
         customer_code = ?, full_name = ?, phone = ?, email = ?, address = ?,
         credit_limit_minor = ?, notes = ?, is_active = ?, updated_at = ?, payload_json = ?
       WHERE id = ?`
    ).run(
      strOrNull(c.customer_code, existing.customer_code),
      c.full_name != null ? String(c.full_name) : existing.full_name,
      strOrNull(c.phone, existing.phone),
      strOrNull(c.email, existing.email),
      strOrNull(c.address, existing.address),
      c.credit_limit_minor != null ? Math.round(Number(c.credit_limit_minor)) : existing.credit_limit_minor,
      strOrNull(c.notes, existing.notes),
      c.is_active != null ? (Number(c.is_active) ? 1 : 0) : existing.is_active,
      nowIso(),
      JSON.stringify(c),
      id
    );
  }
  const ledgerCount = db
    .prepare('SELECT COUNT(*) AS c FROM customer_ledger_events WHERE customer_id = ?')
    .get(id).c;
  if (ledgerCount > 0) {
    // Ledger events are the source of truth. Ignore the snapshot balance.
    recomputeCloudCustomerBalance(id);
  } else if (existing) {
    // Legacy fallback for tills that only send balance snapshots.
    db.prepare('UPDATE customers SET credit_balance_minor = ? WHERE id = ?').run(snapshotBalance, id);
  }
}

// --- Push handler ---
async function handlePush(req, res) {
  if (!checkAuth(req)) return sendJson(res, 401, { error: 'unauthorized' });
  const raw = await readBody(req);
  const body = parseJson(raw);
  if (!body || !Array.isArray(body.events)) {
    return sendJson(res, 400, { error: 'events array required' });
  }

  const terminal = String(body.terminal || 'UNKNOWN');
  db.prepare(
    "INSERT INTO terminals (terminal_id, last_seen) VALUES (?, ?) ON CONFLICT(terminal_id) DO UPDATE SET last_seen = excluded.last_seen"
  ).run(terminal, nowIso());

  let accepted = 0;
  let duplicates = 0;

  const tx = db.transaction(() => {
    for (const ev of body.events) {
      if (!ev || typeof ev.event_id !== 'string') continue;
      const eventId = ev.event_id;
      const exists = db.prepare('SELECT 1 FROM events WHERE event_id = ?').get(eventId);
      if (exists) {
        duplicates += 1;
        continue;
      }
      db.prepare(
        `INSERT INTO events (event_id, terminal, aggregate_type, aggregate_id, operation, payload_json, created_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        eventId,
        terminal,
        String(ev.aggregate_type || ''),
        String(ev.aggregate_id || ''),
        String(ev.operation || 'INSERT'),
        JSON.stringify(ev.payload ?? null),
        String(ev.created_at || nowIso()),
        nowIso()
      );
      accepted += 1;

      const agg = String(ev.aggregate_type || '');
      const payload = ev.payload || {};
      if (agg === 'ORDER') {
        const o = payload.order || payload;
        const id = o.id || ev.aggregate_id;
        if (id) {
          db.prepare(
            `INSERT INTO orders (id, order_number, terminal, status, grand_total_minor, tax_minor, amount_paid_minor, change_minor, created_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               order_number = excluded.order_number,
               status = excluded.status,
               grand_total_minor = excluded.grand_total_minor,
               tax_minor = excluded.tax_minor,
               amount_paid_minor = excluded.amount_paid_minor,
               change_minor = excluded.change_minor,
               payload_json = excluded.payload_json`
          ).run(
            id,
            o.order_number || null,
            terminal,
            o.status || 'COMPLETED',
            Number(o.grand_total_minor || 0),
            Number(o.tax_minor || 0),
            Number(o.amount_paid_minor || 0),
            Number(o.change_minor || 0),
            o.created_at || ev.created_at || nowIso(),
            JSON.stringify(payload)
          );
        }
      } else if (agg === 'STOCK_MOVEMENT') {
        const outcome = applyStockMovementEvent(eventId, terminal, payload, ev.created_at);
        if (outcome === 'DUPLICATE') duplicates += 1;
      } else if (agg === 'CUSTOMER_LEDGER') {
        const ledgerId = String(payload.id || payload.ledger_id || '');
        const result = insertCloudLedgerEvent(ledgerId, eventId, terminal, payload, ev.created_at, nowIso());
        if (!result.inserted) duplicates += 1;
      } else if (agg === 'CATALOG_ITEM') {
        const c = payload && typeof payload === 'object' ? payload : {};
        const itemId = String(c.id || ev.aggregate_id || '');
        if (itemId) {
          const existing = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(itemId);
          const strOr = (value, fallback) => (value != null ? String(value) : fallback);
          if (existing) {
            // Catalog fields come from the till. Stock stays with the cloud, which
            // also applies stock movements from every terminal.
            db.prepare(
              `UPDATE catalog_items SET
                 sku = ?, name = ?, barcode = ?, generic_name = ?, category_id = ?,
                 vertical_scope = ?, item_type = ?, selling_price_minor = ?, cost_price_minor = ?,
                 tax_rate_bps = ?, reorder_level = ?, printer_route = ?, is_controlled_drug = ?,
                 service_duration_mins = ?, is_active = ?, updated_at = ?, payload_json = ?
               WHERE id = ?`
            ).run(
              strOr(c.sku, existing.sku),
              strOr(c.name, existing.name),
              c.barcode !== undefined ? (c.barcode || null) : existing.barcode,
              c.generic_name !== undefined ? (c.generic_name || null) : existing.generic_name,
              c.category_id !== undefined ? (c.category_id || null) : existing.category_id,
              strOr(c.vertical_scope, existing.vertical_scope),
              strOr(c.item_type, existing.item_type),
              c.selling_price_minor != null ? Number(c.selling_price_minor) : existing.selling_price_minor,
              c.cost_price_minor != null ? Number(c.cost_price_minor) : existing.cost_price_minor,
              c.tax_rate_bps != null ? Number(c.tax_rate_bps) : existing.tax_rate_bps,
              c.reorder_level != null ? Number(c.reorder_level) : existing.reorder_level,
              strOr(c.printer_route, existing.printer_route),
              c.is_controlled_drug != null ? (Number(c.is_controlled_drug) ? 1 : 0) : existing.is_controlled_drug,
              c.service_duration_mins !== undefined
                ? (c.service_duration_mins == null || c.service_duration_mins === '' ? null : Number(c.service_duration_mins))
                : existing.service_duration_mins,
              c.is_active != null ? (Number(c.is_active) ? 1 : 0) : existing.is_active,
              nowIso(),
              JSON.stringify(c),
              itemId
            );
          } else {
            db.prepare(
              `INSERT INTO catalog_items (
                 id, sku, name, barcode, generic_name, category_id, vertical_scope, item_type,
                 selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level,
                 printer_route, is_controlled_drug, service_duration_mins, is_active, updated_at, payload_json
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              itemId,
              strOr(c.sku, null),
              strOr(c.name, ''),
              c.barcode ? String(c.barcode) : null,
              c.generic_name ? String(c.generic_name) : null,
              c.category_id || null,
              strOr(c.vertical_scope, 'ALL'),
              strOr(c.item_type, 'STOCKED'),
              Number(c.selling_price_minor || 0),
              Number(c.cost_price_minor || 0),
              Number(c.tax_rate_bps || 0),
              Number.isFinite(Number(c.stock_qty)) ? Number(c.stock_qty) : 0,
              Number(c.reorder_level || 0),
              strOr(c.printer_route, 'RECEIPT'),
              Number(c.is_controlled_drug) ? 1 : 0,
              c.service_duration_mins == null || c.service_duration_mins === '' ? null : Number(c.service_duration_mins),
              c.is_active != null ? (Number(c.is_active) ? 1 : 0) : 1,
              nowIso(),
              JSON.stringify(c)
            );
          }
          const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(itemId);
          if (row) emitPullChange('CATALOG_ITEM', itemId, catalogPayload(row));
        }
      } else if (agg === 'CUSTOMER') {
        const c = payload;
        if (c && c.id) applyCustomerProfileEvent(c);
      } else if (agg === 'USER') {
        const u = payload;
        if (u && u.id) {
          const pinHash = typeof u.pin_hash === 'string' && u.pin_hash ? u.pin_hash : null;
          db.prepare(
            `INSERT INTO users (id, full_name, username, role, commission_rate_bps, is_active, pin_hash, updated_at, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               full_name = excluded.full_name,
               username = excluded.username,
               role = excluded.role,
               commission_rate_bps = excluded.commission_rate_bps,
               is_active = excluded.is_active,
               updated_at = excluded.updated_at,
               payload_json = excluded.payload_json`
          ).run(
            String(u.id),
            String(u.full_name || ''),
            String(u.username || ''),
            USER_ROLES.includes(String(u.role)) ? String(u.role) : 'CASHIER',
            Number(u.commission_rate_bps || 0),
            Number(u.is_active != null ? u.is_active : 1) ? 1 : 0,
            pinHash,
            nowIso(),
            JSON.stringify(u)
          );
        }
      }
    }
  });
  tx();

  const openConflicts = db.prepare("SELECT COUNT(*) AS c FROM stock_conflicts WHERE status = 'OPEN'").get().c;
  sendJson(res, 200, {
    accepted,
    duplicates,
    conflicts: Number(openConflicts) || 0,
    total: body.events.length,
  });
}

// --- Stock conflict visibility and recovery (WO-VT-032) ---
function handleListStockConflicts(req, res, urlObj) {
  if (!checkAuth(req)) return sendJson(res, 401, { error: 'unauthorized' });
  const status = String(urlObj.searchParams.get('status') || 'OPEN').toUpperCase();
  if (!['OPEN', 'RESOLVED', 'ALL'].includes(status)) {
    return sendJson(res, 400, { error: 'status must be OPEN, RESOLVED or ALL' });
  }
  const rows =
    status === 'ALL'
      ? db.prepare('SELECT * FROM stock_conflicts ORDER BY created_at DESC, rowid DESC LIMIT 200').all()
      : db
          .prepare('SELECT * FROM stock_conflicts WHERE status = ? ORDER BY created_at DESC, rowid DESC LIMIT 200')
          .all(status);
  sendJson(res, 200, { conflicts: rows });
}

async function handleResolveStockConflict(req, res, conflictId) {
  if (!checkAuth(req)) return sendJson(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req));
  if (!body) return sendJson(res, 400, { error: 'invalid body' });
  const resolution = String(body.resolution || '').toUpperCase();
  if (resolution !== 'APPLY' && resolution !== 'DISMISS') {
    return sendJson(res, 400, { error: 'resolution must be APPLY or DISMISS' });
  }
  const conflict = db.prepare('SELECT * FROM stock_conflicts WHERE id = ?').get(conflictId);
  if (!conflict) return sendJson(res, 404, { error: 'conflict not found' });
  if (conflict.status === 'RESOLVED') return sendJson(res, 409, { error: 'conflict is already resolved' });
  const result = db.transaction(() => {
    if (resolution === 'APPLY') {
      const item = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(conflict.item_id);
      if (!item) return { error: 'item not found', status: 409 };
      const next = (Number(item.stock_qty) || 0) + Number(conflict.qty_delta || 0);
      db.prepare('UPDATE catalog_items SET stock_qty = ?, updated_at = ? WHERE id = ?').run(
        next,
        nowIso(),
        conflict.item_id
      );
      const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(conflict.item_id);
      if (row) emitPullChange('CATALOG_ITEM', conflict.item_id, catalogPayload(row));
    }
    db.prepare(
      'UPDATE stock_conflicts SET status = ?, resolution = ?, note = ?, resolved_at = ? WHERE id = ?'
    ).run('RESOLVED', resolution, body.note != null ? String(body.note) : null, nowIso(), conflict.id);
    return { conflict: db.prepare('SELECT * FROM stock_conflicts WHERE id = ?').get(conflict.id) };
  })();
  if (result.error) return sendJson(res, result.status || 400, { error: result.error });
  sendJson(res, 200, result);
}

// --- Presence handler ---
async function handlePresence(req, res) {
  if (!checkAuth(req)) return sendJson(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req));
  if (!body) return sendJson(res, 400, { error: 'invalid body' });
  const terminal = String(body.terminal || 'UNKNOWN');
  const user = body.user && typeof body.user === 'object' ? body.user : null;
  db.prepare(
    `INSERT INTO terminals (terminal_id, last_seen, active_user_id, active_user_name, active_user_role, shift_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(terminal_id) DO UPDATE SET
       last_seen = excluded.last_seen,
       active_user_id = excluded.active_user_id,
       active_user_name = excluded.active_user_name,
       active_user_role = excluded.active_user_role,
       shift_id = excluded.shift_id`
  ).run(
    terminal,
    nowIso(),
    user && user.id ? String(user.id) : null,
    user && user.full_name ? String(user.full_name) : null,
    user && user.role ? String(user.role) : null,
    body.shift_id ? String(body.shift_id) : null
  );
  sendJson(res, 200, { ok: true });
}

// --- Pull handler ---
function handlePull(req, res, urlObj) {
  if (!checkAuth(req)) return sendJson(res, 401, { error: 'unauthorized' });
  const since = Number(urlObj.searchParams.get('since_seq') || '0');
  const cursor = Number.isFinite(since) && since > 0 ? Math.floor(since) : 0;

  const rows = db
    .prepare('SELECT seq, aggregate_type, aggregate_id, payload_json FROM pull_changes WHERE seq > ? ORDER BY seq ASC LIMIT 500')
    .all(cursor);

  const changes = rows.map((r) => ({
    aggregate_type: r.aggregate_type,
    aggregate_id: r.aggregate_id,
    payload: JSON.parse(r.payload_json),
  }));

  const nextCursor = rows.length > 0 ? rows[rows.length - 1].seq : cursor;
  const maxSeqRow = db.prepare('SELECT MAX(seq) AS m FROM pull_changes').get();
  const maxSeq = maxSeqRow && maxSeqRow.m != null ? Number(maxSeqRow.m) : 0;

  sendJson(res, 200, { changes, next_cursor: nextCursor, max_seq: maxSeq });
}

// --- Portal helpers ---
function portalHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>VersaTill Owner Portal</title>
<style>
  :root { --bg:#0f172a; --card:#1e293b; --text:#e2e8f0; --muted:#94a3b8; --accent:#38bdf8; --ok:#22c55e; --warn:#f59e0b; --danger:#ef4444; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--text); }
  header { padding:16px 24px; border-bottom:1px solid #334155; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; }
  header h1 { margin:0; font-size:20px; }
  .tabs { display:flex; gap:8px; flex-wrap:wrap; }
  .tab { padding:8px 14px; border:1px solid #334155; background:transparent; color:var(--text); border-radius:8px; cursor:pointer; }
  .tab.active { background:var(--accent); color:#0f172a; border-color:var(--accent); }
  main { padding:24px; max-width:1200px; margin:0 auto; }
  .grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(220px,1fr)); gap:16px; margin-bottom:24px; }
  .card { background:var(--card); border:1px solid #334155; border-radius:12px; padding:16px; }
  .card h3 { margin:0 0 8px; font-size:13px; color:var(--muted); text-transform:uppercase; }
  .card .big { font-size:28px; font-weight:700; }
  table { width:100%; border-collapse:collapse; }
  th, td { padding:10px; border-bottom:1px solid #334155; text-align:left; font-size:14px; }
  th { color:var(--muted); font-weight:600; }
  .row { display:flex; gap:12px; align-items:center; margin-bottom:12px; flex-wrap:wrap; }
  input, select { padding:8px 10px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:var(--text); }
  button.primary { padding:8px 14px; border:none; border-radius:8px; background:var(--accent); color:#0f172a; cursor:pointer; font-weight:600; }
  button.danger { padding:6px 10px; border:none; border-radius:8px; background:var(--danger); color:#fff; cursor:pointer; font-weight:600; font-size:12px; }
  button.small { padding:6px 10px; border:1px solid #334155; border-radius:8px; background:transparent; color:var(--text); cursor:pointer; font-size:12px; }
  .muted { color:var(--muted); font-size:13px; }
  .login-wrap { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; background:var(--bg); padding:24px; z-index:50; }
  .hidden { display:none; }
  .login-wrap.hidden { display:none; }
  .alert { color:var(--warn); }
  .ok { color:var(--ok); }
</style>
</head>
<body>
<div id="login" class="login-wrap hidden">
  <div class="card" style="max-width:360px;width:100%;">
    <h2 style="margin:0 0 12px;">Owner Portal Login</h2>
    <div style="display:grid;gap:10px;">
      <input id="login-user" placeholder="Username" autocomplete="username" />
      <input id="login-pass" type="password" placeholder="Password" autocomplete="current-password" />
      <button class="primary" id="login-btn">Sign in</button>
      <div id="login-err" class="muted" style="color:var(--danger);"></div>
    </div>
  </div>
</div>
<header>
  <h1>Owner Portal</h1>
  <div class="row" style="margin:0;">
    <div class="tabs">
      <button class="tab active" data-view="dashboard">Dashboard</button>
      <button class="tab" data-view="catalog">Catalog</button>
      <button class="tab" data-view="categories">Categories</button>
      <button class="tab" data-view="orders">Orders</button>
      <button class="tab" data-view="debtors">Debtors</button>
      <button class="tab" data-view="terminals">Terminals</button>
      <button class="tab" data-view="users">Users</button>
    </div>
    <span id="whoami" class="muted"></span>
    <button class="small" id="logout-btn">Sign out</button>
  </div>
</header>
<main>
  <section id="view-dashboard">
    <div class="grid" id="kpis"></div>
    <div class="card">
      <h3>Low stock alerts</h3>
      <table><thead><tr><th>SKU</th><th>Name</th><th>Stock</th><th>Reorder</th></tr></thead><tbody id="lowstock"></tbody></table>
    </div>
  </section>
  <section id="view-catalog" class="hidden">
    <div class="card" style="margin-bottom:16px;">
      <h3 style="margin:0 0 10px;text-transform:none;color:var(--text);">Add item</h3>
      <div class="row">
        <input id="c-sku" placeholder="SKU" />
        <input id="c-name" placeholder="Name" />
        <input id="c-price" placeholder="Price (KES)" type="number" step="0.01" />
        <input id="c-cost" placeholder="Cost (KES)" type="number" step="0.01" />
        <input id="c-stock" placeholder="Stock" type="number" step="0.01" />
        <input id="c-reorder" placeholder="Reorder" type="number" step="0.01" />
        <select id="c-type"><option>STOCKED</option><option>NON_STOCK</option><option>SERVICE</option><option>BATCHED</option></select>
        <select id="c-scope"><option>ALL</option><option>RETAIL</option><option>RESTAURANT</option><option>PHARMACY</option><option>SALON</option></select>
        <select id="c-cat"><option value="">No category</option></select>
        <select id="c-tax"><option value="0">No VAT</option><option value="1600">16%</option></select>
        <button class="primary" id="c-add">Add item</button>
      </div>
    </div>
    <div class="card">
      <table><thead><tr><th>SKU</th><th>Name</th><th>Category</th><th>Type</th><th>Scope</th><th>Price</th><th>Stock</th><th></th></tr></thead><tbody id="catrows"></tbody></table>
    </div>
  </section>
  <section id="view-categories" class="hidden">
    <div class="card" style="margin-bottom:16px;">
      <h3 style="margin:0 0 10px;text-transform:none;color:var(--text);">Add category</h3>
      <div class="row">
        <input id="cat-name" placeholder="Name" />
        <select id="cat-scope"><option>ALL</option><option>RETAIL</option><option>RESTAURANT</option><option>PHARMACY</option><option>SALON</option></select>
        <input id="cat-color" placeholder="Color (#hex)" value="#334155" />
        <button class="primary" id="cat-add">Add category</button>
      </div>
    </div>
    <div class="card">
      <table><thead><tr><th>Name</th><th>Scope</th><th>Color</th><th></th></tr></thead><tbody id="catlist"></tbody></table>
    </div>
  </section>
  <section id="view-orders" class="hidden">
    <div class="card">
      <table><thead><tr><th>Order #</th><th>Terminal</th><th>Cashier</th><th>Customer</th><th>Payment</th><th>Credit</th><th>Status</th><th>Total</th><th>Tax</th><th>Created</th></tr></thead><tbody id="orderrows"></tbody></table>
    </div>
  </section>
  <section id="view-debtors" class="hidden">
    <div class="card">
      <table><thead><tr><th>Customer</th><th>Phone</th><th>Owes</th><th>Credit limit</th><th>Available</th></tr></thead><tbody id="debtorrows"></tbody></table>
    </div>
  </section>
  <section id="view-terminals" class="hidden">
    <div class="card">
      <table><thead><tr><th>Terminal</th><th>Logged in user</th><th>Role</th><th>Shift</th><th>Last seen</th></tr></thead><tbody id="terminalrows"></tbody></table>
    </div>
  </section>
  <section id="view-users" class="hidden">
    <div class="card" style="margin-bottom:16px;">
      <h3 style="margin:0 0 10px;text-transform:none;color:var(--text);">Add user</h3>
      <div class="row">
        <input id="u-name" placeholder="Full name" />
        <input id="u-username" placeholder="Username" />
        <select id="u-role"><option>MANAGER</option><option selected>CASHIER</option><option>PHARMACIST</option><option>STYLIST</option></select>
        <input id="u-pin" placeholder="PIN (4-8 digits)" inputmode="numeric" />
        <input id="u-comm" placeholder="Commission %" type="number" step="0.01" value="0" />
        <button class="primary" id="u-add">Add user</button>
      </div>
      <div class="muted" style="margin-top:8px;">Changes reach the till on its next sync. A new PIN works at till login only; a user who is already logged in stays logged in.</div>
    </div>
    <div class="card">
      <table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Commission</th><th>Status</th><th>PIN</th><th></th></tr></thead><tbody id="userrows"></tbody></table>
    </div>
  </section>
</main>
<script>
  const API = '';
  function fmtMinor(m){ const n=Number(m||0); return 'KES ' + (n/100).toLocaleString('en-KE',{minimumFractionDigits:2,maximumFractionDigits:2}); }
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  const tabs = document.querySelectorAll('.tab');
  tabs.forEach(t => t.addEventListener('click', () => {
    tabs.forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    const v = t.dataset.view;
    ['dashboard','catalog','categories','orders','debtors','terminals','users'].forEach(n => {
      document.getElementById('view-'+n).classList.toggle('hidden', n !== v);
    });
    if (v === 'dashboard') loadDashboard();
    if (v === 'catalog') loadCatalog();
    if (v === 'categories') loadCategories();
    if (v === 'orders') loadOrders();
    if (v === 'debtors') loadDebtors();
    if (v === 'terminals') loadTerminals();
    if (v === 'users') loadUsers();
  }));

  const loginWrap = document.getElementById('login');
  function showLogin(){
    loginWrap.classList.remove('hidden');
    document.getElementById('whoami').textContent = '';
    const err = document.getElementById('login-err');
    if (err && err.dataset.sticky !== '1') err.textContent = '';
  }
  function hideLogin(username){
    document.getElementById('whoami').textContent = username ? 'Signed in as ' + username : '';
    loginWrap.classList.add('hidden');
  }
  async function request(p, opts){
    const r = await fetch(API + p, opts);
    if (r.status === 401) { showLogin(); throw new Error('Login required.'); }
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || ('Request failed (' + r.status + ')'));
    return body;
  }
  async function get(p){ return request(p); }
  async function post(p, b){ return request(p, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(b) }); }
  async function put(p, b){ return request(p, { method:'PUT', headers:{'content-type':'application/json'}, body:JSON.stringify(b) }); }
  async function del(p){ return request(p, { method:'DELETE' }); }

  async function doLogin(){
    const username = document.getElementById('login-user').value.trim();
    const password = document.getElementById('login-pass').value;
    const err = document.getElementById('login-err');
    err.dataset.sticky = '1';
    err.textContent = '';
    const r = await fetch(API + '/api/v1/portal/login', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ username, password }) });
    const b = await r.json().catch(() => ({}));
    err.dataset.sticky = '0';
    if (!r.ok) { err.textContent = b.error || 'Login failed.'; return; }
    document.getElementById('login-pass').value = '';
    hideLogin(b.username || username);
    loadDashboard().catch(() => {});
    loadCategoriesList().catch(() => {});
  }
  async function doLogout(){
    await fetch(API + '/api/v1/portal/logout', { method:'POST' });
    showLogin();
  }
  async function initSession(){
    try {
      const r = await fetch(API + '/api/v1/portal/session');
      const s = await r.json();
      if (r.ok && s.authenticated) {
        hideLogin(s.username);
        loadDashboard().catch(() => {});
        loadCategoriesList().catch(() => {});
        return;
      }
    } catch {}
    showLogin();
  }
  document.getElementById('login-btn').addEventListener('click', () => { doLogin().catch((e) => { document.getElementById('login-err').textContent = e.message; }); });
  document.getElementById('login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin().catch(() => {}); });
  document.getElementById('login-user').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('login-pass').focus(); });
  document.getElementById('logout-btn').addEventListener('click', () => { doLogout().catch(() => {}); });

  async function loadDashboard() {
    const d = await get('/api/v1/portal/dashboard');
    const k = document.getElementById('kpis');
    k.innerHTML = '';
    const cards = [
      ['Orders', d.order_count],
      ['Gross sales', fmtMinor(d.gross_sales_minor)],
      ['Credit sales', fmtMinor(d.credit_sales_minor)],
      ['Outstanding debt', fmtMinor(d.outstanding_debt_minor)],
      ['Tax', fmtMinor(d.tax_minor)],
      ['Terminals', d.terminal_count],
    ];
    for (const [l,v] of cards) {
      const c = document.createElement('div'); c.className='card';
      c.innerHTML = '<h3>'+l+'</h3><div class="big">'+v+'</div>';
      k.appendChild(c);
    }
    const ls = document.getElementById('lowstock');
    ls.innerHTML = '';
    for (const it of (d.low_stock || [])) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>'+it.sku+'</td><td>'+it.name+'</td><td class="alert">'+it.stock_qty+'</td><td>'+it.reorder_level+'</td>';
      ls.appendChild(tr);
    }
  }

  let categoriesCache = [];
  async function loadCategoriesList() {
    categoriesCache = await get('/api/v1/portal/categories');
    const sel = document.getElementById('c-cat');
    sel.innerHTML = '<option value="">No category</option>';
    for (const c of categoriesCache) {
      const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; sel.appendChild(o);
    }
  }

  async function loadCatalog() {
    await loadCategoriesList();
    const items = await get('/api/v1/portal/catalog');
    const tb = document.getElementById('catrows');
    tb.innerHTML = '';
    for (const it of items) {
      const tr = document.createElement('tr');
      const cat = categoriesCache.find(c=>c.id===it.category_id);
      tr.innerHTML = '<td>'+it.sku+'</td><td>'+it.name+'</td><td>'+(cat?cat.name:'—')+'</td><td>'+it.item_type+'</td><td>'+it.vertical_scope+'</td><td>'+fmtMinor(it.selling_price_minor)+'</td><td>'+it.stock_qty+'</td>'+
        '<td><button class="small" data-act="stock" data-id="'+it.id+'">Stock +/-</button> <button class="small" data-act="edit" data-id="'+it.id+'">Edit</button> <button class="danger" data-act="del" data-id="'+it.id+'">Remove</button></td>';
      tb.appendChild(tr);
    }
    tb.querySelectorAll('button').forEach(b => b.addEventListener('click', async (e) => {
      const id = e.target.dataset.id;
      const act = e.target.dataset.act;
      const item = items.find(x=>x.id===id);
      if (act === 'stock') {
        const v = prompt('Adjust stock for '+item.name+' (use negative to reduce):', '0');
        if (v === null) return;
        const delta = Number(v);
        if (!Number.isFinite(delta) || delta === 0) return;
        await post('/api/v1/portal/catalog/'+id+'/stock', { delta });
        loadCatalog();
      } else if (act === 'edit') {
        const price = prompt('Selling price (KES) for '+item.name+':', (item.selling_price_minor/100).toFixed(2));
        if (price === null) return;
        const stock = prompt('Stock for '+item.name+':', item.stock_qty);
        if (stock === null) return;
        await put('/api/v1/portal/catalog/'+id, { selling_price_minor: Math.round(Number(price)*100), stock_qty: Number(stock) });
        loadCatalog();
      } else if (act === 'del') {
        if (!confirm('Remove '+item.name+'?')) return;
        await del('/api/v1/portal/catalog/'+id);
        loadCatalog();
      }
    }));
  }

  async function loadCategories() {
    const cats = await get('/api/v1/portal/categories');
    const tb = document.getElementById('catlist');
    tb.innerHTML = '';
    for (const c of cats) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>'+c.name+'</td><td>'+c.vertical_scope+'</td><td><span style="display:inline-block;width:18px;height:18px;border-radius:4px;background:'+c.color_hex+';vertical-align:middle;"></span> '+c.color_hex+'</td>'+
        '<td><button class="danger" data-id="'+c.id+'">Remove</button></td>';
      tb.appendChild(tr);
    }
    tb.querySelectorAll('button').forEach(b => b.addEventListener('click', async (e) => {
      if (!confirm('Remove this category?')) return;
      await del('/api/v1/portal/categories/'+e.target.dataset.id);
      loadCategories();
      loadCategoriesList();
    }));
  }

  async function loadOrders() {
    const items = await get('/api/v1/portal/orders');
    const tb = document.getElementById('orderrows');
    tb.innerHTML = '';
    for (const o of items) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>'+esc(o.order_number||o.id)+'</td><td>'+esc(o.terminal)+'</td><td>'+esc(o.cashier_name||'—')+'</td><td>'+esc(o.customer_name||'—')+'</td><td>'+esc(o.payment_methods||'—')+'</td><td class="'+(o.credit_minor>0?'alert':'')+'">'+(o.credit_minor>0?fmtMinor(o.credit_minor):'—')+'</td><td>'+esc(o.status)+'</td><td>'+fmtMinor(o.grand_total_minor)+'</td><td>'+fmtMinor(o.tax_minor)+'</td><td>'+esc(o.created_at)+'</td>';
      tb.appendChild(tr);
    }
  }

  async function loadDebtors() {
    const items = await get('/api/v1/portal/debtors');
    const tb = document.getElementById('debtorrows');
    tb.innerHTML = '';
    for (const c of items) {
      const tr = document.createElement('tr');
      const available = Math.max(0, c.credit_limit_minor - c.credit_balance_minor);
      tr.innerHTML = '<td>'+esc(c.full_name)+'</td><td>'+esc(c.phone||'—')+'</td><td class="'+(c.credit_balance_minor>0?'alert':'')+'">'+fmtMinor(c.credit_balance_minor)+'</td><td>'+fmtMinor(c.credit_limit_minor)+'</td><td>'+fmtMinor(available)+'</td>';
      tb.appendChild(tr);
    }
    if (items.length === 0) {
      tb.innerHTML = '<tr><td colspan="5" class="muted">No customers synced yet.</td></tr>';
    }
  }

  async function loadTerminals() {
    const items = await get('/api/v1/portal/terminals');
    const tb = document.getElementById('terminalrows');
    tb.innerHTML = '';
    for (const t of items) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>'+esc(t.terminal_id)+'</td><td>'+(t.active_user_name?'<span class="ok">'+esc(t.active_user_name)+'</span>':'<span class="muted">No one logged in</span>')+'</td><td>'+esc(t.active_user_role||'—')+'</td><td>'+(t.shift_id?'Open':'—')+'</td><td>'+esc(t.last_seen)+'</td>';
      tb.appendChild(tr);
    }
    if (items.length === 0) {
      tb.innerHTML = '<tr><td colspan="5" class="muted">No terminals have synced yet.</td></tr>';
    }
  }

  let usersCache = [];
  async function loadUsers() {
    usersCache = await get('/api/v1/portal/users');
    const tb = document.getElementById('userrows');
    tb.innerHTML = '';
    for (const u of usersCache) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td>'+esc(u.full_name)+'</td><td>'+esc(u.username)+'</td><td>'+esc(u.role)+'</td><td>'+(Number(u.commission_rate_bps||0)/100)+'%</td>'+
        '<td>'+(u.is_active ? '<span class="ok">Active</span>' : '<span class="muted">Disabled</span>')+'</td><td class="muted">Hidden</td>'+
        '<td><button class="small" data-act="edit" data-id="'+esc(u.id)+'">Edit</button> ' +
        '<button class="small" data-act="pin" data-id="'+esc(u.id)+'">Reset PIN</button> ' +
        '<button class="'+(u.is_active ? 'danger' : 'small')+'" data-act="toggle" data-id="'+esc(u.id)+'">'+(u.is_active ? 'Disable' : 'Enable')+'</button></td>';
      tb.appendChild(tr);
    }
    if (usersCache.length === 0) {
      tb.innerHTML = '<tr><td colspan="7" class="muted">No users in the cloud yet. Users are sent by the till when sync runs.</td></tr>';
    }
    tb.querySelectorAll('button').forEach(b => b.addEventListener('click', async (e) => {
      const id = e.target.dataset.id;
      const act = e.target.dataset.act;
      const u = usersCache.find(x => x.id === id);
      if (!u) return;
      try {
        if (act === 'edit') {
          const name = prompt('Full name:', u.full_name); if (name === null) return;
          const username = prompt('Username:', u.username); if (username === null) return;
          const role = prompt('Role (MANAGER, CASHIER, PHARMACIST, STYLIST):', u.role); if (role === null) return;
          const comm = prompt('Commission %:', String(Number(u.commission_rate_bps||0)/100)); if (comm === null) return;
          await put('/api/v1/portal/users/'+id, { full_name: name, username, role: role.trim().toUpperCase(), commission_rate_bps: Math.round(Number(comm)*100) });
        } else if (act === 'pin') {
          const pin = prompt('New PIN for '+u.full_name+' (4-8 digits):'); if (pin === null) return;
          await put('/api/v1/portal/users/'+id, { pin });
        } else if (act === 'toggle') {
          if (u.is_active && !confirm('Disable '+u.full_name+'? They cannot log in on the till after the next sync.')) return;
          await put('/api/v1/portal/users/'+id, { is_active: u.is_active ? 0 : 1 });
        }
        loadUsers();
      } catch (err) {
        alert(err && err.message ? err.message : String(err));
      }
    }));
  }

  document.getElementById('u-add').addEventListener('click', async () => {
    const payload = {
      full_name: document.getElementById('u-name').value.trim(),
      username: document.getElementById('u-username').value.trim(),
      role: document.getElementById('u-role').value,
      pin: document.getElementById('u-pin').value.trim(),
      commission_rate_bps: Math.round(Number(document.getElementById('u-comm').value || 0) * 100),
    };
    try {
      await post('/api/v1/portal/users', payload);
      document.getElementById('u-name').value = '';
      document.getElementById('u-username').value = '';
      document.getElementById('u-pin').value = '';
      document.getElementById('u-comm').value = '0';
      loadUsers();
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('c-add').addEventListener('click', async () => {
    const payload = {
      sku: document.getElementById('c-sku').value.trim(),
      name: document.getElementById('c-name').value.trim(),
      selling_price_minor: Math.round(Number(document.getElementById('c-price').value || 0) * 100),
      cost_price_minor: Math.round(Number(document.getElementById('c-cost').value || 0) * 100),
      stock_qty: Number(document.getElementById('c-stock').value || 0),
      reorder_level: Number(document.getElementById('c-reorder').value || 0),
      item_type: document.getElementById('c-type').value,
      vertical_scope: document.getElementById('c-scope').value,
      category_id: document.getElementById('c-cat').value || null,
      tax_rate_bps: Number(document.getElementById('c-tax').value || 0),
    };
    if (!payload.sku || !payload.name) { alert('SKU and Name required'); return; }
    await post('/api/v1/portal/catalog', payload);
    loadCatalog();
  });

  document.getElementById('cat-add').addEventListener('click', async () => {
    const payload = {
      name: document.getElementById('cat-name').value.trim(),
      vertical_scope: document.getElementById('cat-scope').value,
      color_hex: document.getElementById('cat-color').value.trim() || '#334155',
    };
    if (!payload.name) { alert('Name required'); return; }
    await post('/api/v1/portal/categories', payload);
    loadCategories();
    loadCategoriesList();
  });

  initSession();
</script>
</body>
</html>`;
}

function handlePortalCatalog(req, res, urlObj, method) {
  const pathParts = urlObj.pathname.split('/').filter(Boolean);
  // /api/v1/portal/catalog/:id or /api/v1/portal/catalog/:id/stock
  const id = pathParts.length >= 5 ? pathParts[4] : null;
  const sub = pathParts.length >= 6 ? pathParts[5] : null;

  if (method === 'GET' && !id) {
    const rows = db.prepare('SELECT * FROM catalog_items ORDER BY name').all();
    return sendJson(res, 200, rows.map((r) => ({
      id: r.id,
      sku: r.sku,
      name: r.name,
      barcode: r.barcode != null ? r.barcode : null,
      generic_name: r.generic_name != null ? r.generic_name : null,
      service_duration_mins: r.service_duration_mins != null ? r.service_duration_mins : null,
      category_id: r.category_id,
      vertical_scope: r.vertical_scope,
      item_type: r.item_type,
      selling_price_minor: r.selling_price_minor,
      cost_price_minor: r.cost_price_minor,
      tax_rate_bps: r.tax_rate_bps,
      stock_qty: r.stock_qty,
      reorder_level: r.reorder_level,
      printer_route: r.printer_route,
      is_controlled_drug: r.is_controlled_drug,
      is_active: r.is_active,
    })));
  }

  if (method === 'POST' && !id) {
    readBody(req).then((raw) => {
      const b = parseJson(raw);
      if (!b || !b.sku || !b.name) return sendJson(res, 400, { error: 'sku and name required' });
      const newId = 'ci_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const payload = {
        id: newId,
        sku: b.sku,
        name: b.name,
        category_id: b.category_id || null,
        vertical_scope: b.vertical_scope || 'ALL',
        item_type: b.item_type || 'STOCKED',
        selling_price_minor: Number(b.selling_price_minor || 0),
        cost_price_minor: Number(b.cost_price_minor || 0),
        tax_rate_bps: Number(b.tax_rate_bps || 0),
        stock_qty: Number(b.stock_qty || 0),
        reorder_level: Number(b.reorder_level || 0),
        printer_route: b.printer_route || 'RECEIPT',
        is_controlled_drug: b.is_controlled_drug ? 1 : 0,
        is_active: 1,
      };
      db.prepare(
        `INSERT INTO catalog_items (id, sku, name, category_id, vertical_scope, item_type, selling_price_minor, cost_price_minor, tax_rate_bps, stock_qty, reorder_level, printer_route, is_controlled_drug, is_active, updated_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        payload.id, payload.sku, payload.name, payload.category_id, payload.vertical_scope, payload.item_type,
        payload.selling_price_minor, payload.cost_price_minor, payload.tax_rate_bps, payload.stock_qty,
        payload.reorder_level, payload.printer_route, payload.is_controlled_drug, payload.is_active, nowIso(),
        JSON.stringify(payload)
      );
      const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(payload.id);
      emitPullChange('CATALOG_ITEM', payload.id, catalogPayload(row));
      sendJson(res, 201, payload);
    }).catch((e) => sendJson(res, 500, { error: e.message }));
    return;
  }

  if (method === 'POST' && id && sub === 'stock') {
    readBody(req).then((raw) => {
      const b = parseJson(raw);
      const delta = Number(b && b.delta);
      if (!Number.isFinite(delta) || delta === 0) return sendJson(res, 400, { error: 'non-zero delta required' });
      const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
      if (!row) return sendJson(res, 404, { error: 'not found' });
      db.prepare('UPDATE catalog_items SET stock_qty = stock_qty + ?, updated_at = ? WHERE id = ?').run(delta, nowIso(), id);
      const updated = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
      emitPullChange('CATALOG_ITEM', id, catalogPayload(updated));
      sendJson(res, 200, catalogPayload(updated));
    }).catch((e) => sendJson(res, 500, { error: e.message }));
    return;
  }

  if (method === 'PUT' && id) {
    readBody(req).then((raw) => {
      const b = parseJson(raw);
      if (!b) return sendJson(res, 400, { error: 'invalid body' });
      const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
      if (!row) return sendJson(res, 404, { error: 'not found' });
      const next = {
        sku: b.sku != null ? String(b.sku) : row.sku,
        name: b.name != null ? String(b.name) : row.name,
        category_id: b.category_id !== undefined ? (b.category_id || null) : row.category_id,
        vertical_scope: b.vertical_scope != null ? String(b.vertical_scope) : row.vertical_scope,
        item_type: b.item_type != null ? String(b.item_type) : row.item_type,
        selling_price_minor: b.selling_price_minor != null ? Number(b.selling_price_minor) : row.selling_price_minor,
        cost_price_minor: b.cost_price_minor != null ? Number(b.cost_price_minor) : row.cost_price_minor,
        tax_rate_bps: b.tax_rate_bps != null ? Number(b.tax_rate_bps) : row.tax_rate_bps,
        stock_qty: b.stock_qty != null ? Number(b.stock_qty) : row.stock_qty,
        reorder_level: b.reorder_level != null ? Number(b.reorder_level) : row.reorder_level,
      };
      db.prepare(
        `UPDATE catalog_items SET sku=?, name=?, category_id=?, vertical_scope=?, item_type=?, selling_price_minor=?, cost_price_minor=?, tax_rate_bps=?, stock_qty=?, reorder_level=?, updated_at=? WHERE id=?`
      ).run(next.sku, next.name, next.category_id, next.vertical_scope, next.item_type, next.selling_price_minor, next.cost_price_minor, next.tax_rate_bps, next.stock_qty, next.reorder_level, nowIso(), id);
      const updated = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
      emitPullChange('CATALOG_ITEM', id, catalogPayload(updated));
      sendJson(res, 200, catalogPayload(updated));
    }).catch((e) => sendJson(res, 500, { error: e.message }));
    return;
  }

  if (method === 'DELETE' && id) {
    const row = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
    if (!row) return sendJson(res, 404, { error: 'not found' });
    db.prepare('UPDATE catalog_items SET is_active = 0, updated_at = ? WHERE id = ?').run(nowIso(), id);
    const updated = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
    emitPullChange('CATALOG_ITEM', id, catalogPayload(updated));
    return sendJson(res, 200, { ok: true });
  }

  sendJson(res, 405, { error: 'method not allowed' });
}

function handlePortalCategories(req, res, method, urlObj) {
  const pathParts = (urlObj ? urlObj.pathname : '').split('/').filter(Boolean);
  const id = pathParts.length >= 5 ? pathParts[4] : null;

  if (method === 'GET') {
    const rows = db.prepare('SELECT * FROM categories ORDER BY sort_order, name').all();
    return sendJson(res, 200, rows.map((r) => ({
      id: r.id, name: r.name, vertical_scope: r.vertical_scope, color_hex: r.color_hex, sort_order: r.sort_order,
    })));
  }

  if (method === 'POST') {
    readBody(req).then((raw) => {
      const b = parseJson(raw);
      if (!b || !b.name) return sendJson(res, 400, { error: 'name required' });
      const newId = 'cat_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order),0) as m FROM categories').get().m;
      const payload = {
        id: newId,
        name: b.name,
        vertical_scope: b.vertical_scope || 'ALL',
        color_hex: b.color_hex || '#334155',
        sort_order: Number(b.sort_order != null ? b.sort_order : maxSort + 1),
      };
      db.prepare(
        `INSERT INTO categories (id, name, vertical_scope, color_hex, sort_order, payload_json) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(payload.id, payload.name, payload.vertical_scope, payload.color_hex, payload.sort_order, JSON.stringify(payload));
      const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(payload.id);
      emitPullChange('CATEGORY', payload.id, categoryPayload(row));
      sendJson(res, 201, payload);
    }).catch((e) => sendJson(res, 500, { error: e.message }));
    return;
  }

  if (method === 'DELETE' && id) {
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    return sendJson(res, 200, { ok: true });
  }

  sendJson(res, 405, { error: 'method not allowed' });
}

function orderExtras(row) {
  try {
    const payload = JSON.parse(row.payload_json || '{}');
    const order = payload.order || payload;
    const payments = Array.isArray(payload.payments) ? payload.payments : [];
    const methods = [];
    let credit = 0;
    for (const p of payments) {
      const m = p && p.payment_method ? String(p.payment_method) : '';
      if (m && !methods.includes(m)) methods.push(m);
      if (m === 'CREDIT') credit += Number(p.amount_minor || 0);
    }
    return {
      cashier_name: order.cashier_name || null,
      customer_name: order.customer_name || null,
      payment_methods: methods.join(' + '),
      credit_minor: credit,
    };
  } catch {
    return { cashier_name: null, customer_name: null, payment_methods: '', credit_minor: 0 };
  }
}

function handlePortalOrders(req, res) {
  const rows = db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200').all();
  sendJson(res, 200, rows.map((r) => ({
    id: r.id, order_number: r.order_number, terminal: r.terminal, status: r.status,
    grand_total_minor: r.grand_total_minor, tax_minor: r.tax_minor, created_at: r.created_at,
    ...orderExtras(r),
  })));
}

function handlePortalDebtors(res) {
  const rows = db.prepare('SELECT * FROM customers WHERE is_active = 1 ORDER BY credit_balance_minor DESC, full_name ASC').all();
  sendJson(res, 200, rows.map((r) => ({
    id: r.id,
    full_name: r.full_name,
    phone: r.phone,
    credit_limit_minor: r.credit_limit_minor,
    credit_balance_minor: r.credit_balance_minor,
  })));
}

function handlePortalTerminals(res) {
  const rows = db.prepare('SELECT * FROM terminals ORDER BY last_seen DESC').all();
  sendJson(res, 200, rows.map((r) => ({
    terminal_id: r.terminal_id,
    last_seen: r.last_seen,
    active_user_name: r.active_user_name || null,
    active_user_role: r.active_user_role || null,
    shift_id: r.shift_id || null,
  })));
}

// --- Portal auth handlers ---
async function handlePortalLogin(req, res) {
  const b = parseJson(await readBody(req));
  const username = b && typeof b.username === 'string' ? b.username.trim() : '';
  const password = b && typeof b.password === 'string' ? b.password : '';
  const key = portalLoginRateLimitKey(username, req);
  if (portalLoginIsLocked(key)) {
    return sendJson(res, 429, { error: 'Too many failed login attempts. Try again later.' });
  }

  let authenticatedUser = null; // { username, role, id }
  // 1. Individual portal account from the users table (preferred in production).
  if (username) {
    const row = db.prepare('SELECT * FROM users WHERE lower(username) = lower(?) AND is_active = 1').get(username);
    if (row && row.pin_hash) {
      // Reuse scrypt verify.
      const parts = String(row.pin_hash).split(':');
      let ok = false;
      if (parts.length === 2) {
        try {
          const derived = crypto.scryptSync(password, parts[0], 32);
          const stored = Buffer.from(parts[1], 'hex');
          ok = stored.length === derived.length && crypto.timingSafeEqual(stored, derived);
        } catch {
          ok = false;
        }
      }
      if (ok) authenticatedUser = { username: row.username, role: row.role, id: row.id };
    }
  }
  // 2. Backward-compatible single env account (only when a password is configured).
  if (!authenticatedUser && PORTAL_PASSWORD && safeEqual(username, PORTAL_USER) && safeEqual(password, PORTAL_PASSWORD)) {
    authenticatedUser = { username: PORTAL_USER, role: 'MANAGER', id: null };
  }

  if (!authenticatedUser) {
    portalLoginRecordFailure(key);
    return sendJson(res, 401, { error: 'Wrong username or password.' });
  }
  portalLoginRecordSuccess(key);
  const token = crypto.randomBytes(32).toString('hex');
  portalSessions.set(token, {
    username: authenticatedUser.username,
    role: authenticatedUser.role,
    userId: authenticatedUser.id,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  const secure = req.socket && req.socket.encrypted ? '; Secure' : (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');
  res.setHeader('set-cookie', `vt_portal=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
  sendJson(res, 200, { ok: true, username: authenticatedUser.username, role: authenticatedUser.role });
}

function handlePortalLogout(req, res) {
  const s = getPortalSession(req);
  if (s) portalSessions.delete(s.token);
  res.setHeader('set-cookie', 'vt_portal=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  sendJson(res, 200, { ok: true });
}

// --- Portal user management ---
function handlePortalUsers(req, res, urlObj, method) {
  const parts = urlObj.pathname.split('/').filter(Boolean);
  const id = parts.length >= 5 ? parts[4] : null;

  if (method === 'GET' && !id) {
    const rows = db.prepare('SELECT * FROM users ORDER BY is_active DESC, role, full_name').all();
    return sendJson(res, 200, rows.map(portalUserOut));
  }

  if (method === 'POST' && !id) {
    readBody(req).then((raw) => {
      try {
        const b = parseJson(raw);
        if (!b) return sendJson(res, 400, { error: 'invalid body' });
        const fullName = String(b.full_name || '').trim();
        const username = String(b.username || '').trim();
        const role = String(b.role || '').trim().toUpperCase();
        if (!fullName) return sendJson(res, 400, { error: 'Full name is required.' });
        if (!username) return sendJson(res, 400, { error: 'Username is required.' });
        if (!USER_ROLES.includes(role)) return sendJson(res, 400, { error: 'Invalid role.' });
        const dupe = db.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?)').get(username);
        if (dupe) return sendJson(res, 409, { error: 'Username already exists.' });
        const pin = validPin(b.pin);
        const commission = clampCommission(b.commission_rate_bps);
        const newId = 'usr_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
        const pinHash = hashPin(pin);
        const snapshot = {
          id: newId,
          full_name: fullName,
          username,
          role,
          commission_rate_bps: commission,
          is_active: 1,
        };
        db.prepare(
          `INSERT INTO users (id, full_name, username, role, commission_rate_bps, is_active, pin_hash, updated_at, payload_json)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`
        ).run(newId, fullName, username, role, commission, pinHash, nowIso(), JSON.stringify(snapshot));
        emitPullChange('USER', newId, portalUserPayload(snapshot, pinHash));
        sendJson(res, 201, snapshot);
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    }).catch((e) => sendJson(res, 500, { error: e.message }));
    return;
  }

  if (method === 'PUT' && id) {
    readBody(req).then((raw) => {
      try {
        const b = parseJson(raw);
        if (!b) return sendJson(res, 400, { error: 'invalid body' });
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
        if (!row) return sendJson(res, 404, { error: 'not found' });
        const next = {
          full_name: b.full_name != null ? String(b.full_name).trim() : row.full_name,
          username: b.username != null ? String(b.username).trim() : row.username,
          role: b.role != null ? String(b.role).trim().toUpperCase() : row.role,
          commission_rate_bps: b.commission_rate_bps != null ? clampCommission(b.commission_rate_bps) : row.commission_rate_bps,
          is_active: b.is_active != null ? (Number(b.is_active) ? 1 : 0) : row.is_active,
        };
        if (!next.full_name) return sendJson(res, 400, { error: 'Full name is required.' });
        if (!next.username) return sendJson(res, 400, { error: 'Username is required.' });
        if (!USER_ROLES.includes(next.role)) return sendJson(res, 400, { error: 'Invalid role.' });
        const dupe = db.prepare('SELECT 1 FROM users WHERE lower(username) = lower(?) AND id != ?').get(next.username, id);
        if (dupe) return sendJson(res, 409, { error: 'Username already exists.' });
        if (row.role === 'MANAGER' && row.is_active && (next.role !== 'MANAGER' || !next.is_active)) {
          const others = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'MANAGER' AND is_active = 1 AND id != ?").get(id).c;
          if (others === 0) return sendJson(res, 400, { error: 'Cannot disable or demote the last active manager.' });
        }
        let pinHash = null;
        if (b.pin != null && String(b.pin).trim() !== '') pinHash = hashPin(validPin(b.pin));
        db.prepare(
          `UPDATE users SET full_name = ?, username = ?, role = ?, commission_rate_bps = ?, is_active = ?,
             pin_hash = COALESCE(?, pin_hash), updated_at = ? WHERE id = ?`
        ).run(next.full_name, next.username, next.role, next.commission_rate_bps, next.is_active, pinHash, nowIso(), id);
        const updated = Object.assign({ id }, next);
        db.prepare('UPDATE users SET payload_json = ? WHERE id = ?').run(JSON.stringify(updated), id);
        emitPullChange('USER', id, portalUserPayload(updated, pinHash));
        // Revoke any active portal sessions for this user when disabled or role changed.
        if (!next.is_active || next.role !== row.role) {
          for (const [t, s] of portalSessions.entries()) {
            if (s.userId === id) portalSessions.delete(t);
          }
        }
        // Also revoke sessions when PIN is reset, so the old PIN's sessions end.
        if (pinHash) {
          for (const [t, s] of portalSessions.entries()) {
            if (s.userId === id) portalSessions.delete(t);
          }
        }
        sendJson(res, 200, updated);
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
    }).catch((e) => sendJson(res, 500, { error: e.message }));
    return;
  }

  sendJson(res, 405, { error: 'method not allowed' });
}

// Re-apply stored customer events so debtors from events accepted before customer
// support existed (or by an older server) appear in the portal. Also rebuild the
// ledger projection and record stock movement ids from older events.
function backfillCustomers() {
  db.transaction(() => {
    const rows = db
      .prepare("SELECT payload_json FROM events WHERE aggregate_type = 'CUSTOMER' ORDER BY received_at ASC, rowid ASC")
      .all();
    for (const r of rows) {
      const c = parseJson(r.payload_json);
      if (!c || !c.id) continue;
      applyCustomerProfileEvent(c);
    }
    const ledgerRows = db
      .prepare(
        "SELECT event_id, terminal, payload_json, created_at, received_at FROM events WHERE aggregate_type = 'CUSTOMER_LEDGER' ORDER BY received_at ASC, rowid ASC"
      )
      .all();
    for (const r of ledgerRows) {
      const p = parseJson(r.payload_json);
      if (!p) continue;
      const ledgerId = String(p.id || p.ledger_id || '');
      insertCloudLedgerEvent(ledgerId, r.event_id, r.terminal, p, r.created_at, r.received_at);
    }
    // Older server versions applied stock movements straight to the stock value.
    // Record those movement ids now so a replay cannot apply a delta twice.
    const movementRows = db
      .prepare(
        "SELECT event_id, terminal, payload_json, created_at, received_at FROM events WHERE aggregate_type = 'STOCK_MOVEMENT' ORDER BY received_at ASC, rowid ASC"
      )
      .all();
    for (const r of movementRows) {
      const p = parseJson(r.payload_json);
      if (!p || !p.item_id) continue;
      const movementId = String(p.id || p.movement_id || r.event_id);
      db.prepare(
        `INSERT OR IGNORE INTO stock_movement_events
           (movement_id, event_id, item_id, qty_delta, terminal, created_at, applied_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        movementId,
        String(r.event_id || ''),
        String(p.item_id),
        Number(p.qty_delta || 0),
        String(r.terminal || 'UNKNOWN'),
        String(r.created_at || r.received_at || nowIso()),
        nowIso()
      );
    }
  })();
  const customerCount = db.prepare("SELECT COUNT(*) AS c FROM events WHERE aggregate_type = 'CUSTOMER'").get().c;
  const ledgerCount = db.prepare("SELECT COUNT(*) AS c FROM events WHERE aggregate_type = 'CUSTOMER_LEDGER'").get().c;
  if (customerCount > 0 || ledgerCount > 0) {
    console.log(
      `Backfilled customers from ${customerCount} profile event(s) and ${ledgerCount} ledger event(s).`
    );
  }
}

function handlePortalDashboard(req, res) {
  const orderCount = db.prepare('SELECT COUNT(*) as c FROM orders').get().c;
  const grossRow = db.prepare('SELECT COALESCE(SUM(grand_total_minor),0) as s, COALESCE(SUM(tax_minor),0) as t FROM orders').get();
  const termCount = db.prepare('SELECT COUNT(*) as c FROM terminals').get().c;
  const lowStock = db.prepare('SELECT sku, name, stock_qty, reorder_level FROM catalog_items WHERE stock_qty <= reorder_level AND is_active = 1 ORDER BY stock_qty ASC LIMIT 50').all();
  const orderRows = db.prepare("SELECT status, payload_json FROM orders WHERE status != 'VOIDED'").all();
  let creditSales = 0;
  for (const r of orderRows) creditSales += orderExtras(r).credit_minor;
  const outstanding = db.prepare('SELECT COALESCE(SUM(credit_balance_minor),0) as s FROM customers WHERE credit_balance_minor > 0').get();
  sendJson(res, 200, {
    order_count: orderCount,
    gross_sales_minor: grossRow.s,
    tax_minor: grossRow.t,
    credit_sales_minor: creditSales,
    outstanding_debt_minor: outstanding.s,
    terminal_count: termCount,
    low_stock: lowStock,
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = urlObj.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'access-control-allow-headers': 'content-type,authorization',
      });
      return res.end();
    }

    if (p === '/api/v1/sync/push' && req.method === 'POST') return await handlePush(req, res);
    if (p === '/api/v1/sync/presence' && req.method === 'POST') return await handlePresence(req, res);
    if (p === '/api/v1/sync/pull' && req.method === 'GET') return handlePull(req, res, urlObj);
    if (p === '/api/v1/sync/conflicts' && req.method === 'GET') return handleListStockConflicts(req, res, urlObj);
    const resolveConflictMatch = /^\/api\/v1\/sync\/conflicts\/([^/]+)\/resolve$/.exec(p);
    if (resolveConflictMatch && req.method === 'POST') {
      return await handleResolveStockConflict(req, res, decodeURIComponent(resolveConflictMatch[1]));
    }

    if (p === '/api/v1/portal/login' && req.method === 'POST') return await handlePortalLogin(req, res);
    if (p === '/api/v1/portal/logout' && req.method === 'POST') return handlePortalLogout(req, res);
    if (p === '/api/v1/portal/session' && req.method === 'GET') {
      const s = getPortalSession(req);
      return sendJson(res, 200, { authenticated: !!s, username: s ? s.username : null, role: s ? s.role : null });
    }

    if (p.startsWith('/api/v1/portal/')) {
      if (!getPortalSession(req)) return sendJson(res, 401, { error: 'login required' });
      if (p.startsWith('/api/v1/portal/catalog')) return handlePortalCatalog(req, res, urlObj, req.method);
      if (p.startsWith('/api/v1/portal/categories')) return handlePortalCategories(req, res, req.method, urlObj);
      if (p.startsWith('/api/v1/portal/users')) return handlePortalUsers(req, res, urlObj, req.method);
      if (p === '/api/v1/portal/orders') return handlePortalOrders(req, res);
      if (p === '/api/v1/portal/debtors') return handlePortalDebtors(res);
      if (p === '/api/v1/portal/terminals') return handlePortalTerminals(res);
      if (p === '/api/v1/portal/dashboard') return handlePortalDashboard(req, res);
    }

    if (p === '/' || p === '/portal' || p === '/index.html') {
      return sendText(res, 200, portalHtml(), 'text/html; charset=utf-8');
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    console.error('Request error:', err);
    sendJson(res, 500, { error: err && err.message ? err.message : String(err) });
  }
});

backfillCustomers();

server.listen(PORT, HOST, () => {
  console.log(`VersaTill cloud sync server listening on http://${HOST}:${PORT}`);
  console.log(`DB: ${DB_PATH}`);
  if (process.env.PORTAL_PASSWORD) {
    console.log(`Owner portal login user: ${PORTAL_USER} (legacy single account)`);
  } else {
    console.log(`Owner portal login uses individual user accounts. Create users via the portal or till.`);
  }
  // Remote services boundary: a network endpoint must require a token.
  if (!TOKEN && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.warn('Warning: SYNC_TOKEN is not set. Set SYNC_TOKEN to require authentication on this network endpoint.');
  }
});

server.on('error', (err) => {
  console.error('Server error:', err);
  process.exit(1);
});
