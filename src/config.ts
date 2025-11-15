import { readFile } from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  RawConfig,
  RawConfigSchema,
  ResolvedConfig,
  STEP_NAMES,
  type BackupStepName,
  type IncludeFlags
} from './types/config.js';
import { pathExists, resolvePath } from './utils/fs.js';

export interface CliArguments {
  config?: string;
  projectRef?: string;
  token?: string;
  serviceRoleKey?: string;
  dbPassword?: string;
  output?: string;
  include?: string[];
  format?: 'sql' | 'tar';
  compress?: 'tar.gz' | 'zip' | 'none';
  retentionDays?: number;
  dryRun?: boolean;
  verbose?: boolean;
}

const includeAliases: Record<string, BackupStepName> = {
  db: 'db_dump',
  database: 'db_dump',
  schema: 'schema_only',
  'schema-only': 'schema_only',
  rls: 'policies',
  policy: 'policies',
  policies: 'policies',
  storage: 'storage',
  buckets: 'storage',
  auth: 'auth',
  edge: 'edge_functions',
  'edge-functions': 'edge_functions',
  metadata: 'metadata',
  meta: 'metadata'
};

const ENV_KEYS = {
  projectRef: 'SUPABASE_PROJECT_REF',
  accessToken: 'SUPABASE_ACCESS_TOKEN',
  serviceRoleKey: 'SUPABASE_SERVICE_ROLE_KEY',
  dbPassword: 'SUPABASE_DB_PASSWORD',
  dbUser: 'SUPABASE_DB_USER',
  dbName: 'SUPABASE_DB_NAME',
  dbHost: 'SUPABASE_DB_HOST',
  dbPort: 'SUPABASE_DB_PORT',
  apiUrl: 'SUPABASE_API_URL',
  outputDir: 'BACKUP_OUTPUT_DIR',
  logsDir: 'BACKUP_LOGS_DIR',
  format: 'BACKUP_FORMAT',
  compress: 'BACKUP_COMPRESS',
  retentionDays: 'BACKUP_RETENTION_DAYS',
  dryRun: 'BACKUP_DRY_RUN',
  verbose: 'BACKUP_VERBOSE'
} as const;

export async function loadAppConfig(cliArgs: CliArguments): Promise<ResolvedConfig> {
  const configPath = resolvePath(cliArgs.config ?? 'config/config.yaml');
  let fileConfig: unknown = {};

  if (await pathExists(configPath)) {
    fileConfig = await readConfigFile(configPath);
  } else if (cliArgs.config) {
    throw new Error(`Specified config file not found: ${configPath}`);
  }

  const parsedFileConfig = RawConfigSchema.parse(resolveEnvReferences(fileConfig ?? {}));

  return buildResolvedConfig(parsedFileConfig, cliArgs);
}

