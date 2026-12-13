import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import TrustStrip from '../components/TrustStrip';
import trustData from '../data/trust.json';

type TrustAudit = {
  label: string;
  status: 'verified' | 'scheduled' | 'unverified';
  detail: string;
  link?: string;
  evidence?: {
    url: string;
    subject: string;
    verifiedAt: string;
    freshnessPolicy: { maxAgeDays: number };
  };
};

const auditItems = trustData.audits.items as TrustAudit[];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TrustStrip', () => {
  it('renders audit, integration, and uptime badges from trust.json', () => {
    render(<TrustStrip />);

    for (const audit of trustData.audits.items) {
      expect(screen.getByText(audit.label)).toBeInTheDocument();
    }

    expect(screen.getByText(`${trustData.integrations.count}+`)).toBeInTheDocument();
    expect(screen.getByText(`${trustData.uptime.fallbackPercent}%`)).toBeInTheDocument();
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

  it('falls back to the static uptime value with no VITE_UPTIME_API_URL configured', () => {
    render(<TrustStrip />);

    expect(screen.getByText(`${trustData.uptime.fallbackPercent}%`)).toBeInTheDocument();
  });

  it('renders the trust strip on the home route with its key signals', () => {
    window.history.replaceState({}, '', '/');

    render(<App />);

    expect(screen.getByText('Smart Contract Audit')).toBeInTheDocument();
    expect(screen.getByText(`${trustData.integrations.count}+`)).toBeInTheDocument();
    expect(screen.getByText(`${trustData.uptime.fallbackPercent}%`)).toBeInTheDocument();
  });
});

describe('TrustStrip audit claims', () => {
  it('marks each badge with its claim status', () => {
    render(<TrustStrip />);

    for (const audit of auditItems) {
      const card = screen.getByText(audit.label).closest('a');
      expect(card).not.toBeNull();
      expect(card).toHaveAttribute('data-status', audit.status);
    }
  });

  it('does not present scheduled or unverified claims as verified', () => {
    render(<TrustStrip />);

    for (const audit of auditItems) {
      if (audit.status === 'verified') continue;
      const card = screen.getByText(audit.label).closest('a') as HTMLElement;
      expect(within(card).queryByText('Verified')).not.toBeInTheDocument();
    }
  });

  it('renders scheduled claims with a distinct status marker', () => {
    render(<TrustStrip />);

    for (const audit of auditItems) {
      if (audit.status !== 'scheduled') continue;
      const card = screen.getByText(audit.label).closest('a') as HTMLElement;
      expect(within(card).getByText('Scheduled')).toBeInTheDocument();
      expect(card.querySelector('.border-dashed')).not.toBeNull();
    }
  });

  it('does not claim TEE attestation is verified without an attestation record', () => {
    const tee = auditItems.find((audit) => audit.label === 'TEE Attestation');
    expect(tee).toBeDefined();
    expect(tee?.status).not.toBe('verified');
  });

  it('gives every verified claim dated, independently checkable evidence', () => {
    for (const audit of auditItems) {
      if (audit.status !== 'verified') continue;
      expect(audit.evidence, `${audit.label} is verified without evidence`).toBeDefined();
      expect(audit.evidence?.subject).toBeTruthy();
      expect(audit.evidence?.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
      expect(audit.evidence?.freshnessPolicy.maxAgeDays).toBeGreaterThan(0);

      const evidenceHost = new URL(audit.evidence?.url as string).hostname;
      expect(evidenceHost.endsWith('usewraith.xyz')).toBe(false);
    }
  });
});
