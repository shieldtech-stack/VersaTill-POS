import http from 'node:http';
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { TerminalContext } from '../../src/shared/types';
import { BusinessConflictError } from '../../src/shared/rules';
import { uuidv7 } from '../db/database';
import * as repo from '../db/repositories';

// Local business server foundation (WO-VT-030).
// Serves a small, documented, authenticated LAN API from the business database.
// It is disabled on single-terminal installations. Transaction routing through
// this server is the next work order (WO-VT-031).

export const LOCAL_SERVER_SERVICE = 'versatill-business-server';
export const LOCAL_SERVER_API_VERSION = 1;

const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_ORDER_LIMIT = 20;
const MAX_ORDER_LIMIT = 100;
const MAX_TERMINAL_NAME_LENGTH = 40;

export interface BusinessServerOptions {
  db: Database.Database;
  host: string;
  port: number;
  getPairingCode: () => string | null;
  // Block routed sales when stock is not enough. Defaults to on.
  enforceStock?: boolean;
}

export interface BusinessServerHandle {
  host: string;
  port: number;
  close: () => Promise<void>;
}

interface ProfileRow {
  business_id: string;
  business_name: string;
  branch_name: string;
  phone: string;
  currency_code: string;
  vertical_preset: string;
  capabilities_json: string;
  config_version: number;
}

interface BusinessIdentity {
  business_id: string;
  business_name: string;
  branch_name: string;
  phone: string;
  currency_code: string;
  vertical_preset: string;
  capabilities: string[];
  config_version: number;
}

interface TerminalRow {
  id: string;
  business_id: string;
  terminal_name: string;
  token_hash: string;
  is_active: number;
  created_at: string;
  last_seen_at: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function hashTerminalToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function normalizePairingCode(code: string): string {
  return String(code ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
}

export function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  sendRawJson(res, status, JSON.stringify(body));
}

function sendRawJson(res: http.ServerResponse, status: number, payload: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function headerValue(req: http.IncomingMessage, name: string): string {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] ?? '' : String(value ?? '');
}

function readJsonBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (value: Record<string, unknown> | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        sendJson(res, 413, { error: 'Request body is too large.' });
        req.destroy();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          finish(parsed as Record<string, unknown>);
        } else {
          sendJson(res, 400, { error: 'Request body must be a JSON object.' });
          finish(null);
        }
      } catch {
        sendJson(res, 400, { error: 'Request body must be valid JSON.' });
        finish(null);
      }
    });
    req.on('error', () => finish(null));
  });
}

function loadBusinessIdentity(db: Database.Database): BusinessIdentity {
  const row = db
    .prepare(
      `SELECT business_id, business_name, branch_name, phone, currency_code, vertical_preset,
              capabilities_json, config_version
       FROM outlet_profile LIMIT 1`
    )
    .get() as ProfileRow | undefined;
  if (!row || !row.business_id) throw new Error('The business profile is not set up.');
  let capabilities: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.capabilities_json || '[]');
    if (Array.isArray(parsed)) capabilities = parsed.map((value) => String(value));
  } catch {
    capabilities = [];
  }
  if (capabilities.length === 0) capabilities = [row.vertical_preset];
  return {
    business_id: row.business_id,
    business_name: row.business_name,
    branch_name: row.branch_name,
    phone: row.phone,
    currency_code: row.currency_code,
    vertical_preset: row.vertical_preset,
    capabilities,
    config_version: Number.isInteger(row.config_version) && row.config_version > 0 ? row.config_version : 1,
  };
}

function authenticateTerminal(
  req: http.IncomingMessage,
  db: Database.Database,
  businessId: string
): TerminalRow | null {
  const header = String(req.headers['authorization'] ?? '');
  const match = /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(header);
  if (!match) return null;
  const tokenHash = hashTerminalToken(match[1]);
  const row = db
    .prepare(
      `SELECT id, business_id, terminal_name, token_hash, is_active, created_at, last_seen_at
       FROM business_terminals WHERE token_hash = ?`
    )
    .get(tokenHash) as TerminalRow | undefined;
  if (!row || row.is_active !== 1) return null;
  if (row.business_id !== businessId) return null;
  if (!safeEqualText(tokenHash, row.token_hash)) return null;
  const seenAt = nowIso();
  db.prepare('UPDATE business_terminals SET last_seen_at = ? WHERE id = ?').run(seenAt, row.id);
  return { ...row, last_seen_at: seenAt };
}

