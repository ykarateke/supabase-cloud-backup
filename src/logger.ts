import pino from 'pino';
import { dirname } from 'node:path';
import { ensureDir } from './utils/fs.js';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface LoggerOptions {
  level?: LogLevel;
  logFile?: string;
}

export async function createLogger(options: LoggerOptions = {}) {
  const { level = 'info', logFile } = options;

  if (logFile) {
    await ensureDir(dirname(logFile));
    const streams = [
      { stream: pino.destination(1) },
      { stream: pino.destination(logFile) }
    ];
    return pino({ level }, pino.multistream(streams));
  }

  return pino({ level });
}
