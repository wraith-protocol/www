import { Component, createRef, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { canAutoReload, isChunkLoadError, markAutoReload } from '../utils/chunkRecovery';

const COPY = {
  loadingPage: 'Loading page',
  loadingSection: 'Loading section',
  title: 'This page could not be loaded',
  chunkBody:
    'A new version of the site may have been deployed while this tab was open. Reload to fetch the latest files.',
  genericBody: 'Something went wrong while loading this page. Reload to try again.',
  offlineBody:
    'You appear to be offline. Reconnect to the internet, then reload to fetch the latest files.',
  reload: 'Reload page',
  home: 'Go to homepage',
};

/**
 * Loading placeholder that reserves the page area so content never collapses
 * to zero height while a lazy route chunk is in flight. The pulse animation
 * is opt-in via `motion-safe`, so it is disabled for reduced-motion users.
 */
export function RouteLoading({ label = COPY.loadingPage }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="flex min-h-[70vh] w-full flex-col items-center justify-center gap-6 bg-surface px-6 py-24"
    >
      <div aria-hidden="true" className="flex w-full max-w-336 flex-col gap-4">
        <div className="h-2.5 w-24 bg-surface-bright motion-safe:animate-pulse" />
        <div className="h-8 w-3/4 bg-surface-bright motion-safe:animate-pulse" />
        <div className="h-3 w-1/2 bg-surface-bright motion-safe:animate-pulse" />
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

/** Smaller placeholder for lazy sections inside an already rendered page. */
export function SectionLoading({ label = COPY.loadingSection }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="border-b border-outline-variant-30 px-6 py-24 md:px-12"
    >
      <div aria-hidden="true" className="mx-auto flex min-h-48 w-full max-w-336 flex-col gap-4">
        <div className="h-2.5 w-20 bg-surface-bright motion-safe:animate-pulse" />
        <div className="h-6 w-2/3 bg-surface-bright motion-safe:animate-pulse" />
        <div className="h-3 w-1/2 bg-surface-bright motion-safe:animate-pulse" />
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

type RouteBoundaryProps = {
  children: ReactNode;
  fallback?: ReactNode;
  resetKey?: string;
};

/** Suspense fallback plus error recovery for a lazy route or page section. */
export function RouteBoundary({ children, fallback, resetKey }: RouteBoundaryProps) {
  return (
    <RouteErrorBoundary resetKey={resetKey}>
      <Suspense fallback={fallback ?? <RouteLoading />}>{children}</Suspense>
    </RouteErrorBoundary>
  );
}

type RouteErrorBoundaryProps = {
  children: ReactNode;
  /** Changing this value (usually the pathname) clears a previous error. */
  resetKey?: string;
  /** Injectable reload, used by tests; defaults to a real page reload. */
  reload?: () => void;
};

type RouteErrorBoundaryState = {
  error: Error | null;
  online: boolean;
};

/**
 * Route-level error boundary for lazy imports. A chunk failure triggers at
 * most one automatic reload per route per cooldown window (see
 * `chunkRecovery`); afterwards the user gets a clear manual recovery action
 * instead of a retry loop.
 */
export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  private headingRef = createRef<HTMLHeadingElement>();
  private reloadTimer: number | undefined;

  state: RouteErrorBoundaryState = {
    error: null,
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
  };

  static getDerivedStateFromError(error: Error): Partial<RouteErrorBoundaryState> {
    return { error };
  }

  componentDidMount() {
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps, prevState: RouteErrorBoundaryState) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
      return;
    }
    if (!prevState.error && this.state.error) {
      this.headingRef.current?.focus();
    }
  }

  componentWillUnmount() {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    if (this.reloadTimer !== undefined) {
      window.clearTimeout(this.reloadTimer);
    }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    if (!isChunkLoadError(error) || !this.state.online) return;
    const key = this.props.resetKey ?? window.location.pathname;
    if (!canAutoReload(key)) return;
    markAutoReload(key);
    this.reloadTimer = window.setTimeout(() => this.reload(), 0);
  }

  private handleOnline = () => this.setState({ online: true });

  private handleOffline = () => this.setState({ online: false });

  private reload = () => {
    if (this.props.reload) {
      this.props.reload();
      return;
    }
    window.location.reload();
  };

  private handleReloadClick = () => {
    this.reload();
  };

  render() {
    const { error, online } = this.state;
    if (!error) return this.props.children;

    const isChunkError = isChunkLoadError(error);
    const body = !online ? COPY.offlineBody : isChunkError ? COPY.chunkBody : COPY.genericBody;

    return (
      <div
        role="alert"
        className="flex min-h-[70vh] w-full flex-col items-center justify-center gap-6 bg-surface px-6 py-24 text-on-surface"
      >
        <div className="flex w-full max-w-336 flex-col gap-4 border border-outline-variant bg-surface-container p-8">
          <h1
            ref={this.headingRef}
            tabIndex={-1}
            className="font-heading text-[24px] font-bold tracking-[-1px] text-on-surface outline-none sm:text-[32px]"
          >
            {COPY.title}
          </h1>
          <p className="font-body text-[15px] leading-[1.6] text-on-surface-variant">{body}</p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              onClick={this.handleReloadClick}
              className="flex h-11 items-center justify-center bg-primary px-6 font-heading text-[12px] font-semibold uppercase tracking-[1.5px] text-surface transition-[filter] duration-150 hover:brightness-110"
            >
              {COPY.reload}
            </button>
            <a
              href="/"
              className="flex h-11 items-center justify-center border border-outline-variant px-6 font-heading text-[12px] font-semibold uppercase tracking-[1.5px] text-primary transition-colors duration-150 hover:bg-surface-bright"
            >
              {COPY.home}
            </a>
          </div>
        </div>
      </div>
    );
  }
}
