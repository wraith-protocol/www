import { useCallback, useEffect, useRef, useState } from 'react';
import { getPoller, type PollResult, type Poller } from '../utils/poller';

/**
 * Subscribes to the shared visibility-aware poller for `key`.
 *
 * Every component using the same key shares one fetch loop, so mounting the
 * footer badge and the status page together still produces a single poll.
 */
export function usePolledResource<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
  enabled = true,
): PollResult<T> & { refresh: () => void } {
  const loadRef = useRef(load);
  loadRef.current = load;
  const pollerRef = useRef<Poller<T> | null>(null);

  const [result, setResult] = useState<PollResult<T>>({
    data: null,
    error: null,
    loading: enabled,
    updatedAt: null,
  });

  useEffect(() => {
    if (!enabled) {
      setResult({ data: null, error: null, loading: false, updatedAt: null });
      return;
    }

    const poller = getPoller<T>(key, {
      intervalMs,
      load: (signal) => loadRef.current(signal),
    });
    pollerRef.current = poller;

    return poller.subscribe(setResult);
  }, [key, intervalMs, enabled]);

  const refresh = useCallback(() => {
    pollerRef.current?.refresh();
  }, []);

  return { ...result, refresh };
}
