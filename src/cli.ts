#!/usr/bin/env node
import { Command } from 'commander';
import dotenv from 'dotenv';
import path from 'node:path';
import { loadAppConfig, type CliArguments } from './config.js';
import { createLogger } from './logger.js';
import { runBackup } from './backup.js';
import { ensureDir, resolvePath } from './utils/fs.js';
import { runPreflightChecks } from './utils/preflight.js';
import { verifyProject, getProjectDatabase } from './services/project.js';
import { extractErrorMessage } from './types/errors.js';
import { restoreDatabase, listBackups } from './services/restore.js';

dotenv.config();

const program = new Command();
program
  .name('supabase-backup')
  .description('Supabase backup and restore CLI tool')
  .version('0.1.0');

// Default command: backup
program
  .description('Create a backup of Supabase project')
  .option('-c, --config <path>', 'Konfigürasyon dosyası yolu (varsayılan config/config.yaml)')
  .option('-p, --project-ref <ref>', 'Supabase proje referansı')
  .option('-t, --token <token>', 'Supabase access token')
  .option('--service-role-key <key>', 'Supabase service role key')
  .option('--db-password <password>', 'PostgreSQL bağlantı şifresi')
  .option('-o, --output <dir>', 'Yedek çıktı dizini')
  .option('--include <items...>', 'Yalnızca belirli adımları çalıştır (örn. db storage auth)')
  .option('--format <format>', 'Yedek formatı (sql|tar)')
  .option('--compress <mode>', 'Sıkıştırma modu (zip|none)')
  .option(
    '--retention-days <number>',
    'Tutma süresi (gün)',
    (value: string) => Number.parseInt(value, 10)
  )
  .option('--dry-run', 'Komutları yaz fakat çalıştırma', false)
  .option('-v, --verbose', 'Detaylı log çıktısı', false)
  .action(async (options) => {
    const cliArgs = mapCliOptions(options);
    const config = await loadAppConfig(cliArgs);
    const runId = new Date().toISOString().replace(/[:.]/g, '-');
    const logsDir = resolvePath(config.backup.logsDir);
    await ensureDir(logsDir);
    const logFile = path.join(logsDir, `backup-${runId}.log`);
    const logger = await createLogger({
      level: config.runtime.verbose ? 'debug' : 'info',
      logFile
    });

    logger.info({ runId }, 'Supabase backup process started');

    try {
      // Verify project exists and is active
      logger.info('Step 1/3: Verifying Supabase project...');
      const project = await verifyProject(config, logger);
      logger.info({
        project: project.name,
        ref: project.ref,
        status: project.status,
        region: project.region
      }, 'Project verification successful');

      // Try to get actual database configuration from Management API
      try {
        const dbConfig = await getProjectDatabase(config, logger, project.ref);
        config.supabase.dbHost = dbConfig.host;
        config.supabase.dbPort = dbConfig.port;
        logger.info({ dbHost: dbConfig.host, dbPort: dbConfig.port }, 'Retrieved database configuration');
      } catch (error) {
        logger.warn('Could not retrieve database configuration, using defaults from config');
      }

      // Run pre-flight checks
      logger.info('Step 2/3: Running pre-flight checks...');
      const preflightResult = await runPreflightChecks(config, logger);

      if (!preflightResult.passed) {
        logger.error('Pre-flight checks failed. Please fix the issues above before proceeding.');
        console.error('\nPre-flight checks failed:');
        for (const check of preflightResult.checks) {
          if (check.status === 'failed') {
            console.error(`  ✗ ${check.name}: ${check.message}`);
          }
        }
        process.exitCode = 1;
        return;
      }

      if (preflightResult.warnings.length > 0) {
        logger.warn('Pre-flight checks completed with warnings');
        console.warn('\nWarnings:');
        for (const warning of preflightResult.warnings) {
          console.warn(`  ⚠ ${warning}`);
        }
      } else {
        logger.info('All pre-flight checks passed');
      }

      // Run backup
      logger.info('Step 3/3: Starting backup process...');
      const summary = await runBackup({
        config,
        logger,
        runId
      });

      logger.info(
        {
          runId,
          status: summary.status,
          outputDir: summary.outputDir,
          summaryPath: summary.summaryPath
        },
        'Backup completed'
      );

      // Print summary to console
      console.log('\n' + '='.repeat(60));
      console.log('Backup Summary');
      console.log('='.repeat(60));
      console.log(`Status: ${summary.status}`);
      console.log(`Duration: ${(summary.durationMs! / 1000).toFixed(2)}s`);
      console.log(`Output: ${summary.outputDir}`);

      const successSteps = summary.steps.filter(s => s.status === 'success');
      const failedSteps = summary.steps.filter(s => s.status === 'failed');
      const skippedSteps = summary.steps.filter(s => s.status === 'skipped');

      console.log(`\nSteps: ${successSteps.length} succeeded, ${failedSteps.length} failed, ${skippedSteps.length} skipped`);

      // Show compression info if enabled
      if (summary.compression?.enabled) {
        console.log('\nCompression:');
        if (summary.compression.success) {
          const sizeMB = summary.compression.archiveSize
            ? (summary.compression.archiveSize / (1024 * 1024)).toFixed(2)
            : 'unknown';
          console.log(`  ✓ Archive: ${summary.compression.archivePath}`);
          console.log(`  Size: ${sizeMB} MB`);
        } else {
          console.log(`  ✗ Failed: ${summary.compression.error}`);
        }
      }

      if (failedSteps.length > 0) {
        console.log('\nFailed steps:');
        for (const step of failedSteps) {
          console.log(`  ✗ ${step.name}: ${step.error}`);
        }
      }

      console.log('='.repeat(60) + '\n');

      if (summary.status === 'failed') {
        process.exitCode = 1;
      }
    } catch (error) {
      const errorMessage = extractErrorMessage(error);
      logger.error({ runId, error }, 'Backup process failed');

      console.error('\n' + '='.repeat(60));
      console.error('Backup Failed');
      console.error('='.repeat(60));
      console.error(errorMessage);
      console.error('='.repeat(60) + '\n');

      process.exitCode = 1;
    }
  });