async function handleTerminalRegistration(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  db: Database.Database,
  identity: BusinessIdentity,
  getPairingCode: () => string | null
): Promise<void> {
  const body = await readJsonBody(req, res);
  if (!body) return;

  const businessId = String(body.business_id ?? '').trim();
  const terminalName = String(body.terminal_name ?? '').trim();
  const pairingCode = normalizePairingCode(String(body.pairing_code ?? ''));

  if (!terminalName) return sendJson(res, 400, { error: 'Terminal name is required.' });
  if (terminalName.length > MAX_TERMINAL_NAME_LENGTH) {
    return sendJson(res, 400, { error: `Terminal name must be ${MAX_TERMINAL_NAME_LENGTH} characters or less.` });
  }
  if (!businessId || businessId !== identity.business_id) {
    return sendJson(res, 403, { error: 'The business ID does not match this server.' });
  }
  const expectedCode = normalizePairingCode(getPairingCode() ?? '');
  if (!expectedCode || !pairingCode || !safeEqualText(pairingCode, expectedCode)) {
    return sendJson(res, 401, { error: 'The pairing code is not valid.' });
  }

  const existing = db
    .prepare('SELECT id, is_active FROM business_terminals WHERE business_id = ? AND terminal_name = ?')
    .get(identity.business_id, terminalName) as { id: string; is_active: number } | undefined;
  if (existing && existing.is_active === 1) {
    return sendJson(res, 409, { error: 'A terminal with this name is already registered.' });
  }
  if (existing) {
    // Replacement: keep the revoked row and its old token hash, but free the name.
    // The old token stays rejected because that row is still inactive.
    db.prepare('UPDATE business_terminals SET terminal_name = ? WHERE id = ?').run(
      `${terminalName} (revoked ${existing.id.slice(0, 8)})`,
      existing.id
    );
  }

  const terminalId = uuidv7();
  const token = crypto.randomBytes(32).toString('hex');
  const createdAt = nowIso();
  db.prepare(
    `INSERT INTO business_terminals (id, business_id, terminal_name, token_hash, is_active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`
  ).run(terminalId, identity.business_id, terminalName, hashTerminalToken(token), createdAt);

  return sendJson(res, 201, {
    terminal_id: terminalId,
    terminal_name: terminalName,
    business_id: identity.business_id,
    business_name: identity.business_name,
    api_token: token,
    created_at: createdAt,
  });
}

function listCatalog(db: Database.Database): unknown[] {
  return db
    .prepare(
      `SELECT id, category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
              selling_price_minor, tax_rate_bps, stock_qty, reorder_level, printer_route,
              is_controlled_drug, service_duration_mins, is_active
       FROM catalog_items
       WHERE is_active = 1
       ORDER BY name`
    )
    .all();
}

function listCustomers(db: Database.Database): unknown[] {
  // The balance always comes from the customer ledger, never from the stored snapshot.
  return db
    .prepare(
      `SELECT c.id, c.customer_code, c.full_name, c.phone, c.email, c.address,
              c.credit_limit_minor,
              COALESCE((SELECT SUM(l.amount_minor) FROM customer_ledger l WHERE l.customer_id = c.id), 0)
                AS credit_balance_minor,
              c.is_active
       FROM customers c
       WHERE c.is_active = 1
       ORDER BY c.full_name`
    )
    .all();
}

