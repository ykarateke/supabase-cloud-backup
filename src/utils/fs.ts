import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const resolvePath = (targetPath: string, baseDir: string = process.cwd()): string =>
  path.isAbsolute(targetPath) ? targetPath : path.join(baseDir, targetPath);

export async function ensureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
