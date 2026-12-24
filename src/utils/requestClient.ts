/**
 * Shared JSON request client for status and metrics consumers.
 *
 * One typed entry point owns the cross-cutting concerns that used to be
 * duplicated per widget: schema validation, timeouts, abort forwarding,
 * in-flight deduplication, cache freshness, a bounded retry budget, rate-limit
 * handling, and privacy-safe error reporting.
 *
 * Privacy guarantees:
 * - Credentials are never sent (`credentials: 'omit'`).
 * - Cache and dedupe keys are derived from origin + path only, so tokens in
 *   the query string, hash, or userinfo are never retained.
 * - Only the caller's validated output is cached, never the raw response.
 * - Error messages never include the URL, request body, or response payload.
 */

export type RequestErrorKind =
  | 'aborted'
  | 'http'
  | 'malformed'
  | 'network'
  | 'offline'
  | 'rate-limit'
  | 'timeout';

type RequestErrorOptions = {
  cause?: unknown;
  status?: number;
  retryAfterMs?: number;
};

export class RequestError extends Error {
  readonly kind: RequestErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly cause?: unknown;

  constructor(kind: RequestErrorKind, message: string, options: RequestErrorOptions = {}) {
    super(message);
    this.name = 'RequestError';
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.cause = options.cause;
  }
}

/** Per-attempt timeout. */
export const REQUEST_TIMEOUT_MS = 8_000;
/** Total attempts per request (the initial try plus retries). */
export const REQUEST_MAX_ATTEMPTS = 3;

const RETRY_BASE_DELAY_MS = 300;
const MAX_RETRY_DELAY_MS = 10_000;

export type JsonRequestOptions<T> = {
  url: string;
  /** Validates and narrows the decoded JSON. Throw to reject the response. */
  parse: (payload: unknown) => T;
  /** Cache and dedupe key. Defaults to the credential-free URL origin + path. */
  key?: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxAttempts?: number;
  /** 0 disables caching; deduplication still applies. */
  cacheTtlMs?: number;
  /** Serve expired cached data when a refresh fails. */
  allowStaleOnError?: boolean;
  /** Skip the fresh-cache read but still join an in-flight request. */
  force?: boolean;
};

type CacheEntry = {
  data: unknown;
  expiresAt: number;
};

type Flight = {
  promise: Promise<unknown>;
  controller: AbortController;
  subscribers: number;
  settled: boolean;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Flight>();

/** Clears cached data and cancels in-flight requests. Intended for tests. */
export function clearRequestCache(): void {
  for (const flight of inFlight.values()) flight.controller.abort();
  inFlight.clear();
  cache.clear();
}

/**
 * A stable key that drops userinfo, query, and hash so credentials never land
 * in the cache or dedupe maps.
 */
export function requestCacheKey(url: string): string {
  try {
    const parsed = new URL(url, 'http://localhost');
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'request';
  }
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isAbortError(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { name?: unknown }).name === 'AbortError'
  );
}

function toRequestError(cause: unknown): RequestError {
  if (cause instanceof RequestError) return cause;
  if (isAbortError(cause)) return new RequestError('aborted', 'Request cancelled', { cause });
  return new RequestError('network', 'Request failed', { cause });
}

function isRetryable(error: RequestError): boolean {
  if (error.kind === 'network' || error.kind === 'timeout' || error.kind === 'rate-limit') {
    return true;
  }
  return error.kind === 'http' && typeof error.status === 'number' && error.status >= 500;
}