function listOrders(db: Database.Database, urlObj: URL): unknown[] | null {
  const rawLimit = urlObj.searchParams.get('limit');
  let limit = DEFAULT_ORDER_LIMIT;
  if (rawLimit !== null) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ORDER_LIMIT) return null;
    limit = parsed;
  }
  const where: string[] = [];
  const params: unknown[] = [];
  const status = urlObj.searchParams.get('status');
  if (status && status !== 'ALL') {
    where.push('o.status = ?');
    params.push(status);
  }
  const shiftId = urlObj.searchParams.get('shift_id');
  if (shiftId) {
    where.push('o.shift_id = ?');
    params.push(shiftId);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT o.id, o.shift_id, o.user_id, u.full_name AS cashier_name, o.order_number,
              o.vertical_type, o.order_type, o.table_tag, o.customer_id, o.customer_name,
              o.customer_phone, o.status, o.subtotal_minor, o.discount_minor, o.tax_minor,
              o.grand_total_minor, o.amount_paid_minor, o.change_minor, o.notes,
              o.created_at, o.completed_at, o.terminal_id
       FROM orders o
       LEFT JOIN users u ON u.id = o.user_id
       ${whereSql}
       ORDER BY o.created_at DESC, o.rowid DESC
       LIMIT ?`
    )
    .all(...params, limit);
}

function serverError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Routed transactions (WO-VT-031)
// ---------------------------------------------------------------------------

interface WriteContext {
  db: Database.Database;
  identity: BusinessIdentity;
  terminal: TerminalRow;
  enforceStock: boolean;
}

interface WriteResult {
  status: number;
  body: Record<string, unknown>;
  entityId: string | null;
}

function terminalContext(terminal: TerminalRow, enforceStock: boolean): TerminalContext {
  return {
    terminal_id: terminal.id,
    terminal_name: terminal.terminal_name,
    enforce_stock: enforceStock,
  };
}

/**
 * Run one routed write with idempotent retry handling and terminal attribution.
 * The business operation and its transaction record commit in one SQLite transaction.
 */
async function handleWrite(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: WriteContext,
  operation: string,
  scope: string,
  execute: (body: Record<string, unknown>, idempotencyKey: string) => WriteResult
): Promise<void> {
  const idempotencyKey = headerValue(req, 'idempotency-key').trim();
  if (!idempotencyKey) {
    return sendJson(res, 400, { error: 'Idempotency-Key header is required.' });
  }
  if (idempotencyKey.length > 128) {
    return sendJson(res, 400, { error: 'Idempotency-Key is too long.' });
  }
  const body = await readJsonBody(req, res);
  if (!body) return;
  const requestHash = crypto
    .createHash('sha256')
    .update(`${operation}\n${scope}\n${JSON.stringify(body)}`)
    .digest('hex');

  const existing = ctx.db
    .prepare(
      `SELECT request_hash, http_status, response_json
       FROM business_transactions
       WHERE terminal_id = ? AND operation = ? AND idempotency_key = ? AND status = 'SUCCEEDED'`
    )
    .get(ctx.terminal.id, operation, idempotencyKey) as
    | { request_hash: string; http_status: number; response_json: string }
    | undefined;
  if (existing) {
    if (existing.request_hash !== requestHash) {
      return sendJson(res, 409, { error: 'Idempotency-Key was already used with a different request.' });
    }
    // Retry of a completed request: return the stored result, do not run it again.
    return sendRawJson(res, existing.http_status, existing.response_json);
  }

  try {
    const outcome = ctx.db.transaction(() => {
      const result = execute(body, idempotencyKey);
      const transactionId = uuidv7();
      const responseJson = JSON.stringify({
        transaction_id: transactionId,
        terminal_id: ctx.terminal.id,
        terminal_name: ctx.terminal.terminal_name,
        ...result.body,
      });
      ctx.db
        .prepare(
          `INSERT INTO business_transactions
             (id, business_id, terminal_id, terminal_name, operation, entity_id, idempotency_key,
              request_hash, status, http_status, error_message, response_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SUCCEEDED', ?, NULL, ?, ?)`
        )
        .run(
          transactionId,
          ctx.identity.business_id,
          ctx.terminal.id,
          ctx.terminal.terminal_name,
          operation,
          result.entityId,
          idempotencyKey,
          requestHash,
          result.status,
          responseJson,
          nowIso()
        );
      return { status: result.status, responseJson };
    })();
    sendRawJson(res, outcome.status, outcome.responseJson);
  } catch (err) {
    const status = err instanceof BusinessConflictError ? 409 : 400;
    const message = serverError(err);
    try {
      ctx.db
        .prepare(
          `INSERT INTO business_transactions
             (id, business_id, terminal_id, terminal_name, operation, entity_id, idempotency_key,
              request_hash, status, http_status, error_message, response_json, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'FAILED', ?, ?, NULL, ?)`
        )
        .run(
          uuidv7(),
          ctx.identity.business_id,
          ctx.terminal.id,
          ctx.terminal.terminal_name,
          operation,
          idempotencyKey,
          requestHash,
          status,
          message,
          nowIso()
        );
    } catch {
      // The audit row is best effort after a failed business operation.
    }
    sendJson(res, status, { error: message });
  }
}

