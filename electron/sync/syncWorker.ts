import type Database from 'better-sqlite3';
import type { SyncConfig, SyncStatus, TerminalPresence } from '../../src/shared/types';
import { getDb } from '../db/database';
import { getSetting, getTerminalName, setSetting } from '../db/settings';
import { enqueueOutbox } from '../db/outbox';
import {
  getSyncConfig as getRemoteSyncConfig,
  isCloudSyncEnabled,
  setSyncConfig as setRemoteSyncConfig,
} from '../remote/remoteServices';

const SYNC_PULL_CURSOR_KEY = 'sync_pull_cursor';
const SYNC_STOCK_CONFLICTS_KEY = 'sync_stock_conflicts';
const USERS_PUSHED_KEY = 'users_push_v1';
const POLL_MS = 10000;
const MAX_ATTEMPTS = 10;
const BATCH_SIZE = 100;


interface OutboxRow {
  seq: number;
  event_id: string;
  aggregate_type: string;
  aggregate_id: string;
  operation: string;
  payload_json: string;
  created_at: string;
}

let timer: NodeJS.Timeout | null = null;
let activeFlush: Promise<void> | null = null;
let lastSuccessAt: string | null = null;
let lastError: string | null = null;
let lastPullAt: string | null = null;
let lastPullError: string | null = null;
let presence: TerminalPresence | null = null;

export function setTerminalPresence(next: TerminalPresence | null): void {
  presence = next;
  if (isCloudSyncEnabled()) void flush(true);
}

export function getSyncConfig(): SyncConfig {
  return getRemoteSyncConfig();
}

export function setSyncConfig(next: SyncConfig): SyncConfig {
  const clean = setRemoteSyncConfig(next);
  lastError = null;
  lastPullError = null;
  if (isCloudSyncEnabled()) void flush(true);
  return clean;
}

export function getSyncStatus(): SyncStatus {
  const cfg = getSyncConfig();
  const rows = getDb()
    .prepare('SELECT sync_status, COUNT(*) as cnt FROM sync_outbox GROUP BY sync_status')
    .all() as Array<{ sync_status: string; cnt: number }>;
  const counts = new Map(rows.map((r) => [r.sync_status, r.cnt]));

  return {
    configured: cfg.url !== '',
    enabled: isCloudSyncEnabled(),
    pending: counts.get('PENDING') ?? 0,
    in_flight: counts.get('IN_FLIGHT') ?? 0,
    synced: counts.get('SYNCED') ?? 0,
    dead_letter: counts.get('DEAD_LETTER') ?? 0,
    last_error: lastError,
    last_success_at: lastSuccessAt,
    last_pull_at: lastPullAt,
    last_pull_error: lastPullError,
    pull_cursor: getPullCursor(),
    endpoint: cfg.url,
    stock_conflicts: getStockConflictCount(),
  };
}

