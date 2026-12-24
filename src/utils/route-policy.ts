import blogManifestData from '../data/blog-manifest.json';
import caseStudiesData from '../data/case-studies.json';
import authorsData from '../data/authors.json';
import authorsOptOutData from '../data/authors-optout.json';
import {
  LOCALE_PREFIXED_STATIC_PAGES,
  STATIC_ROUTE_MANIFEST,
  SUPPORTED_NON_DEFAULT_LOCALE_PREFIXES,
} from './manifests';
import { isIndexableAuthorId, isValidArchiveSlug } from './blog-archives';

interface BlogManifestEntry {
  slug: string;
  tags?: readonly string[];
  draft?: boolean;
  redirectTo?: string;
}

interface CaseStudyEntry {
  slug: string;
  draft?: boolean;
  redirectTo?: string;
}

interface CaseStudiesData {
  entries?: readonly CaseStudyEntry[];
}

const staticRoutes = new Set(
  STATIC_ROUTE_MANIFEST.filter((entry) => entry.draft !== true && !entry.redirectTo).map(
    (entry) => entry.route,
  ),
);

const blogManifest = blogManifestData as readonly BlogManifestEntry[];
const blogPostRoutes = new Set(
  blogManifest
    .filter((entry) => entry.draft !== true && !entry.redirectTo)
    .map((entry) => `/blog/${entry.slug}`),
);

const archiveRoutes = new Set<string>();

for (const entry of blogManifest) {
  if (entry.draft === true || entry.redirectTo) continue;
  for (const tag of entry.tags ?? []) {
    const slug = String(tag)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (isValidArchiveSlug(slug)) {
      archiveRoutes.add(`/blog/tag/${slug}`);
    }
  }
}

for (const id of Object.keys(authorsData)) {
  if (
    isIndexableAuthorId(id, authorsData as Record<string, { optIn?: boolean }>, authorsOptOutData)
  ) {
    archiveRoutes.add(`/blog/author/${id}`);
  }
}

const caseStudies = (caseStudiesData as CaseStudiesData).entries ?? [];
const caseStudyRoutes = new Set(
  caseStudies
    .filter((entry) => entry.draft !== true && !entry.redirectTo)
    .map((entry) => `/case-studies/${entry.slug}`),
);

const dynamicRoutes = new Set([...blogPostRoutes, ...archiveRoutes, ...caseStudyRoutes]);
const localizedBasePaths = new Set(LOCALE_PREFIXED_STATIC_PAGES);

function normalizePagePath(pathname: string): string | null {
  if (!pathname.startsWith('/') || pathname.includes('//')) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded === '/') return decoded;
  if (!decoded.startsWith('/') || decoded.includes('//')) return null;
  return decoded.endsWith('/') ? decoded.slice(0, -1) : decoded;
}

/**
 * Checks whether a pathname is a real application page.
 *
 * The result is shared by the Vercel middleware and local preview server so
 * unknown paths cannot fall through to the SPA shell with a 200 status.
 */
export function isKnownPageRoute(pathname: string): boolean {
  const normalized = normalizePagePath(pathname);
  if (!normalized) return false;

  if (staticRoutes.has(normalized) || dynamicRoutes.has(normalized)) {
    return true;
  }

  for (const prefix of ['/en', ...SUPPORTED_NON_DEFAULT_LOCALE_PREFIXES]) {
    if (normalized === prefix) {
      return localizedBasePaths.has('/');
    }
    if (!normalized.startsWith(`${prefix}/`)) continue;

    const stripped = normalized.slice(prefix.length);
    if (!staticRoutes.has(stripped) && !dynamicRoutes.has(stripped)) {
      return false;
    }

    const firstSegment = `/${stripped.split('/').filter(Boolean)[0] ?? ''}`;
    return localizedBasePaths.has(firstSegment);
  }

  return false;
}

/**
 * Directories that only ever hold static files or serverless functions.
 *
 * vercel.json excludes every one of these from the SPA rewrite, so a missing
 * file inside them falls through to Vercel's filesystem 404 instead of the
 * SPA shell. Keep the two lists in sync; the routing tests enforce it.
 */
export const STATIC_ASSET_NAMESPACES = [
  'api',
  'assets',
  'fonts',
  'logos',
  'og',
  'press-kit',
  'feed',
  '.well-known',
] as const;

/**
 * Files served from the root of the build output (`public/` plus generated
 * files). The routing tests check this list against `public/`.
 */
export const ROOT_STATIC_FILES: ReadonlySet<string> = new Set([
  '/android-chrome-192x192.png',
  '/android-chrome-512x512.png',
  '/apple-touch-icon.png',
  '/architecture.svg',
  '/favicon-16x16.png',
  '/favicon-32x32.png',
  '/favicon.ico',
  '/feed.xml',
  '/index.html',
  '/logo.png',
  '/og-image.png',
  '/press-kit.zip',
  '/robots.txt',
  '/site.webmanifest',
  '/sitemap.xml',
]);

/**
 * Checks whether the middleware should hand a path to Vercel's filesystem
 * routing untouched. Only real asset namespaces and known root files qualify;
 * any other dotted path (e.g. `/missing.js`) is treated as an unknown page so
 * it gets a 404 rather than the SPA shell from the catch-all rewrite.
 */
export function isStaticAssetPath(pathname: string): boolean {
  if (ROOT_STATIC_FILES.has(pathname)) return true;

  return STATIC_ASSET_NAMESPACES.some(
    (namespace) => pathname === `/${namespace}` || pathname.startsWith(`/${namespace}/`),
  );
}
