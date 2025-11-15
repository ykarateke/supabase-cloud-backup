/**
 * Pre-flight checks to validate system readiness before backup
 */

import { promises as fs } from 'node:fs';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve as resolveDns } from 'node:dns/promises';
import os from 'node:os';
import type { Logger } from 'pino';
import type { BackupConfig } from '../types/config.js';
import {
  DNSResolutionError,
  ConnectionError,
  AuthenticationError,
  InsufficientDiskSpaceError,
  FileSystemError,
  ConfigurationError,
} from '../types/errors.js';
import { getClient } from '../services/dbClient.js';

const execAsync = promisify(exec);

export interface PreflightResult {
  passed: boolean;
  checks: PreflightCheck[];
  errors: Error[];
  warnings: string[];
}

export interface PreflightCheck {
  name: string;
  status: 'passed' | 'failed' | 'warning';
  message: string;
  details?: any;
}

/**
 * Run all pre-flight checks
 */
export async function runPreflightChecks(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightResult> {
  logger.info('Running pre-flight checks...');

  const result: PreflightResult = {
    passed: true,
    checks: [],
    errors: [],
    warnings: [],
  };

  const checks = [
    checkPgDumpInstalled,
    checkDNSResolution,
    checkDatabaseConnection,
    checkStorageAPIAccess,
    checkDiskSpace,
    checkWritePermissions,
  ];

  for (const check of checks) {
    try {
      const checkResult = await check(config, logger);
      result.checks.push(checkResult);

      if (checkResult.status === 'failed') {
        result.passed = false;
        const error = new Error(checkResult.message);
        (error as any).check = checkResult.name;
        result.errors.push(error);
      } else if (checkResult.status === 'warning') {
        result.warnings.push(checkResult.message);
      }
    } catch (error) {
      result.passed = false;
      result.errors.push(error as Error);
      result.checks.push({
        name: check.name,
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
        details: error,
      });
    }
  }

  // Log summary
  const passedCount = result.checks.filter((c) => c.status === 'passed').length;
  const failedCount = result.checks.filter((c) => c.status === 'failed').length;
  const warningCount = result.checks.filter((c) => c.status === 'warning').length;

  logger.info(
    {
      total: result.checks.length,
      passed: passedCount,
      failed: failedCount,
      warnings: warningCount,
    },
    `Pre-flight checks completed: ${passedCount}/${result.checks.length} passed`
  );

  if (!result.passed) {
    logger.error(
      { failedChecks: result.checks.filter((c) => c.status === 'failed') },
      'Pre-flight checks failed'
    );
  }

  if (result.warnings.length > 0) {
    logger.warn({ warnings: result.warnings }, 'Pre-flight warnings detected');
  }

  return result;
}

/**
 * Check if pg_dump is installed and accessible
 */
async function checkPgDumpInstalled(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightCheck> {
  try {
    const { stdout } = await execAsync('pg_dump --version');
    const version = stdout.trim();

    logger.debug({ version }, 'pg_dump found');

    return {
      name: 'pg_dump_installed',
      status: 'passed',
      message: `pg_dump is installed: ${version}`,
      details: { version },
    };
  } catch (error) {
    return {
      name: 'pg_dump_installed',
      status: 'failed',
      message:
        'pg_dump is not installed or not in PATH. ' +
        'Please install PostgreSQL client tools: https://www.postgresql.org/download/',
      details: error,
    };
  }
}

/**
 * Check DNS resolution for database host
 */
async function checkDNSResolution(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightCheck> {
  const { supabase } = config;
  const host = supabase.dbHost;

  try {
    const addresses = await resolveDns(host);
    logger.debug({ host, addresses }, 'DNS resolution successful');

    return {
      name: 'dns_resolution',
      status: 'passed',
      message: `Successfully resolved ${host}`,
      details: { host, addresses },
    };
  } catch (error: any) {
    logger.error({ host, error }, 'DNS resolution failed');

    // Check if it's specifically a DNS error
    if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') {
      throw new DNSResolutionError(host, error);
    }

    return {
      name: 'dns_resolution',
      status: 'failed',
      message: `Failed to resolve ${host}: ${error.message}`,
      details: { host, error },
    };
  }
}

/**
 * Check database connection
 */
async function checkDatabaseConnection(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightCheck> {
  const { supabase } = config;

  try {
    const client = await getClient(config, logger);

    try {
      // Simple connectivity test
      const result = await client.query('SELECT version() as version, current_database() as database');
      const { version, database: dbName } = result.rows[0];

      logger.debug({ version, database: dbName }, 'Database connection successful');

      return {
        name: 'database_connection',
        status: 'passed',
        message: `Successfully connected to database: ${dbName}`,
        details: { version, database: dbName },
      };
    } finally {
      await client.end();
    }
  } catch (error: any) {
    logger.error({ host: supabase.dbHost, error }, 'Database connection failed');

    // Check for authentication errors
    if (error.code === '28P01' || error.code === '28000') {
      throw new AuthenticationError('Invalid database password', error);
    }

    // Check for connection errors
    if (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT') {
      throw new ConnectionError(
        supabase.dbHost,
        'Connection refused or timed out',
        error
      );
    }

    return {
      name: 'database_connection',
      status: 'failed',
      message: `Failed to connect to database: ${error.message}`,
      details: error,
    };
  }
}

/**
 * Check Storage API access
 */
async function checkStorageAPIAccess(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightCheck> {
  const { supabase } = config;
  const storageUrl = `https://${supabase.projectRef}.supabase.co/storage/v1/bucket`;

  const serviceRoleKey = supabase.serviceRoleKey;
  if (!serviceRoleKey) {
    return {
      name: 'storage_api_access',
      status: 'warning',
      message: 'Storage API check skipped (no service_role_key configured)',
      details: {},
    };
  }

  try {
    const response = await fetch(storageUrl, {
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        apikey: serviceRoleKey,
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new AuthenticationError(
          'Invalid service role key for Storage API',
          new Error(`HTTP ${response.status}`)
        );
      }

      return {
        name: 'storage_api_access',
        status: 'warning',
        message: `Storage API returned status ${response.status}. Backup may fail.`,
        details: { status: response.status, statusText: response.statusText },
      };
    }

    const buckets = await response.json();
    logger.debug({ bucketCount: buckets.length }, 'Storage API access successful');

    return {
      name: 'storage_api_access',
      status: 'passed',
      message: `Successfully accessed Storage API (${buckets.length} buckets found)`,
      details: { bucketCount: buckets.length },
    };
  } catch (error: any) {
    logger.error({ error }, 'Storage API access failed');

    if (error instanceof AuthenticationError) {
      throw error;
    }

    return {
      name: 'storage_api_access',
      status: 'warning',
      message: `Storage API check failed: ${error.message}. Backup may fail.`,
      details: error,
    };
  }
}

/**
 * Check available disk space
 */
async function checkDiskSpace(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightCheck> {
  const outputDir = config.backup.outputDir;

  try {
    // Get disk space using df command (cross-platform approach)
    let availableBytes: number;
    let totalBytes: number;

    if (process.platform === 'win32') {
      // Windows: use wmic
      const { stdout } = await execAsync(
        `wmic logicaldisk where "DeviceID='${outputDir.charAt(0)}:'" get FreeSpace,Size /format:csv`
      );
      const lines = stdout.trim().split('\n');
      const data = lines[lines.length - 1].split(',');
      availableBytes = parseInt(data[1]);
      totalBytes = parseInt(data[2]);
    } else {
      // Unix-like: use df
      const { stdout } = await execAsync(`df -k "${outputDir}"`);
      const lines = stdout.trim().split('\n');
      const data = lines[1].split(/\s+/);
      totalBytes = parseInt(data[1]) * 1024;
      availableBytes = parseInt(data[3]) * 1024;
    }

    // Estimate required space (rough estimate: 2x database size + 1GB for storage/functions)
    const minimumRequired = 1 * 1024 * 1024 * 1024; // 1GB minimum
    const recommendedFree = 5 * 1024 * 1024 * 1024; // 5GB recommended

    logger.debug(
      {
        availableBytes,
        totalBytes,
        minimumRequired,
        recommendedFree,
      },
      'Disk space check'
    );

    if (availableBytes < minimumRequired) {
      throw new InsufficientDiskSpaceError(
        minimumRequired,
        availableBytes,
        outputDir
      );
    }

    if (availableBytes < recommendedFree) {
      return {
        name: 'disk_space',
        status: 'warning',
        message: `Low disk space: ${formatBytes(availableBytes)} available (recommended: ${formatBytes(recommendedFree)})`,
        details: { availableBytes, totalBytes, recommendedFree },
      };
    }

    return {
      name: 'disk_space',
      status: 'passed',
      message: `Sufficient disk space: ${formatBytes(availableBytes)} available`,
      details: { availableBytes, totalBytes },
    };
  } catch (error: any) {
    if (error instanceof InsufficientDiskSpaceError) {
      throw error;
    }

    logger.warn({ error }, 'Could not check disk space');

    return {
      name: 'disk_space',
      status: 'warning',
      message: 'Could not verify disk space. Proceeding with caution.',
      details: error,
    };
  }
}

/**
 * Check write permissions for output directory
 */
async function checkWritePermissions(
  config: BackupConfig,
  logger: Logger
): Promise<PreflightCheck> {
  const outputDir = config.backup.outputDir;

  try {
    // Ensure directory exists
    await fs.mkdir(outputDir, { recursive: true });

    // Try to write a test file
    const testFile = `${outputDir}/.write-test-${Date.now()}`;
    await fs.writeFile(testFile, 'test', 'utf-8');
    await fs.unlink(testFile);

    logger.debug({ outputDir }, 'Write permissions verified');

    return {
      name: 'write_permissions',
      status: 'passed',
      message: `Write access verified for ${outputDir}`,
      details: { outputDir },
    };
  } catch (error: any) {
    logger.error({ outputDir, error }, 'Write permission check failed');

    throw new FileSystemError(
      `No write permission for ${outputDir}: ${error.message}`,
      outputDir,
      error
    );
  }
}

/**
 * Format bytes into human-readable format
 */
function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
}
