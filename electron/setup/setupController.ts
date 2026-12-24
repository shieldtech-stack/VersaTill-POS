import type {
  CompleteSetupInput,
  SetupDraft,
  SetupStatus,
  VerticalPreset,
} from '../../src/shared/types';
import {
  DEFAULT_CURRENCY_CODE,
  DEFAULT_RECEIPT_FOOTER,
  DEFAULT_VAT_RATE_BPS,
  SETUP_PRESETS,
  normalizeBusinessTypes,
  normalizeCurrencyCode,
  normalizeTaxSettings,
  mergePresetFeatureFlags,
  primaryPresetFromTypes,
} from '../../src/shared/setupRules';
import { getDb, uuidv7 } from '../db/database';
import { getSetting, setSetting } from '../db/settings';
import { setTerminalName } from '../db/settings';
import { hashPin, PRESET_FLAGS } from '../db/seed';
import { enqueueOutbox } from '../db/outbox';
import { getPrinterConfig, setPrinterConfig } from '../printing/printer';

// First-run business setup (WO-VT-040).
// The wizard only runs when the database has no business profile. Existing
// installations keep their profile and skip setup. Each wizard step saves a
// draft so a closed app can resume where it stopped. The final step runs in
// one SQLite transaction: either everything is created or nothing is.

const SETUP_STATE_KEY = 'setup_state';
const SETUP_COMPLETED_KEY = 'setup_completed_at';
const USERS_PUSHED_KEY = 'users_push_v1';
export const SETUP_STEPS = 5;

export function defaultSetupDraft(): SetupDraft {
  return {
    step: 1,
    business_name: '',
    branch_name: 'Main Branch',
    phone: '',
    tax_pin: '',
    business_types: ['RETAIL'],
    currency_code: DEFAULT_CURRENCY_CODE,
    vat_registered: true,
    default_tax_mode: 'INCLUSIVE',
    default_vat_rate_bps: DEFAULT_VAT_RATE_BPS,
    receipt_header: '',
    receipt_footer: DEFAULT_RECEIPT_FOOTER,
    terminal_name: 'TILL-01',
    printer_mode: 'OS',
    printer_host: '',
    printer_port: 9100,
    printer_paper_width: 42,
    owner_full_name: '',
    owner_username: '',
  };
}

function hasProfile(): boolean {
  const count = getDb().prepare('SELECT COUNT(*) AS c FROM outlet_profile').get() as { c: number };
  return count.c > 0;
}

function clampStep(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 1;
  return Math.min(SETUP_STEPS, Math.max(1, n));
}

function text(value: unknown, fallback: string, max = 200): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, max);
}

function sanitizeDraft(raw: Partial<SetupDraft>): SetupDraft {
  const base = defaultSetupDraft();
  const types = normalizeBusinessTypes(raw.business_types);
  const mode = raw.printer_mode === 'ESC_POS_LAN' || raw.printer_mode === 'ESC_POS_SERIAL' ? raw.printer_mode : 'OS';
  const port = Math.round(Number(raw.printer_port));
  const rate = Math.round(Number(raw.default_vat_rate_bps));
  return {
    step: clampStep(raw.step),
    business_name: text(raw.business_name, base.business_name, 80),
    branch_name: text(raw.branch_name, base.branch_name, 80),
    phone: text(raw.phone, base.phone, 40),
    tax_pin: text(raw.tax_pin, base.tax_pin, 40),
    business_types: types.length > 0 ? types : base.business_types,
    currency_code: text(raw.currency_code, base.currency_code, 3).toUpperCase(),
    vat_registered: raw.vat_registered !== false,
    default_tax_mode: raw.default_tax_mode === 'EXCLUSIVE' ? 'EXCLUSIVE' : 'INCLUSIVE',
    default_vat_rate_bps: Number.isFinite(rate) && rate >= 0 && rate <= 10000 ? rate : base.default_vat_rate_bps,
    receipt_header: text(raw.receipt_header, base.receipt_header, 200),
    receipt_footer: text(raw.receipt_footer, base.receipt_footer, 200),
    terminal_name: text(raw.terminal_name, base.terminal_name, 40) || base.terminal_name,
    printer_mode: mode,
    printer_host: text(raw.printer_host, base.printer_host, 100),
    printer_port: Number.isFinite(port) && port >= 1 && port <= 65535 ? port : base.printer_port,
    printer_paper_width: Number(raw.printer_paper_width) === 32 ? 32 : 42,
    owner_full_name: text(raw.owner_full_name, base.owner_full_name, 80),
    owner_username: text(raw.owner_username, base.owner_username, 32).toLowerCase(),
  };
}