function parseRetryAfter(response: Response): number | undefined {
  const header = response.headers?.get?.('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  const delayMs = Math.min(ms, MAX_RETRY_DELAY_MS);

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new RequestError('aborted', 'Request cancelled'));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(new RequestError('aborted', 'Request cancelled'));
    };

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** A single fetch with a hard timeout, forwarding the shared abort signal. */
async function fetchOnce(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<Response> {
  if (signal.aborted) throw new RequestError('aborted', 'Request cancelled');

  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();
  signal.addEventListener('abort', forwardAbort, { once: true });

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (cause) {
    if (signal.aborted) throw new RequestError('aborted', 'Request cancelled', { cause });
    if (timedOut) {
      throw new RequestError('timeout', `Request timed out after ${timeoutMs}ms`, { cause });
    }
    throw new RequestError('network', 'Request could not reach the server', { cause });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', forwardAbort);
  }
}

async function execute<T>(
  options: JsonRequestOptions<T>,
  signal: AbortSignal,
  key: string,
): Promise<T> {
  const {
    url,
    parse,
    method = 'GET',
    headers,
    body,
    timeoutMs = REQUEST_TIMEOUT_MS,
    maxAttempts = REQUEST_MAX_ATTEMPTS,
    cacheTtlMs = 0,
  } = options;

  let lastError: RequestError | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchOnce(
        url,
        {
          method,
          headers: { Accept: 'application/json', ...headers },
          body,
          credentials: 'omit',
        },
        timeoutMs,
        signal,
      );

      if (response.status === 429) {
        throw new RequestError('rate-limit', 'Request was rate limited', {
          status: 429,
          retryAfterMs: parseRetryAfter(response),
        });
      }

      if (!response.ok) {
        throw new RequestError('http', `Request failed with HTTP ${response.status}`, {
          status: response.status,
        });
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (cause) {
        throw new RequestError('malformed', 'Response was not valid JSON', { cause });
      }

      let data: T;
      try {
        data = parse(payload);
      } catch (cause) {
        if (cause instanceof RequestError) throw cause;
        throw new RequestError('malformed', 'Response did not match the expected schema', {
          cause,
        });
      }

      if (cacheTtlMs > 0) {
        cache.set(key, { data, expiresAt: Date.now() + cacheTtlMs });
      }

      return data;
    } catch (cause) {
      const error = toRequestError(cause);

      if (error.kind === 'aborted' || error.kind === 'malformed') throw error;

      if (!isRetryable(error) || attempt >= maxAttempts) {
        lastError = error;
        break;
      }

      await wait(error.retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), signal);
    }
  }

  const error = lastError ?? new RequestError('network', 'Request failed');
  const stale = cache.get(key);
  if (options.allowStaleOnError && stale) return stale.data as T;
  throw error;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new RequestError('aborted', 'Request cancelled'));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new RequestError('aborted', 'Request cancelled'));

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Runs a validated JSON request.
 *
 * Concurrent callers with the same key share one network flight. The shared
 * flight is aborted only when its last subscriber leaves, so one caller
 * unmounting cannot cancel another caller's data.
 */
export async function requestJson<T>(options: JsonRequestOptions<T>): Promise<T> {
  const { url, signal, force = false, allowStaleOnError = false } = options;
  const key = options.key ?? requestCacheKey(url);
  const cached = cache.get(key);

  if (!force && cached && Date.now() < cached.expiresAt) return cached.data as T;

  if (isOffline()) {
    if (cached && allowStaleOnError) return cached.data as T;
    throw new RequestError('offline', 'Request skipped while offline');
  }

  let flight = inFlight.get(key);
  if (!flight) {
    const controller = new AbortController();
    const entry: Flight = {
      promise: Promise.resolve(),
      controller,
      subscribers: 0,
      settled: false,
    };
    entry.promise = execute(options, controller.signal, key).finally(() => {
      entry.settled = true;
      if (inFlight.get(key) === entry) inFlight.delete(key);
    });
    // Every subscriber races the shared promise; keep an unhandled rejection
    // from surfacing when all of them abort before it settles.
    entry.promise.catch(() => {});
    inFlight.set(key, entry);
    flight = entry;
  }

  flight.subscribers += 1;
  try {
    return (await raceWithAbort(flight.promise, signal)) as T;
  } finally {
    flight.subscribers -= 1;
    if (flight.subscribers <= 0 && !flight.settled) flight.controller.abort();
  }
}
