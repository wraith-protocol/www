import { describe, expect, it } from 'vitest';
import { collectTrustAuditItemFailures } from '../../scripts/validate-content';

function isoDaysFromNow(days: number): string {
  const date = new Date(Date.now() + days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

function validEvidence(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: 'https://reports.auditorfirm.com/wraith-audit',
    subject: 'Wraith stealth address contracts',
    verifiedAt: isoDaysFromNow(0),
    freshnessPolicy: { maxAgeDays: 365 },
    ...overrides,
  };
}

function verifiedItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'Smart Contract Audit',
    status: 'verified',
    detail: 'Independent audit report published',
    evidence: validEvidence(),
    ...overrides,
  };
}

describe('validateTrustAuditItem', () => {
  it('accepts a verified claim with dated, independent evidence and no link', () => {
    expect(collectTrustAuditItemFailures(verifiedItem())).toEqual([]);
  });

  it('rejects a verified claim without evidence', () => {
    const messages = collectTrustAuditItemFailures({
      label: 'Smart Contract Audit',
      status: 'verified',
      detail: 'Independent audit report published',
    });
    expect(messages).toContain('verified claim requires an "evidence" object');
  });

  it('rejects a verified claim whose evidence URL points back to usewraith.xyz', () => {
    const messages = collectTrustAuditItemFailures(
      verifiedItem({
        evidence: validEvidence({ url: 'https://usewraith.xyz/security/audit' }),
      }),
    );
    expect(
      messages.some((message) => message.includes('must not point back to usewraith.xyz')),
    ).toBe(true);
  });

  it('rejects a verified claim whose evidence URL is a placeholder host', () => {
    const messages = collectTrustAuditItemFailures(
      verifiedItem({ evidence: validEvidence({ url: 'https://example.com/audit' }) }),
    );
    expect(messages.some((message) => message.includes('must not be a placeholder'))).toBe(true);
  });

  it('rejects a verified claim whose evidence URL uses http', () => {
    const messages = collectTrustAuditItemFailures(
      verifiedItem({ evidence: validEvidence({ url: 'http://reports.auditorfirm.com/audit' }) }),
    );
    expect(messages.some((message) => message.includes('evidence URL must use https'))).toBe(true);
  });

  it('rejects a verified claim with a future verifiedAt date', () => {
    const messages = collectTrustAuditItemFailures(
      verifiedItem({ evidence: validEvidence({ verifiedAt: isoDaysFromNow(30) }) }),
    );
    expect(messages.some((message) => message.includes('must not be in the future'))).toBe(true);
  });

  it('rejects a verified claim with stale evidence', () => {
    const messages = collectTrustAuditItemFailures(
      verifiedItem({ evidence: validEvidence({ verifiedAt: '2020-01-01' }) }),
    );
    expect(messages.some((message) => message.includes('evidence is stale'))).toBe(true);
  });

  it('rejects a scheduled claim that asserts a completed audit', () => {
    const messages = collectTrustAuditItemFailures({
      label: 'Smart Contract Audit',
      status: 'scheduled',
      detail: 'Audited with no findings',
      link: 'https://usewraith.xyz/security',
    });
    expect(messages.some((message) => message.includes('scheduled claim must not assert'))).toBe(
      true,
    );
  });

  it('rejects an unverified claim that asserts a completed audit', () => {
    const messages = collectTrustAuditItemFailures({
      label: 'TEE Attestation',
      status: 'unverified',
      detail: 'Audited with no findings',
      link: 'https://usewraith.xyz/security',
    });
    expect(messages.some((message) => message.includes('unverified claim must not assert'))).toBe(
      true,
    );
  });

  it.each(['scheduled', 'unverified'] as const)(
    'requires a valid link on %s claims, which render item.link directly',
    (status) => {
      for (const item of [
        { label: 'Example', status, detail: 'Pending publication' },
        { label: 'Example', status, detail: 'Pending publication', link: '' },
      ]) {
        const messages = collectTrustAuditItemFailures(item);
        expect(
          messages.some((message) => message.includes('field "link" must be a valid absolute URL')),
        ).toBe(true);
      }
    },
  );

  it('accepts scheduled and unverified claims with a link and no completed-audit wording', () => {
    expect(
      collectTrustAuditItemFailures({
        label: 'Smart Contract Audit',
        status: 'scheduled',
        detail: 'Stealth address contracts — scheduled for Phase 3',
        link: 'https://usewraith.xyz/security',
      }),
    ).toEqual([]);
    expect(
      collectTrustAuditItemFailures({
        label: 'TEE Attestation',
        status: 'unverified',
        detail: 'Attestation record pending publication',
        link: 'https://usewraith.xyz/security',
      }),
    ).toEqual([]);
  });
});
