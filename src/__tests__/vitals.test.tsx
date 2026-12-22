import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { axe } from 'vitest-axe';
import App from '../App';
import { isDNTEnabled, useVitals } from '../hooks/useVitals';
import * as analytics from '../analytics';
import { renderHook, act } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { getVitalsSummary } from '../data/vitalsData';

describe('DNT Helper & Web Vitals Hook', () => {
  const originalNavigator = window.navigator;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('detects Do-Not-Track when navigator.doNotTrack is "1"', () => {
    Object.defineProperty(window, 'navigator', {
      value: { ...originalNavigator, doNotTrack: '1' },
      configurable: true,
    });
    expect(isDNTEnabled()).toBe(true);
  });

  it('detects Do-Not-Track when navigator.doNotTrack is "0"', () => {
    Object.defineProperty(window, 'navigator', {
      value: { ...originalNavigator, doNotTrack: '0' },
      configurable: true,
    });
    expect(isDNTEnabled()).toBe(false);
  });

  it('suppresses tracking telemetry when DNT is enabled', () => {
    Object.defineProperty(window, 'navigator', {
      value: { ...originalNavigator, doNotTrack: '1' },
      configurable: true,
    });
    const trackSpy = vi.spyOn(analytics, 'trackEvent');

    const { result } = renderHook(() => useVitals());
    act(() => {
      result.current.recordVital('LCP', 1.2, '/');
    });

    expect(trackSpy).not.toHaveBeenCalled();
    expect(result.current.recordedVitals.length).toBe(1);
    expect(result.current.recordedVitals[0]!.metric).toBe('LCP');
  });

  it('dispatches tracking telemetry event when DNT is disabled', () => {
    Object.defineProperty(window, 'navigator', {
      value: { ...originalNavigator, doNotTrack: '0' },
      configurable: true,
    });
    const trackSpy = vi.spyOn(analytics, 'trackEvent').mockImplementation(() => {});

    const { result } = renderHook(() => useVitals());
    act(() => {
      result.current.recordVital('INP', 45, '/');
    });

    expect(trackSpy).toHaveBeenCalledWith('Web Vital', {
      props: {
        metric: 'INP',
        value: 45,
        rating: 'good',
        page: '/',
      },
    });
  });
});

describe('Data provenance labels (vitalsData)', () => {
  it('marks every daily point as synthetic when no live overrides are provided', () => {
    const summary = getVitalsSummary('LCP', 'All Pages');
    expect(summary.provenance).toBe('synthetic');
    expect(summary.dailyPoints).toHaveLength(30);
    summary.dailyPoints.forEach((pt) => {
      expect(pt.isSynthetic).toBe(true);
    });
  });

  it("marks provenance as mixed and today's point as non-synthetic when live overrides are present", () => {
    const summary = getVitalsSummary('LCP', 'All Pages', [
      { page: '/', metric: 'LCP', value: 1.1 },
    ]);
    expect(summary.provenance).toBe('mixed');
    // All historical points (index 0–28) stay synthetic
    for (let i = 0; i < 29; i++) {
      expect(summary.dailyPoints[i]!.isSynthetic).toBe(true);
    }
    // Today's point (index 29) is not purely synthetic
    expect(summary.dailyPoints[29]!.isSynthetic).toBe(false);
  });

  it('provides a computedAt timestamp close to the current time', () => {
    const before = Date.now();
    const summary = getVitalsSummary('INP', '/faq');
    const after = Date.now();
    expect(summary.computedAt).toBeGreaterThanOrEqual(before);
    expect(summary.computedAt).toBeLessThanOrEqual(after);
  });

  it('marks all points as synthetic for every metric type without overrides', () => {
    (['LCP', 'INP', 'CLS'] as const).forEach((metric) => {
      const summary = getVitalsSummary(metric, 'All Pages');
      expect(summary.provenance).toBe('synthetic');
      summary.dailyPoints.forEach((pt) => {
        expect(pt.isSynthetic).toBe(true);
      });
    });
  });

  it('never falls back to synthetic without a provenance label — provenance is always defined', () => {
    const summary = getVitalsSummary('CLS', '/stellar');
    // provenance must always be one of the defined values
    expect(['synthetic', 'mixed', 'live']).toContain(summary.provenance);
    // computedAt must always be a valid timestamp
    expect(typeof summary.computedAt).toBe('number');
    expect(summary.computedAt).toBeGreaterThan(0);
  });
});

