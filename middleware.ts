import {
  resolveRouteMetadata,
  isIndexableRoute,
  ogImageSlugFor,
  stripLocalePrefix,
  CACHE_CONTROL,
  OG_LOCALE_TAGS,
} from './src/utils/og-metadata';
import { ARCHIVE_ROBOTS_NOINDEX, isArchivePath } from './src/utils/blog-archives';
import { PAGE_SECURITY_HEADERS } from './src/utils/security-headers';
import { isKnownPageRoute, isStaticAssetPath } from './src/utils/route-policy';
import { NOT_FOUND_HTML } from './src/utils/not-found';
import { next } from '@vercel/functions';

export const config = {
  matcher: ['/:path*'],
};

const BOT_USER_AGENTS = [
  'twitterbot',
  'facebookexternalhit',
  'linkedinbot',
  'slackbot',
  'discordbot',
  'telegrambot',
  'whatsapp',
  'pinterest',
  'googlebot',
  'bingbot',
  'applebot',
  'yandexbot',
  'baiduspider',
];

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export default async function middleware(request: Request) {
  const url = new URL(request.url);
  const userAgent = request.headers.get('user-agent')?.toLowerCase() || '';

  if (isStaticAssetPath(url.pathname)) {
    return next();
  }

  const isBot = BOT_USER_AGENTS.some((bot) => userAgent.includes(bot));

  if (!isKnownPageRoute(url.pathname)) {
    if (isBot) {
      const { pathname: cleanPath } = stripLocalePrefix(url.pathname);
      if (isArchivePath(cleanPath)) {
        const headers = new Headers(PAGE_SECURITY_HEADERS);
        headers.set('content-type', 'text/plain; charset=UTF-8');
        headers.set('x-robots-tag', ARCHIVE_ROBOTS_NOINDEX);
        headers.set('cache-control', 'public, max-age=0, s-maxage=300');
        return new Response('Not Found', { status: 404, headers });
      }
    }

    const headers = new Headers(PAGE_SECURITY_HEADERS);
    headers.set('content-type', 'text/html; charset=utf-8');
    headers.set('cache-control', 'no-store');
    return new Response(NOT_FOUND_HTML, { status: 404, headers });
  }

  if (!isBot) {
    return;
  }

  if (!isIndexableRoute(url.pathname)) {
    const { pathname: cleanPath } = stripLocalePrefix(url.pathname);
    if (isArchivePath(cleanPath)) {
      const headers = new Headers(PAGE_SECURITY_HEADERS);
      headers.set('content-type', 'text/plain; charset=UTF-8');
      headers.set('x-robots-tag', ARCHIVE_ROBOTS_NOINDEX);
      headers.set('cache-control', 'public, max-age=0, s-maxage=300');
      return new Response('Not Found', { status: 404, headers });
    }
    return;
  }

  const metadata = resolveRouteMetadata(url.pathname);

  if (!metadata) {
    return;
  }

  try {
    const response = await fetch(url.origin);
    let html = await response.text();

    const imageSlug = ogImageSlugFor(url.pathname, metadata.locale);
    const ogImageUrl = imageSlug
      ? `${url.origin}/og/${imageSlug}.png`
      : `${url.origin}/api/og?title=${encodeURIComponent(metadata.ogImage.title)}${
          metadata.ogImage.subtitle
            ? `&subtitle=${encodeURIComponent(metadata.ogImage.subtitle)}`
            : ''
        }${metadata.ogImage.chainBadge ? `&badge=${encodeURIComponent(metadata.ogImage.chainBadge)}` : ''}${
          metadata.locale === 'en' ? '' : `&lang=${metadata.locale}`
        }`;

    const title = metadata.title;
    const description = metadata.description;

    const customMetaTags = [
      `<meta name="description" content="${escapeHtmlAttr(description)}" />`,
      `<meta property="og:title" content="${escapeHtmlAttr(title)}" />`,
      `<meta property="og:description" content="${escapeHtmlAttr(description)}" />`,
      `<meta property="og:image" content="${escapeHtmlAttr(ogImageUrl)}" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta property="og:url" content="${escapeHtmlAttr(metadata.ogUrl)}" />`,
      `<meta property="og:type" content="${metadata.ogType}" />`,
      `<meta name="robots" content="${escapeHtmlAttr(metadata.robots)}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${escapeHtmlAttr(title)}" />`,
      `<meta name="twitter:description" content="${escapeHtmlAttr(description)}" />`,
      `<meta name="twitter:image" content="${escapeHtmlAttr(ogImageUrl)}" />`,
    ].join('\n      ');

    const localeTag = `<meta property="og:locale" content="${OG_LOCALE_TAGS[metadata.locale]}" />`;

    html = html.replace('</head>', `${customMetaTags}\n      ${localeTag}\n    </head>`);

    html = html.replace(/<title>[^<]*<\/title>/g, `<title>${escapeHtmlAttr(title)}</title>`);

    html = html.replace(/<html lang="(en|es|pt)"\s*>/i, `<html lang="${metadata.locale}">`);

    const headers = new Headers(PAGE_SECURITY_HEADERS);
    headers.set('content-type', 'text/html;charset=UTF-8');
    headers.set('cache-control', CACHE_CONTROL);

    return new Response(html, { headers });
  } catch (error) {
    console.error('Middleware HTML rewrite failed:', error);
    return;
  }
}
