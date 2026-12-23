import { describe, expect, it } from 'vitest';

// @ts-expect-error plain .mjs gate script, no type declarations
import { sha256Base64, validateCsp, validateHtml } from '../scripts/check-html-csp.mjs';
import policy from '../scripts/html-csp-policy.json';

const goodHtml = `<!doctype html><html><head>
<meta charset="UTF-8" /><meta name="viewport" content="width=device-width" />
<meta name="description" content="x" /><title>T</title>
<style>body{color:#fff}</style>
<script src="https://plausible.io/js/script.js"></script>
<script>window.__gate = true;</script>
</head><body><img src="/og/home.png" /></body></html>`;

describe('post-build HTML/CSP gate', () => {
  it('accepts approved output and hashes inline script/style', () => {
    const { errors, inlineHashes } = validateHtml(
      goodHtml,
      { ...policy, approvedInlineScriptHashes: [sha256Base64('window.__gate = true;')] },
      'index.html',
    );
    expect(errors).toEqual([]);
    expect(inlineHashes.script).toHaveLength(1);
    expect(inlineHashes.style).toHaveLength(1);
    expect(inlineHashes.script[0]).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/);
  });

  it('rejects unapproved script/style/image origins', () => {
    const html = goodHtml.replace(
      '</head>',
      '<script src="https://evil.example/x.js"></script><link rel="stylesheet" href="https://evil.example/x.css" /></head>',
    );
    const { errors } = validateHtml(html, policy);
    expect(errors.some((e: string) => e.includes('unapproved script origin'))).toBe(true);
    expect(errors.some((e: string) => e.includes('unapproved style origin'))).toBe(true);
  });

  it('rejects javascript: URLs, event attributes and mixed content', () => {
    const html = goodHtml.replace(
      '<body>',
      '<body><a href="javascript:alert(1)" onclick="x()">x</a><img src="http://example.com/x.png" />',
    );
    const { errors } = validateHtml(html, policy);
    expect(errors.some((e: string) => e.includes('javascript:'))).toBe(true);
    expect(errors.some((e: string) => e.includes('event attribute'))).toBe(true);
    expect(errors.some((e: string) => e.includes('mixed content'))).toBe(true);
  });

  it('rejects missing and duplicate critical metadata', () => {
    const missing = validateHtml(goodHtml.replace(/<meta name="description"[^>]*>/, ''), policy);
    expect(missing.errors.some((e: string) => e.includes('missing critical metadata'))).toBe(true);
    const dup = validateHtml(goodHtml.replace('</title>', '</title><title>Again</title>'), policy);
    expect(dup.errors.some((e: string) => e.includes('exactly one <title>'))).toBe(true);
  });

  it('validates critical CSP directives and origins', () => {
    const good = `default-src 'self'; script-src 'self' ${(policy.approvedInlineScriptHashes ?? []).join(' ')} https://plausible.io; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;
    expect(validateCsp(good, policy)).toEqual([]);
    const bad = 'default-src *; script-src https://evil.example';
    const errors = validateCsp(bad, policy);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects an unapproved inline script not in the reviewed baseline', () => {
    const html = goodHtml.replace('window.__gate = true;', 'window.__evil = true;');
    const { errors } = validateHtml(html, policy);
    expect(errors.some((e: string) => e.includes('unapproved inline script'))).toBe(true);
  });

  it('rejects unsafe-inline script-src and missing approved hashes', () => {
    const unsafe =
      "default-src 'self'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
    const errors = validateCsp(unsafe, policy);
    expect(errors.some((e: string) => e.includes("must not allow 'unsafe-inline'"))).toBe(true);
    expect(errors.some((e: string) => e.includes('missing approved inline hash'))).toBe(true);
  });

  it('hashes are deterministic', () => {
    expect(sha256Base64('body{}')).toBe(sha256Base64('body{}'));
  });
});
