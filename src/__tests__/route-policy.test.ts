import { describe, expect, it } from 'vitest';
import { isKnownPageRoute, isStaticAssetPath } from '../utils/route-policy';

describe('route policy', () => {
  it('accepts static and localized application pages', () => {
    for (const route of [
      '/',
      '/stellar',
      '/use-cases/calculator',
      '/es',
      '/es/stellar',
      '/pt/grants',
      '/en/stellar',
    ]) {
      expect(isKnownPageRoute(route), route).toBe(true);
    }
  });

  it('accepts manifest-backed dynamic pages', () => {
    for (const route of [
      '/blog/wave-7-kickoff',
      '/es/blog/wave-7-kickoff',
      '/blog/tag/privacy',
      '/pt/blog/author/lena-vogt',
      '/case-studies/payroll-processor',
      '/es/case-studies/payroll-processor',
    ]) {
      expect(isKnownPageRoute(route), route).toBe(true);
    }
  });

  it('rejects unknown, unsupported localized, and malformed pages', () => {
    for (const route of [
      '/unknown-page',
      '/blog/unknown-post',
      '/blog/tag/unknown',
      '/blog/author/wraith-team',
      '/case-studies/unknown',
      '/es/faq',
      '/en/chains',
      '/de/stellar',
      '/blog//wave-7-kickoff',
      '/blog/%2Fwave-7-kickoff',
    ]) {
      expect(isKnownPageRoute(route), route).toBe(false);
    }
  });

  it('passes static assets and server functions through filesystem routing', () => {
    for (const route of [
      '/assets/missing.js',
      '/fonts/missing.woff2',
      '/logo.png',
      '/api/subscribe',
      '/press-kit.zip',
    ]) {
      expect(isStaticAssetPath(route), route).toBe(true);
    }
    expect(isStaticAssetPath('/blog/wave-7-kickoff')).toBe(false);
  });
});
