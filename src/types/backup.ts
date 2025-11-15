import type { BackupStepName } from './config.js';

export type StepStatus = 'pending' | 'running' | 'success' | 'failed' | 'skipped';

export interface StepSummary {
  name: BackupStepName | 'prepare' | 'finalize';
  status: StepStatus;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  outputPath?: string;
  error?: string;
}

export type BackupStatus = 'pending' | 'success' | 'partial' | 'failed';

export interface BackupSummary {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: BackupStatus;
  outputDir: string;
  steps: StepSummary[];
  summaryPath?: string;
  compression?: {
    enabled: boolean;
    success?: boolean;
    archivePath?: string;
    archiveSize?: number;
    error?: string;
  };
}
