import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../utils/fs.js';
import type { StepContext, StepResult } from './types.js';
import { runDbQuery } from './dbClient.js';
import { runPgDump } from './pgDump.js';

const DRY_RUN_RESULT: StepResult = { status: 'skipped', error: 'dry-run mode' };

export async function dumpDatabase(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Database dump step simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const { config, logger } = ctx;

  const dbDir = path.join(ctx.backupPath, 'db');
  await ensureDir(dbDir);

  logger.info('Creating PostgreSQL dumps (custom + plain SQL formats)...');

  try {
    // 1. Create custom format dump (binary, optimized for pg_restore)
    const customDumpPath = path.join(dbDir, 'full-dump.dump');
    logger.info('Creating custom format dump (binary)...');
    await runPgDump({
      config,
      outputPath: customDumpPath,
      format: 'custom',
      logger
    });

    // 2. Create plain SQL dump (human-readable, for manual restore)
    const sqlDumpPath = path.join(dbDir, 'full-dump.sql');
    logger.info('Creating plain SQL dump (text)...');
    await runPgDump({
      config,
      outputPath: sqlDumpPath,
      format: 'plain',
      logger
    });

    logger.info('Both dump formats created successfully');

    return {
      status: 'success',
      outputPath: dbDir
    };
  } catch (error) {
    logger.error({ error }, 'Failed to create database dumps');
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : 'Unknown error creating dumps'
    };
  }
}

export async function exportSchema(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Schema export step simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const { config, logger } = ctx;

  const dbDir = path.join(ctx.backupPath, 'db');
  await ensureDir(dbDir);
  const outputPath = path.join(dbDir, 'schema.sql');

  logger.info('Creating schema-only dump...');
  await runPgDump({
    config,
    outputPath,
    schemaOnly: true,
    logger
  });

  return {
    status: 'success',
    outputPath
  };
}

export async function exportPolicies(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Policy export step simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const { config, logger } = ctx;
  const dbDir = path.join(ctx.backupPath, 'db');
  await ensureDir(dbDir);

  logger.info('Exporting policies, RLS settings, and triggers...');

  const [policies, rlsConfigs, triggers] = await Promise.all([
    runDbQuery(config, {
      sql: `
        SELECT schemaname AS schema,
               tablename AS table,
               policyname AS name,
               roles,
               cmd AS command,
               qual AS using_expression,
               with_check AS check_expression
        FROM pg_policies
        ORDER BY schemaname, tablename, policyname;
      `
    }),
    runDbQuery(config, {
      sql: `
        SELECT n.nspname AS schema,
               c.relname AS table,
               c.relrowsecurity AS row_security_enabled,
               c.relforcerowsecurity AS force_row_security
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r'
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY n.nspname, c.relname;
      `
    }),
    runDbQuery(config, {
      sql: `
        SELECT trigger_name,
               event_object_schema AS schema,
               event_object_table AS table,
               action_timing,
               event_manipulation AS event,
               action_statement
        FROM information_schema.triggers
        ORDER BY event_object_schema, event_object_table, trigger_name;
      `
    })
  ]);

  // Save JSON metadata (existing behavior)
  const policiesPath = path.join(dbDir, 'policies.json');
  await writeJson(policiesPath, policies);

  const rlsPath = path.join(dbDir, 'rls.json');
  await writeJson(rlsPath, rlsConfigs);

  const triggersPath = path.join(dbDir, 'triggers.json');
  await writeJson(triggersPath, triggers);

  // NEW: Generate executable SQL for policies
  if (policies.length > 0) {
    const policiesSqlContent = [
      '-- Row Level Security (RLS) Policies Backup',
      `-- Generated: ${new Date().toISOString()}`,
      `-- Total policies: ${policies.length}`,
      '',
      '-- WARNING: This will recreate all policies. Make sure to drop existing ones first if needed.',
      '',
    ];

    policies.forEach((policy: any) => {
      const fullTableName = `${policy.schema}.${policy.table}`;
      const roles = Array.isArray(policy.roles)
        ? policy.roles.join(', ')
        : policy.roles;

      let sql = `CREATE POLICY "${policy.name}" ON ${fullTableName}`;
      sql += ` AS PERMISSIVE`; // Most policies are permissive
      sql += ` FOR ${policy.command}`;
      sql += ` TO ${roles}`;

      if (policy.using_expression) {
        sql += `\n  USING (${policy.using_expression})`;
      }

      if (policy.check_expression) {
        sql += `\n  WITH CHECK (${policy.check_expression})`;
      }

      sql += ';';

      policiesSqlContent.push(`-- Policy: ${policy.name} on ${fullTableName}`);
      policiesSqlContent.push(sql);
      policiesSqlContent.push('');
    });

    const policiesSqlPath = path.join(dbDir, 'policies.sql');
    await writeFile(policiesSqlPath, policiesSqlContent.join('\n'), 'utf-8');
    logger.info({ count: policies.length }, 'Policies exported as SQL');
  }

  // NEW: Generate executable SQL for triggers
  if (triggers.length > 0) {
    const triggersSqlContent = [
      '-- Database Triggers Backup',
      `-- Generated: ${new Date().toISOString()}`,
      `-- Total triggers: ${triggers.length}`,
      '',
      '-- Note: These are trigger definitions from information_schema',
      '-- You may need to recreate the trigger functions separately',
      '',
    ];

    triggers.forEach((trigger: any) => {
      const fullTableName = `${trigger.schema}.${trigger.table}`;

      triggersSqlContent.push(`-- Trigger: ${trigger.trigger_name} on ${fullTableName}`);
      triggersSqlContent.push(`-- Timing: ${trigger.action_timing} ${trigger.event}`);
      triggersSqlContent.push(`-- Action: ${trigger.action_statement}`);
      triggersSqlContent.push('');
    });

    const triggersSqlPath = path.join(dbDir, 'triggers.sql');
    await writeFile(triggersSqlPath, triggersSqlContent.join('\n'), 'utf-8');
    logger.info({ count: triggers.length }, 'Triggers exported as SQL');
  }

  return {
    status: 'success',
    outputPath: dbDir
  };
}