function getPullCursor(): number {
  const n = Number(getSetting(SYNC_PULL_CURSOR_KEY) ?? '0');
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function getStockConflictCount(): number {
  const n = Number(getSetting(SYNC_STOCK_CONFLICTS_KEY) ?? '0');
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

interface PullChange {
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
}

interface PullResponse {
  changes?: PullChange[];
  next_cursor?: number;
  max_seq?: number;
}

const SCOPES = ['ALL', 'RETAIL', 'RESTAURANT', 'PHARMACY', 'SALON'];
const ITEM_TYPES = ['STOCKED', 'SERVICE', 'BATCHED'];
const ROUTES = ['RECEIPT', 'KITCHEN', 'BAR'];
const USER_ROLES = ['MANAGER', 'CASHIER', 'PHARMACIST', 'STYLIST'];

function reqString(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`Pull change is missing "${key}".`);
  return v;
}

function optString(p: Record<string, unknown>, key: string): string | null {
  const v = p[key];
  return v == null || v === '' ? null : String(v);
}

function toInt(value: unknown, key: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Pull change has an invalid "${key}".`);
  return Math.round(n);
}

function optInt(p: Record<string, unknown>, key: string, fallback: number): number {
  return p[key] == null ? fallback : toInt(p[key], key);
}

function pick(value: unknown, allowed: string[], key: string): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`Pull change has an invalid "${key}".`);
  }
  return value;
}

function applyCategory(db: Database.Database, change: PullChange): void {
  const p = change.payload;
  const id = String(p.id ?? change.aggregate_id);
  if (!id) throw new Error('Pull change is missing "id".');
  db.prepare(
    `INSERT INTO categories (id, name, vertical_scope, color_hex, sort_order)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       vertical_scope = excluded.vertical_scope,
       color_hex = excluded.color_hex,
       sort_order = excluded.sort_order`
  ).run(
    id,
    reqString(p, 'name'),
    pick(p.vertical_scope ?? 'ALL', SCOPES, 'vertical_scope'),
    optString(p, 'color_hex') ?? '#334155',
    optInt(p, 'sort_order', 0)
  );
}

function applyCatalogItem(db: Database.Database, change: PullChange): void {
  const p = change.payload;
  const id = String(p.id ?? change.aggregate_id);
  if (!id) throw new Error('Pull change is missing "id".');
  const common = [
    optString(p, 'category_id'),
    reqString(p, 'sku'),
    optString(p, 'barcode'),
    reqString(p, 'name'),
    optString(p, 'generic_name'),
    pick(p.item_type, ITEM_TYPES, 'item_type'),
    pick(p.vertical_scope ?? 'ALL', SCOPES, 'vertical_scope'),
    toInt(p.selling_price_minor, 'selling_price_minor'),
    optInt(p, 'cost_price_minor', 0),
    optInt(p, 'tax_rate_bps', 1600),
    optInt(p, 'reorder_level', 0),
    pick(p.printer_route ?? 'RECEIPT', ROUTES, 'printer_route'),
    optInt(p, 'is_controlled_drug', 0),
    p.service_duration_mins == null ? null : toInt(p.service_duration_mins, 'service_duration_mins'),
    optInt(p, 'is_active', 1),
  ];

  const existing = db.prepare('SELECT id, stock_qty FROM catalog_items WHERE id = ?').get(id) as { id: string; stock_qty: number } | undefined;
  if (existing) {
    // The cloud stock does not include local stock movements that are still
    // waiting in the outbox. Add those pending deltas to the pulled stock so a
    // pull cannot erase a sale or adjustment made during the sync.
    let mergedStock = existing.stock_qty;
    if (p.stock_qty != null && Number.isFinite(Number(p.stock_qty))) {
      const pendingRows = db
        .prepare(
          "SELECT payload_json FROM sync_outbox WHERE aggregate_type = 'STOCK_MOVEMENT' AND sync_status IN ('PENDING', 'IN_FLIGHT')"
        )
        .all() as Array<{ payload_json: string }>;
      let pendingDelta = 0;
      for (const row of pendingRows) {
        try {
          const movement = JSON.parse(row.payload_json) as { item_id?: string; qty_delta?: number };
          if (movement.item_id === id) pendingDelta += Number(movement.qty_delta) || 0;
        } catch {
          // Ignore a malformed outbox payload.
        }
      }
      mergedStock = Number(p.stock_qty) + pendingDelta;
    }
    db.prepare(
      `UPDATE catalog_items SET
         category_id = ?, sku = ?, barcode = ?, name = ?, generic_name = ?, item_type = ?,
         vertical_scope = ?, selling_price_minor = ?, cost_price_minor = ?, tax_rate_bps = ?,
         reorder_level = ?, printer_route = ?, is_controlled_drug = ?, service_duration_mins = ?,
         is_active = ?, stock_qty = ?
       WHERE id = ?`
    ).run(...common, mergedStock, id);
  } else {
    const initialStock =
      p.stock_qty != null && Number.isFinite(Number(p.stock_qty)) ? Number(p.stock_qty) : 0;
    db.prepare(
      `INSERT INTO catalog_items (
         category_id, sku, barcode, name, generic_name, item_type, vertical_scope,
         selling_price_minor, cost_price_minor, tax_rate_bps, reorder_level, printer_route,
         is_controlled_drug, service_duration_mins, is_active, id, stock_qty, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...common, id, initialStock, new Date().toISOString());
  }
}

