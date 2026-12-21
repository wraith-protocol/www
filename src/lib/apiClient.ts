/**
 * Single entry point for status/metrics requests.
 *
 * Every status/metrics GET goes through this client so timeout, retry,
 * abort, validation, dedupe, and caching behave identically for all
 * consumers. Components and hooks must not call `fetch` directly for
 * status/metrics data, and must not hardcode endpoint URLs.
 *
 * Configuration (see README "Status/metrics API client"):
 * - `VITE_API_BASE_URL` — base for same-origin-relative endpoints.
 * - `VITE_STATUS_API_URL` / `VITE_UPTIME_API_URL` — full endpoint overrides.
 * When no endpoint is configured the typed methods reject with a
 * non-retryable `network` ApiError instead of guessing a URL.
 */

export type ApiErrorKind = 'network' | 'timeout' | 'http' | 'parse' | 'aborted';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(kind: ApiErrorKind, message: string, options?: { status?: number }) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = options?.status;
    this.retryable =
      kind === 'network' ||
      kind === 'timeout' ||
      (kind === 'http' &&
        typeof options?.status === 'number' &&
        (options.status === 429 || options.status >= 500));
  }
}

export type ComponentStatus = {
  id: string;
  name: string;
  status: 'operational' | 'degraded' | 'outage';
  uptime90Days: number[];
  latencyMs: number;
};

export type StatusResponse = {
  components: ComponentStatus[];
};

export type UptimeResponse = {
  uptimePercent: string;
};

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 300;
const CACHE_TTL_MS = 30_000;

type CacheEntry = { data: unknown; expiry: number };
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

/** Drop cached status/metrics responses (all, or one endpoint key). */
export function invalidateApiCache(key?: string): void {
  if (key) cache.delete(key);
  else cache.clear();
}

function endpointUrl(override: string | undefined, path: string): string | null {
  if (override) return override;
  const base = import.meta.env.VITE_API_BASE_URL as string | undefined;
  if (base) return `${base.replace(/\/$/, '')}${path}`;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function validateStatus(payload: unknown): StatusResponse {
  if (!isRecord(payload) || !Array.isArray(payload.components)) {
    throw new ApiError('parse', 'Status response has no components');
  }
  const components = payload.components as ComponentStatus[];
  if (!components.some((c) => isRecord(c) && typeof c.name === 'string' && /stellar/i.test(c.name))) {
    throw new ApiError('parse', 'Status response is missing Stellar');
  }
  return { components };
}

function validateUptime(payload: unknown): UptimeResponse {
  if (!isRecord(payload) || payload.uptimePercent === undefined || payload.uptimePercent === null) {
    throw new ApiError('parse', 'Uptime response has no uptimePercent');
  }
  return { uptimePercent: String(payload.uptimePercent) };
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError('aborted', 'Request aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new ApiError('aborted', 'Request aborted'));
      },
      { once: true },
    );
  });
}

async function getJsonOnce<T>(
  url: string,
  validate: (payload: unknown) => T,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort();
  if (signal?.aborted) {
    clearTimeout(timer);
    throw new ApiError('aborted', 'Request aborted');
  }
  signal?.addEventListener('abort', forwardAbort, { once: true });

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      signal: controller.signal,
    });
  } catch (cause) {
    if (signal?.aborted) throw new ApiError('aborted', 'Request aborted');
    if (timedOut) throw new ApiError('timeout', `Request timed out after ${timeoutMs}ms`);
    throw new ApiError(
      'network',
      cause instanceof Error ? cause.message : 'Network request failed',
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }

  if (!response.ok) {
    throw new ApiError('http', `Endpoint returned ${response.status}`, {
      status: response.status,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('parse', 'Endpoint returned invalid JSON');
  }
  return validate(payload);
}

export type ApiRequestOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Bypass the 30s cache (still dedupes in-flight requests). */
  force?: boolean;
};

async function getJson<T>(
  key: string,
  url: string | null,
  validate: (payload: unknown) => T,
  options: ApiRequestOptions = {},
): Promise<T> {
  if (!url) {
    throw new ApiError('network', `${key} endpoint unavailable`);
  }
  if (!options.force) {
    const hit = cache.get(key);
    if (hit && hit.expiry > Date.now()) return hit.data as T;
  }
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;

  const promise = (async (): Promise<T> => {
    let lastError: ApiError | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const data = await getJsonOnce(
          url,
          validate,
          options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          options.signal,
        );
        cache.set(key, { data, expiry: Date.now() + CACHE_TTL_MS });
        return data;
      } catch (cause) {
        const error =
          cause instanceof ApiError
            ? cause
            : new ApiError('network', cause instanceof Error ? cause.message : 'Request failed');
        lastError = error;
        // Retry idempotent GETs only on retryable failures (network,
        // timeout, 429, 5xx); never retry other 4xx, parse, or aborted.
        if (!error.retryable || attempt === MAX_ATTEMPTS) throw error;
        const backoff = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
        await wait(backoff + Math.random() * backoff * 0.25, options.signal);
      }
    }
    throw lastError ?? new ApiError('network', 'Request failed');
  })();

  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}

export const apiClient = {
  /** Live component status (VITE_STATUS_API_URL or $VITE_API_BASE_URL/status). */
  getStatus(options?: ApiRequestOptions): Promise<StatusResponse> {
    return getJson(
      'status',
      endpointUrl(import.meta.env.VITE_STATUS_API_URL as string | undefined, '/status'),
      validateStatus,
      options,
    );
  },
  /** Uptime percentage (VITE_UPTIME_API_URL or $VITE_API_BASE_URL/uptime). */
  getUptime(options?: ApiRequestOptions): Promise<UptimeResponse> {
    return getJson(
      'uptime',
      endpointUrl(import.meta.env.VITE_UPTIME_API_URL as string | undefined, '/uptime'),
      validateUptime,
      options,
    );
  },
};
