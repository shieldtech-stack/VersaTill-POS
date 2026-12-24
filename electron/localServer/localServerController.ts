import crypto from 'node:crypto';
import os from 'node:os';
import type {
  LocalClientConfig,
  LocalServerConfig,
  LocalServerConnectionResult,
  LocalServerRegistrationInput,
  LocalServerStatus,
  LocalServerTestInput,
  RegisteredTerminal,
} from '../../src/shared/types';
import { normalizeLocalServerConfig } from '../../src/shared/rules';
import { getDb } from '../db/database';
import { getSetting, getTerminalName, setSetting } from '../db/settings';
import { requirePermissionPin } from '../db/repositories';
import {
  LOCAL_SERVER_SERVICE,
  normalizePairingCode,
  startBusinessServer,
  type BusinessServerHandle,
} from './businessServer';

const CONFIG_KEY = 'local_server_config';
const PAIRING_KEY = 'local_server_pairing_code';
const CLIENT_KEY = 'local_server_client';
const DEFAULT_CONFIG: LocalServerConfig = { enabled: false, host: '0.0.0.0', port: 8788, enforce_stock: true };
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface StoredClientConfig {
  url: string;
  business_id: string;
  terminal_id: string;
  terminal_name: string;
  api_token: string;
  route_transactions: boolean;
}

let handle: BusinessServerHandle | null = null;
let lastError: string | null = null;
let startedAt: string | null = null;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function generatePairingCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  return out;
}

function parseStoredConfig(raw: string | null): LocalServerConfig {
  if (!raw) return { ...DEFAULT_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<LocalServerConfig>;
    return normalizeLocalServerConfig({
      enabled: parsed.enabled === true,
      host: parsed.host,
      port: parsed.port,
      enforce_stock: parsed.enforce_stock !== false,
    });
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function getLocalServerConfig(): LocalServerConfig {
  return parseStoredConfig(getSetting(CONFIG_KEY));
}

function ensurePairingCode(): string {
  const existing = (getSetting(PAIRING_KEY) ?? '').trim();
  if (existing) return existing;
  const code = generatePairingCode();
  setSetting(PAIRING_KEY, code);
  return code;
}

function connectionUrls(cfg: LocalServerConfig, running: boolean): string[] {
  if (!running) return [];
  const port = cfg.port;
  if (cfg.host === '0.0.0.0') {
    const urls: string[] = [`http://127.0.0.1:${port}`];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const address of list ?? []) {
        if (address.family === 'IPv4' && !address.internal) {
          urls.push(`http://${address.address}:${port}`);
        }
      }
    }
    return urls;
  }
  return [`http://${cfg.host === 'localhost' ? '127.0.0.1' : cfg.host}:${port}`];
}

async function stopServer(): Promise<void> {
  const current = handle;
  handle = null;
  startedAt = null;
  if (current) await current.close();
}

async function applyServerState(cfg: LocalServerConfig): Promise<void> {
  await stopServer();
  lastError = null;
  if (!cfg.enabled) return;
  try {
    const started = await startBusinessServer({
      db: getDb(),
      host: cfg.host,
      port: cfg.port,
      getPairingCode: () => getSetting(PAIRING_KEY),
      enforceStock: cfg.enforce_stock,
    });
    handle = started;
    startedAt = new Date().toISOString();
  } catch (err) {
    handle = null;
    lastError = errorMessage(err);
  }
}

/** Start the server when the saved config enables it. Safe to call on app start. */
export async function startLocalServer(): Promise<void> {
  await applyServerState(getLocalServerConfig());
}

/** Stop the server and release the port. Safe to call when it is not running. */
export async function stopLocalServer(): Promise<void> {
  await stopServer();
}

export function getLocalServerStatus(): LocalServerStatus {
  const cfg = getLocalServerConfig();
  const db = getDb();
  const profile = db.prepare('SELECT business_id, business_name FROM outlet_profile LIMIT 1').get() as
    | { business_id: string; business_name: string }
    | undefined;
  const count = (
    db.prepare('SELECT COUNT(*) AS c FROM business_terminals WHERE is_active = 1').get() as { c: number }
  ).c;
  const running = handle !== null;
  return {
    running,
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    urls: connectionUrls(cfg, running),
    business_id: profile?.business_id ?? '',
    business_name: profile?.business_name ?? '',
    pairing_code: ensurePairingCode(),
    registered_terminals: count,
    last_error: lastError,
    started_at: startedAt,
  };
}

