import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from 'pino';
import { STEP_NAMES, type BackupStepName, type ResolvedConfig } from './types/config.js';
import type { BackupSummary, StepSummary } from './types/backup.js';
import { ensureDir, resolvePath } from './utils/fs.js';
import type { StepContext, StepResult } from './services/types.js';
import { dumpDatabase, exportSchema, exportPolicies, exportDatabaseFunctions } from './services/db.js';
import { backupStorage } from './services/storage.js';
import { exportAuth } from './services/auth.js';
import { exportEdgeFunctions } from './services/edge.js';
import { exportMetadata } from './services/metadata.js';
import { compressBackup } from './services/compress.js';

interface RunBackupOptions {
  config: ResolvedConfig;
  logger: Logger;
  runId: string;
  dryRun?: boolean;
}

type StepHandler = (ctx: StepContext) => Promise<StepResult>;

const defaultHandler = (name: BackupStepName): StepHandler => {
  return async ({ dryRun, logger }) => {
    const note = dryRun ? 'skipped in dry-run mode' : 'not yet implemented';
    logger.warn(`${name} step ${note}`);
    return {
      status: 'skipped',
      error: note
    };
  };
};

const stepHandlers: Partial<Record<BackupStepName, StepHandler>> = {
  db_dump: dumpDatabase,
  schema_only: exportSchema,
  policies: exportPolicies,
  database_functions: exportDatabaseFunctions,
  storage: backupStorage,
  auth: exportAuth,
  edge_functions: exportEdgeFunctions,
  metadata: exportMetadata
};

export async function runBackup(options: RunBackupOptions): Promise<BackupSummary> {
  const { config, logger, runId } = options;
  const dryRun = options.dryRun ?? config.runtime.dryRun;
  const startedAt = new Date();
  const outputRoot = resolvePath(config.backup.outputDir);
  const backupPath = path.join(outputRoot, runId);

  if (!dryRun) {
    await ensureDir(backupPath);
  } else {
    logger.info('Running in dry-run mode, file writes will be skipped.');
  }

  const summary: BackupSummary = {
    runId,
    startedAt: startedAt.toISOString(),
    status: 'pending',
    outputDir: backupPath,
    steps: []
  };

  for (const stepName of STEP_NAMES) {
    if (!config.backup.include[stepName]) {
      summary.steps.push({
        name: stepName,
        status: 'skipped',
        error: 'disabled in configuration'
      });
      continue;
    }

    const handler = stepHandlers[stepName] ?? defaultHandler(stepName);
    const stepStarted = Date.now();
    let result: StepResult;

    try {
      result = await handler({
        config,
        logger,
        runId,
        backupPath,
        dryRun
      });
    } catch (error) {
      logger.error({ step: stepName, error }, `${stepName} step failed`);
      result = {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }

    summary.steps.push({
      name: stepName,
      status: result.status,
      startedAt: new Date(stepStarted).toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - stepStarted,
      outputPath: result.outputPath,
      error: result.error
    });
  }

  summary.finishedAt = new Date().toISOString();
  summary.durationMs = Date.now() - startedAt.getTime();
  summary.status = determineOverallStatus(summary);

  // Compress backup if enabled
  if (!dryRun && config.backup.compress !== 'none') {
    logger.info('Starting backup compression...');
    const compressionResult = await compressBackup({
      config,
      backupPath,
      logger,
      runId
    });

    summary.compression = {
      enabled: true,
      success: compressionResult.success,
      archivePath: compressionResult.archivePath,
      archiveSize: compressionResult.size,
      error: compressionResult.error
    };

    if (compressionResult.success) {
      logger.info({ archivePath: compressionResult.archivePath }, 'Backup compressed successfully');
      // Update outputDir to point to archive if directory was removed
      if (config.backup.removeAfterCompress && compressionResult.archivePath) {
        summary.outputDir = compressionResult.archivePath;
      }
    } else {
      logger.error({ error: compressionResult.error }, 'Compression failed');
    }
  } else {
    summary.compression = {
      enabled: false
    };
  }

  if (!dryRun) {
    // If directory was removed after compression, write summary next to the archive
    const summaryDir = config.backup.removeAfterCompress && summary.compression?.archivePath
      ? path.dirname(summary.compression.archivePath)
      : backupPath;
    const summaryPath = path.join(summaryDir, `${runId}-summary.json`);
    await writeFile(summaryPath, JSON.stringify(summary, null, 2), 'utf-8');
    summary.summaryPath = summaryPath;
  }

  return summary;
}

function determineOverallStatus(summary: BackupSummary): BackupSummary['status'] {
  const hasFailure = summary.steps.some((step) => step.status === 'failed');
  if (hasFailure) {
    return 'failed';
  }
  const hasSuccess = summary.steps.some((step) => step.status === 'success');
  const hasPending = summary.steps.some((step) => step.status === 'pending' || step.status === 'running');
  if (hasSuccess && !hasPending) {
    const hasSkipped = summary.steps.some((step) => step.status === 'skipped');
    return hasSkipped ? 'partial' : 'success';
  }
  return hasSuccess ? 'partial' : 'pending';
}
