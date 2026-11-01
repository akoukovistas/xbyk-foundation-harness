// .NET for the runtime step: package feeds the working copy can actually reach, and restore and build with their
// errors read into something a remedy (remedies.ts) or the repair session (repair.ts) can act on.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { runNative, type RunNativeResult } from '../../core/proc.ts';

export const NUGET_ORG = 'https://api.nuget.org/v3/index.json';

export interface FeedProbe {
  name: string;
  url: string;
  reachable: boolean;
  status: string;
}

/** The package sources a nuget.config declares, in order. */
export function nugetSources(config: string): { name: string; url: string }[] {
  const block = /<packageSources>([\s\S]*?)<\/packageSources>/i.exec(config)?.[1] ?? '';
  return [...block.matchAll(/<add\s+key="([^"]+)"\s+value="([^"]+)"/gi)].map((m) => ({ name: m[1], url: m[2] }));
}

/** Whether a v3 feed answers without credentials (a private feed answers 401/403, or not at all). */
export async function probeFeed(url: string, fetcher: typeof fetch = fetch): Promise<{ reachable: boolean; status: string }> {
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
    return { reachable: response.ok, status: `HTTP ${response.status}` };
  } catch (error) {
    return { reachable: false, status: (error as Error).message };
  }
}

/**
 * Writes the working copy's nuget.config with only the feeds that answer, and `<clear />` first so feeds configured on
 * this machine (a developer's private ones) never decide whether the source restores. Returns every feed probed.
 */
export async function isolateFeeds(dir: string, fetcher: typeof fetch = fetch): Promise<FeedProbe[]> {
  const file = path.join(dir, 'nuget.config');
  let declared: { name: string; url: string }[] = [];
  try {
    declared = nugetSources(await readFile(file, 'utf8'));
  } catch {
    declared = [];
  }
  if (!declared.some((feed) => feed.url.toLowerCase() === NUGET_ORG)) declared.unshift({ name: 'nuget.org', url: NUGET_ORG });
  const probes: FeedProbe[] = [];
  for (const feed of declared) probes.push({ ...feed, ...(await probeFeed(feed.url, fetcher)) });
  const kept = probes.filter((probe) => probe.reachable || probe.url.toLowerCase() === NUGET_ORG);
  await writeFile(file, [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<configuration>',
    '  <packageSources>',
    '    <clear />',
    ...kept.map((feed) => `    <add key="${feed.name}" value="${feed.url}" />`),
    '  </packageSources>',
    '</configuration>',
    '',
  ].join('\n'), 'utf8');
  return probes;
}

export interface DotnetError {
  code: string;
  message: string;
  /** Relative to the working copy, forward slashes; null for a project-level error. */
  file: string | null;
  line: number | null;
  /** The project the error was reported for (relative), when MSBuild names it. */
  project: string | null;
}

/** Unique errors from MSBuild output (`path(line,col): error CODE: message [project]`). */
export function parseDotnetErrors(output: string, dir: string): DotnetError[] {
  const seen = new Set<string>();
  const errors: DotnetError[] = [];
  const relative = (value: string | undefined) => (value ? path.relative(dir, value.trim()).split(path.sep).join('/') : null);
  for (const match of output.matchAll(/^\s*(?:(.+?)(?:\((\d+),\d+\))?\s*:\s*)?error\s+([A-Z]+\d+)\s*:\s*(.+?)(?:\s+\[([^\]]+)\])?\s*$/gm)) {
    const [, where, line, code, message, project] = match;
    const key = `${code}|${where ?? ''}|${line ?? ''}|${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const isProject = where !== undefined && /\.(cs|vb|fs)proj$/i.test(where.trim());
    errors.push({
      code,
      message: message.trim(),
      file: where && !isProject ? relative(where) : null,
      line: line ? Number(line) : null,
      // A restore error names the project that references the package first and the one being restored in brackets.
      project: isProject ? relative(where) : relative(project),
    });
  }
  return errors;
}

/** Packages restore could not find: NU1101 (not on any feed) and NU1102 (no matching version). */
export function unresolvedPackages(errors: readonly DotnetError[]): { name: string; project: string | null }[] {
  return errors
    .filter((error) => error.code === 'NU1101' || error.code === 'NU1102')
    .map((error) => ({ name: (/package\s+([\w.-]+)/i.exec(error.message)?.[1] ?? '').replace(/\.+$/, ''), project: error.project }))
    .filter((entry) => entry.name);
}

export interface DotnetStep {
  ok: boolean;
  errors: DotnetError[];
  result: RunNativeResult;
}

export async function dotnet(dir: string, args: string[], logFile: string, timeoutMinutes = 30): Promise<DotnetStep> {
  const result = await runNative('dotnet', [...args, '-nologo'], {
    cwd: dir, logFile, timeoutMs: timeoutMinutes * 60_000, env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
  });
  const errors = parseDotnetErrors(`${result.stdout}\n${result.stderr}`, dir);
  return { ok: result.exitCode === 0, errors, result };
}
