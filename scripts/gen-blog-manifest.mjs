import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const defaultContentDir = path.join(rootDir, 'src', 'content', 'blog');
const defaultBlogPostsPath = path.join(rootDir, 'src', 'data', 'blog-posts.json');
const defaultOutputPath = path.join(rootDir, 'src', 'data', 'blog-manifest.json');

export const SITE_URL = 'https://usewraith.xyz';
export const SUPPORTED_LOCALES = ['en', 'es', 'pt'];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Validates that a value is a real ISO-8601 date (YYYY-MM-DD or full timestamp)
 * and rejects impossible calendar dates like 2026-02-30.
 */
export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    return false;
  }
  const datePart = value.slice(0, 10);
  const [yearStr, monthStr, dayStr] = datePart.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }

  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day
  );
}

/**
 * Parse YAML frontmatter from an MDX/Markdown source string using a structured
 * YAML parser. Throws on malformed or unclosed frontmatter blocks.
 */
export function parseFrontmatter(source, sourceLabel = '<input>') {
  if (typeof source !== 'string') {
    throw new Error(`${sourceLabel}: source must be a string`);
  }

  const normalized = source.replace(/^\uFEFF/, '');
  if (!/^---(?:\r?\n|$)/.test(normalized)) {
    throw new Error(`${sourceLabel}: missing YAML frontmatter block`);
  }

  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    throw new Error(`${sourceLabel}: unclosed or malformed YAML frontmatter block`);
  }

  const yamlSource = match[1];
  const content = normalized.slice(match[0].length);

  let parsed;
  try {
    parsed = parseYaml(yamlSource);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${sourceLabel}: invalid YAML frontmatter (${message})`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${sourceLabel}: YAML frontmatter must be a mapping/object`);
  }

  return { data: parsed, content };
}

function getSlugFromFilename(filename) {
  return filename.replace(/\.mdx?$/, '');
}

/**
 * Validate and normalize a single blog post record into a canonical manifest entry.
 */
export function validateBlogPost(raw, sourceLabel) {
  const errors = [];

  const slug = typeof raw.slug === 'string' ? raw.slug.trim() : '';
  if (!slug || /\s|[/\\]/.test(slug)) {
    errors.push(`field "slug" must be a non-empty URL-safe slug (got ${JSON.stringify(raw.slug)})`);
  }

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) {
    errors.push(`field "title" is required and must be a non-empty string`);
  }

  const rawDate = raw.date ?? raw.publishedAt;
  let normalizedDate = '';
  if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
    normalizedDate = rawDate.toISOString().slice(0, 10);
  } else if (typeof rawDate === 'string' && isValidIsoDate(rawDate.trim())) {
    normalizedDate = rawDate.trim();
  } else {
    errors.push(
      `field "date" (or "publishedAt") must be a valid ISO-8601 date (got ${JSON.stringify(rawDate)})`,
    );
  }

  const author = typeof raw.author === 'string' ? raw.author.trim() : '';
  if (!author) {
    errors.push(`field "author" is required and must be a non-empty string`);
  }

  const excerpt = typeof raw.excerpt === 'string' ? raw.excerpt.trim() : '';
  if (!excerpt) {
    errors.push(`field "excerpt" is required and must be a non-empty string`);
  }

  let tags = [];
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags)) {
      errors.push(`field "tags" must be an array of non-empty strings`);
    } else {
      const cleanedTags = [];
      for (const tag of raw.tags) {
        if (typeof tag !== 'string' || tag.trim().length === 0) {
          errors.push(
            `field "tags" must only contain non-empty strings (got ${JSON.stringify(tag)})`,
          );
        } else {
          cleanedTags.push(tag.trim());
        }
      }
      tags = cleanedTags;
    }
  }

  let locale = 'en';
  if (raw.locale !== undefined) {
    if (typeof raw.locale !== 'string' || !SUPPORTED_LOCALES.includes(raw.locale.trim())) {
      errors.push(
        `field "locale" must be one of [${SUPPORTED_LOCALES.join(', ')}] (got ${JSON.stringify(raw.locale)})`,
      );
    } else {
      locale = raw.locale.trim();
    }
  }

  let draft = false;
  if (raw.draft !== undefined) {
    if (typeof raw.draft !== 'boolean') {
      errors.push(`field "draft" must be a boolean (got ${JSON.stringify(raw.draft)})`);
    } else {
      draft = raw.draft;
    }
  }

  let redirectTo;
  if (raw.redirectTo !== undefined) {
    if (typeof raw.redirectTo !== 'string' || raw.redirectTo.trim().length === 0) {
      errors.push(`field "redirectTo" must be a non-empty string when present`);
    } else {
      redirectTo = raw.redirectTo.trim();
    }
  }

  if (errors.length > 0) {
    throw new Error(`Blog validation failed for ${sourceLabel}:\n  - ${errors.join('\n  - ')}`);
  }

  const entry = {
    slug,
    title,
    excerpt,
    date: normalizedDate,
    author,
    tags,
    locale,
    draft,
    url: `${SITE_URL}/blog/${slug}`,
  };

  if (redirectTo !== undefined) {
    entry.redirectTo = redirectTo;
  }

  return entry;
}

