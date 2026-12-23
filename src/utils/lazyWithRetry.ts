import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

export interface LazyWithRetryOptions {
  /** Extra attempts after the first failed import. Always bounded. */
  retries?: number;
  /**
   * Wait before each retry. A number is used for every retry; an array gives
   * the wait per retry, reusing its last value when it runs out.
   */
  delayMs?: number | readonly number[];
}

export const DEFAULT_IMPORT_RETRIES = 2;
export const DEFAULT_IMPORT_RETRY_DELAYS_MS: readonly number[] = [500, 1500];

/** Upper bound so a misconfigured caller can never retry forever. */
const MAX_IMPORT_RETRIES = 5;

function normalizeRetries(retries: number): number {
  if (Number.isNaN(retries) || retries < 0) return 0;
  return Math.min(Math.floor(retries), MAX_IMPORT_RETRIES);
}

function delayFor(delayMs: number | readonly number[], retryIndex: number): number {
  const value =
    typeof delayMs === 'number' ? delayMs : (delayMs[retryIndex] ?? delayMs[delayMs.length - 1]);
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls `factory` until it resolves, retrying a bounded number of times with a
 * short wait between attempts. Rejects with the last error once retries run out.
 */
export async function retryImport<T>(
  factory: () => Promise<T>,
  {
    retries = DEFAULT_IMPORT_RETRIES,
    delayMs = DEFAULT_IMPORT_RETRY_DELAYS_MS,
  }: LazyWithRetryOptions = {},
): Promise<T> {
  const maxRetries = normalizeRetries(retries);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await factory();
    } catch (error) {
      if (attempt >= maxRetries) throw error;
      await wait(delayFor(delayMs, attempt));
    }
  }
}

/**
 * `React.lazy` caches a rejected import forever, so re-rendering never retries.
 * This retries the `import()` itself before handing the promise to `lazy`, so a
 * transient network failure recovers without reloading the page.
 */
// Same constraint as React.lazy, so any component with any props is accepted.
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  options?: LazyWithRetryOptions,
): LazyExoticComponent<T> {
  return lazy(() => retryImport(factory, options));
}
