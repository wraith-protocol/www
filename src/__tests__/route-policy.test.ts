import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT_STATIC_FILES,
  STATIC_ASSET_NAMESPACES,
  isKnownPageRoute,
  isStaticAssetPath,
} from '../utils/route-policy';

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

  it('does not treat arbitrary dotted paths as static assets', () => {
    for (const route of [
      '/missing.js',
      '/missing.css',
      '/wp-login.php',
      '/blog/wave-7-kickoff.html',
      '/es/missing.png',
      '/assetsx/app.js',
    ]) {
      expect(isStaticAssetPath(route), route).toBe(false);
    }
  });
});

describe('static asset inventory', () => {
  const publicDir = join(process.cwd(), 'public');
  const entries = readdirSync(publicDir, { withFileTypes: true });

  it('lists every root-level public file as a static file', () => {
    for (const entry of entries.filter((e) => e.isFile())) {
      expect(ROOT_STATIC_FILES.has(`/${entry.name}`), `/${entry.name}`).toBe(true);
    }
  });

  it('covers every public directory with an asset namespace', () => {
    for (const entry of entries.filter((e) => e.isDirectory())) {
      expect(STATIC_ASSET_NAMESPACES as readonly string[], entry.name).toContain(entry.name);
    }
  });
});