/**
 * Build a deterministic, validated blog manifest from an array of MDX source
 * descriptors (`{ filename, source }`) and optional legacy JSON post entries.
 */
export function buildBlogManifest(mdxSources, legacyJsonEntries = []) {
  const entries = [];
  const seenMdxSlugs = new Map();

  for (const item of mdxSources) {
    const label = item.filename || '<mdx>';
    const { data } = parseFrontmatter(item.source, label);
    const derivedSlug =
      typeof data.slug === 'string' && data.slug.trim().length > 0
        ? data.slug.trim()
        : getSlugFromFilename(label);

    const validated = validateBlogPost({ ...data, slug: derivedSlug }, label);

    if (seenMdxSlugs.has(validated.slug)) {
      throw new Error(
        `Duplicate blog slug "${validated.slug}" in ${label} (already defined in ${seenMdxSlugs.get(validated.slug)})`,
      );
    }
    seenMdxSlugs.set(validated.slug, label);
    entries.push(validated);
  }

  const seenLegacySlugs = new Set();
  for (let i = 0; i < legacyJsonEntries.length; i++) {
    const raw = legacyJsonEntries[i];
    if (!raw || typeof raw !== 'object') continue;
    const slug = typeof raw.slug === 'string' ? raw.slug.trim() : '';
    if (slug && seenLegacySlugs.has(slug)) {
      throw new Error(`Duplicate blog slug "${slug}" in blog-posts.json[${i}]`);
    }
    if (slug) seenLegacySlugs.add(slug);

    // MDX entries take precedence over legacy blog-posts.json fallback entries.
    if (slug && seenMdxSlugs.has(slug)) continue;

    const validated = validateBlogPost(raw, `blog-posts.json[${i}]`);
    entries.push(validated);
  }

  // Deterministic ordering: newest date first, then slug ascending.
  entries.sort((a, b) => {
    const timeDiff = new Date(b.date).getTime() - new Date(a.date).getTime();
    if (timeDiff !== 0) return timeDiff;
    return a.slug.localeCompare(b.slug);
  });

  return entries;
}

/**
 * JSON.stringify with short string arrays kept on one line, matching Prettier's
 * formatting so builds never leave a formatting diff in blog-manifest.json.
 */
export function formatManifest(entries) {
  const json = JSON.stringify(entries, null, 2);
  return (
    json.replace(
      /^( *)("[^"\n]+": )\[\n((?: *"(?:[^"\\\n]|\\.)*",?\n)+) *\]/gm,
      (match, indent, key, body) => {
        const items = body
          .trim()
          .split('\n')
          .map((line) => line.trim().replace(/,$/, ''));
        const inline = `${indent}${key}[${items.join(', ')}]`;
        return inline.length + 1 <= 100 ? inline : match;
      },
    ) + '\n'
  );
}

export function generateBlogManifest(options = {}) {
  const contentDir = options.contentDir ?? defaultContentDir;
  const blogPostsPath = options.blogPostsPath ?? defaultBlogPostsPath;
  const outputPath = options.outputPath ?? defaultOutputPath;

  const mdxSources = [];
  if (fs.existsSync(contentDir)) {
    const files = fs
      .readdirSync(contentDir)
      .filter((f) => f.endsWith('.mdx') || f.endsWith('.md'))
      .sort();

    for (const filename of files) {
      const filePath = path.join(contentDir, filename);
      mdxSources.push({
        filename,
        source: fs.readFileSync(filePath, 'utf8'),
      });
    }
  }

  let legacyEntries = [];
  if (fs.existsSync(blogPostsPath)) {
    const parsed = JSON.parse(fs.readFileSync(blogPostsPath, 'utf8'));
    if (Array.isArray(parsed)) {
      legacyEntries = parsed;
    }
  }

  const entries = buildBlogManifest(mdxSources, legacyEntries);
  fs.writeFileSync(outputPath, formatManifest(entries), 'utf8');
  return entries;
}

function main() {
  const entries = generateBlogManifest();
  console.log(`Generated blog-manifest.json with ${entries.length} posts`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
