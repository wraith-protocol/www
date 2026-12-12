import { Suspense, lazy, useState, type ReactElement } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { RouteErrorBoundary, RouteLoading, SectionLoading } from '../components/RouteBoundary';
import {
  RETRY_COOLDOWN_MS,
  canAutoReload,
  isChunkLoadError,
  markAutoReload,
} from '../utils/chunkRecovery';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function chunkError(name = 'Page'): Error {
  return new Error(
    `Failed to fetch dynamically imported module: https://usewraith.xyz/assets/${name}-abc123.js`,
  );
}

function setOnline(value: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value });
}

let consoleError: MockInstance;

beforeEach(() => {
  window.sessionStorage.clear();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  setOnline(true);
  window.sessionStorage.clear();
});

describe('RouteLoading', () => {
  it('keeps a stable loading state while a chunk is slow and swaps it when the chunk arrives', async () => {
    const pending = deferred<{ default: () => ReactElement }>();
    const Slow = lazy(() => pending.promise);

    render(
      <Suspense fallback={<RouteLoading label="Loading page" />}>
        <Slow />
      </Suspense>,
    );

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Loading page');
    expect(status.className).toContain('min-h-[70vh]');

    await act(async () => {
      pending.resolve({ default: () => <p>Chunk ready</p> });
    });

    expect(await screen.findByText('Chunk ready')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('reserves space and only animates skeletons when motion is allowed', () => {
    render(<SectionLoading label="Loading section" />);

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading section');

    const animated = status.querySelectorAll('[class*="animate-pulse"]');
    expect(animated.length).toBeGreaterThan(0);
    animated.forEach((node) => {
      expect(node).toHaveClass('motion-safe:animate-pulse');
      expect(node.className.split(/\s+/)).not.toContain('animate-pulse');
    });
  });
});

describe('RouteErrorBoundary', () => {
  it('auto-reloads at most once for a failed chunk and then relies on the manual action', async () => {
    const Failed = lazy(() => Promise.reject(chunkError('Broken')));
    const reload = vi.fn();

    const { unmount } = render(
      <RouteErrorBoundary resetKey="/broken" reload={reload}>
        <Suspense fallback={<RouteLoading />}>
          <Failed />
        </Suspense>
      </RouteErrorBoundary>,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    unmount();

    render(
      <RouteErrorBoundary resetKey="/broken" reload={reload}>
        <Suspense fallback={<RouteLoading />}>
          <Failed />
        </Suspense>
      </RouteErrorBoundary>,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('recovers when navigating from a failed version to a working one', async () => {
    const user = userEvent.setup();
    const Failed = lazy(() => Promise.reject(chunkError('V1')));
    const Healthy = lazy(() => Promise.resolve({ default: () => <p>Version two</p> }));

    function Harness() {
      const [version, setVersion] = useState<'v1' | 'v2'>('v1');
      return (
        <div>
          <button type="button" onClick={() => setVersion('v2')}>
            Switch version
          </button>
          <RouteErrorBoundary resetKey={version} reload={() => {}}>
            <Suspense fallback={<RouteLoading />}>
              {version === 'v1' ? <Failed /> : <Healthy />}
            </Suspense>
          </RouteErrorBoundary>
        </div>
      );
    }

    render(<Harness />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch version' }));

    expect(await screen.findByText('Version two')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('focuses the error heading and exposes the recovery controls to the keyboard', async () => {
    markAutoReload('/');
    const user = userEvent.setup();
    const reload = vi.fn();
    const Failed = lazy(() => Promise.reject(chunkError('Keyboard')));

    render(
      <RouteErrorBoundary resetKey="/" reload={reload}>
        <Suspense fallback={<RouteLoading />}>
          <Failed />
        </Suspense>
      </RouteErrorBoundary>,
    );

    const heading = await screen.findByRole('heading', { name: 'This page could not be loaded' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(reload).not.toHaveBeenCalled();

    await user.tab();
    expect(screen.getByRole('button', { name: 'Reload page' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('skips the automatic reload while offline and explains the recovery path', async () => {
    setOnline(false);
    const reload = vi.fn();
    const Failed = lazy(() => Promise.reject(chunkError('Offline')));

    render(
      <RouteErrorBoundary resetKey="/offline" reload={reload}>
        <Suspense fallback={<RouteLoading />}>
          <Failed />
        </Suspense>
      </RouteErrorBoundary>,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/appear to be offline/i)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reload).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByText(/appear to be offline/i)).not.toBeInTheDocument();
  });
});

describe('chunkRecovery', () => {
  it('allows one automatic reload per route inside the cooldown window', () => {
    expect(canAutoReload('/chains', 1_000)).toBe(true);
    markAutoReload('/chains', 1_000);
    expect(canAutoReload('/chains', 1_000 + RETRY_COOLDOWN_MS - 1)).toBe(false);
    expect(canAutoReload('/chains', 1_000 + RETRY_COOLDOWN_MS + 1)).toBe(true);
    expect(canAutoReload('/blog', 2_000)).toBe(true);
  });

  it('detects chunk load failures but not ordinary render errors', () => {
    expect(isChunkLoadError(chunkError())).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
    const named = new Error('boom');
    named.name = 'ChunkLoadError';
    expect(isChunkLoadError(named)).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('not an error')).toBe(false);
  });
});
