export const PAGE_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'sha256-+TeKa+WdnswTcgse/99ToGB5BYtJQW/l5mxxF4OdETk=' 'sha256-3IZ7tt+TiSDcIlDQ7Z5oEi6DIbcWM3B9xpaxRg00wGU=' 'sha256-3zkmK220hzSIbMpX/BlbUGqI3k4QI9Poqj+QmQR3n/U=' 'sha256-48B+YjvhvVcryAZRwNbNZns4KczgaIy+cTJL271CEHc=' 'sha256-4rFxyOm3wknu2VptLQFs3ij6uGio5ZXnqktQHzLeOvg=' 'sha256-5O160rZucm2WLvS7HQNbhieli8iNQHHG+tSd7we3ukM=' 'sha256-6mJy/039hx8b1zphOLZnDst63XShtm9WPJEN4dNYQVo=' 'sha256-7+0Xu2+GHdRGEueB+C91QAkQ//z60pC5lqjQBGVeegU=' 'sha256-9zRsG3ds8EqQ7TqLacjB9oMrU7FFH2gCMl5lSv7dIvc=' 'sha256-BZvSFeiK1WTHFFP6TJNtL/qvkGNzcMze7YNB7HCA6Bs=' 'sha256-CZkIwRSCLGXAE4cEKBqSFqU9ksuJjSiFNB1IWuV8Ec4=' 'sha256-D01FbeumnwIDY/QN2S15KLAxHefEW5fc5MqEaKrpCns=' 'sha256-Erf+Rf4FPzR+KBgoRE0SQhR+LBkc56DVv2m69/Vq+as=' 'sha256-G751X/EohMAM/yzB2hA1ciRp9wJU8K9fukeYuz5xAds=' 'sha256-IWAzP0CZLZJ2ynwWIiA25vzXANUdUTA5rTKb46YCgWU=' 'sha256-J+DkjjN/XM7Vi9rkYiyWYFrzf111R0CmdS70mA2bqUg=' 'sha256-JSi8waRsv9SCiNdWxQGDGA8RHLwemmBc/0CTAEcn6T0=' 'sha256-M0EpdZZ8mD+c//aQaAJn53ySmrqiS/oRb1h4D4wiABs=' 'sha256-OBytODC2QFfweGGgkis+XdJcqTBmaS5wg1ztr6wgxsU=' 'sha256-OHMIrks4xr6oaKrdKI+c35RYGyjQ7MwyPTcJeg+RZlw=' 'sha256-P8wbWbNdOitgCRrBv/buufesj1gUUXFkBZYENUKodO0=' 'sha256-QwvcyIPfVGiaqDi1o2g2k9sJiS+AkWHMAuPnWVS/Qc8=' 'sha256-RP4zpKFeOizPMwSkIF/Uc8nKuEV3KnaQPRtEXuNBNpA=' 'sha256-Ryhnw22xRKy1cZrWQzH8dI5U0LFt9i1MCXZ3EgTe65g=' 'sha256-U0rjnCZUxfEyhtdswcB1TF4H5fjoh7D2SpspCoeid94=' 'sha256-a0aO6nk+KyVEnAKkpEyFq7ykus45W6YhWsf9EIYpr+o=' 'sha256-adsYyLfFBdiym0VscNYrQ/XXOjck2MuFQyzb21QAZn4=' 'sha256-ccausqS/DJk+MtaH10lh/N2zeawHZW2f6N8FkdBM7ME=' 'sha256-chhnmnMAPZLCOnRBEKHHcNbJbAqydsh3T34hQOM7Nws=' 'sha256-ibpXKg1ecNPv2FWDZDieqgdFmU1e0hNC6F4AtP23l60=' 'sha256-n/Wa5ialGLq0MoXmBW06ApZBLSDNxYYZqmZAimQ/BtQ=' 'sha256-npZ8GCSIDMfGk63mg+24oH5gtWBdsaqkOhiyXT1+SNM=' 'sha256-pjQtMUIxImh8SEIVrCGhMzzXaE1LRKqiM+kTJYEpxcU=' 'sha256-sQ2p+fQybR1SjxubvWEJvAmpenHy4Qp2zx0tVaHWU14=' 'sha256-sc5ViQQttvIerFmRCppsRDMg282Y25e4aXInEIDNbbU=' 'sha256-uhazHSOT/NWoVkxVvvtho5XBOPoV5lhZ5PGiIqP1D2c=' 'sha256-vQsYtk6OoK9C0OxB9+v00aMCpnT5MS9PtbWz9kW5lW0=' https://plausible.io",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob: https://usewraith.xyz",
  "connect-src 'self' https://plausible.io https://soroban-testnet.stellar.org https://soroban-rpc.stellar.org https://horizon-testnet.stellar.org https://horizon.stellar.org https://status.usewraith.xyz",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  'upgrade-insecure-requests',
] as const;

/**
 * Exact SHA-256 digests (`sha256-<base64>`) of the intentional executable inline
 * `<script>` blocks present in final HTML output (the DNT/GPC-gated Plausible
 * bootstrap and the pre-paint theme initializer). Enforced post-build by
 * `scripts/check-html-csp.ts` so unexpected inline script injection is rejected.
 */
