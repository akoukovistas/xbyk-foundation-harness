// Drives the POC ingest scripts carried over verbatim into compile/poc/ (Kentico/xbyk-foundation-poc @ 2e335ae,
// ingest/scripts, ingest/prompts, ingest/test/samples; pinned in provenance.json). Port of Invoke-NodeScript in the
// POC's ingest/Invoke-Ingest.ps1: run one script with Node, keep its output in a log file, and read the JSON summary
// line it prints on stdout.
import path from 'node:path';

import { runNative } from '../core/proc.ts';
import { REPO_ROOT } from '../packs/loader.ts';

export const POC_DIR = path.join(REPO_ROOT, 'compile', 'poc');
export const POC_SCRIPTS = path.join(POC_DIR, 'scripts');
/** The POC's checked-in sample responses (its ingest/test/samples), read instead of a session in a dry run. */
export const POC_SAMPLES = path.join(POC_DIR, 'samples');
/** The POC's ingest/stage-spec.schema.json, carried as schemas/stage-spec.v1.schema.json (same hash). */
export const STAGE_SPEC_V1_SCHEMA = path.join(REPO_ROOT, 'schemas', 'stage-spec.v1.schema.json');

/** Stage numbers and ids, as the POC's assemble-stage.mjs STAGE_IDS names them. */
export const POC_STAGE_IDS: Record<string, string> = {
  '02': '02-brochure_site',
  '03': '03-localization',
  '04': '04-multi_channel',
  '05': '05-integrations',
  '06': '06-admin_localization',
  '07': '07-forms',
};

/** The whole-document-set cap check-build-resources enforces (Invoke-Ingest.ps1 $script:maxDocLines). */
export const MAX_DOC_LINES = 1200;

/** The POC's io.mjs sortKeys: object keys sorted, arrays in order, so a re-written file reads as the POC wrote it. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
}

export class PocScriptError extends Error {
  readonly exitCode: number;
  readonly summary: Record<string, unknown> | null;
  constructor(name: string, exitCode: number, summary: Record<string, unknown> | null, detail: string) {
    super(`${name} exited ${exitCode}. ${detail}`);
    this.exitCode = exitCode;
    this.summary = summary;
  }
}

export interface ScriptResult {
  exitCode: number;
  /** The last stdout line that parses as a JSON object, as Invoke-NodeScript kept it. */
  summary: Record<string, unknown> | null;
  stdout: string;
  stderr: string;
  logPath: string;
}

/**
 * Runs compile/poc/scripts/<name> with this Node. A non-allowed exit code throws PocScriptError carrying the summary's
 * `summary` text (or the last three output lines), as Invoke-NodeScript did.
 */
export async function runPocScript(name: string, args: readonly string[], options: { logDir: string; logName?: string; allowExitCodes?: number[]; cwd?: string }): Promise<ScriptResult> {
  const script = path.join(POC_SCRIPTS, name);
  const logPath = path.join(options.logDir, `${options.logName ?? name.replace(/\.mjs$/, '')}.log`);
  const result = await runNative(process.execPath, [script, ...args], { cwd: options.cwd ?? POC_DIR, logFile: logPath, timeoutMs: 30 * 60_000 });
  let summary: Record<string, unknown> | null = null;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!/^\s*\{/.test(line)) continue;
    try {
      summary = JSON.parse(line) as Record<string, unknown>;
    } catch {
      summary = null;
    }
  }
  const allowed = options.allowExitCodes ?? [0];
  if (!allowed.includes(result.exitCode)) {
    const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).filter((l) => l.trim() !== '');
    const detail = summary && typeof summary.summary === 'string' ? summary.summary : lines.slice(-3).join(' | ');
    throw new PocScriptError(name, result.exitCode, summary, `${detail} (log: ${logPath})`);
  }
  return { exitCode: result.exitCode, summary, stdout: result.stdout, stderr: result.stderr, logPath };
}
