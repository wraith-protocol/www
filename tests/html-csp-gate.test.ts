import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import vercelJson from '../vercel.json';
import {
  analyzeBuiltHtml,
  collectInlineHashes,
  parseCsp,
  runCli,
  sha256CspHash,
  validateHtmlDocument,
  validateSecurityHeaders,
  type HtmlCspPolicy,
  type HtmlCspViolation,
} from '../scripts/check-html-csp.mjs';

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://plausible.io; " +
  "style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
  "img-src 'self' data: blob: https://usewraith.xyz; connect-src 'self' https://plausible.io; " +
  "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; " +
  'upgrade-insecure-requests';
const DIRECTIVES = parseCsp(CSP);

const INLINE_SCRIPT = "\nwindow.__theme = 'dark';\n";
// scroll-behavior must not be mistaken for the legacy CSS behavior property.
const INLINE_CSS = 'html{scroll-behavior:smooth}body{color:#111}\n';
const JSON_LD = '{"@context":"https://schema.org","@type":"WebPage"}';

function policyFor(scripts: string[], styles: string[]): HtmlCspPolicy {
  return {
    version: 1,
    inlineScriptSha256: scripts.map((s) => sha256CspHash(s)),
    inlineStyleSha256: styles.map((s) => sha256CspHash(s)),
  };
}

const DEFAULT_POLICY = policyFor([INLINE_SCRIPT], [INLINE_CSS]);

interface FixtureOverrides {
  inlineScript?: string;
  inlineStyle?: string;
  jsonLd?: string;
  extraHead?: string;
  extraBody?: string;
}

