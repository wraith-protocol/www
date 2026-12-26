import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Footer from '../components/Footer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Footer status badge', () => {
  it('renders a live status badge that links to the status page', async () => {
    vi.stubEnv('VITE_STATUS_API_URL', 'https://example.test/status');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          components: [
            { id: '1', name: 'Stellar', status: 'operational', uptime90Days: [1], latencyMs: 10 },
          ],
        }),
      }),
    );

    render(
      <MemoryRouter>
        <Footer />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/all systems normal/i)).toBeInTheDocument();
    // The status host is not provisioned yet, so the badge opens the on-site page.
    const badge = screen.getByRole('link', { name: /open wraith protocol status page/i });
    expect(badge).toHaveAttribute('href', '/status');
    expect(badge).not.toHaveAttribute('target');
  });
});