// Restore command
program
  .command('restore')
  .description('Restore database from a backup file')
  .argument('<backup-file>', 'Path to backup file (.dump or .sql)')
  .option('-c, --config <path>', 'Configuration file path')
  .option('-p, --project-ref <ref>', 'Supabase project reference')
  .option('-t, --token <token>', 'Supabase access token')
  .option('--db-password <password>', 'PostgreSQL connection password')
  .option('--schema-only', 'Restore only schema (no data)')
  .option('--data-only', 'Restore only data (no schema)')
  .option('--no-clean', 'Do not drop existing objects before restore')
  .option('--confirm', 'Skip confirmation prompt (DANGEROUS!)')
  .option('-v, --verbose', 'Verbose output')
  .action(async (backupFile: string, options: any) => {
    try {
      const cliArgs = mapCliOptions(options);
      const config = await loadAppConfig(cliArgs);
      const runId = new Date().toISOString().replace(/[:.]/g, '-');
      const logsDir = resolvePath(config.backup.logsDir);
      await ensureDir(logsDir);
      const logFile = path.join(logsDir, `restore-${runId}.log`);
      const logger = await createLogger({
        level: options.verbose ? 'debug' : 'info',
        logFile
      });

      logger.info({ backupFile }, 'Restore process started');

      console.log('='.repeat(60));
      console.log('Supabase Database Restore');
      console.log('='.repeat(60));
      console.log(`Backup file: ${backupFile}`);
      console.log(`Format: ${backupFile.endsWith('.sql') ? 'SQL' : 'Custom'}`);
      console.log('');

      if (!options.confirm) {
        console.log('⚠️  WARNING: This will OVERWRITE existing database data!');
        console.log('⚠️  Use --confirm flag to proceed with restore');
        console.log('');
        console.log('Example:');
        console.log(`  npm run restore -- "${backupFile}" --confirm`);
        console.log('='.repeat(60));
        process.exitCode = 1;
        return;
      }

      const result = await restoreDatabase({
        config,
        backupFile,
        logger,
        cleanFirst: options.clean !== false,
        schemaOnly: options.schemaOnly,
        dataOnly: options.dataOnly,
        verbose: options.verbose,
        confirm: options.confirm
      });

      console.log('='.repeat(60));
      if (result.success) {
        console.log('✓ Restore Successful');
        console.log(`  File: ${result.backupFile}`);
        console.log(`  Format: ${result.format}`);
        console.log(`  Message: ${result.message}`);
      } else {
        console.log('✗ Restore Failed');
        console.log(`  File: ${result.backupFile}`);
        console.log(`  Error: ${result.error}`);
        process.exitCode = 1;
      }
      console.log('='.repeat(60));

    } catch (error) {
      const errorMessage = extractErrorMessage(error);
      console.error('\n' + '='.repeat(60));
      console.error('Restore Failed');
      console.error('='.repeat(60));
      console.error(errorMessage);
      console.error('='.repeat(60) + '\n');
      process.exitCode = 1;
    }
  });

// List backups command
program
  .command('list')
  .description('List available backups')
  .option('-o, --output <dir>', 'Backups directory (default: ./backups)')
  .action(async (options: any) => {
    const backupDir = options.output || './backups';
    const backups = await listBackups(resolvePath(backupDir));

    console.log('\n' + '='.repeat(60));
    console.log('Available Backups');
    console.log('='.repeat(60));

    if (backups.length === 0) {
      console.log('No backups found in:', backupDir);
    } else {
      console.log(`Found ${backups.length} backup(s):\n`);
      backups.forEach((backup, index) => {
        console.log(`${index + 1}. ${backup.name}`);
        console.log(`   Created: ${backup.createdAt.toLocaleString()}`);
        console.log(`   Formats: ${backup.hasCustomFormat ? 'Custom' : ''}${backup.hasCustomFormat && backup.hasSqlFormat ? ', ' : ''}${backup.hasSqlFormat ? 'SQL' : ''}`);
        if (backup.customDumpPath) {
          console.log(`   Custom: ${backup.customDumpPath}`);
        }
        if (backup.sqlDumpPath) {
          console.log(`   SQL: ${backup.sqlDumpPath}`);
        }
        console.log('');
      });
    }
    console.log('='.repeat(60) + '\n');
  });

program.parseAsync(process.argv).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

function mapCliOptions(options: Record<string, unknown>): CliArguments {
  return {
    config: options.config as string | undefined,
    projectRef: options.projectRef as string | undefined,
    token: options.token as string | undefined,
    serviceRoleKey: options.serviceRoleKey as string | undefined,
    dbPassword: options.dbPassword as string | undefined,
    output: options.output as string | undefined,
    include: (options.include as string[] | undefined)?.filter(Boolean),
    format: options.format as 'sql' | 'tar' | undefined,
    compress: options.compress as 'zip' | 'none' | undefined,
    retentionDays: typeof options.retentionDays === 'number' ? options.retentionDays : undefined,
    dryRun: options.dryRun as boolean | undefined,
    verbose: options.verbose as boolean | undefined
  };
}
