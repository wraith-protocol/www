/**
 * Shared, privacy-safe request client for status and metrics endpoints.
 *
 * One client for every status/metrics consumer (status page, footer badge,
 * trust strip, Stellar metrics) so polling, caching and error handling stop
 * drifting apart. It provides:
 *
 * - schema validation of every response before it is used,
 * - a per-request timeout and external abort support,
 * - deduplication of the underlying network operation for concurrent
 *   identical calls, with independent cancellation and validation per
 *   subscriber,
 * - cache freshness (a fresh entry is served without a fetch; a stale entry
 *   is served only while offline or when the caller opts into it; the cache
 *   holds raw payloads, so each caller validates with its own schema),
 * - a bounded retry budget with exponential backoff,
 * - privacy-safe errors: messages never contain URLs, status bodies or raw
 *   response payloads, and requests never send credentials.
 *
 * Nothing sensitive is ever stored: the cache holds raw response payloads
 * only, and only in memory.
 */

export type SafeClientErrorKind =
  | 'aborted'
  | 'http'
  | 'malformed'
  | 'network'
  | 'offline'
  | 'rate-limit'
  | 'timeout';

/** Generic, privacy-safe message per failure kind. No URLs, no payloads. */
const SAFE_MESSAGES: Record<SafeClientErrorKind, string> = {
  aborted: 'The request was cancelled.',
  http: 'The service returned an error.',
  malformed: 'The service returned an unexpected response.',
  network: 'The service could not be reached.',
  offline: 'You appear to be offline.',
  'rate-limit': 'The service is rate limited. Please try again shortly.',
  timeout: 'The request timed out.',
};

export class SafeClientError extends Error {
  readonly kind: SafeClientErrorKind;
  readonly status?: number;

  constructor(kind: SafeClientErrorKind, options?: { status?: number }) {
    super(SAFE_MESSAGES[kind]);
    this.name = 'SafeClientError';
    this.kind = kind;
    this.status = options?.status;
  }
}

