#!/usr/bin/env node
/**
 * check-serverless-types.mjs
 *
 * `api/**` was outside every TypeScript project: Vercel transpiles those files
 * on deploy, so request, response, environment and provider types could drift
 * without any build noticing. This script type-checks the handlers with a
 * server-only project (no DOM globals, explicit Node types) and then proves the
 * gate can fail by checking a deliberately invalid handler in a scratch project.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

const repoRoot = process.cwd();
const projectPath = path.join(repoRoot, 'tsconfig.server.json');

function tsc(args) {
  return spawnSync('npx', ['--no-install', 'tsc', ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
}

function fail(heading, result) {
  console.error(`${heading}
${result.stdout ?? ''}${result.stderr ?? ''}`);
  process.exit(1);
}

const real = tsc(['-p', projectPath]);
if (real.status !== 0) fail('Serverless handlers do not type-check:', real);

const scratch = mkdtempSync(path.join(tmpdir(), 'wraith-server-types-'));
try {
  writeFileSync(
    path.join(scratch, 'bad-handler.ts'),
    // `headers` is a string here, so calling `.get` must be rejected.
    'type Request = { headers: string };
export function handler(req: Request) {
  return (req.headers as unknown as { get(name: string): string }).get("x");
}
const broken: Request = { headers: 42 };
export const value = broken.headers;
',
    'utf8',
  );
  writeFileSync(
    path.join(scratch, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          lib: ['ES2022'],
          types: ['node'],
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['bad-handler.ts'],
      },
      null,
      2,
    ),
    'utf8',
  );

  const negative = tsc(['-p', path.join(scratch, 'tsconfig.json')]);
  if (negative.status === 0) {
    console.error('The serverless type gate did not catch a deliberately invalid handler.');
    process.exit(1);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log('Serverless type check passed (api/**/*.ts) and the gate rejects an invalid handler.');
