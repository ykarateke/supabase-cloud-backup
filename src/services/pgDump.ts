import { execa } from 'execa';
import type { Logger } from 'pino';
import type { ResolvedConfig } from '../types/config.js';
import { buildDbConnectionUrl, getDbHostCandidates } from '../utils/db.js';

interface PgDumpOptions {
  config: ResolvedConfig;
  outputPath: string;
  schemaOnly?: boolean;
  format?: 'plain' | 'custom';  // NEW: Allow custom format
  logger: Logger;
}

export async function runPgDump(options: PgDumpOptions): Promise<void> {
  const { config, outputPath, schemaOnly, format = 'plain', logger } = options;
  const hosts = getDbHostCandidates(config);
  let lastError: unknown;

  for (const host of hosts) {
    const connectionUrl = buildDbConnectionUrl(config, host);
    const args = [
      `--dbname=${connectionUrl}`,
      `--file=${outputPath}`,
      `--format=${format}`,
      '--no-owner'
    ];

    if (schemaOnly) {
      args.push('--schema-only');
    }

    // Add schemas to include (Supabase default schemas)
    args.push('--schema=public');
    args.push('--schema=auth');
    args.push('--schema=storage');

    try {
      await execa('pg_dump', args, {
        env: {
          ...process.env,
          PATH: `/usr/local/opt/postgresql@15/bin:${process.env.PATH}`
        }
      });
      logger.info({ format, outputPath }, `pg_dump completed successfully (${format} format)`);
      return;
    } catch (error) {
      if (isMissingPgDump(error)) {
        throw new Error(
          'pg_dump command not found. Please install PostgreSQL CLI tools (libpq) or add to PATH.'
        );
      }

      lastError = error;
      logger.warn({ host, error }, 'pg_dump failed for this host');
      if (shouldRetryDump(error) && hosts.length > 1) {
        continue;
      }
      break;
    }
  }

  throw lastError ?? new Error('pg_dump failed');
}

function isMissingPgDump(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT');
}

function shouldRetryDump(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const err = error as { stderr?: string; message?: string };
  const message = `${err.stderr ?? ''}${err.message ?? ''}`;
  return /connection (refused|timed out)|no route to host|getaddrinfo/i.test(message);
}