/** Turns any failure into a message that is safe to show or log. */
export function safeErrorMessage(error: unknown): string {
  if (error instanceof SafeClientError) return error.message;
  if (isAbortError(error)) return SAFE_MESSAGES.aborted;
  if (error instanceof TypeError) return SAFE_MESSAGES.network;
  return SAFE_MESSAGES.network;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isAbortError(value: unknown): boolean {
  return isRecord(value) && value.name === 'AbortError';
}

export const SAFE_CLIENT_DEFAULT_TIMEOUT_MS = 8_000;
export const SAFE_CLIENT_DEFAULT_MAX_ATTEMPTS = 3;
export const SAFE_CLIENT_DEFAULT_RETRY_BASE_DELAY_MS = 300;
export const SAFE_CLIENT_DEFAULT_CACHE_TTL_MS = 60_000;

export type SafeRequestOptions = {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  /** Milliseconds a response stays fresh in the cache. 0 disables caching. */
  cacheTtlMs?: number;
  /** Serve a stale cached entry instead of throwing when the request fails. */
  serveStaleOnError?: boolean;
  /** Share one in-flight request between concurrent identical callers. */
  dedupe?: boolean;
};

export type SafeResponse<T> = {
  data: T;
  /** True when the data came from an expired cache entry. */
  stale: boolean;
  /** True when the data came from the cache without a fetch. */
  fromCache: boolean;
};

type CacheEntry = {
  /** Raw parsed JSON, stored before any caller validates it. */
  raw: unknown;
  /** When the payload arrived, so each caller can judge freshness itself. */
  storedAt: number;
};

const cache = new Map<string, CacheEntry>();

/** One in-flight network operation, shared only between compatible callers. */
type SharedFetch = {
  /** Raw parsed JSON payload, or the failure of the shared operation. */
  payload: Promise<unknown>;
  /** Aborted only when the last subscriber detaches. */
  controller: AbortController;
  /** Subscribers still waiting on this operation. */
  subscribers: number;
};

const sharedFetches = new Map<string, SharedFetch>();

/** Clears the in-memory cache. Intended for tests. */
export function clearSafeClientCache(): void {
  cache.clear();
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function serializeHeaders(headers: Record<string, string> | undefined): string {
  if (headers === undefined) return '';
  return Object.keys(headers)
    .sort()
    .map((name) => `${name}:${headers[name]}`)
    .join('|');
}

function serializeBody(body: unknown): string {
  if (body === undefined) return '';
  try {
    return JSON.stringify(body);
  } catch {
    return '';
  }
}

/**
 * Identity of the response bytes: two calls with the same payload key get the
 * same JSON back from the server, whatever each caller does with it.
 */
function payloadKeyFor(
  method: string,
  url: string,
  body: unknown,
  headers: Record<string, string> | undefined,
): string {
  return `${method}:${url}:${serializeBody(body)}:${serializeHeaders(headers)}`;
}

/**
 * Identity of the network operation: the payload identity plus every input
 * that changes how the fetch itself runs. Only calls with the same network
 * key share one in-flight request, so a caller never inherits another
 * caller's timeout, retry budget, headers or validator.
 */
function networkKeyFor(
  method: string,
  url: string,
  body: unknown,
  headers: Record<string, string> | undefined,
  timeoutMs: number,
  maxAttempts: number,
  retryBaseDelayMs: number,
): string {
  return `${payloadKeyFor(method, url, body, headers)}:${timeoutMs}:${maxAttempts}:${retryBaseDelayMs}`;
}

/** Transient failures worth retrying; everything else fails fast. */
function isRetryable(error: SafeClientError): boolean {
  if (error.kind === 'network' || error.kind === 'rate-limit' || error.kind === 'timeout') {
    return true;
  }
  return error.kind === 'http' && typeof error.status === 'number' && error.status >= 500;
}

function toSafeClientError(cause: unknown): SafeClientError {
  if (cause instanceof SafeClientError) return cause;
  return new SafeClientError('network');
}

/** A single round-trip with a hard timeout. Returns the parsed JSON payload. */
async function fetchRawJsonOnce(
  url: string,
  options: {
    method: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<unknown> {
  const { method, headers, body, timeoutMs, signal } = options;
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();

  if (signal?.aborted) {
    clearTimeout(timer);
    throw new SafeClientError('aborted');
  }
  signal?.addEventListener('abort', forwardAbort, { once: true });

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Status and metrics requests never carry credentials.
      credentials: 'omit',
      signal: controller.signal,
    });
  } catch (cause) {
    if (signal?.aborted) {
      throw new SafeClientError('aborted');
    }
    if (timedOut || isAbortError(cause)) {
      throw new SafeClientError('timeout');
    }
    throw new SafeClientError('network');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }

  if (response.status === 429) {
    throw new SafeClientError('rate-limit', { status: 429 });
  }
  if (!response.ok) {
    throw new SafeClientError('http', { status: response.status });
  }

  try {
    return await response.json();
  } catch {
    throw new SafeClientError('malformed');
  }
}

/** Waits between retries, but bails immediately if the caller aborts. */
function waitBeforeRetry(
  attempt: number,
  retryBaseDelayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const delayMs = retryBaseDelayMs * 2 ** (attempt - 1);

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new SafeClientError('aborted'));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new SafeClientError('aborted'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** A round-trip with a bounded retry budget and exponential backoff. */
async function runRawWithRetries(
  url: string,
  options: {
    method: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs: number;
    maxAttempts: number;
    retryBaseDelayMs: number;
    signal?: AbortSignal;
  },
): Promise<unknown> {
  const { maxAttempts, retryBaseDelayMs, signal } = options;
  let lastError: SafeClientError | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fetchRawJsonOnce(url, options);
    } catch (cause) {
      const error = toSafeClientError(cause);

      if (!isRetryable(error) || attempt === maxAttempts) {
        throw error;
      }

      lastError = error;
      await waitBeforeRetry(attempt, retryBaseDelayMs, signal);
    }
  }

  throw lastError ?? new SafeClientError('network');
}

type NetworkOptions = {
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  maxAttempts: number;
  retryBaseDelayMs: number;
};

/**
 * Starts the shared network operation for one network key. The raw payload is
 * cached once it arrives when the starting caller opted into caching; every
 * subscriber validates it with its own validator.
 */
function startSharedFetch(
  networkKey: string,
  payloadKey: string,
  url: string,
  network: NetworkOptions,
  cacheTtlMs: number,
  register: boolean,
): SharedFetch {
  const controller = new AbortController();
  const payload = runRawWithRetries(url, { ...network, signal: controller.signal });
  const entry: SharedFetch = { payload, controller, subscribers: 0 };

  void payload.then(
    (raw) => {
      if (cacheTtlMs > 0) {
        cache.set(payloadKey, { raw, storedAt: Date.now() });
      }
      if (register && sharedFetches.get(networkKey) === entry) {
        sharedFetches.delete(networkKey);
      }
    },
    () => {
      if (register && sharedFetches.get(networkKey) === entry) {
        sharedFetches.delete(networkKey);
      }
    },
  );

  if (register) {
    sharedFetches.set(networkKey, entry);
  }
  return entry;
}

