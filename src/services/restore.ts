/**
 * Database restore service
 * Supports both custom format (.dump) and plain SQL (.sql) files
 */

import { execa } from 'execa';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from 'pino';
import type { ResolvedConfig } from '../types/config.js';
import { buildDbConnectionUrl, getDbHostCandidates } from '../utils/db.js';
import { pathExists } from '../utils/fs.js';

export interface RestoreOptions {
  config: ResolvedConfig;
  backupFile: string;
  logger: Logger;
  cleanFirst?: boolean;      // Drop existing objects before restore
  schemaOnly?: boolean;       // Restore only schema, no data
  dataOnly?: boolean;         // Restore only data, no schema
  noOwner?: boolean;          // Skip setting ownership
  verbose?: boolean;          // Verbose output
  confirm?: boolean;          // Skip confirmation prompt (use with caution!)
}

export interface RestoreResult {
  success: boolean;
  backupFile: string;
  format: 'custom' | 'sql';
  message: string;
  error?: string;
}

/**
 * Restore database from a backup file
 */
export async function restoreDatabase(options: RestoreOptions): Promise<RestoreResult> {
  const { config, backupFile, logger, confirm = false } = options;

  // Validate backup file exists
  if (!(await pathExists(backupFile))) {
    return {
      success: false,
      backupFile,
      format: 'custom',
      message: 'Backup file not found',
      error: `File does not exist: ${backupFile}`
    };
  }

  // Determine format based on file extension
  const format = backupFile.endsWith('.sql') ? 'sql' : 'custom';
  logger.info({ backupFile, format }, 'Starting database restore');

  // Safety check: require confirmation unless explicitly bypassed
  if (!confirm) {
    logger.warn('⚠️  WARNING: This will overwrite existing database data!');
    logger.warn('⚠️  Use --confirm flag to proceed or implement interactive confirmation');
    return {
      success: false,
      backupFile,
      format,
      message: 'Restore cancelled - confirmation required',
      error: 'Please use --confirm flag to proceed with restore'
    };
  }

  try {
    if (format === 'custom') {
      await restoreCustomFormat(options);
    } else {
      await restoreSqlFormat(options);
    }

    logger.info('Database restore completed successfully');
    return {
      success: true,
      backupFile,
      format,
      message: 'Restore completed successfully'
    };
  } catch (error: any) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error({ error, backupFile }, 'Database restore failed');
    return {
      success: false,
      backupFile,
      format,
      message: 'Restore failed',
      error: errorMessage
    };
  }
}

/**
 * Restore from custom format (.dump file) using pg_restore
 */
async function restoreCustomFormat(options: RestoreOptions): Promise<void> {
  const { config, backupFile, logger, cleanFirst = true, schemaOnly, dataOnly, noOwner = true, verbose } = options;
  const hosts = getDbHostCandidates(config);
  let lastError: unknown;

  for (const host of hosts) {
    const connectionUrl = buildDbConnectionUrl(config, host);
    const args = [
      `--dbname=${connectionUrl}`,
      backupFile
    ];

    // Add options
    if (cleanFirst) {
      args.push('--clean');        // Drop database objects before recreating
      args.push('--if-exists');    // Don't error if objects don't exist
    }

    if (schemaOnly) {
      args.push('--schema-only');
    }

    if (dataOnly) {
      args.push('--data-only');
    }

    if (noOwner) {
      args.push('--no-owner');     // Skip setting ownership
      args.push('--no-acl');       // Skip access control lists
    }

    if (verbose) {
      args.push('--verbose');
    }

    try {
      logger.info({ host, args }, 'Running pg_restore');
      const result = await execa('pg_restore', args, {
        env: {
          ...process.env,
          PATH: `/usr/local/opt/postgresql@15/bin:${process.env.PATH}`
        }
      });

      if (verbose && result.stdout) {
        logger.debug(result.stdout);
      }

      logger.info({ host }, 'pg_restore completed successfully');
      return;
    } catch (error: any) {
      if (isMissingPgRestore(error)) {
        throw new Error(
          'pg_restore command not found. Please install PostgreSQL CLI tools (libpq) or add to PATH.'
        );
      }

      lastError = error;
      logger.warn({ host, error: error.message }, 'pg_restore failed for this host');

      if (shouldRetryRestore(error) && hosts.length > 1) {
        continue;
      }
      break;
    }
  }

  throw lastError ?? new Error('pg_restore failed for all hosts');
}

