import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../utils/fs.js';
import type { StepContext, StepResult } from './types.js';
import { managementApiRequest } from './api.js';
import { runDbQuery } from './dbClient.js';

const DRY_RUN_RESULT: StepResult = { status: 'skipped', error: 'dry-run modu' };

export async function exportMetadata(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Metadata export adımı dry-run modunda simüle edildi.');
    return DRY_RUN_RESULT;
  }

  const { config, logger } = ctx;
  const metadataDir = path.join(ctx.backupPath, 'metadata');
  await ensureDir(metadataDir);

  const projectRef = config.supabase.projectRef;
  const projectInfo = await managementApiRequest<Record<string, unknown>>(config, `/v1/projects/${projectRef}`);
  await writeJson(path.join(metadataDir, 'project.json'), projectInfo);

  // Try to get migrations (table may not exist in all projects)
  try {
    const migrations = await runDbQuery(config, {
      sql: `
        SELECT version,
               inserted_at
        FROM supabase_migrations.schema_migrations
        ORDER BY inserted_at DESC
      `
    });
    await writeJson(path.join(metadataDir, 'migrations.json'), migrations);
    logger.info({ count: migrations.length }, 'Migrations exported');
  } catch (error) {
    logger.debug({ error }, 'Migrations table not found (this is normal for some projects)');
    // Create empty migrations file
    await writeJson(path.join(metadataDir, 'migrations.json'), []);
  }

  try {
    const functionsInfo = await managementApiRequest<Record<string, unknown>[]>(
      config,
      `/v1/projects/${projectRef}/functions`
    );
    await writeJson(path.join(metadataDir, 'functions.json'), functionsInfo);
  } catch (error) {
    logger.warn({ error }, 'Edge function bilgileri alınamadı.');
  }

  try {
    const dbSettings = await managementApiRequest<Record<string, unknown>>(
      config,
      `/v1/projects/${projectRef}/database`
    );
    await writeJson(path.join(metadataDir, 'database.json'), dbSettings);
  } catch (error) {
    logger.warn({ error }, 'Veritabanı metadata bilgisi alınamadı.');
  }

  // Export table listings (like bash script's \dt public.*)
  try {
    logger.info('Exporting table listings...');
    const tables = await runDbQuery<{ schema: string; table_name: string; table_type: string; description: string | null }>(config, {
      sql: `
        SELECT
          n.nspname AS schema,
          c.relname AS table_name,
          CASE c.relkind
            WHEN 'r' THEN 'table'
            WHEN 'v' THEN 'view'
            WHEN 'm' THEN 'materialized view'
            WHEN 'f' THEN 'foreign table'
            ELSE c.relkind::text
          END AS table_type,
          pg_catalog.obj_description(c.oid, 'pg_class') AS description
        FROM pg_catalog.pg_class c
        LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'auth', 'storage')
          AND c.relkind IN ('r', 'v', 'm', 'f')
        ORDER BY n.nspname, c.relname;
      `
    });

    const tableLines = [
      'List of Relations',
      '================',
      '',
      `Schema | Name | Type | Description`,
      '-------+------+------+-------------'
    ];

    tables.forEach((table) => {
      tableLines.push(
        `${table.schema.padEnd(10)} | ${table.table_name.padEnd(30)} | ${table.table_type.padEnd(20)} | ${table.description || ''}`
      );
    });

    tableLines.push('');
    tableLines.push(`(${tables.length} rows)`);

    await writeFile(path.join(metadataDir, 'tables.txt'), tableLines.join('\n'), 'utf-8');
    logger.info({ count: tables.length }, 'Table listings exported');
  } catch (error) {
    logger.warn({ error }, 'Failed to export table listings');
  }

  // Export index listings (like bash script's \di public.*)
  try {
    logger.info('Exporting index listings...');
    const indexes = await runDbQuery<{
      schema: string;
      index_name: string;
      table_name: string;
      index_def: string;
    }>(config, {
      sql: `
        SELECT
          n.nspname AS schema,
          i.relname AS index_name,
          t.relname AS table_name,
          pg_catalog.pg_get_indexdef(i.oid) AS index_def
        FROM pg_catalog.pg_class i
        JOIN pg_catalog.pg_index idx ON idx.indexrelid = i.oid
        JOIN pg_catalog.pg_class t ON t.oid = idx.indrelid
        LEFT JOIN pg_catalog.pg_namespace n ON n.oid = i.relnamespace
        WHERE n.nspname IN ('public', 'auth', 'storage')
          AND i.relkind = 'i'
        ORDER BY n.nspname, i.relname;
      `
    });

    const indexLines = [
      'List of Indexes',
      '===============',
      '',
      `Schema | Index Name | Table | Definition`,
      '-------+------------+-------+------------'
    ];

    indexes.forEach((index) => {
      indexLines.push(
        `${index.schema.padEnd(10)} | ${index.index_name.padEnd(40)} | ${index.table_name.padEnd(30)}`
      );
      indexLines.push(`  ${index.index_def}`);
      indexLines.push('');
    });

    indexLines.push(`(${indexes.length} rows)`);

    await writeFile(path.join(metadataDir, 'indexes.txt'), indexLines.join('\n'), 'utf-8');
    logger.info({ count: indexes.length }, 'Index listings exported');
  } catch (error) {
    logger.warn({ error }, 'Failed to export index listings');
  }

  return {
    status: 'success',
    outputPath: metadataDir
  };
}

async function writeJson(targetPath: string, data: unknown) {
  await writeFile(targetPath, JSON.stringify(data, null, 2), 'utf-8');
}