export const APPROVED_INLINE_SCRIPT_HASHES = [
  'sha256-+TeKa+WdnswTcgse/99ToGB5BYtJQW/l5mxxF4OdETk=',
  'sha256-7+0Xu2+GHdRGEueB+C91QAkQ//z60pC5lqjQBGVeegU=',
] as const;

export const PAGE_CONTENT_SECURITY_POLICY = PAGE_CSP_DIRECTIVES.join('; ');

export const API_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";

export const FEED_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

export const COMMON_SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy':
    'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export const PAGE_SECURITY_HEADERS: Record<string, string> = {
  ...COMMON_SECURITY_HEADERS,
  'Content-Security-Policy': PAGE_CONTENT_SECURITY_POLICY,
};

export const SUBSCRIBE_API_SECURITY_HEADERS: Record<string, string> = {
  ...COMMON_SECURITY_HEADERS,
  'Content-Security-Policy': API_CONTENT_SECURITY_POLICY,
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export const OG_API_SECURITY_HEADERS: Record<string, string> = {
  ...COMMON_SECURITY_HEADERS,
  'Content-Security-Policy': API_CONTENT_SECURITY_POLICY,
};

export const FEED_SECURITY_HEADERS: Record<string, string> = {
  ...COMMON_SECURITY_HEADERS,
  'Content-Security-Policy': FEED_CONTENT_SECURITY_POLICY,
  'Cache-Control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400',
};

export const IMMUTABLE_ASSET_HEADERS: Record<string, string> = {
  ...COMMON_SECURITY_HEADERS,
  'Content-Security-Policy': PAGE_CONTENT_SECURITY_POLICY,
  'Cache-Control': 'public, max-age=31536000, immutable',
};

export const FONT_ASSET_HEADERS: Record<string, string> = {
  ...IMMUTABLE_ASSET_HEADERS,
  'Access-Control-Allow-Origin': '*',
};

export const STATIC_MEDIA_HEADERS: Record<string, string> = {
  ...COMMON_SECURITY_HEADERS,
  'Content-Security-Policy': PAGE_CONTENT_SECURITY_POLICY,
  'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
};

export interface RouteHeaderResolution {
  contentType?: string;
  cacheControl: string;
  headers: Record<string, string>;
}

/**
 * Resolves route-appropriate security, cache, and content-type headers for
 * pages, feeds, static assets, and API responses so the preview server and
 * edge/serverless handlers mirror `vercel.json`.
 */
export function resolveStaticRouteHeaders(
  urlPath: string,
  candidateExt: string,
): RouteHeaderResolution {
  const normalizedPath = urlPath.split('?')[0] ?? '/';

  // RSS feeds (`/feed.xml` and `/feed/tag/*.xml`)
  if (
    normalizedPath === '/feed.xml' ||
    (normalizedPath.startsWith('/feed/tag/') && normalizedPath.endsWith('.xml'))
  ) {
    return {
      contentType: 'application/rss+xml; charset=utf-8',
      cacheControl: FEED_SECURITY_HEADERS['Cache-Control']!,
      headers: { ...FEED_SECURITY_HEADERS },
    };
  }

  // XML sitemap (`/sitemap.xml`)
  if (normalizedPath === '/sitemap.xml' || candidateExt === '.xml') {
    return {
      contentType: 'application/xml; charset=utf-8',
      cacheControl: FEED_SECURITY_HEADERS['Cache-Control']!,
      headers: { ...FEED_SECURITY_HEADERS },
    };
  }

  // Self-hosted fonts (`/fonts/*`)
  if (
    normalizedPath.startsWith('/fonts/') ||
    candidateExt === '.woff2' ||
    candidateExt === '.woff'
  ) {
    return {
      cacheControl: FONT_ASSET_HEADERS['Cache-Control']!,
      headers: { ...FONT_ASSET_HEADERS },
    };
  }

  // Fingerprinted Vite bundle assets (`/assets/*`)
  if (normalizedPath.startsWith('/assets/')) {
    return {
      cacheControl: IMMUTABLE_ASSET_HEADERS['Cache-Control']!,
      headers: { ...IMMUTABLE_ASSET_HEADERS },
    };
  }

  // Static OG images & press kit assets (`/og/*`, `/press-kit/*`, `/press-kit.zip`)
  if (
    normalizedPath.startsWith('/og/') ||
    normalizedPath.startsWith('/press-kit/') ||
    normalizedPath === '/press-kit.zip'
  ) {
    return {
      cacheControl: STATIC_MEDIA_HEADERS['Cache-Control']!,
      headers: { ...STATIC_MEDIA_HEADERS },
    };
  }

  // HTML documents / SPA routes
  if (candidateExt === '.html' || candidateExt === '') {
    return {
      contentType: 'text/html; charset=utf-8',
      cacheControl: 'no-store',
      headers: {
        ...PAGE_SECURITY_HEADERS,
        'Cache-Control': 'no-store',
      },
    };
  }

  // Other public root assets (`favicon.svg`, `robots.txt`, etc.)
  return {
    cacheControl: 'public, max-age=3600',
    headers: {
      ...PAGE_SECURITY_HEADERS,
      'Cache-Control': 'public, max-age=3600',
    },
  };
}
