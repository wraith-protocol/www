import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiClient, invalidateApiCache, subscribeToStatus } from '../apiClient';

const statusPayload = {
  components: [
    { id: '1', name: 'Stellar', status: 'operational', uptime90Days: [1], latencyMs: 10 },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('apiClient', () => {
  beforeEach(() => {
    invalidateApiCache();
    vi.stubEnv('VITE_STATUS_API_URL', 'https://example.test/status');
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://example.test/uptime');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns validated status data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(statusPayload)));
    await expect(apiClient.getStatus()).resolves.toEqual(statusPayload);
  });

  it('rejects malformed payloads with a typed parse error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ nope: true })));
    await expect(apiClient.getStatus()).rejects.toMatchObject({
      name: 'ApiError',
      kind: 'parse',
      retryable: false,
    });
  });

  it('does not retry 4xx except 429', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 404));
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiClient.getStatus()).rejects.toMatchObject({ kind: 'http', status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries 429 and 5xx with backoff, max 3 attempts', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 429))
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse(statusPayload));
    vi.stubGlobal('fetch', fetchMock);
    const promise = apiClient.getStatus();
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(statusPayload);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('times out after 8s by default', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      ),
    );
    const promise = apiClient.getStatus();
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'timeout', retryable: true });
    await vi.runAllTimersAsync();
    await assertion;
  });

  it('honours caller abort', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
    );
    const promise = apiClient.getStatus({ signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ kind: 'aborted', retryable: false });
  });

  it('dedupes identical in-flight requests and caches for 30s', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(statusPayload));
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([apiClient.getStatus(), apiClient.getStatus()]);
    expect(a).toEqual(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await apiClient.getStatus();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    invalidateApiCache();
    await apiClient.getStatus();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('validates uptime payloads', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ uptimePercent: 99.9 })));
    await expect(apiClient.getUptime()).resolves.toEqual({ uptimePercent: '99.9' });
  });

  it('bounds a stalled response body with the timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        } as Response),
      ),
    );
    const promise = apiClient.getStatus();
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'timeout' });
    await vi.runAllTimersAsync();
    await assertion;
  });

  it('one deduped subscriber aborting does not cancel the other', async () => {
    let resolveFetch: (value: Response) => void = () => undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const first = apiClient.getStatus({ signal: controller.signal });
    const second = apiClient.getStatus();
    controller.abort();
    await expect(first).rejects.toMatchObject({ kind: 'aborted' });
    resolveFetch(jsonResponse(statusPayload));
    await expect(second).resolves.toEqual(statusPayload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('derives footer summary from status components', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(statusPayload)));
    await expect(apiClient.getStatusSummary()).resolves.toEqual({
      label: 'All systems normal',
      tone: 'green',
    });
  });

  it('footer summary rejects when no endpoint configured', async () => {
    vi.stubEnv('VITE_STATUS_API_URL', '');
    vi.stubEnv('VITE_API_BASE_URL', '');
    await expect(apiClient.getStatusSummary()).rejects.toMatchObject({ kind: 'network' });
  });

  it('footer summary shares the status request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(statusPayload));
    vi.stubGlobal('fetch', fetchMock);
    await Promise.all([apiClient.getStatus(), apiClient.getStatusSummary()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects incomplete component fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ components: [{ name: 'Stellar' }] })),
    );
    await expect(apiClient.getStatus()).rejects.toMatchObject({ kind: 'parse' });
  });

  it('postJson sends JSON-RPC body through the shared client', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ result: { ok: true } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiClient.postJson('https://rpc.example', { jsonrpc: '2.0', method: 'getHealth' }, (b) => b),
    ).resolves.toEqual({ result: { ok: true } });
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
  });

  it('strips extra provider fields from initial and cached status', async () => {
    const payload = {
      components: [{ ...statusPayload.components[0], sentinel: 'secret' }],
      sentinel: 'secret',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(payload)));
    const first = await apiClient.getStatus();
    const cached = await apiClient.getStatus();
    expect(first).toEqual(statusPayload);
    expect(cached).toEqual(statusPayload);
    expect(JSON.stringify(cached)).not.toContain('sentinel');
  });

  it('rejects malformed uptime values', async () => {
    for (const uptimePercent of [true, { value: 99 }, [99], 'abc', '']) {
      invalidateApiCache();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ uptimePercent })));
      await expect(apiClient.getUptime()).rejects.toMatchObject({ kind: 'parse' });
    }
  });

  it('shared polling refreshes once on resume for staggered subscribers', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(statusPayload));
    vi.stubGlobal('fetch', fetchMock);
    let visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    const first = vi.fn();
    const second = vi.fn();
    const unsubFirst = subscribeToStatus(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    const unsubSecond = subscribeToStatus(second);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    unsubFirst();
    unsubSecond();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(['unsubscribe', 'hidden', 'offline'] as const)(
    'stops poll retries on %s during backoff',
    async (action) => {
      vi.useFakeTimers();
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 503));
      vi.stubGlobal('fetch', fetchMock);
      let visibility = 'visible';
      let online = true;
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibility,
      });
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        get: () => online,
      });
      const unsubscribe = subscribeToStatus(vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      if (action === 'unsubscribe') unsubscribe();
      if (action === 'hidden') {
        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
      }
      if (action === 'offline') {
        online = false;
        window.dispatchEvent(new Event('offline'));
      }
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      if (action !== 'unsubscribe') unsubscribe();
    },
  );

  it('ApiError retryable flags distinguish failure kinds', () => {
    expect(new ApiError('network', 'x').retryable).toBe(true);
    expect(new ApiError('http', 'x', { status: 429 }).retryable).toBe(true);
    expect(new ApiError('http', 'x', { status: 400 }).retryable).toBe(false);
    expect(new ApiError('parse', 'x').retryable).toBe(false);
  });
});