/** Validates a payload with one caller's validator; failures are 'malformed'. */
function validatePayload<T>(raw: unknown, validate: (payload: unknown) => T): T {
  try {
    return validate(raw);
  } catch (cause) {
    if (cause instanceof SafeClientError) throw cause;
    throw new SafeClientError('malformed');
  }
}

/**
 * Fetches JSON and validates it against a schema before returning it.
 *
 * A fresh cached entry is returned without a fetch. While offline, a stale
 * cached entry is returned instead of throwing. Concurrent calls whose
 * network operation is identical share one in-flight fetch, but each caller
 * validates the shared payload with its own validator and cancels
 * independently: aborting one caller never aborts the fetch for the others.
 * Failures are reported as `SafeClientError` with a privacy-safe message —
 * the URL and the raw response are never included.
 */
export async function requestJson<T>(
  url: string,
  validate: (payload: unknown) => T,
  options: SafeRequestOptions = {},
): Promise<SafeResponse<T>> {
  const {
    method = 'GET',
    headers,
    body,
    timeoutMs = SAFE_CLIENT_DEFAULT_TIMEOUT_MS,
    maxAttempts = SAFE_CLIENT_DEFAULT_MAX_ATTEMPTS,
    retryBaseDelayMs = SAFE_CLIENT_DEFAULT_RETRY_BASE_DELAY_MS,
    signal,
    cacheTtlMs = method === 'GET' ? SAFE_CLIENT_DEFAULT_CACHE_TTL_MS : 0,
    serveStaleOnError = false,
    dedupe = true,
  } = options;

  const payloadKey = payloadKeyFor(method, url, body, headers);
  const cached = cacheTtlMs > 0 ? cache.get(payloadKey) : undefined;
  const fresh = cached !== undefined && Date.now() - cached.storedAt < cacheTtlMs;

  if (fresh) {
    return { data: validatePayload(cached.raw, validate), stale: false, fromCache: true };
  }

  if (isOffline()) {
    if (cached !== undefined) {
      return { data: validatePayload(cached.raw, validate), stale: true, fromCache: true };
    }
    throw new SafeClientError('offline');
  }

  const networkKey = networkKeyFor(
    method,
    url,
    body,
    headers,
    timeoutMs,
    maxAttempts,
    retryBaseDelayMs,
  );
  const network: NetworkOptions = {
    method,
    headers,
    body,
    timeoutMs,
    maxAttempts,
    retryBaseDelayMs,
  };

  let entry: SharedFetch;
  if (dedupe) {
    const existing = sharedFetches.get(networkKey);
    entry = existing ?? startSharedFetch(networkKey, payloadKey, url, network, cacheTtlMs, true);
  } else {
    entry = startSharedFetch(networkKey, payloadKey, url, network, cacheTtlMs, false);
  }

  entry.subscribers += 1;
  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    entry.subscribers -= 1;
    // The shared fetch is aborted only when no subscriber is left waiting.
    if (entry.subscribers === 0) {
      entry.controller.abort();
    }
  };

  // This subscriber's own outcome: the shared raw payload, validated with
  // this caller's validator and subject to this caller's stale policy.
  const outcome: Promise<SafeResponse<T>> = entry.payload.then(
    (raw) => ({ data: validatePayload(raw, validate), stale: false, fromCache: false }),
    (error: unknown) => {
      if (serveStaleOnError && cached !== undefined) {
        try {
          return { data: validatePayload(cached.raw, validate), stale: true, fromCache: true };
        } catch {
          // The stale entry does not satisfy this caller's contract.
        }
      }
      throw error;
    },
  );

  if (signal === undefined) {
    void outcome.then(detach, detach);
    return outcome;
  }

  if (signal.aborted) {
    detach();
    throw new SafeClientError('aborted');
  }

  return new Promise<SafeResponse<T>>((resolve, reject) => {
    const onAbort = () => {
      detach();
      reject(new SafeClientError('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    outcome.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        detach();
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        detach();
        reject(error);
      },
    );
  });
}
