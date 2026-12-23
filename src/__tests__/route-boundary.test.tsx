import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentType } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import pt from '../i18n/pt.json';
import App from '../App';
import RouteBoundary, {
  AUTO_RELOAD_STORAGE_PREFIX,
  AUTO_RELOAD_WINDOW_MS,
  ROUTE_BOUNDARY_MIN_HEIGHT,
  claimAutoReload,
  isChunkLoadError,
} from '../components/RouteBoundary';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const failures = vi.hoisted(() => ({ compare: false, faq: false }));

vi.mock('../components/Compare', () => ({
  default: function MockCompare() {
    if (failures.compare) throw new Error('Compare section crashed');
    return (
      <section>
        <h2>Compare section</h2>
      </section>
    );
  },
}));

vi.mock('../pages/Faq', () => ({
  default: function MockFaq() {
    if (failures.faq) throw new Error('FAQ page crashed');
    return <h1>FAQ</h1>;
  },
}));

type LazyModule = { default: ComponentType };

const text = en.routeBoundary;
const RELOAD_KEY = `${AUTO_RELOAD_STORAGE_PREFIX}/`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Content() {
  return <p>Loaded content</p>;
}

const chunkError = () =>
  new TypeError('Failed to fetch dynamically imported module: https://usewraith.xyz/assets/x.js');

const originalLocation = Object.getOwnPropertyDescriptor(window, 'location')!;

/** Replaces window.location with a stub whose reload is a vi.fn(). */
function stubLocation(pathname = '/') {
  const reload = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, pathname, href: `http://localhost${pathname}`, reload },
  });
  return reload;
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
}

beforeEach(() => {
  sessionStorage.clear();
  failures.compare = false;
  failures.faq = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(window, 'location', originalLocation);
  delete (navigator as { onLine?: boolean }).onLine;
  sessionStorage.clear();
  await i18n.changeLanguage('en');
});

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: /assets/a.js',
    'Importing a module script failed.',
    'error loading dynamically imported module: /assets/a.js',
    'ChunkLoadError: Loading chunk 42 failed.',
  ])('recognises "%s"', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('recognises an error named ChunkLoadError', () => {
    const error = new Error('Loading failed');
    error.name = 'ChunkLoadError';
    expect(isChunkLoadError(error)).toBe(true);
  });

  it('ignores other errors', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe('claimAutoReload', () => {
  it('allows one reload per path inside the window and again after it expires', () => {
    const now = 1_000_000;
    expect(claimAutoReload('/', now)).toBe(true);
    expect(sessionStorage.getItem(RELOAD_KEY)).toBe(String(now));
    expect(claimAutoReload('/', now + AUTO_RELOAD_WINDOW_MS - 1)).toBe(false);
    expect(claimAutoReload('/faq', now)).toBe(true);
    expect(claimAutoReload('/', now + AUTO_RELOAD_WINDOW_MS)).toBe(true);
  });

  it('refuses when sessionStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(claimAutoReload('/')).toBe(false);
  });

  it('refuses when sessionStorage cannot be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    expect(claimAutoReload('/')).toBe(false);
  });

  it('refuses when sessionStorage is missing', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', { configurable: true, value: undefined });
    try {
      expect(claimAutoReload('/')).toBe(false);
    } finally {
      if (descriptor) Object.defineProperty(window, 'sessionStorage', descriptor);
    }
  });
});

