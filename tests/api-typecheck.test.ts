import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseButtondownErrorResponse, readSubscribeEnv } from '../api/subscribe';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function runTscWithConfig(configPath: string): ts.Diagnostic[] {
  const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
  if (readResult.error) {
    return [readResult.error];
  }
  const parsed = ts.parseJsonConfigFileContent(
    readResult.config,
    ts.sys,
    resolve(configPath, '..'),
  );
  if (parsed.errors.length > 0) {
    return parsed.errors;
  }
  const program = ts.createProgram(parsed.fileNames, {
    ...parsed.options,
    noEmit: true,
  });
  return ts.getPreEmitDiagnostics(program);
}

describe('api/subscribe env and provider response validators', () => {
  it('returns null when BUTTONDOWN_API_KEY is missing, empty, or whitespace-only', () => {
    expect(readSubscribeEnv({})).toBeNull();
    expect(readSubscribeEnv({ BUTTONDOWN_API_KEY: '' })).toBeNull();
    expect(readSubscribeEnv({ BUTTONDOWN_API_KEY: '   \t\n ' })).toBeNull();
  });

  it('trims and returns validated SubscribeEnv when BUTTONDOWN_API_KEY is set', () => {
    expect(readSubscribeEnv({ BUTTONDOWN_API_KEY: '  bd-live-key  ' })).toEqual({
      BUTTONDOWN_API_KEY: 'bd-live-key',
    });
  });

  it('validates Buttondown error responses without unsafe casts', () => {
    expect(parseButtondownErrorResponse(null)).toBeNull();
    expect(parseButtondownErrorResponse('invalid')).toBeNull();
    expect(parseButtondownErrorResponse(42)).toBeNull();
    expect(parseButtondownErrorResponse(['email_already_exists'])).toBeNull();
    expect(parseButtondownErrorResponse({ code: 123 })).toEqual({});
    expect(parseButtondownErrorResponse({})).toEqual({});
    expect(parseButtondownErrorResponse({ code: 'email_already_exists' })).toEqual({
      code: 'email_already_exists',
    });
  });
});

describe('serverless and browser TypeScript project isolation', () => {
  it('type-checks api/ cleanly with tsconfig.api.json', () => {
    const diagnostics = runTscWithConfig(join(REPO_ROOT, 'tsconfig.api.json'));
    const messages = diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(messages).toEqual([]);
  });

  it('fails type-checking when a serverless handler references DOM globals or has type errors', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'wraith-api-typecheck-'));
    try {
      const badHandlerPath = join(tempDir, 'bad-handler.ts');
      writeFileSync(
        badHandlerPath,
        [
          "import type { IncomingMessage, ServerResponse } from 'node:http';",
          'export default function handler(_req: IncomingMessage, res: ServerResponse) {',
          '  const href: string = window.location.href;',
          '  res.statusCode = href;',
          '}',
        ].join('\n'),
        'utf8',
      );
      const tempConfigPath = join(tempDir, 'tsconfig.json');
      writeFileSync(
        tempConfigPath,
        JSON.stringify({
          extends: join(REPO_ROOT, 'tsconfig.api.json'),
          include: ['bad-handler.ts'],
        }),
        'utf8',
      );

      const diagnostics = runTscWithConfig(tempConfigPath);
      const messages = diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));

      expect(diagnostics.length).toBeGreaterThan(0);
      expect(messages.some((m) => m.includes("Cannot find name 'window'"))).toBe(true);
      expect(
        messages.some((m) => m.includes("Type 'string' is not assignable to type 'number'")),
      ).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('fails type-checking when browser code references Node globals under tsconfig.app.json', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'wraith-app-typecheck-'));
    try {
      const badBrowserFile = join(tempDir, 'bad-browser.ts');
      writeFileSync(
        badBrowserFile,
        'export const leakedSecret = process.env.BUTTONDOWN_API_KEY;\n',
        'utf8',
      );
      const tempConfigPath = join(tempDir, 'tsconfig.json');
      writeFileSync(
        tempConfigPath,
        JSON.stringify({
          extends: join(REPO_ROOT, 'tsconfig.app.json'),
          include: ['bad-browser.ts'],
          exclude: [],
        }),
        'utf8',
      );

      const diagnostics = runTscWithConfig(tempConfigPath);
      const messages = diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));

      expect(diagnostics.length).toBeGreaterThan(0);
      expect(messages.some((m) => m.includes("Cannot find name 'process'"))).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
