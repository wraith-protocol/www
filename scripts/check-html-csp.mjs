/**
 * check-html-csp.mjs
 *
 * Post-build HTML and CSP compatibility gate. Runs against the final
 * `dist/` output (after Vite, CSS inlining, OG metadata patching, sitemap
 * and RSS generation), never against source templates, and fails when a
 * post-processing step produced output the served Content-Security-Policy
 * would block or, worse, output that smuggles executable content past it.
 *
 * For every HTML file under `dist/` (and every CSS asset) it rejects:
 *
 *   - unapproved external origins for scripts, styles, images, fonts,
 *     frames, objects, forms and other subresources (approved origins are
 *     read from the CSP served by `vercel.json`, the single global rule)
 *   - `javascript:` / `vbscript:` / `data:text/html` URLs and unsafe event
 *     handler attributes (`onclick=`, `onerror=`, ...) and `srcdoc`
 *   - mixed content and insecure URLs (`http://`, protocol-relative `//`)
 *     in any URL-bearing attribute, `<meta>` URL content, inline style,
 *     or CSS `url()` / `@import`
 *   - executable inline `<script>` / `<style>` blocks whose SHA-256 hash
 *     is not listed in `scripts/html-csp-policy.json`
 *   - duplicate or missing critical metadata (title, charset, viewport,
 *     description, Open Graph / Twitter tags, canonical link)
 *   - malformed documents (missing doctype, `<head>` or `</html>`)
 *
 * It also validates the security headers served for `/(.*)` in
 * `vercel.json`: the CSP must exist, keep `object-src 'none'`,
 * `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'` and
 * `upgrade-insecure-requests`, carry no wildcard origins, and be
 * accompanied by HSTS, `nosniff`, frame, referrer, permissions and COOP
 * headers.
 *
 * Usage (run after `pnpm build`):
 *   node scripts/check-html-csp.mjs
 *   node scripts/check-html-csp.mjs --json
 *   node scripts/check-html-csp.mjs --root <dir>
 *
 * Regenerate the inline hash policy after a deliberate, reviewed change
 * to an inline bootstrap script or to the inlined critical CSS:
 *   node scripts/check-html-csp.mjs --write
 * This rewrites `scripts/html-csp-policy.json` from the current `dist/`
 * output. Review the resulting diff before committing it: `--write`
 * blesses exactly the inline output present in `dist/` at that moment.
 *
 * Exit codes:
 *   0 — final HTML, CSS assets and served headers are CSP-compatible
 *   1 — one or more violations, or `dist/` does not exist yet
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const POLICY_RELATIVE_PATH = join('scripts', 'html-csp-policy.json');
export const VERCEL_RELATIVE_PATH = 'vercel.json';

const EXECUTABLE_SCRIPT_TYPES = new Set([
  '',
  'module',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
]);

const REQUIRED_META_KEYS = [
  'description',
  'og:title',
  'og:description',
  'og:url',
  'og:image',
  'twitter:card',
];

const URL_ATTRIBUTES = [
  'href',
  'src',
  'action',
  'formaction',
  'data',
  'poster',
  'background',
  'cite',
  'longdesc',
  'code',
  'codebase',
  'usemap',
  'xlink:href',
];

const FONT_EXTENSIONS = new Set(['.woff2', '.woff', '.ttf', '.otf', '.eot']);
const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.gif',
  '.svg',
  '.ico',
]);

/** SHA-256 of `text` in CSP hash-source form (`sha256-<base64>`). */
export function sha256CspHash(text) {
  return `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;
}

/** Parse a CSP header value into a `{ directive: token[] }` record. */
export function parseCsp(csp) {
  const directives = {};
  for (const part of String(csp ?? '').split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    directives[tokens[0].toLowerCase()] = tokens.slice(1);
  }
  return directives;
}

function parseAttributes(tag) {
  const attrs = {};
  const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(tag)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&Tab;/g, '\t')
    .replace(/&NewLine;/g, '\n');
}

function classifyUrl(rawValue) {
  const value = decodeEntities(rawValue)
    .replace(/[\t\r\n]/g, '')
    .trim();
  if (!value) return { kind: 'empty' };

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'javascript' || scheme === 'vbscript' || scheme === 'livescript') {
      return { kind: 'unsafe', value };
    }
    if (scheme === 'data') {
      return /^data:text\/html/i.test(value) ? { kind: 'unsafe', value } : { kind: 'data', value };
    }
    if (scheme === 'blob') return { kind: 'blob', value };
    if (scheme === 'http') return { kind: 'insecure', value };
    if (scheme === 'https') {
      try {
        return { kind: 'https', value, url: new URL(value) };
      } catch {
        return { kind: 'insecure', value };
      }
    }
    return { kind: 'other', value };
  }

  if (value.startsWith('//')) return { kind: 'insecure', value };
  return { kind: 'relative', value };
}

function originAllowed(url, tokens) {
  const { protocol, hostname, origin } = url;
  for (const token of tokens) {
    const candidate = token.toLowerCase();
    if (candidate === '*') return true;
    if (candidate === 'https:' && protocol === 'https:') return true;
    if (candidate === origin) return true;
    if (candidate === hostname) return true;
    if (candidate.startsWith('*.')) {
      const suffix = candidate.slice(1);
      if (hostname.endsWith(suffix) && hostname.length > suffix.length) return true;
    }
    if (candidate.startsWith('https://*.')) {
      const suffix = candidate.slice('https://*.'.length - 1);
      if (protocol === 'https:' && hostname.endsWith(suffix) && hostname.length > suffix.length) {
        return true;
      }
    }
  }
  return false;
}

function resolveDirectiveTokens(chain, directives) {
  for (const name of chain) {
    if (directives[name]) return { name, tokens: directives[name] };
  }
  return { name: chain[chain.length - 1], tokens: null };
}

function checkResourceUrl({ raw, label, chain, directives, file, violations, seen }) {
  const classified = classifyUrl(raw);
  if (classified.kind === 'empty') return;
  if (classified.kind === 'unsafe') {
    pushOnce(violations, seen, {
      file,
      kind: 'unsafe-url',
      message: `${file}: ${label} uses unsafe URL scheme in ${JSON.stringify(raw)}`,
    });
    return;
  }
  if (classified.kind === 'insecure') {
    pushOnce(violations, seen, {
      file,
      kind: 'insecure-url',
      message: `${file}: ${label} uses insecure or protocol-relative URL ${JSON.stringify(raw)} (mixed content)`,
    });
    return;
  }
  if (classified.kind === 'other') {
    pushOnce(violations, seen, {
      file,
      kind: 'unapproved-origin',
      message: `${file}: ${label} uses unsupported URL scheme in ${JSON.stringify(raw)}`,
    });
    return;
  }

  const { tokens } = resolveDirectiveTokens(chain, directives);
  const detail = `${file}: ${label} URL ${JSON.stringify(raw)} is not allowed by CSP ${chain.join(' or ')}`;
  if (!tokens) {
    pushOnce(violations, seen, { file, kind: 'unapproved-origin', message: detail });
    return;
  }
  if (tokens.length === 1 && tokens[0] === "'none'") {
    pushOnce(violations, seen, { file, kind: 'unapproved-origin', message: detail });
    return;
  }
  if (classified.kind === 'relative') {
    if (!tokens.includes("'self'") && !tokens.includes('*')) {
      pushOnce(violations, seen, { file, kind: 'unapproved-origin', message: detail });
    }
    return;
  }
  if (classified.kind === 'data' || classified.kind === 'blob') {
    if (!tokens.includes(`${classified.kind}:`)) {
      pushOnce(violations, seen, { file, kind: 'unapproved-origin', message: detail });
    }
    return;
  }
  if (classified.kind === 'https' && !originAllowed(classified.url, tokens)) {
    pushOnce(violations, seen, { file, kind: 'unapproved-origin', message: detail });
  }
}

function pushOnce(violations, seen, violation) {
  const key = `${violation.kind}:${violation.message}`;
  if (seen.has(key)) return;
  seen.add(key);
  violations.push(violation);
}

function cssUrlChain(target) {
  const path = target.split(/[?#]/)[0].toLowerCase();
  const ext = extname(path);
  if (FONT_EXTENSIONS.has(ext)) return ['font-src', 'default-src'];
  if (IMAGE_EXTENSIONS.has(ext)) return ['img-src', 'default-src'];
  if (ext === '.css') return ['style-src', 'default-src'];
  if (ext === '.js' || ext === '.mjs') return ['script-src', 'default-src'];
  return ['default-src'];
}

function checkCssText(text, { label, file, directives, violations, seen, allowImports = true }) {
  if (/expression\s*\(/i.test(text)) {
    pushOnce(violations, seen, {
      file,
      kind: 'unsafe-css',
      message: `${file}: ${label} contains CSS expression()`,
    });
  }
  if (/-moz-binding/i.test(text) || /(?<![\w-])behavior\s*:/i.test(text)) {
    pushOnce(violations, seen, {
      file,
      kind: 'unsafe-css',
      message: `${file}: ${label} contains legacy executable CSS (binding/behavior)`,
    });
  }

  if (allowImports) {
    const importRe =
      /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|"([^"]*)"|'([^']*)')/gi;
    let match;
    while ((match = importRe.exec(text)) !== null) {
      const target = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? '';
      if (!target) continue;
      checkResourceUrl({
        raw: target,
        label: `${label} @import`,
        chain: ['style-src', 'default-src'],
        directives,
        file,
        violations,
        seen,
      });
    }
  }

  const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
  let match;
  while ((match = urlRe.exec(text)) !== null) {
    const target = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!target || target.startsWith('#')) continue;
    checkResourceUrl({
      raw: target,
      label: `${label} url()`,
      chain: cssUrlChain(target),
      directives,
      file,
      violations,
      seen,
    });
  }
}

function extractBlocks(html, tagName) {
  const blocks = [];
  const re = new RegExp(`(<${tagName}\\b[^>]*>)([\\s\\S]*?)</${tagName}\\s*>`, 'gi');
  let match;
  while ((match = re.exec(html)) !== null) {
    blocks.push({ openingTag: match[1], attrs: parseAttributes(match[1]), body: match[2] });
  }
  return blocks;
}

/** Collect the SHA-256 CSP hashes of executable inline scripts and styles in `html`. */
export function collectInlineHashes(html) {
  const scripts = new Set();
  const styles = new Set();
  for (const block of extractBlocks(html, 'script')) {
    if (block.attrs.src) continue;
    const type = (block.attrs.type ?? '').trim().toLowerCase();
    if (EXECUTABLE_SCRIPT_TYPES.has(type)) scripts.add(sha256CspHash(block.body));
  }
  for (const block of extractBlocks(html, 'style')) {
    styles.add(sha256CspHash(block.body));
  }
  return { scripts: [...scripts].sort(), styles: [...styles].sort() };
}

/**
 * Validate one final HTML document against the served CSP directives and
 * the approved inline-hash policy. Returns a list of violations.
 */
export function validateHtmlDocument(html, context = {}) {
  const file = context.file ?? 'index.html';
  const directives = context.directives ?? {};
  const policy = context.policy ?? { inlineScriptSha256: [], inlineStyleSha256: [] };
  const approvedScripts = new Set(policy.inlineScriptSha256 ?? []);
  const approvedStyles = new Set(policy.inlineStyleSha256 ?? []);
  const violations = [];
  const seen = new Set();
  const push = (kind, message) => violations.push({ file, kind, message });

  if (!/^\uFEFF?\s*<!doctype\s+html/i.test(html)) {
    push('malformed-html', `${file}: final HTML is missing <!doctype html>`);
  }
  const count = (re) => (html.match(re) ?? []).length;
  if (count(/<head[\s>]/gi) !== 1 || count(/<\/head\s*>/gi) !== 1) {
    push('malformed-html', `${file}: final HTML must contain exactly one <head>...</head>`);
  }
  if (count(/<\/html\s*>/gi) !== 1) {
    push('malformed-html', `${file}: final HTML must contain exactly one </html>`);
  }
  if (!/<html\b[^>]*\blang\s*=\s*["'][^"']+["']/i.test(html)) {
    push('missing-metadata', `${file}: <html> is missing a lang attribute`);
  }

  const scripts = extractBlocks(html, 'script');
  const styles = extractBlocks(html, 'style');

  // Blank script/style bodies before tag scanning so attribute checks
  // cannot be triggered by strings inside executable or JSON-LD content.
  let scanHtml = html.replace(/<!--[\s\S]*?-->/g, '');
  scanHtml = scanHtml.replace(/(<script\b[^>]*>)[\s\S]*?<\/script\s*>/gi, '$1');
  scanHtml = scanHtml.replace(/(<style\b[^>]*>)[\s\S]*?<\/style\s*>/gi, '$1');

  const metaKeys = new Map();
  let charsetCount = 0;
  let canonicalCount = 0;

  const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  let tagMatch;
  while ((tagMatch = tagRe.exec(scanHtml)) !== null) {
    const tagName = tagMatch[1].toLowerCase();
    const attrs = parseAttributes(tagMatch[0]);

    for (const name of Object.keys(attrs)) {
      if (/^on[a-z]+$/.test(name)) {
        pushOnce(violations, seen, {
          file,
          kind: 'event-handler-attribute',
          message: `${file}: <${tagName}> carries unsafe event attribute ${name}=`,
        });
      }
    }
    if ('srcdoc' in attrs) {
      pushOnce(violations, seen, {
        file,
        kind: 'unsafe-attribute',
        message: `${file}: <${tagName}> carries a srcdoc attribute`,
      });
    }

    for (const attrName of URL_ATTRIBUTES) {
      const raw = attrs[attrName];
      if (!raw) continue;
      const values = attrName === 'ping' ? raw.split(/\s+/) : [raw];
      for (const value of values) {
        const classified = classifyUrl(value);
        if (classified.kind === 'unsafe') {
          pushOnce(violations, seen, {
            file,
            kind: 'unsafe-url',
            message: `${file}: <${tagName} ${attrName}=> uses unsafe URL ${JSON.stringify(value)}`,
          });
        } else if (classified.kind === 'insecure') {
          pushOnce(violations, seen, {
            file,
            kind: 'insecure-url',
            message: `${file}: <${tagName} ${attrName}=> uses insecure or protocol-relative URL ${JSON.stringify(value)} (mixed content)`,
          });
        }
      }
    }

    const resource = (raw, label, chain) => {
      if (!raw) return;
      // The URL-attribute sweep above already reported unsafe/insecure schemes.
      const classified = classifyUrl(raw);
      if (classified.kind === 'unsafe' || classified.kind === 'insecure') return;
      checkResourceUrl({ raw, label, chain, directives, file, violations, seen });
    };

    if (tagName === 'script' && attrs.src) {
      resource(attrs.src, '<script src>', ['script-src', 'default-src']);
    } else if (tagName === 'link' && attrs.href) {
      const rel = new Set((attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean));
      const as = (attrs.as ?? '').toLowerCase();
      if (rel.has('stylesheet') || (rel.has('preload') && as === 'style')) {
        resource(attrs.href, '<link rel="stylesheet">', ['style-src', 'default-src']);
      } else if (rel.has('modulepreload') || (rel.has('preload') && as === 'script')) {
        resource(attrs.href, '<link modulepreload>', ['script-src', 'default-src']);
      } else if (rel.has('preload') && as === 'font') {
        resource(attrs.href, '<link rel="preload" as="font">', ['font-src', 'default-src']);
      } else if (rel.has('preload') && as === 'image') {
        resource(attrs.href, '<link rel="preload" as="image">', ['img-src', 'default-src']);
      } else if (rel.has('preload') && as === 'fetch') {
        resource(attrs.href, '<link rel="preload" as="fetch">', ['connect-src', 'default-src']);
      } else if (rel.has('icon') || rel.has('apple-touch-icon') || rel.has('shortcut')) {
        resource(attrs.href, '<link rel="icon">', ['img-src', 'default-src']);
      } else if (rel.has('manifest')) {
        resource(attrs.href, '<link rel="manifest">', ['manifest-src', 'default-src']);
      }
      if (rel.has('canonical')) canonicalCount += 1;
    } else if (tagName === 'img' && attrs.src) {
      resource(attrs.src, '<img src>', ['img-src', 'default-src']);
    } else if (tagName === 'input' && (attrs.type ?? '').toLowerCase() === 'image' && attrs.src) {
      resource(attrs.src, '<input type="image">', ['img-src', 'default-src']);
    } else if ((tagName === 'iframe' || tagName === 'frame') && attrs.src) {
      resource(attrs.src, `<${tagName} src>`, ['frame-src', 'child-src', 'default-src']);
    } else if (tagName === 'object' && attrs.data) {
      resource(attrs.data, '<object data>', ['object-src', 'default-src']);
    } else if (tagName === 'embed' && attrs.src) {
      resource(attrs.src, '<embed src>', ['object-src', 'default-src']);
    } else if ((tagName === 'source' || tagName === 'video' || tagName === 'audio') && attrs.src) {
      resource(attrs.src, `<${tagName} src>`, ['media-src', 'default-src']);
    } else if (tagName === 'form' && attrs.action) {
      resource(attrs.action, '<form action>', ['form-action', 'default-src']);
    }

    if (tagName === 'base' && attrs.href) {
      if (classifyUrl(attrs.href).kind !== 'relative') {
        pushOnce(violations, seen, {
          file,
          kind: 'unapproved-origin',
          message: `${file}: <base href=${JSON.stringify(attrs.href)}> can hijack relative resource URLs`,
        });
      }
    }

    if (attrs.style) {
      checkCssText(attrs.style, {
        label: `<${tagName} style=> attribute`,
        file,
        directives,
        violations,
        seen,
        allowImports: false,
      });
    }

    if (tagName === 'meta') {
      if ('charset' in attrs) charsetCount += 1;
      const keyKind = attrs.name
        ? 'name'
        : attrs.property
          ? 'property'
          : attrs['http-equiv']
            ? 'http-equiv'
            : null;
      const keyValue = (attrs.name ?? attrs.property ?? attrs['http-equiv'] ?? '').toLowerCase();
      if (keyKind && keyKind === 'http-equiv' && keyValue === 'content-security-policy') {
        push(
          'unexpected-meta-csp',
          `${file}: inline <meta http-equiv="Content-Security-Policy"> is not allowed; CSP is served by header (see vercel.json)`,
        );
      }
      if (keyKind && keyValue) {
        const mapKey = `${keyKind}:${keyValue}`;
        const entry = metaKeys.get(mapKey) ?? { count: 0, content: attrs.content ?? '' };
        entry.count += 1;
        metaKeys.set(mapKey, entry);
      }
      const content = attrs.content ?? '';
      const refreshUrl =
        keyKind === 'http-equiv' && keyValue === 'refresh'
          ? (content.match(/url\s*=\s*([^;]+)$/i)?.[1] ?? '')
          : content;
      if (refreshUrl && /^(?:https?:)?\/\//i.test(decodeEntities(refreshUrl).trim())) {
        const classified = classifyUrl(refreshUrl);
        if (classified.kind === 'insecure') {
          pushOnce(violations, seen, {
            file,
            kind: 'insecure-url',
            message: `${file}: <meta> content uses insecure URL ${JSON.stringify(refreshUrl)} (mixed content)`,
          });
        }
      }
    }
  }

  // Required and duplicate metadata.
  if (charsetCount === 0) {
    push('missing-metadata', `${file}: missing <meta charset=...>`);
  } else if (charsetCount > 1) {
    push('duplicate-metadata', `${file}: ${charsetCount} <meta charset=...> tags`);
  }
  const viewport = metaKeys.get('name:viewport');
  if (!viewport) {
    push('missing-metadata', `${file}: missing <meta name="viewport">`);
  }
  for (const key of REQUIRED_META_KEYS) {
    const kindPrefix = key.startsWith('og:') ? 'property' : 'name';
    const entry = metaKeys.get(`${kindPrefix}:${key}`);
    if (!entry) {
      push('missing-metadata', `${file}: missing <meta ${kindPrefix}="${key}">`);
    } else if (!entry.content.trim()) {
      push('missing-metadata', `${file}: <meta ${kindPrefix}="${key}"> has empty content`);
    }
  }
  for (const [mapKey, entry] of metaKeys) {
    if (entry.count > 1) {
      push('duplicate-metadata', `${file}: duplicate <meta ${mapKey}> (${entry.count} tags)`);
    }
  }
  if (canonicalCount > 1) {
    push('duplicate-metadata', `${file}: ${canonicalCount} canonical links`);
  }

  const titles = [...scanHtml.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/gi)];
  if (titles.length === 0) {
    push('missing-metadata', `${file}: missing <title>`);
  } else if (titles.length > 1) {
    push('duplicate-metadata', `${file}: ${titles.length} <title> elements`);
  } else if (!titles[0][1].trim()) {
    push('missing-metadata', `${file}: <title> is empty`);
  }

  // Inline executable content must match the approved hash policy.
  // Non-executable blocks (JSON-LD and similar data blocks) are exempt:
  // they cannot run, and the OG post-processing legitimately rewrites the
  // breadcrumb JSON-LD per route.
  for (const block of scripts) {
    if (block.attrs.src) {
      if (block.body.trim()) {
        push(
          'script-src-with-body',
          `${file}: <script src> carries a non-empty inline body, which browsers ignore and reviewers cannot attribute`,
        );
      }
      continue;
    }
    const type = (block.attrs.type ?? '').trim().toLowerCase();
    if (!EXECUTABLE_SCRIPT_TYPES.has(type)) continue;
    const hash = sha256CspHash(block.body);
    if (!approvedScripts.has(hash)) {
      push(
        'unapproved-inline-script',
        `${file}: unapproved inline <script> (${hash}). If this change is intentional and reviewed, run: pnpm generate:html-csp-policy`,
      );
    }
  }
  for (const block of styles) {
    const hash = sha256CspHash(block.body);
    if (!approvedStyles.has(hash)) {
      push(
        'unapproved-inline-style',
        `${file}: unapproved inline <style> (${hash}). If this change is intentional and reviewed, run: pnpm generate:html-csp-policy`,
      );
    }
    checkCssText(block.body, {
      label: 'inline <style>',
      file,
      directives,
      violations,
      seen,
    });
  }

  return violations;
}

const REQUIRED_CSP_DIRECTIVES = [
  { name: 'default-src', mustInclude: "'self'", message: "default-src must include 'self'" },
  { name: 'object-src', mustInclude: "'none'", message: "object-src must be 'none'" },
  { name: 'frame-ancestors', mustInclude: "'none'", message: "frame-ancestors must be 'none'" },
  { name: 'base-uri', mustInclude: "'self'", message: "base-uri must be 'self'" },
  { name: 'form-action', mustInclude: "'self'", message: "form-action must be 'self'" },
  {
    name: 'upgrade-insecure-requests',
    mustInclude: null,
    message: 'upgrade-insecure-requests must be present',
  },
  { name: 'script-src', mustInclude: null, message: 'script-src must be present' },
  { name: 'style-src', mustInclude: null, message: 'style-src must be present' },
];

const REQUIRED_SECURITY_HEADERS = [
  { name: 'strict-transport-security', test: (v) => /max-age=\d+/i.test(v ?? '') },
  { name: 'x-content-type-options', test: (v) => (v ?? '').toLowerCase() === 'nosniff' },
  { name: 'x-frame-options', test: (v) => Boolean(v?.trim()) },
  { name: 'referrer-policy', test: (v) => Boolean(v?.trim()) },
  { name: 'permissions-policy', test: (v) => Boolean(v?.trim()) },
  { name: 'cross-origin-opener-policy', test: (v) => Boolean(v?.trim()) },
];

/** Validate the headers served for `/(.*)` (key/value record, any casing). */
export function validateSecurityHeaders(headers, file = 'vercel.json:/(.*)') {
  const violations = [];
  const push = (kind, message) => violations.push({ file, kind, message });
  const normalized = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    normalized[key.toLowerCase()] = value;
  }

  for (const { name, test } of REQUIRED_SECURITY_HEADERS) {
    if (!test(normalized[name])) {
      push(
        'missing-security-header',
        `${file}: missing or invalid critical security header ${name}`,
      );
    }
  }

  const csp = normalized['content-security-policy'];
  if (!csp?.trim()) {
    push('missing-security-header', `${file}: missing Content-Security-Policy header`);
    return violations;
  }
  const directives = parseCsp(csp);
  for (const { name, mustInclude, message } of REQUIRED_CSP_DIRECTIVES) {
    const tokens = directives[name];
    if (!tokens || (mustInclude && !tokens.includes(mustInclude))) {
      push('insecure-csp', `${file}: CSP ${message}`);
    }
  }
  for (const name of [
    'default-src',
    'script-src',
    'style-src',
    'connect-src',
    'font-src',
    'img-src',
  ]) {
    const tokens = directives[name] ?? [];
    if (tokens.includes('*') || tokens.includes('http:')) {
      push('insecure-csp', `${file}: CSP ${name} must not contain a wildcard origin`);
    }
  }
  const scriptTokens = directives['script-src'] ?? [];
  if (scriptTokens.includes('data:') || scriptTokens.includes('blob:')) {
    push('insecure-csp', `${file}: CSP script-src must not allow data: or blob: scripts`);
  }
  return violations;
}

function getGlobalHeaders(vercelConfig) {
  const rule = (vercelConfig?.headers ?? []).find((entry) => entry.source === '/(.*)');
  if (!rule) return null;
  return Object.fromEntries((rule.headers ?? []).map(({ key, value }) => [key, value]));
}

function readJsonOptional(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function walkFiles(dir, baseDir, extension) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const stat = statSync(abs);
    if (stat.isDirectory()) {
      results.push(...walkFiles(abs, baseDir, extension));
    } else if (name.toLowerCase().endsWith(extension)) {
      results.push(abs.slice(baseDir.length + 1).replace(/\\/g, '/'));
    }
  }
  return results;
}

/**
 * Analyze the final build output under `rootDir/dist` and return a
 * deterministic report. Options may override the parsed policy and the
 * vercel.json content (used by tests); by default both are read from disk.
 */
export function analyzeBuiltHtml(rootDir = process.cwd(), options = {}) {
  const root = resolve(rootDir);
  const distDir = join(root, 'dist');
  const violations = [];
  const baseReport = {
    schemaVersion: 1,
    passed: false,
    distDir,
    htmlFiles: [],
    cssFiles: [],
    inlineHashes: { scripts: [], styles: [] },
    violations,
  };

  if (!existsSync(distDir)) {
    violations.push({
      file: 'dist',
      kind: 'missing-dist',
      message: `Cannot inspect ${distDir} — run \`pnpm build\` first; this gate only checks final build output.`,
    });
    return baseReport;
  }

  const vercelConfig = options.vercelConfig ?? readJsonOptional(join(root, VERCEL_RELATIVE_PATH));
  const globalHeaders = vercelConfig ? getGlobalHeaders(vercelConfig) : null;
  if (!globalHeaders) {
    violations.push({
      file: VERCEL_RELATIVE_PATH,
      kind: 'missing-security-header',
      message: `${VERCEL_RELATIVE_PATH}: no global /(.*) header rule; cannot read the served CSP`,
    });
  }
  const directives = globalHeaders ? parseCsp(globalHeaders['Content-Security-Policy'] ?? '') : {};
  if (globalHeaders) {
    violations.push(...validateSecurityHeaders(globalHeaders));
  }

  const policyPath = join(root, POLICY_RELATIVE_PATH);
  const policy = options.policy ?? readJsonOptional(policyPath);
  if (!policy) {
    violations.push({
      file: POLICY_RELATIVE_PATH,
      kind: 'missing-policy',
      message: `Cannot read ${policyPath} — the approved inline hash policy is missing.`,
    });
  }
  const effectivePolicy = policy ?? { inlineScriptSha256: [], inlineStyleSha256: [] };

  const htmlFiles = walkFiles(distDir, distDir, '.html');
  const cssFiles = walkFiles(distDir, distDir, '.css');
  baseReport.htmlFiles = htmlFiles;
  baseReport.cssFiles = cssFiles;

  if (htmlFiles.length === 0) {
    violations.push({
      file: 'dist',
      kind: 'missing-dist',
      message: `No HTML documents found under ${distDir} — did the build succeed?`,
    });
  }

  const scriptHashes = new Set();
  const styleHashes = new Set();
  for (const rel of htmlFiles) {
    const html = readFileSync(join(distDir, rel), 'utf8');
    const hashes = collectInlineHashes(html);
    for (const hash of hashes.scripts) scriptHashes.add(hash);
    for (const hash of hashes.styles) styleHashes.add(hash);
    violations.push(
      ...validateHtmlDocument(html, { file: rel, directives, policy: effectivePolicy }),
    );
  }
  baseReport.inlineHashes = {
    scripts: [...scriptHashes].sort(),
    styles: [...styleHashes].sort(),
  };

  for (const rel of cssFiles) {
    const css = readFileSync(join(distDir, rel), 'utf8');
    const cssViolations = [];
    checkCssText(css, {
      label: 'stylesheet',
      file: rel,
      directives,
      violations: cssViolations,
      seen: new Set(),
    });
    violations.push(...cssViolations);
  }

  baseReport.passed = violations.length === 0;
  return baseReport;
}

