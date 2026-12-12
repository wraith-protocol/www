import blogManifestData from '../data/blog-manifest.json';
import blogPostsData from '../data/blog-posts.json';
import caseStudiesData from '../data/case-studies.json';
import authorsData from '../data/authors.json';
import authorsOptOutData from '../data/authors-optout.json';
import {
  ARCHIVE_ROBOTS_NOINDEX,
  findTagForSlug,
  isIndexableAuthorId,
  parseArchivePath,
} from './blog-archives';
import { LOCALIZED_BASE_PATHS } from './localizedRoutes';
import {
  STATIC_ROUTE_MANIFEST,
  SUPPORTED_NON_DEFAULT_LOCALE_PREFIXES,
  parseBlogManifest,
  parseBlogPostsJson,
  parseCaseStudyManifest,
  parseStringList,
} from './manifests';

/**
 * Typed route policy: the single source of truth for whether a pathname is a
 * real page, at the edge middleware and in the preview server.
 *
 * A pathname is a valid page when it matches a route the app actually
 * registers (static manifest, localized variants, or a dynamic blog /
 * case-study / archive route whose target exists). Everything else that
 * looks like a page is unknown and must be answered with HTTP 404 instead
 * of the SPA shell. Asset and API paths are not pages: they pass through
 * to the filesystem / functions, where a miss is already a 404.
 *
 * Valid is not the same as indexable: /terms and /press are real pages
 * without OG-route entries, and unknown tag/author archives are neither.
 * Existence is therefore checked here, not via `isIndexableRoute`.
 */

export type PageRequestDisposition = 'valid-page' | 'unknown-page' | 'non-page';

export const NOT_FOUND_ROBOTS = ARCHIVE_ROBOTS_NOINDEX;

/** Dynamic page patterns, in Vercel rewrite syntax (`:param` segments). */
export const DYNAMIC_PAGE_PATTERNS: readonly string[] = [
  '/blog/:slug',
  '/blog/tag/:tagSlug',
  '/blog/author/:authorId',
  '/case-studies/:slug',
];

const staticRoutes = STATIC_ROUTE_MANIFEST.filter(
  (entry) => entry.draft !== true && !entry.redirectTo,
).map((entry) => entry.route);
const STATIC_PAGE_PATHS: ReadonlySet<string> = new Set(staticRoutes);

const localizedStaticRoutes: string[] = [];
for (const prefix of SUPPORTED_NON_DEFAULT_LOCALE_PREFIXES) {
  for (const base of LOCALIZED_BASE_PATHS) {
    if (!STATIC_PAGE_PATHS.has(base)) continue;
    localizedStaticRoutes.push(base === '/' ? prefix : `${prefix}${base}`);
  }
}
const LOCALIZED_STATIC_PATHS: ReadonlySet<string> = new Set(localizedStaticRoutes);

/**
 * Every page pattern that `vercel.json` rewrites to the SPA shell. Tests
 * assert this stays in sync with the deployed rewrite list, so a route
 * cannot be added here (or there) without the other side following.
 */
export const VALID_PAGE_ROUTE_PATTERNS: readonly string[] = [
  ...staticRoutes,
  ...localizedStaticRoutes,
  ...DYNAMIC_PAGE_PATTERNS,
  ...SUPPORTED_NON_DEFAULT_LOCALE_PREFIXES.flatMap((prefix) =>
    DYNAMIC_PAGE_PATTERNS.map((pattern) => `${prefix}${pattern}`),
  ),
];

const blogPosts = parseBlogManifest(blogManifestData);
const blogJsonPosts = parseBlogPostsJson(blogPostsData);
const BLOG_POST_SLUGS: ReadonlySet<string> = new Set([
  ...blogPosts.filter((post) => post.draft !== true && !post.redirectTo).map((post) => post.slug),
  ...blogJsonPosts
    .filter((post) => post.draft !== true && !post.redirectTo)
    .map((post) => post.slug),
]);
// The typed blog manifest parser has no tags field; read them from the raw
// manifest the same way og-metadata does, so tag existence matches the app.
const rawBlogManifest = blogManifestData as Array<{ tags?: unknown }>;
const KNOWN_TAGS: readonly string[] = Array.from(
  new Set(
    rawBlogManifest.flatMap((post) =>
      Array.isArray(post.tags)
        ? post.tags.filter((tag): tag is string => typeof tag === 'string')
        : [],
    ),
  ),
).filter(Boolean);

const CASE_STUDY_SLUGS: ReadonlySet<string> = new Set(
  parseCaseStudyManifest(caseStudiesData)
    .filter((entry) => entry.draft !== true && !entry.redirectTo)
    .map((entry) => entry.slug),
);