describe('Web Vitals Dashboard Page (/vitals)', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/vitals');
  });

  it('renders the Web Vitals dashboard title and DNT badge', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    expect(
      await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByText(/dnt respected/i)).toBeInTheDocument();
  });

  it('displays summary cards for LCP, INP, and CLS', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    expect(screen.getAllByText('Largest Contentful Paint').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Interaction to Next Paint').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Cumulative Layout Shift').length).toBeGreaterThanOrEqual(1);
  });

  it('allows metric tab switching and page selection filter', async () => {
    const user = userEvent.setup();
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    // Switch metric tab to INP
    const inpTab = screen.getByRole('tab', { name: 'INP' });
    await user.click(inpTab);
    expect(inpTab).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('heading', { name: /rolling 30-day interaction to next paint/i }),
    ).toBeInTheDocument();

    // Select page filter
    const select = screen.getByLabelText(/page:/i);
    await user.selectOptions(select, '/faq');
    expect((select as HTMLSelectElement).value).toBe('/faq');
  });

  it('documents what each Core Web Vital metric means', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });
    expect(screen.getByText(/understanding core web vitals/i)).toBeInTheDocument();
    expect(screen.getByText(/measures perceived loading speed/i)).toBeInTheDocument();
    expect(screen.getByText(/measures overall page responsiveness/i)).toBeInTheDocument();
    expect(screen.getByText(/measures visual stability/i)).toBeInTheDocument();
  });

  it('passes accessibility checks with no violations', async () => {
    const { container } = render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });
    const results = await axe(container);
    expect(results.violations).toEqual([]);
  });

  it('provides a locale filter and combines it with the page filter', async () => {
    const user = userEvent.setup();
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    const localeSelect = screen.getByLabelText(/locale:/i);
    expect(localeSelect).toBeInTheDocument();
    await user.selectOptions(localeSelect, 'es');
    expect((localeSelect as HTMLSelectElement).value).toBe('es');

    const pageSelect = screen.getByLabelText(/page:/i);
    await user.selectOptions(pageSelect, '/faq');
    expect((pageSelect as HTMLSelectElement).value).toBe('/faq');
  });

  it('renders conversion-event tiles (synthetic fixtures)', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    expect(screen.getByRole('heading', { name: /conversion events/i })).toBeInTheDocument();
    expect(screen.getByText(/cta clicks/i)).toBeInTheDocument();
    expect(screen.getByText(/newsletter signups/i)).toBeInTheDocument();
  });

  it('renders the incident overlay empty state (no incident feed yet)', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    expect(screen.getByText(/no incidents reported in the last 30 days/i)).toBeInTheDocument();
  });

  it('shows the synthetic data disclosure notice in the page header', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    expect(screen.getByRole('note', { name: /data source disclosure/i })).toBeInTheDocument();
    expect(screen.getByText(/synthetic data notice/i)).toBeInTheDocument();
  });

  it('displays SYNTHETIC DATA provenance badges on the metric overview cards', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    // Each of the three metric cards should carry a provenance badge
    const provenanceBadges = screen.getAllByText(/synthetic data/i);
    // At minimum the chart and all three metric cards surface a badge
    expect(provenanceBadges.length).toBeGreaterThanOrEqual(3);
  });

  it('labels sample counts as synthetic on the metric cards', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    // The metric cards render "synthetic samples" not bare "samples"
    const syntheticSampleLabels = screen.getAllByText(/synthetic samples/i);
    expect(syntheticSampleLabels.length).toBeGreaterThanOrEqual(3);
  });

  it('shows a computed-at timestamp on the chart section', async () => {
    render(
      <HelmetProvider>
        <App />
      </HelmetProvider>,
    );

    await screen.findByRole('heading', { name: /web vitals dashboard/i, level: 1 });

    // The chart header renders "computed HH:MM:SS AM/PM"
    expect(screen.getByText(/computed \d/i)).toBeInTheDocument();
  });
});
