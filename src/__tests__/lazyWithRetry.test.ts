import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retryImport } from '../utils/lazyWithRetry';

const chunkError = () => new TypeError('Failed to fetch dynamically imported module: /assets/x.js');

describe('retryImport', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves on the first attempt without waiting', async () => {
    const factory = vi.fn().mockResolvedValue('module');

    await expect(retryImport(factory)).resolves.toBe('module');
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('recovers when the import fails once and then resolves', async () => {
    const factory = vi.fn().mockRejectedValueOnce(chunkError()).mockResolvedValueOnce('module');

    const result = retryImport(factory);
    expect(factory).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(499);
    expect(factory).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('module');
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('waits 500 ms and then 1500 ms by default and gives up after 2 retries', async () => {
    const error = chunkError();
    const factory = vi.fn().mockRejectedValue(error);

    const result = retryImport(factory);
    const settled = result.catch((reason: unknown) => reason);

    await vi.advanceTimersByTimeAsync(500);
    expect(factory).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1499);
    expect(factory).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe(error);
    expect(factory).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it('honours a custom retry count and delay', async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());

    const settled = retryImport(factory, { retries: 1, delayMs: 10 }).catch(() => 'rejected');
    await vi.advanceTimersByTimeAsync(10);

    expect(await settled).toBe('rejected');
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('never retries forever, even with an unbounded retry count', async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());

    const settled = retryImport(factory, { retries: Infinity, delayMs: 0 }).catch(() => 'rejected');
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await settled).toBe('rejected');
    expect(factory).toHaveBeenCalledTimes(6);
  });

  it('caps a very large retry count', async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());

    const settled = retryImport(factory, { retries: 1_000, delayMs: 0 }).catch(() => 'rejected');
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await settled).toBe('rejected');
    expect(factory).toHaveBeenCalledTimes(6);
  });

  it('treats a negative retry count as no retries', async () => {
    const factory = vi.fn().mockRejectedValue(chunkError());

    const settled = retryImport(factory, { retries: -1 }).catch(() => 'rejected');
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await settled).toBe('rejected');
    expect(factory).toHaveBeenCalledTimes(1);
  });
});
