import path from 'node:path';
import type {
  BackupFileInfo,
  BackupResult,
  BackupStatus,
  BackupVerificationResult,
  RestoreResult,
} from '../../src/shared/types';
import { closeDb, getDb, getDbPath } from '../db/database';
import { requirePermissionPin } from '../db/repositories';
import { getSetting, setSetting } from '../db/settings';
import { startLocalServer, stopLocalServer } from '../localServer/localServerController';
import {
  BACKUP_PREFIX,
  DEFAULT_BACKUP_RETENTION,
  SAFETY_BACKUP_PREFIX,
  createVerifiedBackup,
  listBackupFiles,
  restoreBackupFile,
  verifyBackupFile,
} from './backup';

const BACKUP_STATUS_KEY = 'backup_status';
const RESTORE_STATUS_KEY = 'restore_status';

interface StoredBackupStatus {
  last_success_at: string | null;
  last_backup_filename: string | null;
  last_backup_size_bytes: number | null;
  last_verified_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
}

const EMPTY_STATUS: StoredBackupStatus = {
  last_success_at: null,
  last_backup_filename: null,
  last_backup_size_bytes: null,
  last_verified_at: null,
  last_attempt_at: null,
  last_error: null,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function defaultBackupDir(): string {
  return path.join(path.dirname(getDbPath()), 'backups');
}

function readStoredStatus(): StoredBackupStatus {
  const raw = getSetting(BACKUP_STATUS_KEY);
  if (!raw) return { ...EMPTY_STATUS };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredBackupStatus>;
    return {
      last_success_at: asString(parsed.last_success_at),
      last_backup_filename: asString(parsed.last_backup_filename),
      last_backup_size_bytes: asNumber(parsed.last_backup_size_bytes),
      last_verified_at: asString(parsed.last_verified_at),
      last_attempt_at: asString(parsed.last_attempt_at),
      last_error: asString(parsed.last_error),
    };
  } catch {
    return { ...EMPTY_STATUS };
  }
}

export function getBackupStatus(): BackupStatus {
  return { backup_dir: defaultBackupDir(), ...readStoredStatus() };
}

/**
 * Make a verified backup now. The success fields only change after the copy
 * has passed its integrity check. A failed attempt keeps the last success
 * details and records the error.
 */
export async function createBackupNow(kind: 'backup' | 'pre-restore' = 'backup'): Promise<BackupResult> {
  const targetDir = defaultBackupDir();
  const attemptedAt = new Date().toISOString();
  const before = readStoredStatus();
  setSetting(BACKUP_STATUS_KEY, JSON.stringify({ ...before, last_attempt_at: attemptedAt }));
  try {
    const result = await createVerifiedBackup({
      db: getDb(),
      targetDir,
      prefix: kind === 'pre-restore' ? SAFETY_BACKUP_PREFIX : BACKUP_PREFIX,
      retention: DEFAULT_BACKUP_RETENTION,
    });
    const verifiedAt = new Date().toISOString();
    setSetting(
      BACKUP_STATUS_KEY,
      JSON.stringify({
        last_success_at: verifiedAt,
        last_backup_filename: result.filename,
        last_backup_size_bytes: result.size_bytes,
        last_verified_at: verifiedAt,
        last_attempt_at: attemptedAt,
        last_error: null,
      })
    );
    return {
      filename: result.filename,
      path: result.path,
      size_bytes: result.size_bytes,
      created_at: result.created_at,
      verification: result.verification,
    };
  } catch (error) {
    const message = errorMessage(error);
    setSetting(
      BACKUP_STATUS_KEY,
      JSON.stringify({ ...before, last_attempt_at: attemptedAt, last_error: message })
    );
    throw new Error(`Backup failed: ${message}`);
  }
}

export function listBackups(): BackupFileInfo[] {
  return listBackupFiles(defaultBackupDir());
}

export function verifyBackup(backupPath: string): BackupVerificationResult {
  return verifyBackupFile(backupPath);
}

function isInsideBackupDir(backupPath: string, targetDir: string): boolean {
  const resolved = path.resolve(backupPath);
  const base = path.resolve(targetDir);
  const relative = path.relative(base, resolved);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Restore a verified backup into the live business database.
 * Steps: check Manager PIN, verify the backup, make a verified safety backup of
 * the current data, stop the local server, close the database, restore, reopen,
 * restart the server. If the restore fails, the safety backup is put back.
 */
export async function restoreBackupNow(
  backupPath: string,
  managerPin: string
): Promise<RestoreResult> {
  requirePermissionPin(managerPin ?? '', 'database.restore', 'restore a backup');
  const targetDir = defaultBackupDir();
  if (!backupPath || typeof backupPath !== 'string') {
    throw new Error('Choose a backup file to restore.');
  }
  if (!isInsideBackupDir(backupPath, targetDir)) {
    throw new Error('Restore only accepts backup files from the backups folder.');
  }
  const check = verifyBackupFile(backupPath);
  if (!check.ok) {
    throw new Error(`This backup cannot be restored: ${check.error ?? 'verification failed'}`);
  }
  const backupFilename = path.basename(backupPath);

  // Keep a verified copy of the current data before anything is replaced.
  const safety = await createVerifiedBackup({
    db: getDb(),
    targetDir,
    prefix: SAFETY_BACKUP_PREFIX,
    retention: DEFAULT_BACKUP_RETENTION,
  });
  const dbPath = getDbPath();
  const restoredAt = new Date().toISOString();

  await stopLocalServer();

  let restoreError: unknown = null;
  let rolledBack = false;
  try {
    closeDb();
    restoreBackupFile(backupPath, dbPath);
    const restoredDb = getDb();
    restoredDb.pragma('journal_mode = WAL');
    restoredDb.pragma('foreign_keys = ON');
    restoredDb.pragma('busy_timeout = 5000');
    restoredDb
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(
        RESTORE_STATUS_KEY,
        JSON.stringify({
          restored_at: restoredAt,
          restored_from: backupFilename,
          safety_backup_filename: safety.filename,
        }),
        restoredAt
      );
  } catch (error) {
    restoreError = error;
    try {
      closeDb();
      restoreBackupFile(safety.path, dbPath);
      getDb();
      rolledBack = true;
    } catch {
      rolledBack = false;
    }
  }

  try {
    await startLocalServer();
  } catch {
    // Local server status records the failed start. Local trading still works.
  }

  if (restoreError) {
    const reason = errorMessage(restoreError);
    throw new Error(
      rolledBack
        ? `Restore failed: ${reason}. The previous data was put back from ${safety.filename}.`
        : `Restore failed: ${reason}. Recover with the safety backup ${safety.path}.`
    );
  }

  return {
    restored_at: restoredAt,
    backup_filename: backupFilename,
    safety_backup_filename: safety.filename,
    counts: check.counts,
  };
}
