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

export type StatusSummary = {
  label: string;
  tone: 'green' | 'yellow' | 'red' | 'neutral';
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
  if (key) {
    cache.delete(key);
    inFlight.delete(key);
  } else {
    cache.clear();
    inFlight.clear();
  }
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
  const components: ComponentStatus[] = [];
  for (const c of payload.components) {
    if (
      !isRecord(c) ||
      typeof c.id !== 'string' ||
      typeof c.name !== 'string' ||
      (c.status !== 'operational' && c.status !== 'degraded' && c.status !== 'outage') ||
      !Array.isArray(c.uptime90Days) ||
      !c.uptime90Days.every((v) => typeof v === 'number' && Number.isFinite(v)) ||
      typeof c.latencyMs !== 'number' ||
      !Number.isFinite(c.latencyMs)
    ) {
      throw new ApiError('parse', 'Status component has incomplete fields');
    }
    // Cache only allowed fields; extra provider fields never reach consumers.
    components.push({
      id: c.id,
      name: c.name,
      status: c.status,
      uptime90Days: [...c.uptime90Days],
      latencyMs: c.latencyMs,
    });
  }
  if (!components.some((c) => /stellar/i.test(c.name))) {
    throw new ApiError('parse', 'Status response is missing Stellar');
  }
  return { components };
}

export function summarizeStatus({ components }: StatusResponse): StatusSummary {
  if (components.some((c) => c.status === 'outage')) {
    return { label: 'Service outage', tone: 'red' };
  }
  if (components.some((c) => c.status === 'degraded')) {
    return { label: 'Degraded performance', tone: 'yellow' };
  }
  return { label: 'All systems normal', tone: 'green' };
}

function validateUptime(payload: unknown): UptimeResponse {
  if (!isRecord(payload)) {
    throw new ApiError('parse', 'Uptime response has no uptimePercent');
  }
  const value = payload.uptimePercent;
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) {
    throw new ApiError('parse', 'Uptime response has malformed uptimePercent');
  }
  return { uptimePercent: String(numeric) };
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

type RequestInitJson = { method?: string; body?: unknown };