/** Format a human-readable report from `analyzeBuiltHtml()`. */
export function formatHtmlCspReport(report) {
  const stdoutLines = [];
  const stderrLines = [];
  for (const violation of report.violations) {
    stderrLines.push(`[html-csp] FAIL  ${violation.message}`);
  }
  if (report.passed) {
    stdoutLines.push(
      `[html-csp] ok    ${report.htmlFiles.length} HTML document(s) and ${report.cssFiles.length} CSS asset(s) are CSP-compatible ` +
        `(${report.inlineHashes.scripts.length} approved inline script hash(es), ${report.inlineHashes.styles.length} approved inline style hash(es)).`,
    );
  } else if (stderrLines.length > 0) {
    stderrLines.push(
      `\n[html-csp] ${report.violations.length} violation(s) in final build output. ` +
        'Fix the post-build transform or the served CSP in vercel.json; do not hand-edit dist/.',
    );
  }
  return { stdout: stdoutLines.join('\n'), stderr: stderrLines.join('\n') };
}

function serializePolicy(policy) {
  const arrayLine = (key, values, trailingComma) => {
    const comma = trailingComma ? ',' : '';
    if (values.length === 0) return `  "${key}": []${comma}`;
    const inline = `  "${key}": [${values.map((v) => JSON.stringify(v)).join(', ')}]${comma}`;
    if (inline.length <= 100) return inline;
    const items = values.map((v) => `    ${JSON.stringify(v)}`).join(',\n');
    return `  "${key}": [\n${items}\n  ]${comma}`;
  };
  return (
    `{\n  "version": 1,\n` +
    `${arrayLine('inlineScriptSha256', policy.inlineScriptSha256, true)}\n` +
    `${arrayLine('inlineStyleSha256', policy.inlineStyleSha256, false)}\n}\n`
  );
}