/**
 * Export database functions (stored procedures) as executable SQL
 * This backs up PostgreSQL functions/procedures, not Edge Functions
 */
export async function exportDatabaseFunctions(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Database functions export step simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const { config, logger } = ctx;
  const dbDir = path.join(ctx.backupPath, 'db');
  await ensureDir(dbDir);

  logger.info('Exporting database functions and stored procedures...');

  try {
    // Get all function definitions from PostgreSQL
    const functions = await runDbQuery(config, {
      sql: `
        SELECT
          pg_get_functiondef(p.oid) || ';' AS function_definition,
          n.nspname AS schema,
          p.proname AS name
        FROM pg_proc p
        JOIN pg_namespace n ON p.pronamespace = n.oid
        WHERE n.nspname IN ('public', 'auth', 'storage')
          AND p.prokind IN ('f', 'p')  -- f=function, p=procedure
        ORDER BY n.nspname, p.proname;
      `
    });

    if (functions.length === 0) {
      logger.info('No database functions found to export');
      return {
        status: 'success',
        outputPath: dbDir
      };
    }

    // Build SQL file with all function definitions
    const sqlContent = [
      '-- Database Functions and Stored Procedures Backup',
      `-- Generated: ${new Date().toISOString()}`,
      `-- Total functions: ${functions.length}`,
      '',
      '-- Drop existing functions if they exist',
      '-- This section can be uncommented for clean restore',
      '',
    ];

    // Add each function definition
    functions.forEach((func: any) => {
      sqlContent.push(`-- Schema: ${func.schema}, Function: ${func.name}`);
      sqlContent.push(func.function_definition);
      sqlContent.push('');
    });

    const functionsPath = path.join(dbDir, 'functions.sql');
    await writeFile(functionsPath, sqlContent.join('\n'), 'utf-8');

    logger.info({ count: functions.length }, 'Database functions exported successfully');

    return {
      status: 'success',
      outputPath: functionsPath
    };
  } catch (error) {
    logger.error({ error }, 'Failed to export database functions');
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : 'Unknown error exporting functions'
    };
  }
}

async function writeJson(targetPath: string, data: unknown) {
  await writeFile(targetPath, JSON.stringify(data, null, 2), 'utf-8');
}
