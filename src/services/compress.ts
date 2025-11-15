/**
 * Compression service for backup archives
 * Creates tar.gz archives for backup directories
 */

import archiver from 'archiver';
import { createWriteStream } from 'node:fs';
import { readdir, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from 'pino';
import type { ResolvedConfig } from '../types/config.js';
import { pathExists } from '../utils/fs.js';

export interface CompressionOptions {
  config: ResolvedConfig;
  backupPath: string;
  logger: Logger;
  runId: string;
}

export interface CompressionResult {
  success: boolean;
  archivePath?: string;
  size?: number;
  error?: string;
}

/**
 * Compress backup directory into tar.gz archive
 */
export async function compressBackup(options: CompressionOptions): Promise<CompressionResult> {
  const { config, backupPath, logger, runId } = options;

  // Skip if compression is disabled
  if (config.backup.compress === 'none') {
    logger.info('Compression disabled in configuration');
    return { success: true };
  }

  try {
    // Get the parent directory and backup folder name
    const backupDir = path.dirname(backupPath);
    const folderName = path.basename(backupPath);
    const archivePath = path.join(backupDir, `${folderName}.tar.gz`);

    logger.info({ backupPath, archivePath }, 'Starting compression');

    // Check if backup directory exists
    if (!(await pathExists(backupPath))) {
      return {
        success: false,
        error: `Backup directory not found: ${backupPath}`
      };
    }

    // Create tar.gz archive
    await createTarGzArchive(backupPath, archivePath, logger);

    // Get archive size
    const stats = await stat(archivePath);
    const sizeInMB = (stats.size / (1024 * 1024)).toFixed(2);

    logger.info({ archivePath, size: `${sizeInMB} MB` }, 'Compression completed successfully');

    // Optional: Remove uncompressed backup directory after successful compression
    if (config.backup.removeAfterCompress) {
      logger.info({ backupPath }, 'Removing uncompressed backup directory');
      await rm(backupPath, { recursive: true, force: true });
      logger.info('Uncompressed backup directory removed');
    }

    return {
      success: true,
      archivePath,
      size: stats.size
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error({ error }, 'Compression failed');
    return {
      success: false,
      error: errorMessage
    };
  }
}

/**
 * Create tar.gz archive from directory
 */
async function createTarGzArchive(
  sourceDir: string,
  outputPath: string,
  logger: Logger
): Promise<void> {
  return new Promise((resolve, reject) => {
    // Create output stream
    const output = createWriteStream(outputPath);

    // Create archiver instance with gzip compression
    const archive = archiver('tar', {
      gzip: true,
      gzipOptions: {
        level: 9 // Maximum compression
      }
    });

    // Handle stream events
    output.on('close', () => {
      const totalBytes = archive.pointer();
      const totalMB = (totalBytes / (1024 * 1024)).toFixed(2);
      logger.info({ totalBytes, totalMB: `${totalMB} MB` }, 'Archive finalized');
      resolve();
    });

    output.on('end', () => {
      logger.debug('Archive output stream ended');
    });

    archive.on('warning', (err) => {
      if (err.code === 'ENOENT') {
        logger.warn({ error: err }, 'Archive warning');
      } else {
        reject(err);
      }
    });

    archive.on('error', (err) => {
      reject(err);
    });

    // Pipe archive to output file
    archive.pipe(output);

    // Add directory contents to archive
    // Use the parent folder name as the root in the archive
    const folderName = path.basename(sourceDir);
    archive.directory(sourceDir, folderName);

    // Finalize archive
    archive.finalize();
  });
}

/**
 * Get size of a directory recursively
 */
export async function getDirectorySize(dirPath: string): Promise<number> {
  let size = 0;

  try {
    const entries = await readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);

      if (entry.isDirectory()) {
        size += await getDirectorySize(fullPath);
      } else if (entry.isFile()) {
        const stats = await stat(fullPath);
        size += stats.size;
      }
    }
  } catch (error) {
    // Ignore errors for individual files/directories
  }

  return size;
}
