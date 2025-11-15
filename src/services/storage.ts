import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../utils/fs.js';
import type { StepContext, StepResult } from './types.js';
import { projectApiDownload, projectApiRequest } from './api.js';

interface StorageBucket {
  id: string;
  name: string;
  public: boolean;
  created_at: string;
  updated_at: string;
}

interface StorageObject {
  id: string;
  name: string;
  updated_at: string;
  created_at: string;
  last_accessed_at: string | null;
  metadata: Record<string, unknown> | null;
}

const DRY_RUN_RESULT: StepResult = { status: 'skipped', error: 'dry-run modu' };

export async function backupStorage(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Storage backup simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const { config, logger } = ctx;
  if (!config.supabase.serviceRoleKey) {
    throw new Error('Storage backup requires supabase.service_role_key.');
  }

  const storageDir = path.join(ctx.backupPath, 'storage');
  await ensureDir(storageDir);

  logger.info('Fetching storage bucket list...');
  const bucketResponse = await projectApiRequest<unknown>(config, '/storage/v1/bucket');
  const buckets = normalizeBucketList(bucketResponse);
  await writeJson(path.join(storageDir, 'buckets.json'), buckets);

  const selectedBucketNames =
    config.backup.storage.buckets.length > 0
      ? config.backup.storage.buckets
      : buckets.map((bucket) => bucket.name);

  // Track results per bucket
  const bucketResults: { name: string; success: boolean; error?: string }[] = [];

  for (const bucketName of selectedBucketNames) {
    const bucket = buckets.find((b) => b.name === bucketName);
    if (!bucket) {
      logger.warn({ bucket: bucketName }, 'Bucket name from config not found in Supabase, skipping.');
      bucketResults.push({ name: bucketName, success: false, error: 'Bucket not found' });
      continue;
    }

    try {
      await downloadBucket(ctx, bucket, storageDir);
      bucketResults.push({ name: bucketName, success: true });
      logger.info({ bucket: bucketName }, 'Bucket backup completed successfully');
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error({ bucket: bucketName, error }, 'Failed to backup bucket');
      bucketResults.push({ name: bucketName, success: false, error: errorMessage });
      // Continue with other buckets instead of failing entirely
    }
  }

  // Save bucket results summary
  await writeJson(path.join(storageDir, '_backup_summary.json'), bucketResults);

  // Determine overall success
  const successCount = bucketResults.filter(r => r.success).length;
  const failureCount = bucketResults.filter(r => !r.success).length;

  if (successCount === 0 && failureCount > 0) {
    return {
      status: 'failed',
      outputPath: storageDir,
      error: `All ${failureCount} bucket(s) failed to backup`
    };
  }

  if (failureCount > 0) {
    logger.warn(`Storage backup completed with ${failureCount} failure(s) and ${successCount} success(es)`);
    return {
      status: 'success',
      outputPath: storageDir,
      error: `${failureCount} bucket(s) failed (partial success)`
    };
  }

  return {
    status: 'success',
    outputPath: storageDir
  };
}

async function downloadBucket(ctx: StepContext, bucket: StorageBucket, storageDir: string) {
  const bucketDir = path.join(storageDir, bucket.name);
  await ensureDir(bucketDir);
  const metadataPath = path.join(bucketDir, '_objects.json');

  ctx.logger.info({ bucket: bucket.name }, 'Downloading bucket contents...');
  const objects: StorageObject[] = [];
  const limit = 1000;
  let offset = 0;

  while (true) {
    const response = await projectApiRequest<unknown>(
      ctx.config,
      `/storage/v1/object/list/${bucket.name}`,
      {
        method: 'POST',
        body: JSON.stringify({
          prefix: '',
          limit,
          offset,
          sortBy: { column: 'name', order: 'asc' }
        })
      }
    );

    const batch = normalizeObjectList(response);

    if (!Array.isArray(batch) || batch.length === 0) {
      break;
    }

    objects.push(...batch);

    for (const object of batch) {
      if (!object.name || object.name.endsWith('/')) {
        continue;
      }
      const destinationPath = path.join(bucketDir, object.name);
      await ensureDir(path.dirname(destinationPath));
      const encodedPath = encodeStoragePath(object.name);
      const buffer = await projectApiDownload(
        ctx.config,
        `/storage/v1/object/${bucket.name}/${encodedPath}?download=1`
      );
      await writeFile(destinationPath, Buffer.from(buffer));
    }

    if (batch.length < limit) {
      break;
    }

    offset += limit;
  }

  await writeJson(metadataPath, objects);
}

function encodeStoragePath(objectName: string): string {
  return objectName
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function writeJson(targetPath: string, data: unknown): Promise<void> {
  await writeFile(targetPath, JSON.stringify(data, null, 2), 'utf-8');
}

function normalizeBucketList(payload: unknown): StorageBucket[] {
  if (Array.isArray(payload)) {
    return payload as StorageBucket[];
  }
  if (payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)) {
    return (payload as { data: StorageBucket[] }).data;
  }
  return [];
}

function normalizeObjectList(payload: unknown): StorageObject[] {
  if (Array.isArray(payload)) {
    return payload as StorageObject[];
  }
  if (payload && typeof payload === 'object') {
    const data = (payload as { data?: unknown; items?: unknown; objects?: unknown }).data;
    if (Array.isArray(data)) {
      return data as StorageObject[];
    }
    const items = (payload as { items?: unknown }).items;
    if (Array.isArray(items)) {
      return items as StorageObject[];
    }
    const objects = (payload as { objects?: unknown }).objects;
    if (Array.isArray(objects)) {
      return objects as StorageObject[];
    }
  }
  return [];
}