describe('RouteBoundary', () => {
  it('shows a height-reserving status while a slow import loads, then the content', async () => {
    const pending = deferred<LazyModule>();
    const Slow = lazyWithRetry(() => pending.promise);

    render(
      <RouteBoundary variant="section">
        <Slow />
      </RouteBoundary>,
    );

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveStyle({ minHeight: ROUTE_BOUNDARY_MIN_HEIGHT.section });
    expect(status).toHaveTextContent(text.loading);
    expect(screen.queryByText('Loaded content')).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve({ default: Content });
    });

    expect(screen.getByText('Loaded content')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('reserves the height of each variant and accepts an explicit minHeight', () => {
    const never = () => new Promise<LazyModule>(() => {});
    const Page = lazyWithRetry(never);
    const Footer = lazyWithRetry(never);
    const Custom = lazyWithRetry(never);

    render(
      <>
        <RouteBoundary variant="page">
          <Page />
        </RouteBoundary>
        <RouteBoundary variant="footer">
          <Footer />
        </RouteBoundary>
        <RouteBoundary minHeight="200px">
          <Custom />
        </RouteBoundary>
      </>,
    );

    const [page, footer, custom] = screen.getAllByRole('status');
    expect(page).toHaveStyle({ minHeight: ROUTE_BOUNDARY_MIN_HEIGHT.page });
    expect(footer).toHaveStyle({ minHeight: ROUTE_BOUNDARY_MIN_HEIGHT.footer });
    expect(custom).toHaveStyle({ minHeight: '200px' });
  });

  it('reloads once on a chunk failure, then shows the reload button without looping', async () => {
    vi.useFakeTimers();
    const reload = stubLocation('/');
    const markerAtReload: Array<string | null> = [];
    reload.mockImplementation(() => markerAtReload.push(sessionStorage.getItem(RELOAD_KEY)));
    const factory = vi.fn(() => Promise.reject(chunkError()));

    const First = lazyWithRetry(factory);
    render(
      <RouteBoundary>
        <First />
      </RouteBoundary>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(factory).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(markerAtReload).toHaveLength(1);
    expect(markerAtReload[0]).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(text.reloading);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // The reloaded page still cannot fetch the chunk in the same session.
    cleanup();
    const Second = lazyWithRetry(factory);
    render(
      <RouteBoundary>
        <Second />
      </RouteBoundary>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(reload).toHaveBeenCalledTimes(1);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(text.newVersionTitle)).toBeInTheDocument();
    expect(within(alert).getByText(text.newVersionBody)).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: text.reload }));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('recovers from a transient import failure without an error or a reload', async () => {
    vi.useFakeTimers();
    const reload = stubLocation('/');
    const factory = vi
      .fn<() => Promise<LazyModule>>()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValueOnce({ default: Content });
    const Flaky = lazyWithRetry(factory);

    render(
      <RouteBoundary>
        <Flaky />
      </RouteBoundary>,
    );
    expect(screen.getByRole('status')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(screen.getByText('Loaded content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBeNull();
  });

  it('never reloads by itself for an error that is not a chunk failure', async () => {
    const reload = stubLocation('/');
    const Broken = lazyWithRetry(() => Promise.reject(new Error('Unexpected token')), {
      retries: 0,
    });

    render(
      <RouteBoundary>
        <Broken />
      </RouteBoundary>,
    );

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(text.errorTitle)).toBeInTheDocument();
    expect(within(alert).getByText(text.errorBody)).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: text.reload })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBeNull();
  });

  it('also catches a component that throws while rendering', async () => {
    const reload = stubLocation('/');
    function Throws(): never {
      throw new Error('render failure');
    }

    render(
      <RouteBoundary>
        <Throws />
      </RouteBoundary>,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(text.errorTitle);
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows the offline message and does not reload while offline', async () => {
    const reload = stubLocation('/');
    setOnline(false);
    const Missing = lazyWithRetry(() => Promise.reject(chunkError()), { retries: 0 });

    render(
      <RouteBoundary>
        <Missing />
      </RouteBoundary>,
    );

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(text.offlineTitle)).toBeInTheDocument();
    expect(within(alert).getByText(text.offlineBody)).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: text.reload })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBeNull();
  });

  it('shows the button and does not reload when sessionStorage throws', async () => {
    const reload = stubLocation('/');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const Missing = lazyWithRetry(() => Promise.reject(chunkError()), { retries: 0 });

    render(
      <div>
        <p>Rest of the page</p>
        <RouteBoundary>
          <Missing />
        </RouteBoundary>
      </div>,
    );

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: text.reload })).toBeInTheDocument();
    expect(screen.getByText('Rest of the page')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('lets keyboard users reach the reload button with Tab and press it with Enter', async () => {
    const reload = stubLocation('/');
    const user = userEvent.setup();
    const Broken = lazyWithRetry(() => Promise.reject(new Error('boom')), { retries: 0 });

    render(
      <RouteBoundary>
        <Broken />
      </RouteBoundary>,
    );

    const button = await screen.findByRole('button', { name: text.reload });
    await user.tab();
    expect(button).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('animates the placeholder only when reduced motion is not requested', () => {
    const never = () => new Promise<LazyModule>(() => {});
    const Animated = lazyWithRetry(never);

    const { unmount } = render(
      <RouteBoundary>
        <Animated />
      </RouteBoundary>,
    );
    const animated = screen.getByRole('status');
    expect(animated).toHaveAttribute('data-motion', 'full');
    expect(animated.querySelector('.motion-safe\\:animate-pulse')).not.toBeNull();
    unmount();

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      const Still = lazyWithRetry(never);
      render(
        <RouteBoundary>
          <Still />
        </RouteBoundary>,
      );
      const still = screen.getByRole('status');
      expect(still).toHaveAttribute('data-motion', 'reduced');
      expect(still.innerHTML).not.toMatch(/animate-/);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('resets after navigating away from a route that failed', async () => {
    stubLocation('/broken');
    const user = userEvent.setup();
    const Broken = lazyWithRetry(() => Promise.reject(new Error('broken page')), { retries: 0 });

    function Shell() {
      const { pathname } = useLocation();
      return (
        <>
          <nav>
            <Link to="/working">Working</Link>
          </nav>
          <RouteBoundary variant="page" resetKey={pathname}>
            <Routes>
              <Route path="/broken" element={<Broken />} />
              <Route path="/working" element={<h1>Working page</h1>} />
            </Routes>
          </RouteBoundary>
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Shell />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Working' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Working page' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders its texts in Spanish', async () => {
    await i18n.changeLanguage('es');
    const Never = lazyWithRetry(() => new Promise<LazyModule>(() => {}));
    const Broken = lazyWithRetry(() => Promise.reject(new Error('boom')), { retries: 0 });

    render(
      <>
        <RouteBoundary>
          <Never />
        </RouteBoundary>
        <RouteBoundary>
          <Broken />
        </RouteBoundary>
      </>,
    );

    expect(screen.getAllByRole('status')[0]).toHaveTextContent(es.routeBoundary.loading);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(es.routeBoundary.errorTitle)).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: 'Recargar la página' })).toBeInTheDocument();
  });

  it('has the same routeBoundary keys in every locale', () => {
    const keys = Object.keys(en.routeBoundary).sort();
    expect(Object.keys(es.routeBoundary).sort()).toEqual(keys);
    expect(Object.keys(pt.routeBoundary).sort()).toEqual(keys);
    expect(keys).toEqual(
      expect.arrayContaining([
        'loading',
        'errorTitle',
        'offlineTitle',
        'newVersionTitle',
        'reload',
      ]),
    );
  });
});

// The whole App pulls in every lazy chunk, which is slow on a cold or busy runner.
const APP_WAIT = { timeout: 10_000 };

describe('App boundaries', () => {
  it('keeps the header and the other homepage sections when one section fails', async () => {
    failures.compare = true;
    window.history.replaceState({}, '', '/');

    render(<App />);

    expect(await screen.findByRole('contentinfo', {}, APP_WAIT)).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: en.architecture.heading }, APP_WAIT),
    ).toBeVisible();
    expect(await screen.findByRole('heading', { name: en.cta.heading }, APP_WAIT)).toBeVisible();

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveAttribute('data-variant', 'section');
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Compare section' })).not.toBeInTheDocument();
  }, 30_000);

  it('shows the new page after navigating away from a page that failed', async () => {
    failures.faq = true;
    window.history.replaceState({}, '', '/faq');

    render(<App />);

    const alert = await screen.findByRole('alert', {}, APP_WAIT);
    expect(alert).toHaveAttribute('data-variant', 'page');

    act(() => {
      window.history.pushState({}, '', '/privacy');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' }, APP_WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  }, 30_000);
});