export async function setLocalServerConfig(input: LocalServerConfig, managerPin: string): Promise<LocalServerConfig> {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'change local server settings');
  const next = normalizeLocalServerConfig(input);
  setSetting(CONFIG_KEY, JSON.stringify(next));
  if (next.enabled) ensurePairingCode();
  await applyServerState(next);
  return next;
}

export async function regenerateLocalServerPairingCode(managerPin: string): Promise<LocalServerStatus> {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'change the pairing code');
  setSetting(PAIRING_KEY, generatePairingCode());
  return getLocalServerStatus();
}

export function listRegisteredTerminals(): RegisteredTerminal[] {
  return getDb()
    .prepare(
      `SELECT id, terminal_name, business_id, is_active, created_at, last_seen_at
       FROM business_terminals ORDER BY created_at DESC`
    )
    .all() as RegisteredTerminal[];
}

export function revokeBusinessTerminal(terminalId: string, managerPin: string): RegisteredTerminal[] {
  requirePermissionPin(managerPin ?? '', 'settings.manage', 'revoke a terminal');
  const result = getDb()
    .prepare('UPDATE business_terminals SET is_active = 0 WHERE id = ?')
    .run(String(terminalId ?? ''));
  if (result.changes === 0) throw new Error('Terminal not found.');
  return listRegisteredTerminals();
}

function normalizedServerUrl(value: string): string {
  const trimmed = String(value ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Business server URL is required.');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Business server URL is not valid.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Business server URL must start with http:// or https://.');
  }
  return trimmed;
}

export function getStoredClient(): StoredClientConfig | null {
  const raw = getSetting(CLIENT_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredClientConfig>;
    if (
      parsed &&
      typeof parsed.url === 'string' &&
      typeof parsed.business_id === 'string' &&
      typeof parsed.terminal_id === 'string' &&
      typeof parsed.api_token === 'string'
    ) {
      return {
        url: parsed.url,
        business_id: parsed.business_id,
        terminal_id: parsed.terminal_id,
        terminal_name: String(parsed.terminal_name ?? ''),
        api_token: parsed.api_token,
        route_transactions: parsed.route_transactions === true,
      };
    }
  } catch {
    // fall through
  }
  return null;
}

export function getLocalClientConfig(): LocalClientConfig {
  const stored = getStoredClient();
  if (!stored) {
    return {
      registered: false,
      url: '',
      business_id: '',
      terminal_id: '',
      terminal_name: '',
      route_transactions: false,
    };
  }
  return {
    registered: true,
    url: stored.url,
    business_id: stored.business_id,
    terminal_id: stored.terminal_id,
    terminal_name: stored.terminal_name,
    route_transactions: stored.route_transactions,
  };
}

export function setLocalClientRouting(enabled: boolean): LocalClientConfig {
  const stored = getStoredClient();
  if (!stored) throw new Error('Register this terminal with a business server first.');
  const next: StoredClientConfig = { ...stored, route_transactions: enabled === true };
  setSetting(CLIENT_KEY, JSON.stringify(next));
  return getLocalClientConfig();
}

function failed(message: string): LocalServerConnectionResult {
  return { ok: false, message, business_id: null, business_name: null, terminal_id: null };
}

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ status: number; ok: boolean; body: Record<string, unknown> | null }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, ok: res.ok, body };
}