function buildResolvedConfig(raw: RawConfig, cliArgs: CliArguments): ResolvedConfig {
  const supabaseProjectRef =
    cliArgs.projectRef ?? raw.supabase.project_ref ?? process.env[ENV_KEYS.projectRef] ?? undefined;

  const supabaseAccessToken =
    cliArgs.token ?? raw.supabase.access_token ?? process.env[ENV_KEYS.accessToken] ?? undefined;

  const supabaseServiceRoleKey =
    cliArgs.serviceRoleKey ??
    raw.supabase.service_role_key ??
    process.env[ENV_KEYS.serviceRoleKey] ??
    undefined;

  const supabaseDbPassword =
    cliArgs.dbPassword ?? raw.supabase.db_password ?? process.env[ENV_KEYS.dbPassword] ?? undefined;

  const supabaseDbUser =
    process.env[ENV_KEYS.dbUser] ?? raw.supabase.db_user ?? 'postgres';

  const supabaseDbName =
    process.env[ENV_KEYS.dbName] ?? raw.supabase.db_name ?? 'postgres';

  const supabaseDbHost =
    process.env[ENV_KEYS.dbHost] ??
    raw.supabase.db_host ??
    (supabaseProjectRef ? `db.${supabaseProjectRef}.supabase.co` : undefined);

  const supabaseDbPort =
    parseEnvNumber(process.env[ENV_KEYS.dbPort]) ??
    raw.supabase.db_port ??
    5432;

  const supabaseApiUrl =
    raw.supabase.api_url ?? process.env[ENV_KEYS.apiUrl] ?? 'https://api.supabase.com';

  if (!supabaseProjectRef) {
    throw new Error('Supabase project reference not found. Use --project-ref or set SUPABASE_PROJECT_REF environment variable.');
  }

  if (!supabaseAccessToken) {
    throw new Error('Supabase access token not found. Use --token or set SUPABASE_ACCESS_TOKEN environment variable.');
  }

  const include = applyIncludeOverrides(raw.backup.include, cliArgs.include);

  const format =
    cliArgs.format ?? (process.env[ENV_KEYS.format] as 'sql' | 'tar' | undefined) ?? raw.backup.format;
  const compress =
    cliArgs.compress ?? (process.env[ENV_KEYS.compress] as 'tar.gz' | 'zip' | 'none' | undefined) ?? raw.backup.compress;

  const retentionDays =
    cliArgs.retentionDays ??
    parseEnvNumber(process.env[ENV_KEYS.retentionDays]) ??
    raw.backup.retention_days;

  const dryRun =
    cliArgs.dryRun ??
    parseEnvBoolean(process.env[ENV_KEYS.dryRun]) ??
    raw.runtime.dry_run;

  const verbose =
    cliArgs.verbose ??
    parseEnvBoolean(process.env[ENV_KEYS.verbose]) ??
    raw.runtime.verbose;

  return {
    supabase: {
      projectRef: supabaseProjectRef,
      accessToken: supabaseAccessToken,
      serviceRoleKey: supabaseServiceRoleKey,
      dbPassword: supabaseDbPassword,
      dbUser: supabaseDbUser,
      dbName: supabaseDbName,
      dbHost: supabaseDbHost ?? `db.${supabaseProjectRef}.supabase.co`,
      dbPort: supabaseDbPort,
      apiUrl: supabaseApiUrl
    },
    backup: {
      outputDir: cliArgs.output ?? process.env[ENV_KEYS.outputDir] ?? raw.backup.output_dir,
      logsDir: process.env[ENV_KEYS.logsDir] ?? raw.backup.logs_dir,
      format,
      compress,
      removeAfterCompress: raw.backup.remove_after_compress,
      retentionDays,
      include,
      storage: {
        buckets: raw.backup.storage.buckets,
        archiveFormat: raw.backup.storage.archive_format
      }
    },
    notifications: {
      slackWebhook: raw.notifications.slack_webhook ?? undefined,
      email: raw.notifications.email ?? undefined
    },
    runtime: {
      dryRun,
      concurrency: raw.runtime.concurrency,
      timeoutSeconds: raw.runtime.timeout_seconds,
      verbose
    }
  };
}

async function readConfigFile(filePath: string): Promise<unknown> {
  const contents = await readFile(filePath, 'utf-8');
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.json') {
    return JSON.parse(contents);
  }

  const doc = yaml.load(contents);
  return doc ?? {};
}

function resolveEnvReferences(input: unknown): unknown {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('env:')) {
      const envKey = trimmed.slice(4);
      return process.env[envKey];
    }
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item) => resolveEnvReferences(item));
  }

  if (typeof input === 'object' && input !== null) {
    return Object.fromEntries(
      Object.entries(input).map(([key, value]) => [key, resolveEnvReferences(value)])
    );
  }

  return input;
}

function applyIncludeOverrides(base: IncludeFlags, includeArgs?: string[]): IncludeFlags {
  if (!includeArgs || includeArgs.length === 0) {
    return base;
  }

  const normalizedArgs = includeArgs.map((item) => item.toLowerCase());
  const next: IncludeFlags = {} as IncludeFlags;

  for (const stepName of STEP_NAMES) {
    next[stepName] = false;
  }

  for (const arg of normalizedArgs) {
    const mapped = includeAliases[arg] ?? (STEP_NAMES.includes(arg as BackupStepName) ? (arg as BackupStepName) : undefined);
    if (mapped) {
      next[mapped] = true;
    }
  }

  return next;
}

const truthyValues = new Set(['1', 'true', 'yes', 'on']);
const falsyValues = new Set(['0', 'false', 'no', 'off']);

function parseEnvBoolean(value?: string): boolean | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.toLowerCase();
  if (truthyValues.has(normalized)) {
    return true;
  }
  if (falsyValues.has(normalized)) {
    return false;
  }
  return undefined;
}

function parseEnvNumber(value?: string): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