function applyUser(db: Database.Database, change: PullChange): void {
  const p = change.payload;
  const id = String(p.id ?? change.aggregate_id);
  if (!id) throw new Error('Pull change is missing "id".');
  const fullName = reqString(p, 'full_name');
  const username = reqString(p, 'username');
  const role = pick(p.role, USER_ROLES, 'role');
  const commission = optInt(p, 'commission_rate_bps', 0);
  const isActive = optInt(p, 'is_active', 1) ? 1 : 0;
  const pinHash = typeof p.pin_hash === 'string' && p.pin_hash.includes(':') ? p.pin_hash : null;
  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (existing) {
    // Keep the current PIN hash unless the portal sent a new one.
    if (pinHash) {
      db.prepare(
        'UPDATE users SET full_name = ?, username = ?, role = ?, commission_rate_bps = ?, is_active = ?, pin_hash = ? WHERE id = ?'
      ).run(fullName, username, role, commission, isActive, pinHash, id);
    } else {
      db.prepare(
        'UPDATE users SET full_name = ?, username = ?, role = ?, commission_rate_bps = ?, is_active = ? WHERE id = ?'
      ).run(fullName, username, role, commission, isActive, id);
    }
  } else if (pinHash) {
    db.prepare(
      `INSERT INTO users (id, full_name, username, pin_hash, role, commission_rate_bps, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, fullName, username, pinHash, role, commission, isActive, new Date().toISOString());
  } else {
    throw new Error('Pull change adds a user without a PIN.');
  }
}

function applyPullChanges(db: Database.Database, changes: PullChange[]): void {
  db.transaction(() => {
    for (const change of changes) {
      if (!change || typeof change.aggregate_type !== 'string' || typeof change.payload !== 'object' || change.payload === null) {
        throw new Error('Pull response contains an invalid change.');
      }
      if (change.aggregate_type === 'CATALOG_ITEM') applyCatalogItem(db, change);
      else if (change.aggregate_type === 'CATEGORY') applyCategory(db, change);
      else if (change.aggregate_type === 'USER') applyUser(db, change);
      // Other aggregate types are not pulled by the till.
    }
  })();
}

async function pullChanges(cfg: SyncConfig): Promise<void> {
  const cursor = getPullCursor();
  try {
    const res = await fetch(`${cfg.url}/api/v1/sync/pull?since_seq=${cursor}`, {
      headers: cfg.token ? { authorization: `Bearer ${cfg.token}` } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 204) {
      lastPullAt = new Date().toISOString();
      lastPullError = null;
      return;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Pull returned ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    const body = (await res.json()) as PullResponse;
    const changes = Array.isArray(body.changes) ? body.changes : [];
    const nextCursor = Number(body.next_cursor);
    if (!Number.isFinite(nextCursor) || nextCursor < 0) {
      throw new Error('Pull response is missing next_cursor.');
    }
    const serverMax = Number(body.max_seq);

    // If the server's change log has been reset (or is behind our cursor),
    // drop the stale cursor and re-pull everything from the start.
    if (Number.isFinite(serverMax) && serverMax >= 0 && cursor > serverMax) {
      setSetting(SYNC_PULL_CURSOR_KEY, '0');
      // Re-run pull from cursor 0 to pick up all (idempotent) changes.
      await pullChanges(cfg);
      return;
    }

    const db = getDb();
    applyPullChanges(db, changes);
    const saved = Math.max(cursor, Math.floor(nextCursor));
    if (saved !== cursor) setSetting(SYNC_PULL_CURSOR_KEY, String(saved));
    lastPullAt = new Date().toISOString();
    lastPullError = null;
  } catch (err) {
    lastPullError = err instanceof Error ? err.message : String(err);
  }
}

async function pushBatch(cfg: SyncConfig): Promise<boolean> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT seq, event_id, aggregate_type, aggregate_id, operation, payload_json, created_at
       FROM sync_outbox
       WHERE sync_status = 'PENDING'
       ORDER BY seq
       LIMIT ?`
    )
    .all(BATCH_SIZE) as OutboxRow[];
  if (rows.length === 0) return false;

  const markInFlight = db.prepare("UPDATE sync_outbox SET sync_status = 'IN_FLIGHT' WHERE seq = ?");
  db.transaction(() => {
    for (const row of rows) markInFlight.run(row.seq);
  })();

  try {
    const res = await fetch(`${cfg.url}/api/v1/sync/push`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      },
      body: JSON.stringify({
        terminal: getTerminalName(),
        sent_at: new Date().toISOString(),
        events: rows.map((row) => ({
          event_id: row.event_id,
          aggregate_type: row.aggregate_type,
          aggregate_id: row.aggregate_id,
          operation: row.operation,
          payload: JSON.parse(row.payload_json),
          created_at: row.created_at,
        })),
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Sync server returned ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }

    const pushResult = (await res.json().catch(() => null)) as { conflicts?: unknown } | null;
    if (pushResult && pushResult.conflicts != null && Number.isFinite(Number(pushResult.conflicts))) {
      setSetting(SYNC_STOCK_CONFLICTS_KEY, String(Math.max(0, Math.floor(Number(pushResult.conflicts)))));
    }

    const markSynced = db.prepare(
      "UPDATE sync_outbox SET sync_status = 'SYNCED', attempts = attempts + 1, last_error = NULL WHERE seq = ?"
    );
    db.transaction(() => {
      for (const row of rows) markSynced.run(row.seq);
    })();
    lastSuccessAt = new Date().toISOString();
    lastError = null;
    return rows.length === BATCH_SIZE;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const markFailed = db.prepare(
      `UPDATE sync_outbox
       SET attempts = attempts + 1,
           sync_status = CASE WHEN attempts + 1 >= ? THEN 'DEAD_LETTER' ELSE 'PENDING' END,
           last_error = ?
       WHERE seq = ?`
    );
    db.transaction(() => {
      for (const row of rows) markFailed.run(MAX_ATTEMPTS, message, row.seq);
    })();
    lastError = message;
    return false;
  }
}

async function pushPresence(cfg: SyncConfig): Promise<void> {
  try {
    await fetch(`${cfg.url}/api/v1/sync/presence`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      },
      body: JSON.stringify({
        terminal: getTerminalName(),
        user: presence ? { id: presence.user_id, full_name: presence.user_name, role: presence.role } : null,
        shift_id: presence?.shift_id ?? null,
        sent_at: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    // Presence is best-effort and must not block sync.
  }
}

async function doFlush(_requireEnabled: boolean): Promise<void> {
  // Remote services are off unless cloud sync is explicitly configured and
  // switched on. Background and manual sync both honour this gate.
  if (!isCloudSyncEnabled()) return;
  const cfg = getSyncConfig();
  if (!cfg.url) return;

  for (let i = 0; i < 5; i++) {
    const more = await pushBatch(cfg);
    if (!more) break;
  }
  await pullChanges(cfg);
  await pushPresence(cfg);
}

function flush(requireEnabled: boolean): Promise<void> {
  if (activeFlush) {
    // A gated flush (sync disabled) can be pending while a manual sync is
    // requested. Run the manual sync after it instead of returning the no-op.
    if (requireEnabled) return activeFlush;
    const prev = activeFlush;
    const run = prev
      .catch(() => {})
      .then(() => doFlush(false))
      .finally(() => {
        if (activeFlush === run) activeFlush = null;
      });
    activeFlush = run;
    return run;
  }
  const run = doFlush(requireEnabled).finally(() => {
    if (activeFlush === run) activeFlush = null;
  });
  activeFlush = run;
  return run;
}

function enqueueInitialUsers(): void {
  if (getSetting(USERS_PUSHED_KEY)) return;
  const db = getDb();
  const users = db
    .prepare('SELECT id, full_name, username, role, commission_rate_bps, is_active FROM users')
    .all() as Array<Record<string, unknown>>;
  db.transaction(() => {
    for (const u of users) enqueueOutbox(db, 'USER', String(u.id), 'INSERT', u);
    setSetting(USERS_PUSHED_KEY, '1');
  })();
}

export function startSyncWorker(): void {
  if (timer) return;
  // Events left IN_FLIGHT by a crash go back to the queue.
  getDb().prepare("UPDATE sync_outbox SET sync_status = 'PENDING' WHERE sync_status = 'IN_FLIGHT'").run();
  enqueueInitialUsers();
  timer = setInterval(() => {
    void flush(true);
  }, POLL_MS);
  timer.unref?.();
  void flush(true);
}

export function stopSyncWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export async function syncNow(): Promise<SyncStatus> {
  await flush(false);
  return getSyncStatus();
}

export async function retryFailedSync(): Promise<SyncStatus> {
  getDb()
    .prepare(
      "UPDATE sync_outbox SET sync_status = 'PENDING', attempts = 0, last_error = NULL WHERE sync_status = 'DEAD_LETTER'"
    )
    .run();
  // Wait for any running push, then push the retried events.
  if (activeFlush) await activeFlush;
  await flush(false);
  return getSyncStatus();
}
