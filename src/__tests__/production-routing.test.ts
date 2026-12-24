import { describe, expect, it, vi, afterEach } from 'vitest';
import middleware from '../../middleware';
import vercelJson from '../../vercel.json';
import { STATIC_ASSET_NAMESPACES } from '../utils/route-policy';

interface VercelRewrite {
  source: string;
  destination: string;
}

const rewrites = (vercelJson as { rewrites: VercelRewrite[] }).rewrites;

const SPA_SHELL = '<!doctype html><html lang="en"><head></head><body>spa-shell</body></html>';

/** A representative deployed filesystem: hashed bundles, fonts and root files. */
const DEPLOYED_FILES = new Set([
  '/index.html',
  '/assets/index-abc123.js',
  '/fonts/inter-400-normal.woff2',
  '/logo.png',
  '/robots.txt',
  '/sitemap.xml',
  '/feed.xml',
]);

type Outcome =
  | { stage: 'middleware'; status: number; body: string }
  | { stage: 'filesystem'; status: 200; file: string }
  | { stage: 'rewrite'; status: 200; file: string }
  | { stage: 'not-found'; status: 404 };

/**
 * Mirrors Vercel's request pipeline for this project: edge middleware first,
 * then the build output, then vercel.json rewrites, then the platform 404.
 * Rewrite sources here are plain regex groups, so compiling them directly
 * matches what path-to-regexp produces for them.
 */
async function route(pathname: string, userAgent = 'Mozilla/5.0'): Promise<Outcome> {
  const response = await middleware(
    new Request(`https://usewraith.xyz${pathname}`, { headers: { 'user-agent': userAgent } }),
  );

  const passedThrough = response === undefined || response.headers.get('x-middleware-next') === '1';
  if (!passedThrough) {
    return { stage: 'middleware', status: response.status, body: await response.text() };
  }

  if (DEPLOYED_FILES.has(pathname)) {
    return { stage: 'filesystem', status: 200, file: pathname };
  }

  for (const rewrite of rewrites) {
    if (new RegExp(`^${rewrite.source}$`).test(pathname)) {
      return { stage: 'rewrite', status: 200, file: rewrite.destination };
    }
  }

  return { stage: 'not-found', status: 404 };
}

describe('production routing', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns 404, not the SPA shell, for a missing arbitrary .js asset', async () => {
    const outcome = await route('/missing.js');
    expect(outcome.status).toBe(404);
    expect(outcome.stage).toBe('middleware');
    if (outcome.stage === 'middleware') expect(outcome.body).not.toContain('spa-shell');
  });

  it('returns 404 for missing dotted paths outside asset namespaces', async () => {
    for (const path of ['/missing.css', '/wp-login.php', '/es/missing.js', '/blog/x.html']) {
      expect((await route(path)).status, path).toBe(404);
    }
  });

  it('returns 404 for missing files inside asset namespaces', async () => {
    for (const path of [
      '/assets/missing.js',
      '/assets/index-deadbeef.css',
      '/fonts/missing.woff2',
      '/logos/missing.svg',
      '/og/missing.png',
      '/feed/tag/missing.xml',
      '/.well-known/missing.txt',
    ]) {
      expect(await route(path), path).toEqual({ stage: 'not-found', status: 404 });
    }
  });

  it('excludes every asset namespace from the SPA rewrite', () => {
    for (const namespace of STATIC_ASSET_NAMESPACES) {
      for (const path of [`/${namespace}`, `/${namespace}/missing.js`]) {
        const rewritten = rewrites.some((r) => new RegExp(`^${r.source}$`).test(path));
        expect(rewritten, path).toBe(false);
      }
    }
  });

  it('serves deployed assets and root files from the filesystem', async () => {
    for (const path of [
      '/assets/index-abc123.js',
      '/fonts/inter-400-normal.woff2',
      '/robots.txt',
    ]) {
      expect(await route(path), path).toEqual({ stage: 'filesystem', status: 200, file: path });
    }
  });

  it('serves the SPA shell for known pages', async () => {
    for (const path of ['/', '/stellar', '/es/stellar', '/blog/wave-7-kickoff']) {
      expect(await route(path), path).toEqual({
        stage: 'rewrite',
        status: 200,
        file: '/index.html',
      });
    }
  });

  it('returns 404 for unknown pages', async () => {
    expect((await route('/unknown-page')).status).toBe(404);
  });

  it('keeps bot metadata rendering for known pages', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ text: () => Promise.resolve(SPA_SHELL) }));
    const outcome = await route('/stellar', 'TwitterBot/1.0');
    expect(outcome.stage).toBe('middleware');
    expect(outcome.status).toBe(200);
  });
});
