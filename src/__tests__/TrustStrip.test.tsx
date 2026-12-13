import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import TrustStrip, { parseUptimePayload } from '../components/TrustStrip';
import trustData from '../data/trust.json';

const NOW = new Date('2026-06-15T12:00:00.000Z');
const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
});

describe('TrustStrip', () => {
  it('renders audit and integration badges from trust.json', () => {
    render(<TrustStrip />);

    for (const audit of trustData.audits.items) {
      expect(screen.getByText(audit.label)).toBeInTheDocument();
    }

    expect(screen.getByText(`${trustData.integrations.count}+`)).toBeInTheDocument();
  });

  it('links every badge to a real, absolute URL', () => {
    render(<TrustStrip />);

    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const href = link.getAttribute('href');
      expect(href).toBeTruthy();
      expect(() => new URL(href as string)).not.toThrow();
    }
  });

  it('shows an explicit unavailable state without a percentage when no API is configured', () => {
    render(<TrustStrip />);

    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/99\.95%/)).not.toBeInTheDocument();
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });

  it('falls into the unavailable state when the request fails', async () => {
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://uptime.example.test/api');
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    render(<TrustStrip />);

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://uptime.example.test/api',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });

  it('falls into the unavailable state on a non-OK response', async () => {
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://uptime.example.test/api');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, false));
    vi.stubGlobal('fetch', fetchMock);

    render(<TrustStrip />);

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls into the unavailable state on a malformed response', async () => {
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://uptime.example.test/api');
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ uptimePercent: 'not-a-number' }));
    vi.stubGlobal('fetch', fetchMock);

    render(<TrustStrip />);

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls into the unavailable state on a stale response', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://uptime.example.test/api');
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        uptimePercent: 99.87,
        windowDays: 90,
        updatedAt: '2026-06-10T10:00:00.000Z',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<TrustStrip />);

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('99.87%')).not.toBeInTheDocument();
  });

  it('shows percent, measurement window, and update time from a valid response', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://uptime.example.test/api');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          uptimePercent: 99.87,
          windowDays: 90,
          updatedAt: '2026-06-15T10:00:00.000Z',
        }),
      ),
    );

    render(<TrustStrip />);

    expect(await screen.findByText('99.87%')).toBeInTheDocument();
    expect(screen.getByText(/Last 90 days/)).toBeInTheDocument();
    expect(screen.getByText(/Updated Jun 15, 2026/)).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('renders the trust strip on the home route with its key signals', () => {
    window.history.replaceState({}, '', '/');

    render(<App />);

    expect(screen.getByText('Smart Contract Audit')).toBeInTheDocument();
    expect(screen.getByText(`${trustData.integrations.count}+`)).toBeInTheDocument();
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
  });
});

describe('parseUptimePayload', () => {
  const valid = {
    uptimePercent: 99.9,
    windowDays: 90,
    updatedAt: '2026-06-15T10:00:00.000Z',
  };
  const now = NOW.getTime();

  it('accepts a valid, fresh payload with window and update time', () => {
    expect(parseUptimePayload(valid, 6, now)).toEqual({
      percent: '99.9',
      windowLabel: 'Last 90 days',
      updatedLabel: 'Updated Jun 15, 2026',
    });
  });

  it('rejects a payload without a measurement window', () => {
    expect(parseUptimePayload({ ...valid, windowDays: undefined }, 6, now)).toBeNull();
  });

  it('rejects a stale payload', () => {
    expect(parseUptimePayload(valid, 6, now + 7 * 60 * 60 * 1000)).toBeNull();
  });

  it('rejects an out-of-range percentage', () => {
    expect(parseUptimePayload({ ...valid, uptimePercent: 140 }, 6, now)).toBeNull();
  });

  it('rejects an invalid update time', () => {
    expect(parseUptimePayload({ ...valid, updatedAt: 'not-a-date' }, 6, now)).toBeNull();
  });

  it('rejects a non-object payload', () => {
    expect(parseUptimePayload(null, 6, now)).toBeNull();
  });
});
