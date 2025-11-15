/**
 * Project verification and status checking service
 */

import type { Logger } from 'pino';
import type { ResolvedConfig } from '../types/config.js';
import { managementApiRequest } from './api.js';
import {
  ProjectNotFoundError,
  ProjectInactiveError,
  APIError,
} from '../types/errors.js';
import { retry } from '../utils/retry.js';

export interface ProjectInfo {
  id: string;
  ref: string;
  name: string;
  status: string;
  organization_id: string;
  region: string;
  created_at: string;
  database?: {
    host: string;
    version: string;
  };
}

export interface ProjectOrganization {
  id: string;
  name: string;
}

/**
 * Verify project exists and is accessible
 */
export async function verifyProject(
  config: ResolvedConfig,
  logger: Logger
): Promise<ProjectInfo> {
  const { projectRef } = config.supabase;

  logger.info({ projectRef }, 'Verifying Supabase project...');

  try {
    // Get project info from Management API
    const project = await retry<ProjectInfo>(
      async () => {
        return await managementApiRequest<ProjectInfo>(
          config,
          `/v1/projects/${projectRef}`
        );
      },
      {
        maxAttempts: 3,
        logger,
        context: 'verify-project',
      }
    );

    logger.info(
      {
        projectRef: project.ref,
        projectName: project.name,
        status: project.status,
        region: project.region,
      },
      'Project verified successfully'
    );

    // Check if project is in a healthy state
    const activeStates = [
      'ACTIVE_HEALTHY',
      'ACTIVE',
      'COMING_UP',
      'GOING_DOWN', // Temporarily allow GOING_DOWN for pausing projects
    ];

    if (!activeStates.includes(project.status)) {
      throw new ProjectInactiveError(projectRef, project.status);
    }

    // Warn if project is not fully healthy
    if (project.status !== 'ACTIVE_HEALTHY') {
      logger.warn(
        { projectRef, status: project.status },
        `Project is not in ACTIVE_HEALTHY state. Backup may fail or be incomplete.`
      );
    }

    return project;
  } catch (error: any) {
    // Handle specific error cases
    if (error instanceof ProjectInactiveError) {
      throw error;
    }

    // Project not found (404)
    if (error.message?.includes('404') || error.status === 404) {
      throw new ProjectNotFoundError(projectRef, error);
    }

    // Unauthorized (401/403)
    if (error.message?.includes('401') || error.message?.includes('403')) {
      throw new APIError(
        `Access denied to project "${projectRef}". Please verify your access token has proper permissions.`,
        error.status || 401,
        `/v1/projects/${projectRef}`,
        error
      );
    }

    // Re-throw other errors
    logger.error({ projectRef, error }, 'Failed to verify project');
    throw error;
  }
}

/**
 * Get database configuration for a project
 */
export async function getProjectDatabase(
  config: ResolvedConfig,
  logger: Logger,
  projectRef: string
): Promise<{ host: string; port: number; version: string }> {
  try {
    // Try to get database config from Management API
    const dbConfig = await managementApiRequest<any>(
      config,
      `/v1/projects/${projectRef}/config/database`
    );

    logger.debug({ dbConfig }, 'Retrieved database configuration from API');

    if (dbConfig.host) {
      return {
        host: dbConfig.host,
        port: dbConfig.port || 5432,
        version: dbConfig.version || 'unknown'
      };
    }
  } catch (error: any) {
    logger.debug({ error }, 'Failed to retrieve database configuration from API');
    // Throw error so CLI can use .env value instead of wrong default
    throw new Error('Database configuration not available from API');
  }

  // If API returned but no host, also throw
  throw new Error('Database host not provided by API');
}

/**
 * Get database host for project
 * Handles regional variations and custom domains
 */
export function getDatabaseHost(project: ProjectInfo): string {
  // If project info has database host, use it
  if (project.database?.host) {
    return project.database.host;
  }

  // Default construction
  return `db.${project.ref}.supabase.co`;
}

/**
 * Get project database connection string
 */
export function getDatabaseConnectionString(
  config: ResolvedConfig,
  project: ProjectInfo
): string {
  const host = getDatabaseHost(project);
  const { dbUser, dbPassword, dbName, dbPort } = config.supabase;

  return `postgresql://${dbUser}:${dbPassword}@${host}:${dbPort}/${dbName}?sslmode=require`;
}
