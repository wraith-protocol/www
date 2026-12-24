import {
  Component,
  Suspense,
  useState,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

export type RouteBoundaryVariant = 'section' | 'page' | 'footer';

/** Height reserved while a chunk loads, so the page does not jump when it arrives. */
export const ROUTE_BOUNDARY_MIN_HEIGHT: Record<RouteBoundaryVariant, string> = {
  section: '480px',
  page: '100vh',
  footer: '320px',
};

/** sessionStorage key prefix for the one-shot automatic reload marker. */
export const AUTO_RELOAD_STORAGE_PREFIX = 'wraith:route-boundary:auto-reload:';

/** A route reloads by itself at most once in this window. */
export const AUTO_RELOAD_WINDOW_MS = 10 * 60 * 1000;

const CHUNK_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /ChunkLoadError/i,
  /Loading chunk [\w-]+ failed/i,
];

/** True when the error comes from a lazy chunk that could not be fetched. */
export function isChunkLoadError(error: unknown): boolean {
  if (typeof error === 'string') return CHUNK_ERROR_PATTERNS.some((re) => re.test(error));
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  const text = [name, message].filter((part) => typeof part === 'string').join(' ');
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(text));
}

/**
 * Records an automatic reload for `path` and returns true only when the page
 * may reload now: no reload happened for this path in the last
 * AUTO_RELOAD_WINDOW_MS, and the marker was written before reloading. Any
 * storage failure returns false, so the page can never enter a reload loop.
 */
export function claimAutoReload(path: string, now: number = Date.now()): boolean {
  try {
    const storage = window.sessionStorage;
    if (!storage) return false;
    const key = `${AUTO_RELOAD_STORAGE_PREFIX}${path}`;
    const previous = Number(storage.getItem(key));
    if (Number.isFinite(previous) && previous > 0 && now - previous < AUTO_RELOAD_WINDOW_MS) {
      return false;
    }
    const stamp = String(now);
    storage.setItem(key, stamp);
    return storage.getItem(key) === stamp;
  } catch {
    return false;
  }
}

function reloadPage(): void {
  window.location.reload();
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function subscribeToConnection(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

function useOffline(): boolean {
  return useSyncExternalStore(subscribeToConnection, isOffline, () => false);
}

function usePrefersReducedMotion(): boolean {
  const [reduced] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  return reduced;
}

function RouteBoundaryLoading({
  variant,
  minHeight,
  reloading = false,
}: {
  variant: RouteBoundaryVariant;
  minHeight: string | number;
  reloading?: boolean;
}) {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const label = reloading ? t('routeBoundary.reloading') : t('routeBoundary.loading');

  return (
    <div
      role="status"
      aria-live="polite"
      data-route-boundary="loading"
      data-variant={variant}
      data-motion={reducedMotion ? 'reduced' : 'full'}
      style={{ minHeight }}
      className="flex w-full items-center justify-center bg-surface"
    >
      <span
        aria-hidden="true"
        className={
          reducedMotion
            ? 'block h-px w-24 bg-outline-variant'
            : 'block h-px w-24 bg-outline-variant motion-safe:animate-pulse'
        }
      />
      <span className="sr-only">{label}</span>
    </div>
  );
}

function RouteBoundaryError({
  variant,
  minHeight,
  error,
  onReload,
}: {
  variant: RouteBoundaryVariant;
  minHeight: string | number;
  error: unknown;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const offline = useOffline();
  const kind = offline ? 'offline' : isChunkLoadError(error) ? 'newVersion' : 'error';

  return (
    <div
      role="alert"
      data-route-boundary="error"
      data-variant={variant}
      data-error-kind={kind}
      style={{ minHeight }}
      className="flex w-full items-center justify-center border-y border-outline-variant bg-surface-container px-6 py-16 md:px-12"
    >
      <div className="flex max-w-xl flex-col items-start gap-4">
        <p className="font-heading text-[18px] font-semibold text-on-surface">
          {t(`routeBoundary.${kind}Title`)}
        </p>
        <p className="font-body text-[14px] leading-[1.7] text-on-surface-variant">
          {t(`routeBoundary.${kind}Body`)}
        </p>
        <button
          type="button"
          onClick={onReload}
          className="flex h-11 items-center justify-center bg-primary px-6 font-heading text-[12px] font-semibold uppercase tracking-[1.5px] text-surface transition-[filter] duration-150 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          {t('routeBoundary.reload')}
        </button>
      </div>
    </div>
  );
}

interface CatcherProps {
  variant: RouteBoundaryVariant;
  minHeight: string | number;
  resetKey?: unknown;
  reload: () => void;
  children: ReactNode;
}

interface CatcherState {
  error: unknown;
  hasError: boolean;
  /** False until componentDidCatch decides whether to reload by itself. */
  decided: boolean;
  autoReloading: boolean;
  resetKey: unknown;
}

class RouteErrorCatcher extends Component<CatcherProps, CatcherState> {
  state: CatcherState = {
    error: null,
    hasError: false,
    decided: false,
    autoReloading: false,
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(error: unknown): Partial<CatcherState> {
    return { error, hasError: true, decided: false, autoReloading: false };
  }

  static getDerivedStateFromProps(
    props: CatcherProps,
    state: CatcherState,
  ): Partial<CatcherState> | null {
    if (Object.is(props.resetKey, state.resetKey)) return null;
    return {
      resetKey: props.resetKey,
      error: null,
      hasError: false,
      decided: false,
      autoReloading: false,
    };
  }

  componentDidCatch(error: unknown, _info: ErrorInfo): void {
    const autoReload =
      isChunkLoadError(error) && !isOffline() && claimAutoReload(window.location.pathname);
    this.setState({ decided: true, autoReloading: autoReload });
    if (autoReload) this.props.reload();
  }

  render() {
    const { variant, minHeight, reload, children } = this.props;
    const { hasError, decided, autoReloading, error } = this.state;
    if (!hasError) return children;
    if (!decided || autoReloading) {
      return <RouteBoundaryLoading variant={variant} minHeight={minHeight} reloading />;
    }
    return (
      <RouteBoundaryError variant={variant} minHeight={minHeight} error={error} onReload={reload} />
    );
  }
}

export interface RouteBoundaryProps {
  variant?: RouteBoundaryVariant;
  /** Overrides the height reserved by the variant. */
  minHeight?: string | number;
  /** Clears a caught error when it changes, e.g. the current pathname. */
  resetKey?: unknown;
  /** Reloads the page. Defaults to window.location.reload. */
  reload?: () => void;
  children: ReactNode;
}

/**
 * Suspense plus an error boundary for lazily loaded content: a placeholder
 * that reserves its height while the chunk loads, and a recoverable message if
 * it fails. A missing chunk after a deploy reloads the page by itself at most
 * once per route every AUTO_RELOAD_WINDOW_MS.
 */
export default function RouteBoundary({
  variant = 'section',
  minHeight,
  resetKey,
  reload = reloadPage,
  children,
}: RouteBoundaryProps) {
  const height = minHeight ?? ROUTE_BOUNDARY_MIN_HEIGHT[variant];
  return (
    <RouteErrorCatcher variant={variant} minHeight={height} resetKey={resetKey} reload={reload}>
      <Suspense fallback={<RouteBoundaryLoading variant={variant} minHeight={height} />}>
        {children}
      </Suspense>
    </RouteErrorCatcher>
  );
}
