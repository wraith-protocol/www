import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPoller, resetPollers, type PollResult } from '../utils/poller';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  resetPollers();
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
});

afterEach(() => {
  resetPollers();
  vi.useRealTimers();
});

describe('visibility-aware polling', () => {
  it('polls only while subscribed', async () => {
    const load = vi.fn(async () => 1);
    const poller = getPoller('poll-stop', { intervalMs: 1_000, load });

    const unsubscribe = poller.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(load).toHaveBeenCalledTimes(4);

    unsubscribe();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('shares one loop between subscribers of the same key', async () => {
    const load = vi.fn(async () => 1);
    const poller = getPoller('poll-shared', { intervalMs: 1_000, load });

    const first = poller.subscribe(() => {});
    const second = poller.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);

    expect(load).toHaveBeenCalledTimes(1);

    first();
    second();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not poll while the tab is hidden', async () => {
    setVisibility('hidden');
    const load = vi.fn(async () => 1);
    const poller = getPoller('poll-hidden', { intervalMs: 1_000, load });

    poller.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(5_000);

    expect(load).not.toHaveBeenCalled();
  });

  it('resumes with a single fetch after the tab becomes visible again', async () => {
    const load = vi.fn(async () => 1);
    const poller = getPoller('poll-resume', { intervalMs: 1_000, load });

    poller.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(2);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(2);

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('publishes loaded data to subscribers', async () => {
    const poller = getPoller('poll-state', { intervalMs: 1_000, load: async () => 7 });
    const states: PollResult<number>[] = [];

    poller.subscribe((state) => states.push(state));
    await vi.advanceTimersByTimeAsync(0);

    expect(states.at(-1)).toMatchObject({ data: 7, error: null, loading: false });
  });

  it('aborts an in-flight request when the last subscriber leaves', async () => {
    const signals: AbortSignal[] = [];
    const load = vi.fn(
      (signal: AbortSignal) =>
        new Promise<number>((_resolve, reject) => {
          signals.push(signal);
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
    );
    const poller = getPoller('poll-abort', { intervalMs: 1_000, load });

    const unsubscribe = poller.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    unsubscribe();
    expect(signals[0]?.aborted).toBe(true);
  });
});
