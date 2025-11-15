import type { Logger } from 'pino';
import type { ResolvedConfig } from '../types/config.js';
import type { StepStatus } from '../types/backup.js';

export interface StepContext {
  config: ResolvedConfig;
  logger: Logger;
  runId: string;
  backupPath: string;
  dryRun: boolean;
}

export interface StepResult {
  status: StepStatus;
  outputPath?: string;
  error?: string;
}
