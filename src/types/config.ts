import { z } from 'zod';

export const STEP_NAMES = [
  'db_dump',
  'schema_only',
  'policies',
  'database_functions',
  'storage',
  'auth',
  'edge_functions',
  'metadata'
] as const;

export type BackupStepName = (typeof STEP_NAMES)[number];

const IncludeSchema = z.object(
  STEP_NAMES.reduce(
    (acc, name) => ({
      ...acc,
      [name]: z.boolean().default(true)
    }),
    {} as Record<BackupStepName, z.ZodBoolean>
  )
);

const SupabaseSchema = z
  .object({
    project_ref: z.string().optional(),
    access_token: z.string().optional(),
    service_role_key: z.string().optional(),
    db_password: z.string().optional(),
    db_user: z.string().default('postgres'),
    db_name: z.string().default('postgres'),
    db_host: z.string().optional(),
    db_port: z.coerce.number().int().positive().default(5432),
    api_url: z.string().default('https://api.supabase.com')
  })
  .default({
    api_url: 'https://api.supabase.com',
    db_user: 'postgres',
    db_name: 'postgres',
    db_port: 5432
  });

const BackupSchema = z
  .object({
    output_dir: z.string().default('./backups'),
    logs_dir: z.string().default('./logs'),
    format: z.enum(['sql', 'tar']).default('sql'),
    compress: z.enum(['tar.gz', 'zip', 'none']).default('tar.gz'),
    remove_after_compress: z.boolean().default(false),
    retention_days: z.number().int().nonnegative().default(7),
    include: IncludeSchema.default({
      db_dump: true,
      schema_only: true,
      policies: true,
      database_functions: true,
      storage: true,
      auth: true,
      edge_functions: true,
      metadata: true
    }),
    storage: z
      .object({
        buckets: z.array(z.string()).default([]),
        archive_format: z.enum(['tar.gz', 'zip']).default('tar.gz')
      })
      .default({ buckets: [], archive_format: 'tar.gz' })
  })
  .default({
    output_dir: './backups',
    logs_dir: './logs',
    format: 'sql',
    compress: 'tar.gz',
    remove_after_compress: false,
    retention_days: 7,
    include: {
      db_dump: true,
      schema_only: true,
      policies: true,
      database_functions: true,
      storage: true,
      auth: true,
      edge_functions: true,
      metadata: true
    },
    storage: {
      buckets: [],
      archive_format: 'tar.gz'
    }
  });

const NotificationsSchema = z
  .object({
    slack_webhook: z.string().optional().nullable(),
    email: z.string().optional().nullable()
  })
  .default({});

const RuntimeSchema = z
  .object({
    dry_run: z.boolean().default(false),
    concurrency: z.number().int().positive().default(1),
    timeout_seconds: z.number().int().positive().default(900),
    verbose: z.boolean().default(false)
  })
  .default({
    dry_run: false,
    concurrency: 1,
    timeout_seconds: 900,
    verbose: false
  });

export const RawConfigSchema = z.object({
  supabase: SupabaseSchema,
  backup: BackupSchema,
  notifications: NotificationsSchema,
  runtime: RuntimeSchema
});

export type RawConfig = z.infer<typeof RawConfigSchema>;

export interface IncludeFlags extends Record<BackupStepName, boolean> {}

export interface ResolvedConfig {
  supabase: {
    projectRef: string;
    accessToken: string;
    serviceRoleKey?: string;
    dbPassword?: string;
    dbUser: string;
    dbName: string;
    dbHost: string;
    dbPort: number;
    apiUrl: string;
  };
  backup: {
    outputDir: string;
    logsDir: string;
    format: 'sql' | 'tar';
    compress: 'tar.gz' | 'zip' | 'none';
    removeAfterCompress: boolean;
    retentionDays: number;
    include: IncludeFlags;
    storage: {
      buckets: string[];
      archiveFormat: 'tar.gz' | 'zip';
    };
  };
  notifications: {
    slackWebhook?: string;
    email?: string;
  };
  runtime: {
    dryRun: boolean;
    concurrency: number;
    timeoutSeconds: number;
    verbose: boolean;
  };
}

// Alias for backward compatibility and convenience
export type BackupConfig = ResolvedConfig;
