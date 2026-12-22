#!/usr/bin/env node
/**
 * Post-build HTML/CSP compatibility gate (issue #243).
 *
 * Runs against final build output in dist/ — after CSS inlining, OG and
 * sitemap post-processing — not source templates. Rejects unapproved
 * script/style origins, javascript: URLs, unsafe event attributes, mixed
 * content, duplicate metadata, and missing critical security metadata.
 * Approved inline script/style (the Plausible loader gate and inlined CSS,
 * both allowed by the deployed CSP in vercel.json) is hashed into a narrow
 * generated policy written to dist/csp-inline-hashes.json.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function sha256Base64(content) {
  return `'sha256-${createHash('sha256').update(content, 'utf8').digest('base64')}'`;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function isExternal(url) {
  return /^https?:\/\//i.test(url) || url.startsWith('//');
}

/** Validate one final HTML document. Returns { errors, inlineHashes }. */
export function validateHtml(html, policy, file = '<html>') {
  const errors = [];
  const inlineHashes = { script: [], style: [] };
  const fail = (msg) => errors.push(`${file}: ${msg}`);

  if (/javascript\s*:/i.test(html)) fail('javascript: URL found');
  if (/\son\w+\s*=/i.test(html)) fail('unsafe inline event attribute found');
  if (/(?:src|href)\s*=\s*["']http:\/\//i.test(html)) fail('mixed content (http:// subresource)');

  // Duplicate / missing critical metadata
  for (const name of policy.requiredMeta ?? []) {
    const pattern =
      name === 'charset'
        ? /<meta[^>]+charset=/gi
        : new RegExp(`<meta[^>]+name=["']${name}["']`, 'gi');
    const count = (html.match(pattern) ?? []).length;
    if (count === 0) fail(`missing critical metadata: ${name}`);
    if (count > 1) fail(`duplicate metadata: ${name} (${count})`);
  }
  if ((html.match(/<title[\s>]/gi) ?? []).length !== 1) fail('expected exactly one <title>');

  // Scripts: external origins must be approved; inline must be allowed+hashed
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1];
    const body = match[2];
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src) {
      if (isExternal(src) && !(policy.approvedScriptOrigins ?? []).includes(originOf(src))) {
        fail(`unapproved script origin: ${src}`);
      }
    } else if (body.trim()) {
      const hash = sha256Base64(body);
      inlineHashes.script.push(hash);
      const approved = policy.approvedInlineScriptHashes ?? [];
      if (!approved.includes(hash)) {
        fail(`unapproved inline script (hash ${hash} not in reviewed baseline)`);
      }
    }
  }

  // Styles: stylesheet origins + inline <style> from CSS inlining
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/rel\s*=\s*["'][^"']*stylesheet/i.test(attrs)) continue;
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (href && isExternal(href) && !(policy.approvedStyleOrigins ?? []).includes(originOf(href))) {
      fail(`unapproved style origin: ${href}`);
    }
  }
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (!match[1].trim()) continue;
    if (!policy.allowInlineStyle) fail('inline style not approved by policy');
    else inlineHashes.style.push(sha256Base64(match[1]));
  }

  // Images / fonts external origins
  for (const match of html.matchAll(/<img\b([^>]*)>/gi)) {
    const src = match[1].match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src && isExternal(src) && !(policy.approvedImageOrigins ?? []).includes(originOf(src))) {
      fail(`unapproved image origin: ${src}`);
    }
  }
  return { errors, inlineHashes };
}

/** Validate the deployed CSP (vercel.json) keeps critical directives. */
export function validateCsp(csp, policy) {
  const errors = [];
  const directives = new Map(
    csp
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((parts) => parts[0])
      .map((parts) => [parts[0], parts.slice(1)]),
  );
  for (const [name, required] of Object.entries(policy.requiredCspDirectives ?? {})) {
    const actual = directives.get(name);
    if (!actual) errors.push(`CSP missing directive: ${name}`);
    else {
      for (const token of required) {
        if (!actual.includes(token)) errors.push(`CSP ${name} must include ${token}`);
      }
    }
  }
  const scriptSrc = directives.get('script-src') ?? [];
  if (scriptSrc.includes("'unsafe-inline'")) {
    errors.push("CSP script-src must not allow 'unsafe-inline'; use approved hashes");
  }
  for (const hash of policy.approvedInlineScriptHashes ?? []) {
    if (!scriptSrc.includes(hash)) {
      errors.push(`CSP script-src missing approved inline hash: ${hash}`);
    }
  }
  for (const name of ['script-src', 'style-src']) {
    for (const token of directives.get(name) ?? []) {
      if (/^https?:\/\//.test(token)) {
        const approved =
          name === 'script-src' ? policy.approvedScriptOrigins : policy.approvedStyleOrigins;
        if (!(approved ?? []).includes(originOf(token))) {
          errors.push(`CSP ${name} allows unapproved origin: ${token}`);
        }
      }
    }
  }
  return errors;
}

async function collectHtml(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collectHtml(path)));
    else if (entry.name.endsWith('.html')) files.push(path);
  }
  return files;
}

export async function runGate({
  distDir = 'dist',
  policyPath = 'scripts/html-csp-policy.json',
  vercelPath = 'vercel.json',
} = {}) {
  const policy = JSON.parse(await readFile(policyPath, 'utf8'));
  const errors = [];
  const hashes = { script: new Set(), style: new Set() };

  const files = await collectHtml(distDir);
  if (files.length === 0) errors.push(`no HTML files found in ${distDir}/ — run the build first`);
  for (const file of files) {
    const result = validateHtml(await readFile(file, 'utf8'), policy, file);
    errors.push(...result.errors);
    result.inlineHashes.script.forEach((h) => hashes.script.add(h));
    result.inlineHashes.style.forEach((h) => hashes.style.add(h));
  }

  try {
    const vercel = JSON.parse(await readFile(vercelPath, 'utf8'));
    const csp = vercel.headers
      ?.flatMap((h) => h.headers ?? [])
      .find((h) => h.key === 'Content-Security-Policy')?.value;
    if (!csp) errors.push('vercel.json: missing Content-Security-Policy header');
    else errors.push(...validateCsp(csp, policy));
  } catch {
    errors.push(`could not read ${vercelPath} for CSP validation`);
  }

  if (errors.length === 0) {
    const generated = {
      generatedBy: 'scripts/check-html-csp.mjs',
      scriptSrcHashes: [...hashes.script].sort(),
      styleSrcHashes: [...hashes.style].sort(),
    };
    await writeFile(
      join(distDir, 'csp-inline-hashes.json'),
      `${JSON.stringify(generated, null, 2)}\n`,
    );
  }
  return { errors, filesChecked: files.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { errors, filesChecked } = await runGate();
  if (errors.length > 0) {
    console.error(`HTML/CSP gate failed (${errors.length}):`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(
    `HTML/CSP gate passed for ${filesChecked} HTML file(s); inline hashes written to dist/csp-inline-hashes.json`,
  );
}