export async function registerWithLocalServer(input: LocalServerRegistrationInput): Promise<LocalServerConnectionResult> {
  let url: string;
  try {
    url = normalizedServerUrl(input?.url ?? '');
  } catch (err) {
    return failed(errorMessage(err));
  }
  const businessId = String(input?.business_id ?? '').trim();
  const pairingCode = normalizePairingCode(String(input?.pairing_code ?? ''));
  const terminalName = String(input?.terminal_name ?? '').trim() || getTerminalName();
  if (!businessId) return failed('Business ID is required.');
  if (!pairingCode) return failed('Pairing code is required.');

  let response: { status: number; ok: boolean; body: Record<string, unknown> | null };
  try {
    response = await fetchJson(
      `${url}/api/v1/terminals/register`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ business_id: businessId, pairing_code: pairingCode, terminal_name: terminalName }),
      },
      10000
    );
  } catch {
    return failed('Cannot reach the business server. Check the server address and the network.');
  }
  const body = response.body;
  if (!response.ok) {
    const message = body && typeof body.error === 'string' ? body.error : `Business server returned ${response.status}.`;
    return failed(message);
  }
  if (
    !body ||
    typeof body.api_token !== 'string' ||
    typeof body.terminal_id !== 'string' ||
    body.business_id !== businessId
  ) {
    return failed('The business server returned an invalid registration response.');
  }
  const previous = getStoredClient();
  const keepRouting = previous?.url === url && previous?.business_id === businessId;
  const stored: StoredClientConfig = {
    url,
    business_id: businessId,
    terminal_id: body.terminal_id,
    terminal_name: String(body.terminal_name ?? terminalName),
    api_token: body.api_token,
    route_transactions: keepRouting ? previous.route_transactions === true : false,
  };
  setSetting(CLIENT_KEY, JSON.stringify(stored));
  const businessName = typeof body.business_name === 'string' ? body.business_name : null;
  return {
    ok: true,
    message: `Terminal registered with ${businessName ?? 'the business server'}.`,
    business_id: businessId,
    business_name: businessName,
    terminal_id: body.terminal_id,
  };
}

export async function testLocalServerConnection(input?: LocalServerTestInput): Promise<LocalServerConnectionResult> {
  const stored = getStoredClient();
  let url: string;
  try {
    url = normalizedServerUrl(input?.url ?? stored?.url ?? '');
  } catch (err) {
    const message = errorMessage(err);
    return failed(message === 'Business server URL is required.' ? 'Enter the business server address first.' : message);
  }
  const businessId = String(input?.business_id ?? (input?.url ? '' : stored?.business_id ?? '')).trim();

  let health: { status: number; ok: boolean; body: Record<string, unknown> | null };
  try {
    health = await fetchJson(`${url}/api/v1/health`, { method: 'GET' }, 8000);
  } catch {
    return failed('Cannot reach the business server. Check the server address and the network.');
  }
  if (!health.ok || !health.body || health.body.ok !== true || health.body.service !== LOCAL_SERVER_SERVICE) {
    return failed('This address is not a VersaTill business server.');
  }
  const serverBusinessId = String(health.body.business_id ?? '');
  if (businessId && serverBusinessId !== businessId) {
    return failed('This server belongs to a different business.');
  }

  if (stored && stored.url === url) {
    let auth: { status: number; ok: boolean; body: Record<string, unknown> | null };
    try {
      auth = await fetchJson(
        `${url}/api/v1/business`,
        { method: 'GET', headers: { authorization: `Bearer ${stored.api_token}` } },
        8000
      );
    } catch {
      return failed('Cannot reach the business server. Check the server address and the network.');
    }
    if (auth.status === 401) {
      return failed('This terminal is not registered on this server. Register it again with the current pairing code.');
    }
    const business = (auth.body?.business ?? null) as Record<string, unknown> | null;
    if (!auth.ok || !business) return failed(`Business server returned ${auth.status}.`);
    if (business.business_id !== stored.business_id) {
      return failed('This server belongs to a different business.');
    }
    const businessName = typeof business.business_name === 'string' ? business.business_name : null;
    return {
      ok: true,
      message: `Connected to ${businessName ?? 'the business server'} as ${stored.terminal_name || 'registered terminal'}.`,
      business_id: String(business.business_id),
      business_name: businessName,
      terminal_id: stored.terminal_id,
    };
  }

  const businessName = typeof health.body.business_name === 'string' ? health.body.business_name : null;
  return {
    ok: true,
    message: `Connected to ${businessName ?? 'the business server'}. Register this terminal to use its data.`,
    business_id: serverBusinessId,
    business_name: businessName,
    terminal_id: null,
  };
}
