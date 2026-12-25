import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import TrustStrip from '../components/TrustStrip';
import trustData from '../data/trust.json';

afterEach(() => {
  vi.restoreAllMocks();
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

  it('shows the unavailable state when VITE_UPTIME_API_URL is not configured', () => {
    render(<TrustStrip />);

    expect(screen.getByTestId('uptime-unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/99\.95/)).not.toBeInTheDocument();
  });

  it('never displays the fabricated 99.95% fallback uptime', () => {
    render(<TrustStrip />);

    expect(screen.queryByText(/99\.95/)).not.toBeInTheDocument();
  });

  it('shows verified uptime with measurement window and update time on a valid API response', async () => {
    const updatedAt = new Date(Date.now() - 60_000).toISOString();
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        uptimePercent: '99.98',
        windowLabel: 'Last 90 days',
        updatedAt,
      }),
    });
    vi.stubGlobal('fetch', mockFetch);
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://api.example.com/uptime');

    render(<TrustStrip />);

    await waitFor(() => {
      expect(screen.getByText('99.98%')).toBeInTheDocument();
    });

    expect(screen.getByText('Last 90 days')).toBeInTheDocument();
    // Update time line should be present (starts with "Updated")
    expect(screen.getByText(/Updated/)).toBeInTheDocument();
    expect(screen.queryByTestId('uptime-unavailable')).not.toBeInTheDocument();
  });

  it('fails into the unavailable state when the API response is malformed', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ someOtherField: 'value' }),
    });
    vi.stubGlobal('fetch', mockFetch);
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://api.example.com/uptime');

    render(<TrustStrip />);

    await waitFor(() => {
      expect(screen.getByTestId('uptime-unavailable')).toBeInTheDocument();
    });

    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it('fails into the unavailable state when the API response is stale', async () => {
    // updatedAt is 25 hours ago — beyond the 24-hour staleness threshold
    const staleDate = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        uptimePercent: '99.90',
        windowLabel: 'Last 90 days',
        updatedAt: staleDate,
      }),
    });
    vi.stubGlobal('fetch', mockFetch);
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://api.example.com/uptime');

    render(<TrustStrip />);

    await waitFor(() => {
      expect(screen.getByTestId('uptime-unavailable')).toBeInTheDocument();
    });

    expect(screen.queryByText(/99\.90/)).not.toBeInTheDocument();
  });

  it('fails into the unavailable state when the fetch itself fails', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('Network error'));
    vi.stubGlobal('fetch', mockFetch);
    vi.stubEnv('VITE_UPTIME_API_URL', 'https://api.example.com/uptime');

    render(<TrustStrip />);

    // State stays unavailable after the failed fetch
    await waitFor(() => {
      expect(screen.getByTestId('uptime-unavailable')).toBeInTheDocument();
    });
  });

  it('renders the trust strip on the home route without a fabricated uptime value', () => {
    window.history.replaceState({}, '', '/');

    render(<App />);

    expect(screen.getByText('Smart Contract Audit')).toBeInTheDocument();
    expect(screen.getByText(`${trustData.integrations.count}+`)).toBeInTheDocument();
    expect(screen.queryByText(/99\.95/)).not.toBeInTheDocument();
  });
});
