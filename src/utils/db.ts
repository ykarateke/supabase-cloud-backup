import type { ResolvedConfig } from '../types/config.js';

export function getDbHostCandidates(config: ResolvedConfig): string[] {
  const host = config.supabase.dbHost;
  const hosts = [host];

  if (host.endsWith('.supabase.co')) {
    hosts.push(host.replace('.supabase.co', '.supabase.in'));
  }

  return hosts;
}

export function buildDbConnectionUrl(config: ResolvedConfig, hostOverride?: string): string {
  const host = hostOverride ?? config.supabase.dbHost;
  const port = config.supabase.dbPort ?? 5432;
  const user = config.supabase.dbUser ?? 'postgres';
  const dbName = config.supabase.dbName ?? 'postgres';
  const password = config.supabase.dbPassword;

  if (!password) {
    throw new Error('Veritabanı bağlantısı için supabase.db_password değeri gereklidir.');
  }

  const encodedUser = encodeURIComponent(user);
  const encodedPassword = encodeURIComponent(password);
  const encodedDb = encodeURIComponent(dbName);

  const base = `postgresql://${encodedUser}:${encodedPassword}@${host}:${port}/${encodedDb}`;
  return `${base}?sslmode=require`;
}
