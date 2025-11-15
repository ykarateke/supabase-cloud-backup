import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../utils/fs.js';
import type { StepContext, StepResult } from './types.js';
import { projectApiRequest } from './api.js';

interface AuthSettings {
  id: string;
  disable_signup?: boolean;
  sms_twilio_account_sid?: string;
  [key: string]: unknown;
}

interface AuthUserResponse {
  users: AuthUser[];
  next_page?: number | null;
}

interface AuthUser {
  id: string;
  email: string;
  phone?: string;
  role?: string;
  created_at: string;
  updated_at: string;
  last_sign_in_at?: string;
  [key: string]: unknown;
}

const DRY_RUN_RESULT: StepResult = { status: 'skipped', error: 'dry-run mode' };

export async function exportAuth(ctx: StepContext): Promise<StepResult> {
  if (ctx.dryRun) {
    ctx.logger.info('Auth export step simulated in dry-run mode.');
    return DRY_RUN_RESULT;
  }

  const { config } = ctx;
  if (!config.supabase.serviceRoleKey) {
    throw new Error('Auth export requires supabase.service_role_key.');
  }

  const authDir = path.join(ctx.backupPath, 'auth');
  await ensureDir(authDir);

  const users = await fetchAllUsers(ctx);
  await writeJson(path.join(authDir, 'users.json'), users);

  const settings = await projectApiRequest<AuthSettings>(config, '/auth/v1/settings');
  await writeJson(path.join(authDir, 'settings.json'), settings);

  return {
    status: 'success',
    outputPath: authDir
  };
}

async function fetchAllUsers(ctx: StepContext): Promise<AuthUser[]> {
  const perPage = 1000;
  let page = 1;
  const allUsers: AuthUser[] = [];

  while (true) {
    const response = await projectApiRequest<AuthUserResponse | AuthUser[]>(
      ctx.config,
      `/auth/v1/admin/users?page=${page}&per_page=${perPage}`
    );

    const batch = Array.isArray(response) ? response : response.users ?? [];
    allUsers.push(...batch);

    if (batch.length < perPage || (Array.isArray(response) ? batch.length < perPage : !response.next_page)) {
      break;
    }

    page += 1;
  }

  return allUsers;
}

async function writeJson(targetPath: string, data: unknown) {
  await writeFile(targetPath, JSON.stringify(data, null, 2), 'utf-8');
}
