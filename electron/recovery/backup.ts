import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  BackupFileInfo,
  BackupKind,
  BackupVerificationResult,
} from '../../src/shared/types';
import { runMigrations } from '../db/schema';

export const BACKUP_PREFIX = 'versatill-backup-';
export const SAFETY_BACKUP_PREFIX = 'versatill-pre-restore-';
export const DEFAULT_BACKUP_RETENTION = 10;

// Tables that every restorable business database must contain.
export const REQUIRED_TABLES = [
  'outlet_profile',
  'users',
  'shifts',
  'categories',
  'catalog_items',
  'customers',
  'orders',
  'order_items',
  'payments',
  'customer_ledger',
  'stock_movements',
];

// Tables whose row counts are checked and reported after backup and restore.
export const COUNTED_TABLES = [
  'users',
  'customers',
  'orders',
  'order_items',
  'payments',
  'customer_ledger',
  'stock_movements',
  'catalog_items',
  'shifts',
];

function timestampForFile(now: Date): string {
  // Example: 2026-12-23T10:11:12.345Z -> 20261223-101112
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '')
    .replace('T', '-');
}

function kindFromFilename(filename: string): BackupKind {
  return filename.startsWith(SAFETY_BACKUP_PREFIX) ? 'pre-restore' : 'backup';
}

export function backupKind(backupPath: string): BackupKind {
  return kindFromFilename(path.basename(backupPath));
}

/**
 * Check that a file is a complete and readable business database.
 * This is read-only and never changes the file.
 */
export function verifyBackupFile(filePath: string): BackupVerificationResult {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return { ok: false, integrity: 'missing', error: 'Backup file not found.', counts: {} };
  }
  let db: Database.Database | null = null;
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true });
    const integrityRows = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    const integrity = integrityRows.map((row) => row.integrity_check).join('; ') || 'unknown';
    if (integrity !== 'ok') {
      return { ok: false, integrity, error: 'Database integrity check failed.', counts: {} };
    }
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tables = new Set(tableRows.map((row) => row.name));
    const missing = REQUIRED_TABLES.filter((table) => !tables.has(table));
    if (missing.length > 0) {
      return {
        ok: false,
        integrity,
        error: `Backup is missing tables: ${missing.join(', ')}.`,
        counts: {},
      };
    }
    const counts: Record<string, number> = {};
    for (const table of COUNTED_TABLES) {
      counts[table] = (
        db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }
      ).c;
    }
    return { ok: true, integrity, error: null, counts };
  } catch (error) {
    return {
      ok: false,
      integrity: 'error',
      error: error instanceof Error ? error.message : String(error),
      counts: {},
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors during verification.
    }
  }
}

export function listBackupFiles(targetDir: string): BackupFileInfo[] {
  if (!targetDir || !fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    return [];
  }
  const files: BackupFileInfo[] = [];
  for (const filename of fs.readdirSync(targetDir)) {
    if (!filename.endsWith('.db')) continue;
    if (!filename.startsWith(BACKUP_PREFIX) && !filename.startsWith(SAFETY_BACKUP_PREFIX)) continue;
    const fullPath = path.join(targetDir, filename);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      files.push({
        filename,
        path: fullPath,
        size_bytes: stat.size,
        modified_at: stat.mtime.toISOString(),
        kind: kindFromFilename(filename),
      });
    } catch {
      // Skip files that disappeared while reading the folder.
    }
  }
  files.sort(
    (a, b) => b.modified_at.localeCompare(a.modified_at) || b.filename.localeCompare(a.filename)
  );
  return files;
}

