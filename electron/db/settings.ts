import { getDb } from './database';

export function getSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

const DEFAULT_TERMINAL_NAME = 'TILL-01';

export function getTerminalName(): string {
  const name = (getSetting('terminal_name') ?? '').trim();
  return name || DEFAULT_TERMINAL_NAME;
}

export function setTerminalName(name: string): string {
  const clean = String(name ?? '').trim().slice(0, 40) || DEFAULT_TERMINAL_NAME;
  setSetting('terminal_name', clean);
  return clean;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, value, new Date().toISOString());
}
