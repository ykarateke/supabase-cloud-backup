import type { ResolvedConfig } from '../types/config.js';

export const SUPABASE_DEFAULT_DOMAIN = 'supabase.co';

export function getProjectBaseUrl(config: ResolvedConfig): string {
  const { projectRef } = config.supabase;
  return `https://${projectRef}.${SUPABASE_DEFAULT_DOMAIN}`;
}

export async function managementApiRequest<T>(
  config: ResolvedConfig,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const url = new URL(path, config.supabase.apiUrl);
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.supabase.accessToken}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {})
    }
  });

  return handleJsonResponse<T>(response);
}

export async function projectApiRequest<T>(
  config: ResolvedConfig,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const serviceRoleKey = config.supabase.serviceRoleKey;
  if (!serviceRoleKey) {
    throw new Error('This operation requires Supabase service_role key (supabase.service_role_key).');
  }

  const url = new URL(path, getProjectBaseUrl(config));
  const response = await fetch(url, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {})
    }
  });

  return handleJsonResponse<T>(response);
}

export async function projectApiDownload(
  config: ResolvedConfig,
  path: string,
  init: RequestInit = {}
): Promise<ArrayBuffer> {
  const serviceRoleKey = config.supabase.serviceRoleKey;
  if (!serviceRoleKey) {
    throw new Error('This operation requires Supabase service_role key (supabase.service_role_key).');
  }

  const url = new URL(path, getProjectBaseUrl(config));
  const response = await fetch(url, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      ...(init.headers ?? {})
    }
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Supabase project API error (${response.status}): ${body}`);
  }

  return response.arrayBuffer();
}

export async function managementApiDownload(
  config: ResolvedConfig,
  path: string,
  init: RequestInit = {}
): Promise<ArrayBuffer> {
  const url = new URL(path, config.supabase.apiUrl);
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.supabase.accessToken}`,
      ...(init.headers ?? {})
    }
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Supabase management API error (${response.status}): ${body}`);
  }

  return response.arrayBuffer();
}

async function handleJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Supabase API error (${response.status}): ${body}`);
  }

  if (response.status === 204) {
    return {} as T;
  }

  return (await response.json()) as T;
}