/** Run the gate CLI against `cwd` and return `{ exitCode, report, stdout, stderr }`. */
export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const rootFlagIndex = argv.indexOf('--root');
  const rootDir =
    rootFlagIndex !== -1 && argv[rootFlagIndex + 1] ? resolve(cwd, argv[rootFlagIndex + 1]) : cwd;
  const jsonMode = argv.includes('--json');
  const writeMode = argv.includes('--write');

  let report = analyzeBuiltHtml(rootDir);
  const stdoutHead = [];

  if (writeMode && existsSync(join(rootDir, 'dist'))) {
    const policyPath = join(rootDir, POLICY_RELATIVE_PATH);
    const policy = {
      version: 1,
      inlineScriptSha256: report.inlineHashes.scripts,
      inlineStyleSha256: report.inlineHashes.styles,
    };
    mkdirSync(dirname(policyPath), { recursive: true });
    writeFileSync(policyPath, serializePolicy(policy), 'utf8');
    stdoutHead.push(
      `[html-csp] wrote ${POLICY_RELATIVE_PATH} from dist/ ` +
        `(${policy.inlineScriptSha256.length} script hash(es), ${policy.inlineStyleSha256.length} style hash(es)). Review the diff before committing.`,
    );
    report = analyzeBuiltHtml(rootDir);
  }

  const formatted = formatHtmlCspReport(report);
  const stdout = jsonMode
    ? `${JSON.stringify(report, null, 2)}\n`
    : [...stdoutHead, formatted.stdout].filter(Boolean).join('\n');
  return {
    exitCode: report.passed ? 0 : 1,
    report,
    stdout,
    stderr: formatted.stderr,
  };
}

const isMain =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    fileURLToPath(import.meta.url) === resolve(process.argv[1]));

if (isMain) {
  const result = runCli(process.argv.slice(2), process.cwd());
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
  process.exit(result.exitCode);
}