const authors = (authorsData ?? {}) as Record<string, { name: string; optIn?: boolean }>;
const authorOptOut = parseStringList(authorsOptOutData);

/** Prefixes that are never pages: functions and static asset trees. */
const NON_PAGE_PREFIXES: readonly string[] = [
  '/api',
  '/assets/',
  '/fonts/',
  '/og/',
  '/press-kit',
  '/__smoke/',
];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizePathname(pathname: string): string | null {
  let decoded = pathname.split(/[?#]/)[0] ?? '/';
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return null;
  }
  if (!decoded.startsWith('/')) decoded = `/${decoded}`;
  if (decoded.length > 1 && decoded.endsWith('/')) decoded = decoded.slice(0, -1);
  return decoded === '' ? '/' : decoded;
}

function hasFileExtension(pathname: string): boolean {
  const lastSegment = pathname.split('/').pop() ?? '';
  return lastSegment.includes('.');
}

function isKnownArchive(cleanPath: string): boolean | null {
  const archive = parseArchivePath(cleanPath);
  if (!archive) return null;
  return archive.kind === 'tag'
    ? findTagForSlug(archive.slug, KNOWN_TAGS) !== undefined
    : isIndexableAuthorId(archive.slug, authors, authorOptOut);
}

function isKnownDynamicPage(cleanPath: string): boolean {
  const archive = isKnownArchive(cleanPath);
  if (archive !== null) return archive;

  const blogSlug = cleanPath.match(/^\/blog\/([^/]+)$/)?.[1];
  if (blogSlug) return BLOG_POST_SLUGS.has(blogSlug);

  const caseStudySlug = cleanPath.match(/^\/case-studies\/([^/]+)$/)?.[1];
  if (caseStudySlug) return CASE_STUDY_SLUGS.has(caseStudySlug);

  return false;
}

/**
 * Classifies a pathname for the edge / preview boundary:
 * - `valid-page`: serve the SPA shell (HTTP 200 downstream).
 * - `unknown-page`: answer HTTP 404 with the NotFound body.
 * - `non-page`: API or asset request; pass through untouched so existing
 *   files serve 200 and misses stay 404.
 */
export function classifyPageRequest(pathname: string): PageRequestDisposition {
  const normalized = normalizePathname(pathname);
  if (normalized === null) return 'unknown-page';

  if (NON_PAGE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return 'non-page';
  }
  if (hasFileExtension(normalized)) return 'non-page';

  const segments = normalized.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    return 'unknown-page';
  }

  for (const prefix of SUPPORTED_NON_DEFAULT_LOCALE_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      const cleanPath = normalized.slice(prefix.length) || '/';
      if (LOCALIZED_STATIC_PATHS.has(normalized)) return 'valid-page';
      return isKnownDynamicPage(cleanPath) ? 'valid-page' : 'unknown-page';
    }
  }

  if (STATIC_PAGE_PATHS.has(normalized)) return 'valid-page';
  return isKnownDynamicPage(normalized) ? 'valid-page' : 'unknown-page';
}

export function isValidPageRoute(pathname: string): boolean {
  return classifyPageRequest(pathname) === 'valid-page';
}

/**
 * Standalone NotFound document served with HTTP 404 at the edge and in the
 * preview server. It deliberately has no canonical link (there is no
 * canonical URL for a page that does not exist) and is `noindex`.
 */
export function buildNotFoundHtml(pathname: string): string {
  const normalized = normalizePathname(pathname) ?? '/';
  const shownPath = escapeHtml(
    normalized.length > 200 ? `${normalized.slice(0, 200)}...` : normalized,
  );
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<title>404 - Page Not Found - Wraith Protocol</title>',
    `<meta name="robots" content="${NOT_FOUND_ROBOTS}" />`,
    '<style>body{margin:0;background:#0e0e0e;color:#e6e1e5;font-family:system-ui,sans-serif}main{max-width:640px;margin:0 auto;padding:96px 24px}h1{font-size:32px}code{color:#c6c6c7}a{color:#e6e1e5}</style>',
    '</head>',
    '<body>',
    '<main>',
    '<p>Error 404</p>',
    '<h1>This address is too stealth for us</h1>',
    `<p>No page exists at <code>${shownPath}</code>. It may have moved, or the link that brought you here was never real.</p>`,
    '<ul>',
    '<li><a href="/">Home</a></li>',
    '<li><a href="/blog">Blog</a></li>',
    '<li><a href="https://docs.usewraith.xyz">Docs</a></li>',
    '<li><a href="https://demo.usewraith.xyz">Demo</a></li>',
    '<li><a href="https://console.usewraith.xyz">Console</a></li>',
    '</ul>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
