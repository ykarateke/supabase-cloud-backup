import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { ensureDir } from '../utils/fs.js';
import type { StepContext, StepResult } from './types.js';
import { managementApiDownload, managementApiRequest } from './api.js';

interface EdgeFunctionInfo {
  id: string;
  slug: string;
  name: string;
  version?: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

const DRY_RUN_RESULT: StepResult = { status: 'skipped', error: 'dry-run modu' };

export async function exportEdgeFunctions(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Edge functions export simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const edgeDir = path.join(ctx.backupPath, 'edge-functions');
  await ensureDir(edgeDir);

  const { config, logger } = ctx;
  const projectRef = config.supabase.projectRef;

  // Get function list from Management API
  const functions = await managementApiRequest<EdgeFunctionInfo[]>(
    config,
    `/v1/projects/${projectRef}/functions`
  );
  await writeJson(path.join(edgeDir, 'functions.json'), functions);

  if (functions.length === 0) {
    logger.info('No edge functions found in project');
    return {
      status: 'success',
      outputPath: edgeDir
    };
  }

  logger.info({ count: functions.length }, 'Found edge functions, attempting to download...');

  // Try Method 1: Supabase CLI (preferred)
  const cliResult = await trySupabaseCLI(config, edgeDir, logger, functions);
  if (cliResult.success) {
    logger.info({ downloadedCount: cliResult.downloadedCount }, 'Edge functions downloaded successfully using Supabase CLI');
    return {
      status: 'success',
      outputPath: edgeDir
    };
  }

  logger.warn({ error: cliResult.error }, 'Supabase CLI method failed, trying Management API...');

  // Try Method 2: Management API download endpoint (fallback)
  const apiResult = await tryManagementAPIDownload(config, functions, edgeDir, logger);

  if (apiResult.successCount > 0) {
    if (apiResult.failureCount > 0) {
      logger.warn(`Partial success: ${apiResult.successCount}/${functions.length} functions downloaded`);
      return {
        status: 'success',
        outputPath: edgeDir,
        error: `${apiResult.failureCount} function(s) failed to download`
      };
    }
    return {
      status: 'success',
      outputPath: edgeDir
    };
  }

  // Both methods failed - save metadata only
  logger.warn('Could not download function code, saved metadata only');
  return {
    status: 'success',
    outputPath: edgeDir,
    error: 'Function code not available (metadata saved only)'
  };
}

/**
 * Try to download edge functions using Supabase CLI
 */
async function trySupabaseCLI(
  config: any,
  outputDir: string,
  logger: any,
  functions: EdgeFunctionInfo[]
): Promise<{ success: boolean; error?: string; downloadedCount?: number }> {
  try {
    // Check if Supabase CLI is installed
    await execa('supabase', ['--version']);

    logger.info('Supabase CLI detected, downloading functions individually...');

    let downloadedCount = 0;
    const errors: string[] = [];

    // Download each function individually
    for (const fn of functions) {
      try {
        logger.info({ function: fn.slug }, 'Downloading via Supabase CLI...');

        await execa('supabase', [
          'functions', 'download',
          fn.slug,
          '--project-ref', config.supabase.projectRef
        ], {
          cwd: outputDir,
          env: {
            ...process.env,
            SUPABASE_ACCESS_TOKEN: config.supabase.accessToken
          }
        });

        downloadedCount++;
        logger.info({ function: fn.slug }, 'Downloaded successfully via CLI');
      } catch (downloadError: any) {
        const errorMsg = downloadError.stderr || downloadError.message || 'Unknown error';
        logger.warn({ function: fn.slug, error: errorMsg }, 'CLI download failed for this function');
        errors.push(`${fn.slug}: ${errorMsg}`);
      }
    }

    if (downloadedCount > 0) {
      return { success: true, downloadedCount };
    }

    throw new Error(`All CLI downloads failed: ${errors.join(', ')}`);
  } catch (error: any) {
    return {
      success: false,
      error: error.code === 'ENOENT'
        ? 'Supabase CLI not installed'
        : error.message
    };
  }
}

/**
 * Try to download edge functions via Management API
 */
async function tryManagementAPIDownload(
  config: any,
  functions: EdgeFunctionInfo[],
  edgeDir: string,
  logger: any
): Promise<{ successCount: number; failureCount: number }> {
  const projectRef = config.supabase.projectRef;
  const functionResults: { slug: string; success: boolean; error?: string }[] = [];

  for (const fn of functions) {
    const archivePath = path.join(edgeDir, `${fn.slug}.zip`);
    logger.info({ function: fn.slug }, 'Downloading via Management API...');

    try {
      const buffer = await managementApiDownload(
        config,
        `/v1/projects/${projectRef}/functions/${fn.slug}/download`
      );
      await writeFile(archivePath, Buffer.from(buffer));
      functionResults.push({ slug: fn.slug, success: true });
      logger.info({ function: fn.slug }, 'Downloaded successfully');
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.debug({ function: fn.slug, error: errorMessage }, 'Failed to download');
      functionResults.push({ slug: fn.slug, success: false, error: errorMessage });
    }
  }

  // Save download summary
  await writeJson(path.join(edgeDir, '_download_summary.json'), functionResults);

  return {
    successCount: functionResults.filter(r => r.success).length,
    failureCount: functionResults.filter(r => !r.success).length
  };
}

async function writeJson(targetPath: string, data: unknown) {
  await writeFile(targetPath, JSON.stringify(data, null, 2), 'utf-8');
}
