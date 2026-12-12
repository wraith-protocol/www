/**
 * Visibility-aware shared polling.
 *
 * One poller exists per key. It starts only when the first subscriber arrives,
 * pauses while the document is hidden, and resumes with a single immediate
 * fetch (no catch-up burst) when the tab becomes visible again. When the last
 * subscriber leaves, the timer stops and any in-flight request is aborted.
 */

import { RequestError } from './requestClient';

export type PollResult<T> = {
  data: T | null;
  error: RequestError | null;
  loading: boolean;
  updatedAt: number | null;
};

export type PollListener<T> = (result: PollResult<T>) => void;

export type PollOptions<T> = {
  intervalMs: number;
  load: (signal: AbortSignal) => Promise<T>;
};

export type Poller<T> = {
  subscribe: (listener: PollListener<T>) => () => void;
  refresh: () => void;
  getState: () => PollResult<T>;
};

type PollerRegistry = {
  poller: Poller<unknown>;
  dispose: () => void;
};

const registry = new Map<string, PollerRegistry>();

export function getPoller<T>(key: string, options: PollOptions<T>): Poller<T> {
  const existing = registry.get(key);
  if (existing) return existing.poller as Poller<T>;

  const created = createPoller(key, options);
  registry.set(key, {
    poller: created.poller as Poller<unknown>,
    dispose: created.dispose,
  });
  return created.poller;
}

/** Stops every poller. Intended for tests. */
export function resetPollers(): void {
  for (const entry of registry.values()) entry.dispose();
  registry.clear();
}

function createPoller<T>(key: string, options: PollOptions<T>) {
  const listeners = new Set<PollListener<T>>();
  let state: PollResult<T> = { data: null, error: null, loading: false, updatedAt: null };
  let timer: ReturnType<typeof setInterval> | null = null;
  let controller: AbortController | null = null;
  let disposed = false;

  const hasDocument = typeof document !== 'undefined';
  const isVisible = () => !hasDocument || document.visibilityState !== 'hidden';

  const emit = () => {
    for (const listener of listeners) listener(state);
  };

  const update = (patch: Partial<PollResult<T>>) => {
    state = { ...state, ...patch };
    emit();
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const startTimer = () => {
    clearTimer();
    if (disposed || !isVisible()) return;
    timer = setInterval(() => {
      void run();
    }, options.intervalMs);
  };

  const run = async () => {
    if (disposed || !isVisible() || state.loading) return;

    const current = new AbortController();
    controller = current;
    update({ loading: true });

    try {
      const data = await options.load(current.signal);
      if (disposed || current.signal.aborted) return;
      update({ data, error: null, loading: false, updatedAt: Date.now() });
    } catch (cause) {
      if (disposed) return;
      if (current.signal.aborted) {
        update({ loading: false });
        return;
      }
      const error =
        cause instanceof RequestError ? cause : new RequestError('network', 'Request failed');
      update({ error, loading: false });
    }
  };

  const onVisibilityChange = () => {
    if (isVisible()) {
      void run();
      startTimer();
    } else {
      clearTimer();
    }
  };

  const dispose = () => {
    disposed = true;
    clearTimer();
    controller?.abort();
    controller = null;
    if (hasDocument) document.removeEventListener('visibilitychange', onVisibilityChange);
  };

  const poller: Poller<T> = {
    subscribe(listener) {
      listeners.add(listener);
      listener(state);

      if (listeners.size === 1 && !disposed) {
        if (hasDocument) document.addEventListener('visibilitychange', onVisibilityChange);
        void run();
        startTimer();
      }

      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          dispose();
          registry.delete(key);
        }
      };
    },
    refresh() {
      void run();
    },
    getState() {
      return state;
    },
  };

  return { poller, dispose };
}
