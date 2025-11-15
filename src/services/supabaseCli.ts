import { execa } from 'execa';
import type { Logger } from 'pino';

let cliVerified = false;

export async function ensureSupabaseCli(logger: Logger): Promise<void> {
  if (cliVerified) {
    return;
  }
  try {
    await execa('supabase', ['--version']);
    cliVerified = true;
  } catch (error) {
    logger.error(error, 'Supabase CLI bulunamadı veya çalıştırılamadı.');
    throw new Error(
      'Supabase CLI bulunamadı. Lütfen https://supabase.com/docs/guides/cli adresinden kurulum yapın ve PATH içerisine ekleyin.'
    );
  }
}

export interface RunSupabaseCommandOptions {
  args: string[];
  accessToken: string;
  logger: Logger;
  dryRun: boolean;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface RunCommandResult {
  stdout: string;
  stderr: string;
}

export async function runSupabaseCommand(options: RunSupabaseCommandOptions): Promise<RunCommandResult> {
  const { args, accessToken, logger, dryRun, cwd, env, timeoutMs } = options;
  logger.debug({ args }, `supabase ${args.join(' ')}`);

  if (dryRun) {
    return { stdout: '', stderr: '' };
  }

  const child = await execa('supabase', args, {
    env: {
      ...process.env,
      SUPABASE_ACCESS_TOKEN: accessToken,
      ...env
    },
    cwd,
    timeout: timeoutMs ?? 0
  });

  return { stdout: child.stdout ?? '', stderr: child.stderr ?? '' };
}