export function startBusinessServer(options: BusinessServerOptions): Promise<BusinessServerHandle> {
  const { db, host, port, getPairingCode } = options;
  const enforceStock = options.enforceStock !== false;
  // Fail at start, not on the first request, when the business profile is missing.
  loadBusinessIdentity(db);

  const server = http.createServer((req, res) => {
    const run = async (): Promise<void> => {
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathName = urlObj.pathname;
      const method = req.method || 'GET';
      const identity = loadBusinessIdentity(db);

      if (pathName === '/api/v1/health' && method === 'GET') {
        let schemaVersion = 0;
        let lastBackupAt: string | null = null;
        let lastBackupVerifiedAt: string | null = null;
        try {
          const versionRow = db
            .prepare('SELECT MAX(version) AS v FROM schema_migrations')
            .get() as { v: number | null } | undefined;
          schemaVersion = Number(versionRow?.v ?? 0) || 0;
        } catch {
          schemaVersion = 0;
        }
        try {
          const backupRow = db
            .prepare("SELECT value FROM app_settings WHERE key = 'backup_status'")
            .get() as { value: string } | undefined;
          if (backupRow) {
            const parsed = JSON.parse(backupRow.value) as {
              last_success_at?: unknown;
              last_verified_at?: unknown;
            };
            if (typeof parsed.last_success_at === 'string') lastBackupAt = parsed.last_success_at;
            if (typeof parsed.last_verified_at === 'string') {
              lastBackupVerifiedAt = parsed.last_verified_at;
            }
          }
        } catch {
          lastBackupAt = null;
        }
        return sendJson(res, 200, {
          ok: true,
          service: LOCAL_SERVER_SERVICE,
          api_version: LOCAL_SERVER_API_VERSION,
          business_id: identity.business_id,
          business_name: identity.business_name,
          database: 'ok',
          schema_version: schemaVersion,
          last_backup_at: lastBackupAt,
          last_backup_verified_at: lastBackupVerifiedAt,
          time: nowIso(),
        });
      }

      if (pathName === '/api/v1/payments/payhero/callback' && method === 'POST') {
        const body = await readJsonBody(req, res);
        if (!body) return;
        try {
          const tx = repo.applyPayHeroCallback(body);
          return sendJson(res, 200, { ok: true, transaction_id: tx?.id ?? null, status: tx?.status ?? null });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (pathName === '/api/v1/terminals/register' && method === 'POST') {
        return handleTerminalRegistration(req, res, db, identity, getPairingCode);
      }

      // Every other endpoint needs a registered terminal for this business.
      const terminal = authenticateTerminal(req, db, identity.business_id);
      if (!terminal) return sendJson(res, 401, { error: 'Terminal authentication is required.' });

      if (pathName === '/api/v1/business' && method === 'GET') {
        return sendJson(res, 200, { business: identity });
      }
      if (pathName === '/api/v1/catalog' && method === 'GET') {
        return sendJson(res, 200, { items: listCatalog(db) });
      }
      if (pathName === '/api/v1/categories' && method === 'GET') {
        const categories = db
          .prepare('SELECT id, name, vertical_scope, color_hex, sort_order FROM categories ORDER BY sort_order, name')
          .all();
        return sendJson(res, 200, { categories });
      }
      if (pathName === '/api/v1/customers' && method === 'GET') {
        return sendJson(res, 200, { customers: listCustomers(db) });
      }
      if (pathName === '/api/v1/orders' && method === 'GET') {
        const orders = listOrders(db, urlObj);
        if (orders === null) {
          return sendJson(res, 400, { error: `Order limit must be a whole number between 1 and ${MAX_ORDER_LIMIT}.` });
        }
        return sendJson(res, 200, { orders });
      }
      if (pathName === '/api/v1/terminals' && method === 'GET') {
        const terminals = db
          .prepare(
            `SELECT id, terminal_name, is_active, created_at, last_seen_at
             FROM business_terminals WHERE business_id = ? ORDER BY created_at`
          )
          .all(identity.business_id);
        return sendJson(res, 200, { terminals, current_terminal_id: terminal.id });
      }

      // Order reads for terminals that send their sales to this server.
      const saleReadMatch = /^\/api\/v1\/sales\/([^/]+)$/.exec(pathName);
      if (saleReadMatch && method === 'GET') {
        const detail = repo.getOrderDetail(decodeURIComponent(saleReadMatch[1]));
        if (!detail) return sendJson(res, 404, { error: 'Order not found.' });
        return sendJson(res, 200, { order: detail });
      }
      if (pathName === '/api/v1/shifts/active' && method === 'GET') {
        const shift = db
          .prepare(
            `SELECT s.*, u.full_name as opened_by_name
             FROM shifts s JOIN users u ON u.id = s.opened_by_user_id
             WHERE s.status = 'OPEN' AND s.terminal_id = ?
             ORDER BY s.opened_at DESC LIMIT 1`
          )
          .get(terminal.id);
        return sendJson(res, 200, { shift: shift ?? null });
      }
      const zReportMatch = /^\/api\/v1\/shifts\/([^/]+)\/z-report$/.exec(pathName);
      if (zReportMatch && method === 'GET') {
        const shiftId = decodeURIComponent(zReportMatch[1]);
        const shiftRow = db.prepare('SELECT id, terminal_id FROM shifts WHERE id = ?').get(shiftId) as
          | { id: string; terminal_id: string | null }
          | undefined;
        if (!shiftRow) return sendJson(res, 404, { error: 'Shift not found.' });
        if (shiftRow.terminal_id && shiftRow.terminal_id !== terminal.id) {
          return sendJson(res, 403, { error: 'This shift belongs to another terminal.' });
        }
        return sendJson(res, 200, { zreport: repo.getZReportPreview(shiftId) });
      }

      // Routed writes. Every write needs an Idempotency-Key header.
      const writeCtx: WriteContext = { db, identity, terminal, enforceStock };

      if (pathName === '/api/v1/sales' && method === 'POST') {
        return handleWrite(req, res, writeCtx, 'SALE_CREATE', pathName, (body) => {
          if (!Array.isArray(body.items) || body.items.length === 0) throw new Error('Sale items are required.');
          if (!Array.isArray(body.payments) || body.payments.length === 0) {
            throw new Error('At least one payment entry is required.');
          }
          if (!body.order_type) throw new Error('Order type is required.');
          if (!body.user_id) throw new Error('User id is required.');
          const detail = repo.completeCheckout(
            body as unknown as Parameters<typeof repo.completeCheckout>[0],
            terminalContext(terminal, enforceStock)
          );
          return { status: 201, entityId: detail.order.id, body: { order: detail } };
        });
      }

      const voidMatch = /^\/api\/v1\/sales\/([^/]+)\/void$/.exec(pathName);
      if (voidMatch && method === 'POST') {
        const orderId = decodeURIComponent(voidMatch[1]);
        return handleWrite(req, res, writeCtx, 'SALE_VOID', pathName, (body) => {
          const pin = String(body.manager_pin ?? body.managerPin ?? '').trim();
          const reason = String(body.reason ?? '').trim();
          if (!reason) throw new Error('A void reason is required.');
          const detail = repo.voidOrder(orderId, pin, reason);
          return { status: 200, entityId: orderId, body: { order: detail } };
        });
      }

      const returnMatch = /^\/api\/v1\/sales\/([^/]+)\/returns$/.exec(pathName);
      if (returnMatch && method === 'POST') {
        const orderId = decodeURIComponent(returnMatch[1]);
        return handleWrite(req, res, writeCtx, 'SALE_RETURN', pathName, (body, idempotencyKey) => {
          const detail = repo.processReturn(
            { ...body, original_order_id: orderId, idempotency_key: idempotencyKey },
            terminalContext(terminal, enforceStock)
          );
          return { status: 201, entityId: detail.return.id, body: { return: detail } };
        });
      }

      if (pathName === '/api/v1/stock/movements' && method === 'POST') {
        return handleWrite(req, res, writeCtx, 'STOCK_MOVEMENT', pathName, (body) => {
          const itemId = String(body.item_id ?? '').trim();
          if (!itemId) throw new Error('Item id is required.');
          const rawPin = body.manager_pin ?? body.managerPin;
          const item = repo.adjustStock(
            body as unknown as Parameters<typeof repo.adjustStock>[0],
            rawPin == null ? undefined : String(rawPin)
          );
          return { status: 201, entityId: itemId, body: { item } };
        });
      }

      const paymentMatch = /^\/api\/v1\/customers\/([^/]+)\/payments$/.exec(pathName);
      if (paymentMatch && method === 'POST') {
        const customerId = decodeURIComponent(paymentMatch[1]);
        return handleWrite(req, res, writeCtx, 'CUSTOMER_PAYMENT', pathName, (body) => {
          const customer = repo.recordCustomerPayment(
            { ...(body as unknown as Parameters<typeof repo.recordCustomerPayment>[0]), customer_id: customerId },
            terminalContext(terminal, enforceStock)
          );
          return { status: 201, entityId: customerId, body: { customer } };
        });
      }

      if (pathName === '/api/v1/shifts' && method === 'POST') {
        return handleWrite(req, res, writeCtx, 'SHIFT_OPEN', pathName, (body) => {
          const userId = String(body.user_id ?? '').trim();
          const floatMinor = Math.round(Number(body.opening_float_minor ?? 0));
          if (!userId) throw new Error('User id is required.');
          if (!Number.isFinite(floatMinor) || floatMinor < 0) {
            throw new Error('Opening float cannot be negative.');
          }
          const shift = repo.openShift(userId, floatMinor, terminalContext(terminal, enforceStock));
          return { status: 201, entityId: shift.id, body: { shift } };
        });
      }

      const closeMatch = /^\/api\/v1\/shifts\/([^/]+)\/close$/.exec(pathName);
      if (closeMatch && method === 'POST') {
        const shiftId = decodeURIComponent(closeMatch[1]);
        return handleWrite(req, res, writeCtx, 'SHIFT_CLOSE', pathName, (body) => {
          const userId = String(body.user_id ?? '').trim();
          if (!userId) throw new Error('User id is required.');
          const summary = repo.closeShift(
            shiftId,
            userId,
            Number(body.counted_cash_minor),
            Number(body.counted_float_minor),
            terminalContext(terminal, enforceStock)
          );
          return { status: 200, entityId: shiftId, body: { zreport: summary } };
        });
      }

      return sendJson(res, 404, { error: 'Not found.' });
    };

    void run().catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: serverError(err) });
      } else {
        res.end();
      }
    });
  });

  return new Promise<BusinessServerHandle>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener('listening', onListening);
      const detail =
        err.code === 'EADDRINUSE'
          ? 'The port is already in use.'
          : err.code === 'EADDRNOTAVAIL' || err.code === 'EACCES'
            ? 'The host address cannot be used on this computer.'
            : err.message;
      reject(new Error(`Local business server cannot start on ${host}:${port}. ${detail}`));
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const address = server.address();
      const actualPort = address && typeof address === 'object' ? address.port : port;
      resolve({
        host,
        port: actualPort,
        close: () =>
          new Promise<void>((done) => {
            if (!server.listening) return done();
            let finished = false;
            const finish = () => {
              if (finished) return;
              finished = true;
              done();
            };
            server.close(finish);
            server.closeIdleConnections?.();
            const timer = setTimeout(() => {
              server.closeAllConnections?.();
            }, 1000);
            timer.unref?.();
            server.once('close', () => {
              clearTimeout(timer);
              finish();
            });
          }),
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}
