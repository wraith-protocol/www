import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRequestCache,
  requestCacheKey,
  requestJson,
  RequestError,
} from '../utils/requestClient';

function jsonResponse(payload: unknown, init: Record<string, unknown> = {}): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => payload,
    ...init,
  } as unknown as Response;
}

function parseNumber(payload: unknown): number {
  if (typeof payload !== 'number') throw new RequestError('malformed', 'expected a number');
  return payload;
}

function hangingFetch() {
  const fetchMock = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  clearRequestCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('schema validation', () => {
  it('rejects invalid JSON as malformed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(null, {
          json: async () => {
            throw new SyntaxError('bad json');
          },
        }),
      ),
    );

    await expect(requestJson({ url: '/api/data', parse: parseNumber })).rejects.toMatchObject({
      kind: 'malformed',
    });
  });

  it('rejects a payload that fails the schema as malformed without retrying', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ wrong: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(requestJson({ url: '/api/data', parse: parseNumber })).rejects.toMatchObject({
      kind: 'malformed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('timeouts and aborts', () => {
  it('bounds a hanging request with a timeout', async () => {
    vi.useFakeTimers();
    hangingFetch();

    const promise = requestJson({
      url: '/api/slow',
      parse: parseNumber,
      timeoutMs: 1_000,
      maxAttempts: 1,
    });
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'timeout' });

    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
  });

  it('rejects when the caller aborts', async () => {
    hangingFetch();
    const controller = new AbortController();

    const promise = requestJson({
      url: '/api/hang',
      parse: parseNumber,
      signal: controller.signal,
    });
    controller.abort();

    await expect(promise).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('does not cancel a shared request when one of two subscribers aborts', async () => {
    let resolveFetch: (value: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    const first = requestJson({
      url: '/api/shared',
      parse: parseNumber,
      signal: controller.signal,
    });
    const second = requestJson({ url: '/api/shared', parse: parseNumber });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(first).rejects.toMatchObject({ kind: 'aborted' });

    resolveFetch(jsonResponse(9));
    await expect(second).resolves.toBe(9);
  });
});

describe('rate limits and retries', () => {
  it('honors Retry-After and retries within the budget', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(null, {
            ok: false,
            status: 429,
            headers: { get: (name: string) => (name === 'retry-after' ? '1' : null) },
          });
        }
        return jsonResponse(7);
      }),
    );

    const promise = requestJson({ url: '/api/limited', parse: parseNumber });
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(promise).resolves.toBe(7);
    expect(calls).toBe(2);
  });

  it('surfaces the rate limit once the retry budget is spent', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(null, {
          ok: false,
          status: 429,
          headers: { get: (name: string) => (name === 'retry-after' ? '2' : null) },
        }),
      ),
    );

    const promise = requestJson({ url: '/api/limited', parse: parseNumber });
    const assertion = expect(promise).rejects.toMatchObject({
      kind: 'rate-limit',
      retryAfterMs: 2_000,
    });

    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('retries a 5xx response and then fails with the HTTP status', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => jsonResponse(null, { ok: false, status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const promise = requestJson({ url: '/api/flaky', parse: parseNumber });
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'http', status: 503 });

    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('cache freshness', () => {
  it('serves a fresh cache entry without fetching again', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(1));
    vi.stubGlobal('fetch', fetchMock);

    await requestJson({ url: '/api/cached', parse: parseNumber, cacheTtlMs: 10_000 });
    await requestJson({ url: '/api/cached', parse: parseNumber, cacheTtlMs: 10_000 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('serves stale data on failure only when allowed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(1))
      .mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    await requestJson({ url: '/api/stale', parse: parseNumber, cacheTtlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));

    await expect(
      requestJson({
        url: '/api/stale',
        parse: parseNumber,
        cacheTtlMs: 1,
        allowStaleOnError: true,
      }),
    ).resolves.toBe(1);

    await expect(
      requestJson({
        url: '/api/stale',
        parse: parseNumber,
        cacheTtlMs: 1,
        maxAttempts: 1,
      }),
    ).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('offline mode', () => {
  it('skips the network and reports offline when nothing is cached', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

    await expect(requestJson({ url: '/api/offline', parse: parseNumber })).rejects.toMatchObject({
      kind: 'offline',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serves cached data while offline when allowed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(5));
    vi.stubGlobal('fetch', fetchMock);

    await requestJson({ url: '/api/offline-cached', parse: parseNumber, cacheTtlMs: 60_000 });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

    await expect(
      requestJson({
        url: '/api/offline-cached',
        parse: parseNumber,
        cacheTtlMs: 60_000,
        allowStaleOnError: true,
      }),
    ).resolves.toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('concurrent subscribers', () => {
  it('deduplicates identical in-flight requests', async () => {
    let resolveFetch: (value: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = requestJson({ url: '/api/dedupe', parse: parseNumber });
    const second = requestJson({ url: '/api/dedupe', parse: parseNumber });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(jsonResponse(42));
    await expect(first).resolves.toBe(42);
    await expect(second).resolves.toBe(42);
  });
});

describe('privacy', () => {
  it('strips credentials, query, and hash from cache keys', () => {
    expect(requestCacheKey('https://user:secret@api.example.com/v1/status?token=abc#frag')).toBe(
      'https://api.example.com/v1/status',
    );
  });

  it('omits credentials and keeps the URL out of error messages', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse(null, { ok: false, status: 500 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const error = await requestJson({
      url: 'https://user:secret@api.example.com/v1/status?token=abc',
      parse: parseNumber,
      maxAttempts: 1,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(RequestError);
    expect((error as RequestError).message).not.toContain('secret');
    expect((error as RequestError).message).not.toContain('token');
    expect(error).not.toHaveProperty('url');
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).credentials).toBe('omit');
  });
});
