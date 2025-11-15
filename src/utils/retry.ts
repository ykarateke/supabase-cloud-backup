/**
 * Centralized retry utility with exponential backoff
 */

import type { Logger } from 'pino';

export interface RetryOptions {
  /**
   * Maximum number of retry attempts
   * @default 3
   */
  maxAttempts?: number;

  /**
   * Initial delay in milliseconds before first retry
   * @default 1000
   */
  initialDelay?: number;

  /**
   * Maximum delay in milliseconds between retries
   * @default 30000
   */
  maxDelay?: number;

  /**
   * Multiplier for exponential backoff
   * @default 2
   */
  backoffMultiplier?: number;

  /**
   * Whether to use jitter to avoid thundering herd
   * @default true
   */
  useJitter?: boolean;

  /**
   * Predicate function to determine if error should trigger a retry
   * If not provided, all errors trigger retry
   */
  shouldRetry?: (error: unknown, attempt: number) => boolean;

  /**
   * Logger instance for logging retry attempts
   */
  logger?: Logger;

  /**
   * Context name for logging
   */
  context?: string;
}

interface RetryState {
  attempt: number;
  lastError: unknown;
  totalDelay: number;
}

/**
 * Default shouldRetry function - retries on transient errors only
 */
export function isTransientError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;

  const err = error as any;

  // Network errors that are typically transient
  const transientCodes = [
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EPIPE',
  ];

  if (transientCodes.includes(err.code)) {
    return true;
  }

  // HTTP errors that are typically transient
  if (err.statusCode || err.status) {
    const status = err.statusCode || err.status;
    // Retry on 5xx errors and 408 (timeout), 429 (rate limit)
    return status >= 500 || status === 408 || status === 429;
  }

  return false;
}

/**
 * Calculate delay with exponential backoff and optional jitter
 */
function calculateDelay(
  attempt: number,
  options: Required<Pick<RetryOptions, 'initialDelay' | 'maxDelay' | 'backoffMultiplier' | 'useJitter'>>
): number {
  const exponentialDelay = options.initialDelay * Math.pow(options.backoffMultiplier, attempt - 1);
  const cappedDelay = Math.min(exponentialDelay, options.maxDelay);

  if (!options.useJitter) {
    return cappedDelay;
  }

  // Add jitter: random value between 0 and cappedDelay
  return Math.floor(Math.random() * cappedDelay);
}

/**
 * Sleep for specified milliseconds
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry a function with exponential backoff
 *
 * @example
 * ```typescript
 * const result = await retry(
 *   async () => {
 *     const response = await fetch('https://api.example.com');
 *     return response.json();
 *   },
 *   {
 *     maxAttempts: 5,
 *     logger,
 *     context: 'fetch-api-data'
 *   }
 * );
 * ```
 */
export async function retry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const {
    maxAttempts = 3,
    initialDelay = 1000,
    maxDelay = 30000,
    backoffMultiplier = 2,
    useJitter = true,
    shouldRetry = isTransientError,
    logger,
    context = 'operation',
  } = options;

  const state: RetryState = {
    attempt: 0,
    lastError: null,
    totalDelay: 0,
  };

  while (state.attempt < maxAttempts) {
    state.attempt++;

    try {
      if (logger && state.attempt > 1) {
        logger.debug(
          { attempt: state.attempt, maxAttempts, context },
          `Retrying ${context} (attempt ${state.attempt}/${maxAttempts})`
        );
      }

      return await fn();
    } catch (error) {
      state.lastError = error;

      // Check if we should retry this error
      if (!shouldRetry(error, state.attempt)) {
        if (logger) {
          logger.debug(
            { error, attempt: state.attempt, context },
            `Error is not retryable for ${context}`
          );
        }
        throw error;
      }

      // If this was the last attempt, throw the error
      if (state.attempt >= maxAttempts) {
        if (logger) {
          logger.warn(
            { error, attempts: state.attempt, context },
            `All retry attempts failed for ${context}`
          );
        }
        throw error;
      }

      // Calculate delay and wait
      const delay = calculateDelay(state.attempt, {
        initialDelay,
        maxDelay,
        backoffMultiplier,
        useJitter,
      });
      state.totalDelay += delay;

      if (logger) {
        logger.debug(
          {
            error,
            attempt: state.attempt,
            maxAttempts,
            delayMs: delay,
            totalDelayMs: state.totalDelay,
            context,
          },
          `${context} failed, retrying in ${delay}ms...`
        );
      }

      await sleep(delay);
    }
  }

  // This should never be reached, but TypeScript needs it
  throw state.lastError;
}

/**
 * Retry with multiple fallback strategies
 *
 * @example
 * ```typescript
 * const result = await retryWithFallbacks(
 *   [
 *     async () => await connectToHost('primary.example.com'),
 *     async () => await connectToHost('secondary.example.com'),
 *     async () => await connectToHost('tertiary.example.com'),
 *   ],
 *   { logger, context: 'connect-to-database' }
 * );
 * ```
 */
export async function retryWithFallbacks<T>(
  strategies: (() => Promise<T>)[],
  options: RetryOptions = {}
): Promise<T> {
  const { logger, context = 'fallback-operation' } = options;
  const errors: unknown[] = [];

  for (let i = 0; i < strategies.length; i++) {
    try {
      if (logger && i > 0) {
        logger.info(
          { strategyIndex: i, totalStrategies: strategies.length, context },
          `Trying fallback strategy ${i + 1}/${strategies.length} for ${context}`
        );
      }

      return await retry(strategies[i], {
        ...options,
        context: `${context}-strategy-${i + 1}`,
      });
    } catch (error) {
      errors.push(error);

      if (logger) {
        logger.warn(
          { error, strategyIndex: i, context },
          `Strategy ${i + 1}/${strategies.length} failed for ${context}`
        );
      }

      // If this was the last strategy, throw aggregate error
      if (i === strategies.length - 1) {
        const aggregateError = new Error(
          `All ${strategies.length} fallback strategies failed for ${context}`
        );
        (aggregateError as any).errors = errors;
        throw aggregateError;
      }
    }
  }

  // This should never be reached
  throw new Error(`Unexpected error in retryWithFallbacks for ${context}`);
}