function pruneOldBackups(
  targetDir: string,
  prefix: string,
  retention: number,
  keepPath: string
): void {
  if (!Number.isFinite(retention) || retention < 1) return;
  const files = fs
    .readdirSync(targetDir)
    .filter((name) => name.startsWith(prefix) && name.endsWith('.db'))
    .map((name) => {
      const fullPath = path.join(targetDir, name);
      let mtime = 0;
      try {
        mtime = fs.statSync(fullPath).mtimeMs;
      } catch {
        mtime = 0;
      }
      return { fullPath, name, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  const keep = new Set(files.slice(0, Math.max(1, retention)).map((file) => file.fullPath));
  keep.add(keepPath);
  for (const file of files) {
    if (keep.has(file.fullPath)) continue;
    try {
      fs.rmSync(file.fullPath, { force: true });
    } catch {
      // A file that cannot be removed stays until the next backup.
    }
  }
}

export interface CreateBackupOptions {
  db: Database.Database;
  targetDir: string;
  prefix?: string;
  now?: Date;
  retention?: number;
}

export interface CreatedBackup {
  filename: string;
  path: string;
  size_bytes: number;
  created_at: string;
  verification: BackupVerificationResult;
}

/**
 * Make an online backup of the open database, verify the copy, and only then
 * move it into place and report success. Works while WAL writes are pending.
 */
export async function createVerifiedBackup(options: CreateBackupOptions): Promise<CreatedBackup> {
  const { db, targetDir } = options;
  const prefix = options.prefix ?? BACKUP_PREFIX;
  const now = options.now ?? new Date();
  const retention = options.retention ?? DEFAULT_BACKUP_RETENTION;

  fs.mkdirSync(targetDir, { recursive: true });

  const baseName = `${prefix}${timestampForFile(now)}`;
  let filename = `${baseName}.db`;
  let counter = 1;
  while (fs.existsSync(path.join(targetDir, filename))) {
    filename = `${baseName}-${counter}.db`;
    counter += 1;
  }
  const finalPath = path.join(targetDir, filename);
  const tempPath = `${finalPath}.tmp`;

  try {
    fs.rmSync(tempPath, { force: true });
    await db.backup(tempPath);
    const tempCheck = verifyBackupFile(tempPath);
    if (!tempCheck.ok) {
      throw new Error(tempCheck.error ?? 'Backup verification failed.');
    }
    fs.renameSync(tempPath, finalPath);
    const finalCheck = verifyBackupFile(finalPath);
    if (!finalCheck.ok) {
      fs.rmSync(finalPath, { force: true });
      throw new Error(finalCheck.error ?? 'Backup verification failed after save.');
    }
    pruneOldBackups(targetDir, prefix, retention, finalPath);
    return {
      filename,
      path: finalPath,
      size_bytes: fs.statSync(finalPath).size,
      created_at: now.toISOString(),
      verification: finalCheck,
    };
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }
}

export interface RestoreFileResult {
  restored_from: string;
  target_db_path: string;
  counts: Record<string, number>;
}

/**
 * Replace the database at targetDbPath with a verified backup file.
 * The caller must close any open connection to targetDbPath first.
 * Migrations run on the restored copy so older backups open in this version.
 */
export function restoreBackupFile(backupPath: string, targetDbPath: string): RestoreFileResult {
  const sourceCheck = verifyBackupFile(backupPath);
  if (!sourceCheck.ok) {
    throw new Error(`Backup cannot be restored: ${sourceCheck.error ?? 'verification failed'}`);
  }
  fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });

  const tempPath = `${targetDbPath}.restore-tmp`;
  fs.rmSync(tempPath, { force: true });
  fs.copyFileSync(backupPath, tempPath);
  const copyCheck = verifyBackupFile(tempPath);
  if (!copyCheck.ok) {
    fs.rmSync(tempPath, { force: true });
    throw new Error(`Backup copy is not valid: ${copyCheck.error ?? 'verification failed'}`);
  }

  // Remove the old database and its WAL sidecar files. Without this, SQLite could
  // apply old WAL frames to the restored file.
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    fs.rmSync(`${targetDbPath}${suffix}`, { force: true });
  }
  fs.renameSync(tempPath, targetDbPath);

  let restored: Database.Database | null = null;
  let closed = false;
  try {
    restored = new Database(targetDbPath);
    restored.pragma('journal_mode = WAL');
    restored.pragma('foreign_keys = ON');
    restored.pragma('synchronous = NORMAL');
    restored.pragma('busy_timeout = 5000');
    runMigrations(restored);
    const integrityRows = restored.pragma('integrity_check') as Array<{
      integrity_check: string;
    }>;
    const integrity = integrityRows.map((row) => row.integrity_check).join('; ');
    if (integrity !== 'ok') {
      throw new Error('Restored database integrity check failed.');
    }
    const counts: Record<string, number> = {};
    for (const table of COUNTED_TABLES) {
      counts[table] = (
        restored.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }
      ).c;
    }
    restored.close();
    closed = true;
    return {
      restored_from: backupPath,
      target_db_path: targetDbPath,
      counts,
    };
  } finally {
    if (!closed) {
      try {
        restored?.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}
