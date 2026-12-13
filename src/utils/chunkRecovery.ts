/**
 * Helpers for recovering from stale or failed lazy chunks.
 *
 * A failed dynamic import is usually caused by a deployment replacing the
 * hashed asset files while a tab is still open. Reloading the page fetches the
 * new HTML and chunk graph, but an unconditional reload on every failure would
 * loop forever when the network is down or the deployment is genuinely broken.
 * The sessionStorage marker below bounds automatic reloads to one per route per
 * cooldown window; after that the user gets an explicit recovery action.
 */

const RETRY_KEY_PREFIX = 'wraith:chunk-retry:';
export const RETRY_COOLDOWN_MS = 30_000;

function storageKey(pathname: string): string {
  return `${RETRY_KEY_PREFIX}${pathname}`;
}

/** True when an automatic reload for this route is still allowed. */
export function canAutoReload(pathname: string, now: number = Date.now()): boolean {
  try {
    const previous = window.sessionStorage.getItem(storageKey(pathname));
    if (previous === null) return true;
    const attemptedAt = Number(previous);
    if (!Number.isFinite(attemptedAt)) return false;
    return now - attemptedAt > RETRY_COOLDOWN_MS;
  } catch {
    // Storage may be unavailable (private mode, blocked cookies). Skip the
    // automatic reload rather than risk a loop.
    return false;
  }
}

/** Records that an automatic reload was attempted for this route. */
export function markAutoReload(pathname: string, now: number = Date.now()): void {
  try {
    window.sessionStorage.setItem(storageKey(pathname), String(now));
  } catch {
    // Ignore: `canAutoReload` already declines to reload when storage fails.
  }
}

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk [\w-]+ failed/i,
  /loading css chunk [\w-]+ failed/i,
];

/** Detects errors raised when a lazy chunk cannot be fetched or executed. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'ChunkLoadError') return true;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(error.message));
}
