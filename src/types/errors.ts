/**
 * Custom error types for better error handling and user feedback
 */

export class BackupError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = 'BackupError';
    Object.setPrototypeOf(this, BackupError.prototype);
  }
}

export class ConfigurationError extends BackupError {
  constructor(message: string, cause?: unknown) {
    super(message, 'CONFIG_ERROR', cause);
    this.name = 'ConfigurationError';
  }
}

export class DatabaseError extends BackupError {
  constructor(
    message: string,
    public readonly host?: string,
    cause?: unknown
  ) {
    super(message, 'DATABASE_ERROR', cause);
    this.name = 'DatabaseError';
  }
}

export class DNSResolutionError extends DatabaseError {
  override readonly code = 'DNS_RESOLUTION_ERROR';

  constructor(hostname: string, cause?: unknown) {
    super(
      `Unable to resolve hostname "${hostname}". This usually means:\n` +
        `  1. The Supabase project is paused or deleted\n` +
        `  2. The project reference is incorrect\n` +
        `  3. There's a network connectivity issue\n\n` +
        `Please verify:\n` +
        `  - Project is active in Supabase dashboard\n` +
        `  - SUPABASE_PROJECT_REF is correct\n` +
        `  - Your internet connection is working`,
      hostname,
      cause
    );
    this.name = 'DNSResolutionError';
  }
}

export class ConnectionError extends DatabaseError {
  override readonly code = 'CONNECTION_ERROR';

  constructor(host: string, message: string, cause?: unknown) {
    super(
      `Failed to connect to database at "${host}": ${message}`,
      host,
      cause
    );
    this.name = 'ConnectionError';
  }
}

export class AuthenticationError extends BackupError {
  constructor(message: string, cause?: unknown) {
    super(
      `Authentication failed: ${message}\n` +
        `Please verify:\n` +
        `  - SUPABASE_DB_PASSWORD is correct\n` +
        `  - SUPABASE_ACCESS_TOKEN has proper permissions\n` +
        `  - SUPABASE_SERVICE_ROLE_KEY is valid`,
      'AUTH_ERROR',
      cause
    );
    this.name = 'AuthenticationError';
  }
}

export class StorageError extends BackupError {
  constructor(
    message: string,
    public readonly bucket?: string,
    public readonly objectPath?: string,
    cause?: unknown
  ) {
    super(message, 'STORAGE_ERROR', cause);
    this.name = 'StorageError';
  }
}

export class APIError extends BackupError {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly endpoint?: string,
    cause?: unknown
  ) {
    super(message, 'API_ERROR', cause);
    this.name = 'APIError';
  }
}

export class ProjectNotFoundError extends BackupError {
  constructor(projectRef: string, cause?: unknown) {
    super(
      `Supabase project "${projectRef}" not found or not accessible.\n` +
        `Please verify:\n` +
        `  - Project exists in your Supabase dashboard\n` +
        `  - Project is not paused or deleted\n` +
        `  - SUPABASE_ACCESS_TOKEN has access to this project`,
      'PROJECT_NOT_FOUND',
      cause
    );
    this.name = 'ProjectNotFoundError';
  }
}

export class ProjectInactiveError extends BackupError {
  constructor(
    projectRef: string,
    public readonly status: string,
    cause?: unknown
  ) {
    super(
      `Supabase project "${projectRef}" is not active (status: ${status}).\n` +
        `Database backups require an active project.\n` +
        `Please restore/unpause the project in Supabase dashboard.`,
      'PROJECT_INACTIVE',
      cause
    );
    this.name = 'ProjectInactiveError';
  }
}

export class FileSystemError extends BackupError {
  constructor(
    message: string,
    public readonly path?: string,
    cause?: unknown
  ) {
    super(message, 'FILESYSTEM_ERROR', cause);
    this.name = 'FileSystemError';
  }
}

export class InsufficientDiskSpaceError extends FileSystemError {
  override readonly code = 'INSUFFICIENT_DISK_SPACE';

  constructor(
    required: number,
    available: number,
    path: string,
    cause?: unknown
  ) {
    super(
      `Insufficient disk space at "${path}".\n` +
        `  Required: ${formatBytes(required)}\n` +
        `  Available: ${formatBytes(available)}`,
      path,
      cause
    );
    this.name = 'InsufficientDiskSpaceError';
  }
}

export class PgDumpError extends BackupError {
  constructor(
    message: string,
    public readonly exitCode?: number,
    public readonly stderr?: string,
    cause?: unknown
  ) {
    super(message, 'PGDUMP_ERROR', cause);
    this.name = 'PgDumpError';
  }
}

/**
 * Helper function to format bytes into human-readable format
 */
function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
}

/**
 * Helper to check if error is DNS-related
 */
export function isDNSError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;

  const err = error as any;
  return (
    err.code === 'ENOTFOUND' ||
    err.code === 'EAI_AGAIN' ||
    err.syscall === 'getaddrinfo' ||
    (typeof err.message === 'string' &&
     err.message.includes('could not translate host name'))
  );
}

/**
 * Helper to check if error is authentication-related
 */
export function isAuthError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;

  const err = error as any;
  return (
    err.code === 'EAUTH' ||
    err.code === '28P01' || // PostgreSQL: invalid password
    err.code === '28000' || // PostgreSQL: invalid authorization
    (typeof err.message === 'string' &&
     (err.message.includes('authentication') ||
      err.message.includes('password') ||
      err.message.includes('unauthorized')))
  );
}

/**
 * Helper to extract meaningful error message from various error types
 */
export function extractErrorMessage(error: unknown): string {
  if (error instanceof BackupError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (typeof error === 'object' && error !== null) {
    const err = error as any;
    return err.message || err.shortMessage || err.stderr || JSON.stringify(error);
  }

  return String(error);
}