async function getJsonOnce<T>(
  url: string,
  validate: (payload: unknown) => T,
  timeoutMs: number,
  signal?: AbortSignal,
  init: RequestInitJson = {},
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
      method: init.method ?? 'GET',
      headers:
        init.body === undefined
          ? { Accept: 'application/json' }
          : { Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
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
  }

  try {
    if (!response.ok) {
      throw new ApiError('http', `Endpoint returned ${response.status}`, {
        status: response.status,
      });
    }
    let payload: unknown;
    try {
      // Timeout/abort stay armed until the body resolves, so a stalled
      // body is bounded exactly like stalled headers.
      payload = await response.json();
    } catch (cause) {
      if (signal?.aborted) throw new ApiError('aborted', 'Request aborted');
      if (timedOut) throw new ApiError('timeout', `Request timed out after ${timeoutMs}ms`);
      throw new ApiError('parse', 'Endpoint returned invalid JSON');
    }
    return validate(payload);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

export type ApiRequestOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Bypass the 30s cache (still dedupes in-flight requests). */
  force?: boolean;
  /** Internal polling guard: stop scheduling retries when it returns false. */
  shouldRetry?: () => boolean;
  /** Internal polling signal that interrupts retry backoff only. */
  retrySignal?: AbortSignal;
};

/** One subscriber aborting rejects only its own wait, never the shared request. */
function withSubscriberAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new ApiError('aborted', 'Request aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ApiError('aborted', 'Request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (cause) => {
        signal.removeEventListener('abort', onAbort);
        reject(cause);
      },
    );
  });
}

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
  if (existing) return withSubscriberAbort(existing as Promise<T>, options.signal);

  const promise = (async (): Promise<T> => {
    let lastError: ApiError | undefined;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        // Shared request carries no subscriber signal: one caller aborting
        // must not cancel deduped waiters (see withSubscriberAbort).
        const data = await getJsonOnce(url, validate, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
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
        if (options.shouldRetry && !options.shouldRetry()) throw error;
        const backoff = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
        try {
          await wait(backoff + Math.random() * backoff * 0.25, options.retrySignal);
        } catch {
          throw error;
        }
        if (options.shouldRetry && !options.shouldRetry()) throw error;
      }
    }
    throw lastError ?? new ApiError('network', 'Request failed');
  })();

  inFlight.set(key, promise);
  promise.finally(() => inFlight.delete(key)).catch(() => undefined);
  return withSubscriberAbort(promise, options.signal);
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
  /** Footer status summary from the same status endpoint. */
  async getStatusSummary(options?: ApiRequestOptions): Promise<StatusSummary> {
    return summarizeStatus(await this.getStatus(options));
  },
  /**
   * JSON-RPC POST for metrics (Soroban RPC). Same timeout/abort/body bounds
   * as GETs; retry is caller-controlled because POSTs are not assumed
   * idempotent here — stellarMetrics retries only its read-only methods.
   */
  postJson<T>(
    url: string,
    body: unknown,
    validate: (payload: unknown) => T,
    options: ApiRequestOptions = {},
  ): Promise<T> {
    return getJsonOnce(url, validate, options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal, {
      method: 'POST',
      body,
    });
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

export type StatusPollResult =
  | { data: StatusResponse; error: null }
  | { data: null; error: unknown };

type StatusListener = (result: StatusPollResult) => void;

const STATUS_POLL_MS = 60_000;
const statusListeners = new Set<StatusListener>();
let statusTimer: ReturnType<typeof setInterval> | undefined;
let lastStatusResult: StatusPollResult | undefined;
let statusRefreshInFlight = false;
let statusPollController: AbortController | undefined;

function canPollStatus(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return true;
}

async function refreshStatusPoll(): Promise<void> {
  if (statusRefreshInFlight || !canPollStatus()) return;
  statusRefreshInFlight = true;
  const controller = new AbortController();
  statusPollController = controller;
  try {
    const data = await apiClient.getStatus({
      force: true,
      shouldRetry: () => statusListeners.size > 0 && canPollStatus(),
      retrySignal: controller.signal,
    });
    if (controller.signal.aborted) return;
    lastStatusResult = { data, error: null };
  } catch (error) {
    if (controller.signal.aborted) return;
    lastStatusResult = { data: null, error };
  } finally {
    statusRefreshInFlight = false;
    if (statusPollController === controller) statusPollController = undefined;
  }
  for (const listener of statusListeners) listener(lastStatusResult);
}

function handleStatusPause(): void {
  statusPollController?.abort();
}

function handleVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    handleStatusPause();
    return;
  }
  handleStatusResume();
}

function handleStatusResume(): void {
  if (!canPollStatus()) return;
  if (statusTimer !== undefined) {
    clearInterval(statusTimer);
    statusTimer = setInterval(() => {
      void refreshStatusPoll();
    }, STATUS_POLL_MS);
  }
  void refreshStatusPoll();
}

function stopStatusPolling(): void {
  if (statusTimer !== undefined) clearInterval(statusTimer);
  statusTimer = undefined;
  lastStatusResult = undefined;
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', handleStatusResume);
    window.removeEventListener('offline', handleStatusPause);
  }
  handleStatusPause();
}

/**
 * One shared 60s status schedule for every consumer. Pauses while hidden
 * or offline, refreshes once on resume, and stops when unused.
 */
export function subscribeToStatus(listener: StatusListener): () => void {
  const first = statusListeners.size === 0;
  statusListeners.add(listener);
  if (lastStatusResult) listener(lastStatusResult);
  if (first) {
    statusTimer = setInterval(() => void refreshStatusPoll(), STATUS_POLL_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleStatusResume);
      window.addEventListener('offline', handleStatusPause);
    }
    void refreshStatusPoll();
  }
  return () => {
    statusListeners.delete(listener);
    if (statusListeners.size === 0) stopStatusPolling();
  };
}