function validHtml(overrides: FixtureOverrides = {}): string {
  const inlineScript = overrides.inlineScript ?? INLINE_SCRIPT;
  const inlineStyle = overrides.inlineStyle ?? INLINE_CSS;
  const jsonLd = overrides.jsonLd ?? JSON_LD;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Wraith Protocol</title>
    <meta name="description" content="Private payments for every chain." />
    <meta property="og:title" content="Wraith Protocol" />
    <meta property="og:description" content="Private payments for every chain." />
    <meta property="og:url" content="https://usewraith.xyz" />
    <meta property="og:image" content="https://usewraith.xyz/og/home.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="canonical" href="https://usewraith.xyz/" />
    <link rel="preload" href="/fonts/inter-400-normal.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="modulepreload" crossorigin href="/assets/index-abc123.js" />
    <script src="https://plausible.io/js/script.scroll.tagged-events.js"></script>
    <script type="application/ld+json">${jsonLd}</script>
    <style>${inlineStyle}</style>
    ${overrides.extraHead ?? ''}
  </head>
  <body>
    <img src="/logo.png" alt="" />
    <a href="https://github.com/wraith-protocol">GitHub</a>
    <script>${inlineScript}</script>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
    ${overrides.extraBody ?? ''}
  </body>
</html>
`;
}

function kinds(violations: HtmlCspViolation[]): string[] {
  return violations.map((v) => v.kind);
}

function validate(html: string, overrides: FixtureOverrides = {}, policy = DEFAULT_POLICY) {
  return validateHtmlDocument(html, { file: 'index.html', directives: DIRECTIVES, policy });
}

describe('hash and CSP parsing helpers', () => {
  it('produces CSP sha256 hash sources', () => {
    expect(sha256CspHash('')).toBe('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
  });

  it('collects only executable inline script hashes, not JSON-LD', () => {
    const html = validHtml({ jsonLd: '{"@type":"BreadcrumbList","different":true}' });
    expect(collectInlineHashes(html)).toEqual({
      scripts: [sha256CspHash(INLINE_SCRIPT)],
      styles: [sha256CspHash(INLINE_CSS)],
    });
  });

  it('parses CSP directives', () => {
    expect(parseCsp(CSP)['object-src']).toEqual(["'none'"]);
    expect(parseCsp(CSP)['script-src']).toContain('https://plausible.io');
  });
});

describe('validateHtmlDocument', () => {
  it('accepts a compliant final document, including per-route JSON-LD', () => {
    expect(validate(validHtml())).toEqual([]);
    expect(validate(validHtml({ jsonLd: '{"@type":"BreadcrumbList"}' }))).toEqual([]);
  });

  it('rejects an unapproved inline script', () => {
    const violations = validate(validHtml({ inlineScript: '\nsteal();\n' }));
    expect(kinds(violations)).toContain('unapproved-inline-script');
  });

  it('rejects an unapproved inline style', () => {
    const violations = validate(validHtml({ inlineStyle: 'body{color:red}' }));
    expect(kinds(violations)).toContain('unapproved-inline-style');
  });

  it('rejects external scripts and styles from unapproved origins', () => {
    const scriptViolations = validate(
      validHtml({ extraHead: '<script src="https://evil.example/x.js"></script>' }),
    );
    expect(kinds(scriptViolations)).toContain('unapproved-origin');

    const styleViolations = validate(
      validHtml({ extraHead: '<link rel="stylesheet" href="https://evil.example/x.css" />' }),
    );
    expect(kinds(styleViolations)).toContain('unapproved-origin');
  });

  it('rejects CSS @import of an unapproved origin even when the style hash is approved', () => {
    const css = '@import url("https://evil.example/x.css");body{color:#111}';
    const violations = validate(
      validHtml({ inlineStyle: css }),
      {},
      policyFor([INLINE_SCRIPT], [css]),
    );
    expect(kinds(violations)).toContain('unapproved-origin');
    expect(kinds(violations)).not.toContain('unapproved-inline-style');
  });

  it('rejects javascript: URLs', () => {
    const violations = validate(validHtml({ extraBody: '<a href="javascript:alert(1)">x</a>' }));
    expect(kinds(violations)).toContain('unsafe-url');
  });

  it('rejects unsafe event handler attributes', () => {
    const violations = validate(
      validHtml({ extraBody: '<img src="/x.png" onerror="alert(1)" />' }),
    );
    expect(kinds(violations)).toContain('event-handler-attribute');
  });

  it('rejects mixed content and protocol-relative subresources', () => {
    expect(
      kinds(validate(validHtml({ extraBody: '<img src="http://evil.example/x.png" />' }))),
    ).toContain('insecure-url');
    expect(
      kinds(validate(validHtml({ extraHead: '<script src="//evil.example/x.js"></script>' }))),
    ).toContain('insecure-url');
  });

  it('rejects missing critical metadata', () => {
    const noDescription = validHtml().replace(/<meta name="description"[^>]*>/, '');
    expect(kinds(validate(noDescription))).toContain('missing-metadata');

    const noCharset = validHtml().replace(/<meta charset="UTF-8" \/>/, '');
    expect(kinds(validate(noCharset))).toContain('missing-metadata');

    const noViewport = validHtml().replace(/<meta name="viewport"[^>]*>/, '');
    expect(kinds(validate(noViewport))).toContain('missing-metadata');
  });

  it('rejects duplicate metadata', () => {
    const dupOg = validHtml({
      extraHead: '<meta property="og:title" content="Again" />',
    });
    expect(kinds(validate(dupOg))).toContain('duplicate-metadata');

    const dupTitle = validHtml({ extraHead: '<title>Second</title>' });
    expect(kinds(validate(dupTitle))).toContain('duplicate-metadata');
  });

  it('rejects malformed documents missing the doctype', () => {
    const violations = validate(validHtml().replace('<!doctype html>\n', ''));
    expect(kinds(violations)).toContain('malformed-html');
  });
});

describe('validateSecurityHeaders', () => {
  const globalRule = (
    vercelJson as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    }
  ).headers.find((entry) => entry.source === '/(.*)')!;
  const globalHeaders = Object.fromEntries(
    globalRule.headers.map(({ key, value }) => [key, value]),
  );

  it('accepts the served vercel.json global headers', () => {
    expect(validateSecurityHeaders(globalHeaders)).toEqual([]);
  });

  it('rejects missing critical headers', () => {
    const { 'Strict-Transport-Security': _dropped, ...rest } = globalHeaders;
    expect(kinds(validateSecurityHeaders(rest))).toContain('missing-security-header');
  });

  it('rejects a CSP that drops object-src hardening or adds wildcards', () => {
    const noObjectSrc = { ...globalHeaders, 'Content-Security-Policy': "default-src 'self'" };
    expect(kinds(validateSecurityHeaders(noObjectSrc))).toContain('insecure-csp');

    const wildcard = {
      ...globalHeaders,
      'Content-Security-Policy': CSP.replace('https://plausible.io', '*'),
    };
    expect(kinds(validateSecurityHeaders(wildcard))).toContain('insecure-csp');
  });
});

describe('analyzeBuiltHtml over final dist output', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function fixtureRoot(html: string): string {
    const root = mkdtempSync(join(tmpdir(), 'wraith-html-csp-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(join(root, 'dist', 'index.html'), html, 'utf8');
    const headers = [
      { key: 'Content-Security-Policy', value: CSP },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=()' },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
    ];
    writeFileSync(
      join(root, 'vercel.json'),
      JSON.stringify({ headers: [{ source: '/(.*)', headers }] }),
      'utf8',
    );
    return root;
  }

  it('passes a compliant dist and fails when final HTML is tampered with', () => {
    const root = fixtureRoot(validHtml());
    const report = analyzeBuiltHtml(root, { policy: DEFAULT_POLICY });
    expect(report.passed).toBe(true);
    expect(report.htmlFiles).toEqual(['index.html']);

    writeFileSync(
      join(root, 'dist', 'index.html'),
      validHtml({ extraBody: '<button onclick="steal()">x</button>' }),
      'utf8',
    );
    const tampered = analyzeBuiltHtml(root, { policy: DEFAULT_POLICY });
    expect(tampered.passed).toBe(false);
    expect(kinds(tampered.violations)).toContain('event-handler-attribute');
  });

  it('fails when dist does not exist instead of checking source templates', () => {
    const root = mkdtempSync(join(tmpdir(), 'wraith-html-csp-'));
    tempDirs.push(root);
    expect(existsSync(join(root, 'dist'))).toBe(false);
    const report = analyzeBuiltHtml(root, { policy: DEFAULT_POLICY });
    expect(report.passed).toBe(false);
    expect(kinds(report.violations)).toContain('missing-dist');
    expect(runCli([], root).exitCode).toBe(1);
  });
});
