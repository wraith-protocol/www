import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  VALID_PAGE_ROUTE_PATTERNS,
  buildNotFoundHtml,
  classifyPageRequest,
  isValidPageRoute,
} from '../utils/route-policy';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('route policy: valid pages', () => {
  it.each([
    '/',
    '/faq',
    '/privacy',
    '/terms',
    '/press',
    '/about',
    '/use-cases',
    '/use-cases/calculator',
    '/blog',
    '/case-studies',
    '/stellar',
    '/stellar/',
    '/blog/wave-7-kickoff',
    '/blog/privacy-by-default',
    '/blog/tag/privacy',
    '/blog/tag/wave-7',
    '/blog/author/lena-vogt',
    '/case-studies/payroll-processor',
  ])('classifies %s as a valid page', (path) => {
    expect(classifyPageRequest(path)).toBe('valid-page');
    expect(isValidPageRoute(path)).toBe(true);
  });

  it.each([
    '/es',
    '/es/',
    '/pt',
    '/es/stellar',
    '/pt/grants',
    '/es/blog',
    '/es/blog/wave-7-kickoff',
    '/pt/blog/tag/privacy',
    '/es/blog/author/lena-vogt',
    '/pt/case-studies',
    '/pt/case-studies/payroll-processor',
  ])('classifies localized %s as a valid page', (path) => {
    expect(classifyPageRequest(path)).toBe('valid-page');
  });
});

describe('route policy: unknown pages', () => {
  it.each([
    '/nonexistent',
    '/settings',
    '/admin',
    '/blog/nonexistent-post',
    '/blog/tag/not-a-tag',
    '/blog/author/wraith-team',
    '/blog/author/nobody',
    '/case-studies/nonexistent',
    '/es/nonexistent',
    '/es/blog/nonexistent-post',
    // No such localized page is registered in the app.
    '/es/privacy',
    '/es/chains',
    '/pt/use-cases/calculator',
    // English is served unprefixed; /en/* is not a registered route.
    '/en/stellar',
    '/en/blog/wave-7-kickoff',
    '/stellar/extra',
    '/blog/wave-7-kickoff/extra',
  ])('classifies %s as an unknown page', (path) => {
    expect(classifyPageRequest(path)).toBe('unknown-page');
    expect(isValidPageRoute(path)).toBe(false);
  });
});

describe('route policy: non-page paths pass through', () => {
  it.each([
    '/api/subscribe',
    '/api/og',
    '/api/unknown',
    '/assets/index-abc123.js',
    '/assets/missing.css',
    '/fonts/space-grotesk-700-normal.woff2',
    '/og/home.png',
    '/og/missing.png',
    '/press-kit.zip',
    '/press-kit/logo.png',
    '/feed.xml',
    '/feed/tag/privacy.xml',
    '/sitemap.xml',
    '/robots.txt',
    '/favicon.ico',
    '/logo.png',
    '/site.webmanifest',
  ])('classifies %s as a non-page', (path) => {
    expect(classifyPageRequest(path)).toBe('non-page');
  });
});

describe('route policy: NotFound body', () => {
  it('is a useful HTML 404 document with no canonical link', () => {
    const html = buildNotFoundHtml('/nope');
    expect(html).toContain('<title>404 - Page Not Found - Wraith Protocol</title>');
    expect(html).toContain('name="robots" content="noindex, nofollow"');
    expect(html).not.toContain('rel="canonical"');
    expect(html).toContain('<a href="/">Home</a>');
    expect(html).toContain('<a href="/blog">Blog</a>');
    expect(html).toContain('https://docs.usewraith.xyz');
    expect(html).toContain('<code>/nope</code>');
  });

  it('escapes the requested path', () => {
    const html = buildNotFoundHtml('/<script>alert(1)</script>');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('route policy: vercel.json rewrites stay in sync', () => {
  const vercel = JSON.parse(readFileSync(join(repoRoot, 'vercel.json'), 'utf8')) as {
    rewrites?: Array<{ source: string; destination: string }>;
  };
  const sources = (vercel.rewrites ?? []).map((rewrite) => rewrite.source);

  const matchesPattern = (source: string, path: string): boolean => {
    const parts = source.split('/').filter(Boolean);
    const segments = path.split('/').filter(Boolean);
    if (source === '/') return path === '/';
    if (parts.length !== segments.length) return false;
    return parts.every((part, index) => part.startsWith(':') || part === segments[index]);
  };

  it('rewrites every valid page pattern (plus trailing-slash variants) to the shell', () => {
    expect(vercel.rewrites?.length).toBeGreaterThan(0);
    for (const rewrite of vercel.rewrites ?? []) {
      expect(rewrite.destination).toBe('/index.html');
    }
    for (const pattern of VALID_PAGE_ROUTE_PATTERNS) {
      expect(sources, `vercel.json must rewrite ${pattern}`).toContain(pattern);
      if (pattern !== '/') {
        expect(sources, `vercel.json must rewrite ${pattern}/`).toContain(`${pattern}/`);
      }
    }
    for (const source of sources) {
      const bare = source.endsWith('/') && source.length > 1 ? source.slice(0, -1) : source;
      expect(VALID_PAGE_ROUTE_PATTERNS, `unexpected vercel rewrite source ${source}`).toContain(
        bare,
      );
    }
  });

  it('has no catch-all rewrite for unknown static paths', () => {
    for (const path of [
      '/nonexistent',
      '/settings',
      '/es/privacy',
      '/en/stellar',
      '/stellar/extra',
    ]) {
      expect(
        sources.some((source) => matchesPattern(source, path)),
        path,
      ).toBe(false);
    }
    // Dynamic patterns match by shape; slug existence is gated by the
    // route policy in middleware, which the vercel rewrite cannot express.
    expect(sources.some((source) => matchesPattern(source, '/blog/wave-7-kickoff'))).toBe(true);
    expect(
      sources.some((source) => matchesPattern(source, '/es/case-studies/payroll-processor')),
    ).toBe(true);
  });
});
