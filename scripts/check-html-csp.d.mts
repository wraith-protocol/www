export interface HtmlCspPolicy {
  version: number;
  inlineScriptSha256: string[];
  inlineStyleSha256: string[];
}

export interface HtmlCspViolation {
  file: string;
  kind: string;
  message: string;
}

export interface ValidateHtmlDocumentContext {
  file?: string;
  directives?: Record<string, string[]>;
  policy?: Partial<HtmlCspPolicy>;
}

export interface AnalyzeBuiltHtmlOptions {
  policy?: HtmlCspPolicy;
  vercelConfig?: unknown;
}

export interface HtmlCspReport {
  schemaVersion: number;
  passed: boolean;
  distDir: string;
  htmlFiles: string[];
  cssFiles: string[];
  inlineHashes: {
    scripts: string[];
    styles: string[];
  };
  violations: HtmlCspViolation[];
}

export interface HtmlCspCliRunResult {
  exitCode: number;
  report: HtmlCspReport;
  stdout: string;
  stderr: string;
}

export const POLICY_RELATIVE_PATH: string;
export const VERCEL_RELATIVE_PATH: string;

export function sha256CspHash(text: string): string;
export function parseCsp(csp: string): Record<string, string[]>;
export function collectInlineHashes(html: string): { scripts: string[]; styles: string[] };
export function validateHtmlDocument(
  html: string,
  context?: ValidateHtmlDocumentContext,
): HtmlCspViolation[];
export function validateSecurityHeaders(
  headers: Record<string, string>,
  file?: string,
): HtmlCspViolation[];
export function analyzeBuiltHtml(
  rootDir?: string,
  options?: AnalyzeBuiltHtmlOptions,
): HtmlCspReport;
export function formatHtmlCspReport(report: HtmlCspReport): { stdout: string; stderr: string };
export function runCli(argv?: string[], cwd?: string): HtmlCspCliRunResult;
