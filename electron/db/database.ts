import Database from 'better-sqlite3';
import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

let dbInstance: Database.Database | null = null;
let resolvedDbPath = '';

/**
 * Generates a time-ordered UUIDv7 string without external dependencies.
 */
export function uuidv7(): string {
  const now = BigInt(Date.now());
  const bytes = randomBytes(16);

  // 48-bit big-endian timestamp
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);

  // Version 7 & RFC 4122 variant
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function getDbPath(): string {
  if (!resolvedDbPath) {
    const userDataDir = app.getPath('userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    resolvedDbPath = path.join(userDataDir, 'versatill-pos.db');
  }
  return resolvedDbPath;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    const dbPath = getDbPath();
    dbInstance = new Database(dbPath);
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('foreign_keys = ON');
    dbInstance.pragma('synchronous = NORMAL');
    // Wait for a short time instead of failing when another connection holds a lock
    // (for example, a backup or restore in progress).
    dbInstance.pragma('busy_timeout = 5000');
  }
  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      // Fold the WAL into the main file on a clean shutdown. If it is busy,
      // SQLite still recovers the WAL safely on the next open.
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Best effort only.
    }
    dbInstance.close();
    dbInstance = null;
  }
}