/**
 * Restore from SQL format (.sql file) using psql
 */
async function restoreSqlFormat(options: RestoreOptions): Promise<void> {
  const { config, backupFile, logger, verbose } = options;
  const hosts = getDbHostCandidates(config);
  let lastError: unknown;

  for (const host of hosts) {
    const connectionUrl = buildDbConnectionUrl(config, host);
    const args = [
      connectionUrl,
      '--file', backupFile
    ];

    if (verbose) {
      args.push('--echo-all');
    }

    // Don't stop on errors (some CREATE statements might fail if objects exist)
    args.push('--variable', 'ON_ERROR_STOP=off');

    try {
      logger.info({ host, backupFile }, 'Running psql to restore SQL file');
      const result = await execa('psql', args, {
        env: {
          ...process.env,
          PATH: `/usr/local/opt/postgresql@15/bin:${process.env.PATH}`
        }
      });

      if (verbose && result.stdout) {
        logger.debug(result.stdout);
      }

      logger.info({ host }, 'psql restore completed successfully');
      return;
    } catch (error: any) {
      if (isMissingPsql(error)) {
        throw new Error(
          'psql command not found. Please install PostgreSQL CLI tools (libpq) or add to PATH.'
        );
      }

      lastError = error;
      logger.warn({ host, error: error.message }, 'psql restore failed for this host');

      if (shouldRetryRestore(error) && hosts.length > 1) {
        continue;
      }
      break;
    }
  }

  throw lastError ?? new Error('psql restore failed for all hosts');
}

/**
 * List available backups in a directory
 */
export async function listBackups(backupDir: string): Promise<BackupInfo[]> {
  const backups: BackupInfo[] = [];

  try {
    const entries = await readdir(backupDir);

    for (const entry of entries) {
      const fullPath = path.join(backupDir, entry);
      const stats = await stat(fullPath);

      if (stats.isDirectory()) {
        // Check if this directory contains backup files
        const dbDir = path.join(fullPath, 'db');
        if (await pathExists(dbDir)) {
          const customDump = path.join(dbDir, 'full-dump.dump');
          const sqlDump = path.join(dbDir, 'full-dump.sql');

          const hasCustom = await pathExists(customDump);
          const hasSql = await pathExists(sqlDump);

          if (hasCustom || hasSql) {
            backups.push({
              name: entry,
              path: fullPath,
              createdAt: stats.mtime,
              hasCustomFormat: hasCustom,
              hasSqlFormat: hasSql,
              customDumpPath: hasCustom ? customDump : undefined,
              sqlDumpPath: hasSql ? sqlDump : undefined
            });
          }
        }
      }
    }

    // Sort by creation date (newest first)
    backups.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  } catch (error) {
    // Directory doesn't exist or can't be read
    return [];
  }

  return backups;
}

export interface BackupInfo {
  name: string;
  path: string;
  createdAt: Date;
  hasCustomFormat: boolean;
  hasSqlFormat: boolean;
  customDumpPath?: string;
  sqlDumpPath?: string;
}

/**
 * Helper functions
 */

function isMissingPgRestore(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT');
}

function isMissingPsql(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT');
}

function shouldRetryRestore(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const err = error as { stderr?: string; message?: string };
  const message = `${err.stderr ?? ''}${err.message ?? ''}`;
  return /connection (refused|timed out)|no route to host|getaddrinfo/i.test(message);
}
