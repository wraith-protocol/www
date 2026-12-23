import { describe, expect, it } from 'vitest';
import {
  buildBlogManifest,
  isValidIsoDate,
  parseFrontmatter,
  validateBlogPost,
} from '../../scripts/gen-blog-manifest.mjs';
import { getPosts as getRssPosts } from '../../scripts/gen-rss.mjs';
import { getBlogRoutes, getBlogTagRoutes } from '../../scripts/sitemap';
import blogManifest from '../data/blog-manifest.json';
import { getAllPosts, getRelatedPosts } from '../utils/blog';
import { listOgImageJobs } from '../utils/og-metadata';

describe('structured blog manifest parser & validator', () => {
  it('parses YAML block arrays, flow arrays, quoted strings with colons, multiline scalars, and Unicode', () => {
    const mdx = `---
title: "Stealth: Private Payments — 日本語 & Café 🚀"
date: "2026-09-01"
author: 'lena-vogt'
excerpt: >
  A multiline folded summary that spans
  multiple lines with "quoted" text and café accents.
tags:
  - cryptography
  - stealth-payments
  - "privacidad: español"
locale: es
draft: false
---

Body content here.
`;

    const { data, content } = parseFrontmatter(mdx, 'unicode-post.mdx');
    expect(data.title).toBe('Stealth: Private Payments — 日本語 & Café 🚀');
    expect(data.tags).toEqual(['cryptography', 'stealth-payments', 'privacidad: español']);
    expect(data.locale).toBe('es');
    expect(data.draft).toBe(false);
    expect(String(data.excerpt)).toContain('A multiline folded summary that spans');
    expect(content.trim()).toBe('Body content here.');

    const manifest = buildBlogManifest([{ filename: 'unicode-post.mdx', source: mdx }]);
    expect(manifest).toHaveLength(1);
    expect(manifest[0]).toMatchObject({
      slug: 'unicode-post',
      title: 'Stealth: Private Payments — 日本語 & Café 🚀',
      date: '2026-09-01',
      author: 'lena-vogt',
      tags: ['cryptography', 'stealth-payments', 'privacidad: español'],
      locale: 'es',
      draft: false,
      url: 'https://usewraith.xyz/blog/unicode-post',
    });
  });

  it('supports literal multiline YAML blocks (|)', () => {
    const mdx = `---
title: "Literal Block Test"
date: "2026-09-02"
author: "wraith-team"
excerpt: |
  Line one.
  Line two.
tags: ["privacy"]
---
Body.
`;
    const manifest = buildBlogManifest([{ filename: 'literal.mdx', source: mdx }]);
    expect(manifest[0]?.excerpt).toBe('Line one.\nLine two.');
  });

  it('rejects duplicate slugs across MDX files', () => {
    const postA = `---
slug: same-slug
title: "Post A"
date: "2026-08-01"
author: "wraith-team"
excerpt: "Excerpt A"
---
Body A`;
    const postB = `---
slug: same-slug
title: "Post B"
date: "2026-08-02"
author: "wraith-team"
excerpt: "Excerpt B"
---
Body B`;

    expect(() =>
      buildBlogManifest([
        { filename: 'a.mdx', source: postA },
        { filename: 'b.mdx', source: postB },
      ]),
    ).toThrow(/Duplicate blog slug "same-slug"/);
  });

  it('rejects malformed, missing, unclosed, or non-object frontmatter', () => {
    expect(() => parseFrontmatter('No frontmatter here', 'no-fm.mdx')).toThrow(
      /missing YAML frontmatter/,
    );
    expect(() => parseFrontmatter('---\ntitle: Unclosed\n', 'unclosed.mdx')).toThrow(
      /unclosed or malformed/,
    );
    expect(() => parseFrontmatter('---\ntitle: [unterminated\n---\nBody', 'bad-yaml.mdx')).toThrow(
      /invalid YAML frontmatter/,
    );
    expect(() => parseFrontmatter('---\n- just\n- a\n- list\n---\nBody', 'list.mdx')).toThrow(
      /must be a mapping\/object/,
    );
  });

  it('validates required fields, ISO dates, authors, tags, locale, and draft state', () => {
    expect(isValidIsoDate('2026-08-12')).toBe(true);
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('not-a-date')).toBe(false);

    expect(() =>
      validateBlogPost(
        {
          slug: 'bad-post',
          title: '',
          date: '2026-02-30',
          author: '',
          excerpt: '',
          tags: 'not-an-array',
          locale: 'fr',
          draft: 'yes',
        },
        'bad-post.mdx',
      ),
    ).toThrow(/Blog validation failed/);
  });

  it('sorts manifest entries deterministically by date descending then slug ascending', () => {
    const makeMdx = (title: string, date: string) => `---
title: "${title}"
date: "${date}"
author: "wraith-team"
excerpt: "Summary for ${title}"
---
Body`;

    const manifest = buildBlogManifest([
      { filename: 'zeta.mdx', source: makeMdx('Zeta', '2026-08-10') },
      { filename: 'alpha.mdx', source: makeMdx('Alpha', '2026-08-10') },
      { filename: 'newest.mdx', source: makeMdx('Newest', '2026-08-15') },
    ]);

    expect(manifest.map((p) => p.slug)).toEqual(['newest', 'alpha', 'zeta']);
  });
});

describe('single blog manifest shared across app, RSS, sitemap, related posts, and OG', () => {
  it('all consumers expose the exact same published post slugs from blog-manifest.json', () => {
    const publishedManifestSlugs = blogManifest
      .filter((p) => !(p as { draft?: boolean }).draft)
      .map((p) => p.slug)
      .sort();

    const appSlugs = getAllPosts()
      .map((p) => p.slug)
      .sort();
    const rssSlugs = getRssPosts()
      .map((p) => p.slug)
      .sort();
    const sitemapSlugs = getBlogRoutes()
      .map((r) => r.route.replace(/^\/blog\//, ''))
      .sort();
    const ogPostSlugs = Array.from(
      new Set(
        listOgImageJobs()
          .filter((j) => j.kind === 'post')
          .map((j) => j.routePath.replace(/^\/blog\//, '')),
      ),
    ).sort();

    expect(appSlugs).toEqual(publishedManifestSlugs);
    expect(rssSlugs).toEqual(publishedManifestSlugs);
    expect(sitemapSlugs).toEqual(publishedManifestSlugs);
    expect(ogPostSlugs).toEqual(publishedManifestSlugs);

    // Tag routes and related posts also align with the manifest
    expect(getBlogTagRoutes().length).toBeGreaterThan(0);
    expect(getRelatedPosts(publishedManifestSlugs[0]!, 3).length).toBeGreaterThan(0);
  });
});
