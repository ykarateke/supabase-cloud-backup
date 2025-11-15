import { Client, type QueryResultRow } from 'pg';
import type { ResolvedConfig } from '../types/config.js';
import { getDbHostCandidates } from '../utils/db.js';
import type { Logger } from 'pino';

export interface DbQueryOptions {
  sql: string;
  params?: unknown[];
}

/**
 * Get a connected PostgreSQL client
 */
export async function getClient(config: ResolvedConfig, logger?: Logger): Promise<Client> {
  const { dbPassword, dbUser, dbName, dbPort } = config.supabase;

  if (!dbPassword) {
    throw new Error('Supabase database password (db_password) required.');
  }

  const hosts = getDbHostCandidates(config);
  let lastError: unknown;

  for (const host of hosts) {
    const client = new Client({
      host,
      port: dbPort ?? 5432,
      user: dbUser ?? 'postgres',
      password: dbPassword,
      database: dbName ?? 'postgres',
      ssl: { rejectUnauthorized: false }
    });

    try {
      await client.connect();
      logger?.debug({ host }, 'Successfully connected to database');
      return client;
    } catch (error) {
      lastError = error;
      logger?.debug({ host, error }, 'Failed to connect to database host');
      if (!shouldRetryDbError(error)) {
        throw error;
      }
    }
  }

  throw lastError ?? new Error('Failed to establish database connection.');
}

export async function runDbQuery<T extends QueryResultRow = any>(
  config: ResolvedConfig,
  options: DbQueryOptions
): Promise<T[]> {
  const { sql, params = [] } = options;
  const { dbPassword, dbUser, dbName, dbPort } = config.supabase;

  if (!dbPassword) {
    throw new Error('Supabase database password (db_password) required.');
  }

  const hosts = getDbHostCandidates(config);
  let lastError: unknown;

  for (const host of hosts) {
    const client = new Client({
      host,
      port: dbPort ?? 5432,
      user: dbUser ?? 'postgres',
      password: dbPassword,
      database: dbName ?? 'postgres',
      ssl: { rejectUnauthorized: false }
    });

    try {
      await client.connect();
      const result = await client.query<T>(sql, params);
      return result.rows;
    } catch (error) {
      lastError = error;
      if (!shouldRetryDbError(error)) {
        throw error;
      }
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  throw lastError ?? new Error('Failed to establish database connection.');
}

function shouldRetryDbError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const err = error as { code?: string; message?: string };
  const retriableCodes = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH']);
  if (err.code && retriableCodes.has(err.code)) {
    return true;
  }

  if (typeof err.message === 'string') {
    return err.message.includes('no route to host') || err.message.includes('getaddrinfo');
  }

  return false;
}