function readDraft(): SetupDraft {
  const raw = getSetting(SETUP_STATE_KEY);
  if (!raw) return defaultSetupDraft();
  try {
    return sanitizeDraft(JSON.parse(raw) as Partial<SetupDraft>);
  } catch {
    return defaultSetupDraft();
  }
}

export function getSetupStatus(): SetupStatus {
  const completedAt = getSetting(SETUP_COMPLETED_KEY);
  const needsSetup = !hasProfile() && !completedAt;
  return {
    needs_setup: needsSetup,
    completed_at: completedAt,
    draft: needsSetup ? readDraft() : null,
  };
}

/** Save wizard progress so the setup can resume after an interruption. */
export function saveSetupDraft(partial: Partial<SetupDraft>): SetupStatus {
  if (hasProfile() || getSetting(SETUP_COMPLETED_KEY)) {
    throw new Error('Setup is already complete. Existing business data was not changed.');
  }
  const current = readDraft();
  const next = sanitizeDraft({ ...current, ...partial });
  setSetting(SETUP_STATE_KEY, JSON.stringify(next));
  return getSetupStatus();
}

const STARTER_CATEGORIES: Record<VerticalPreset, Array<{ name: string; color: string }>> = {
  RETAIL: [
    { name: 'Groceries', color: '#0f766e' },
    { name: 'Drinks & Snacks', color: '#0369a1' },
    { name: 'Household', color: '#475569' },
  ],
  RESTAURANT: [
    { name: 'Meals', color: '#b45309' },
    { name: 'Drinks & Bar', color: '#7c2d12' },
  ],
  PHARMACY: [
    { name: 'Prescription / Rx', color: '#1d4ed8' },
    { name: 'OTC & Pain Relief', color: '#047857' },
  ],
  SALON: [
    { name: 'Hair Services', color: '#9333ea' },
    { name: 'Beauty Products', color: '#be185d' },
  ],
};

export function completeSetup(input: CompleteSetupInput): SetupStatus {
  if (hasProfile() || getSetting(SETUP_COMPLETED_KEY)) {
    throw new Error('Setup is already complete. Existing business data was not changed.');
  }
  const db = getDb();
  const existingUsers = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  if (existingUsers > 0) {
    throw new Error('Setup is already complete. Existing business data was not changed.');
  }

  const businessName = text(input?.business_name, '', 80);
  if (!businessName) throw new Error('Enter the business name.');
  const businessTypes = normalizeBusinessTypes(input?.business_types);
  if (businessTypes.length === 0) throw new Error('Choose at least one business type.');
  const currencyCode = normalizeCurrencyCode(input?.currency_code);
  const tax = normalizeTaxSettings({
    vat_registered: input?.vat_registered,
    default_tax_mode: input?.default_tax_mode,
    default_vat_rate_bps: input?.default_vat_rate_bps,
  });
  const terminalName = text(input?.terminal_name, 'TILL-01', 40) || 'TILL-01';
  const receiptHeader = text(input?.receipt_header, '', 200);
  const receiptFooter = text(input?.receipt_footer, '', 200);

  const printerMode = input?.printer_mode === 'ESC_POS_LAN' ? 'ESC_POS_LAN' : 'OS';
  const printerHost = text(input?.printer_host, '', 100);
  const printerPort = Math.round(Number(input?.printer_port ?? 9100));
  if (printerMode === 'ESC_POS_LAN') {
    if (!printerHost) throw new Error('Enter the network printer address.');
    if (!Number.isInteger(printerPort) || printerPort < 1 || printerPort > 65535) {
      throw new Error('Printer port must be between 1 and 65535.');
    }
  }
  const paperWidth = Number(input?.printer_paper_width) === 32 ? 32 : 42;

  const ownerName = text(input?.owner_full_name, '', 80);
  if (!ownerName) throw new Error('Enter the owner name.');
  const ownerUsername = text(input?.owner_username, '', 32).toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(ownerUsername)) {
    throw new Error('Username must be 3 to 32 letters, numbers, dots, dashes or underscores.');
  }
  const ownerPin = String(input?.owner_pin ?? '').trim();
  const ownerPinConfirm = String(input?.owner_pin_confirm ?? '').trim();
  if (!/^\d{4,8}$/.test(ownerPin)) throw new Error('Owner PIN must be 4 to 8 digits.');
  if (ownerPin !== ownerPinConfirm) throw new Error('The owner PINs do not match.');

  const primaryPreset = primaryPresetFromTypes(businessTypes);
  const flags = mergePresetFeatureFlags(businessTypes, PRESET_FLAGS, tax);
  const now = new Date().toISOString();
  const profileId = uuidv7();
  const businessId = uuidv7();
  const ownerId = uuidv7();

  db.transaction(() => {
    db.prepare(
      `INSERT INTO outlet_profile (
         id, business_id, business_name, branch_name, tax_pin, phone, currency_code,
         vertical_preset, capabilities_json, config_version, feature_flags_json,
         receipt_header, receipt_footer, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      profileId,
      businessId,
      businessName,
      text(input?.branch_name, '', 80),
      text(input?.tax_pin, '', 40),
      text(input?.phone, '', 40),
      currencyCode,
      primaryPreset,
      JSON.stringify(businessTypes),
      1,
      JSON.stringify(flags),
      receiptHeader,
      receiptFooter,
      now
    );

    db.prepare(
      `INSERT INTO users (id, full_name, username, pin_hash, role, commission_rate_bps, is_active, created_at)
       VALUES (?, ?, ?, ?, 'MANAGER', 0, 1, ?)`
    ).run(ownerId, ownerName, ownerUsername, hashPin(ownerPin), now);

    const insertCategory = db.prepare(
      'INSERT INTO categories (id, name, vertical_scope, color_hex, sort_order) VALUES (?, ?, ?, ?, ?)'
    );
    let sortOrder = 1;
    for (const type of businessTypes) {
      for (const category of STARTER_CATEGORIES[type]) {
        const exists = db
          .prepare('SELECT 1 FROM categories WHERE name = ? AND vertical_scope = ?')
          .get(category.name, type);
        if (!exists) {
          insertCategory.run(uuidv7(), category.name, type, category.color, sortOrder);
        }
        sortOrder += 1;
      }
    }

    enqueueOutbox(db, 'USER', ownerId, 'INSERT', {
      id: ownerId,
      full_name: ownerName,
      username: ownerUsername,
      role: 'MANAGER',
      commission_rate_bps: 0,
      is_active: 1,
    });
    setSetting(USERS_PUSHED_KEY, '');

    const printer = getPrinterConfig();
    setPrinterConfig({
      ...printer,
      receipt: {
        ...printer.receipt,
        mode: printerMode,
        host: printerHost || printer.receipt.host,
        port: Number.isInteger(printerPort) ? printerPort : printer.receipt.port,
        paper_width: paperWidth,
        drawer_kick: true,
      },
    });
    setTerminalName(terminalName);

    setSetting(SETUP_COMPLETED_KEY, now);
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(SETUP_STATE_KEY);
  })();

  return getSetupStatus();
}

export { SETUP_PRESETS };
