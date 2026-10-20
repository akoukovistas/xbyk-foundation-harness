// Reduces one harness run (POC or Node) to a run-independent record, so two runs of the same scenario can be compared
// byte for byte. Everything that legitimately differs between runs - timestamps, process ids, session GUIDs, ports,
// paths, commit hashes, durations - is dropped or replaced by a stable token. See parity/README.md.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export interface RunLocation {
  runDir: string;
  workspaceDir: string | null;
  harnessRoot: string;
  exitCode: number;
}

export interface ParityRecord {
  schemaVersion: 1;
  exitCode: number;
  journal: unknown[];
  result: unknown;
  gates: Record<string, Record<string, GateSummary>>;
  judges: Record<string, unknown>;
  claudeCalls: ClaudeCall[];
  texts: Record<string, string>;
  git: { tags: string[]; commits: string[] } | null;
}

interface GateSummary {
  passed: unknown;
  minor: unknown;
  findings: { requirement: unknown; severity: unknown }[];
}

interface ClaudeCall {
  session: string;
  role: string;
  mode: string;
  arguments: string;
}

// Keys whose values differ on every run and carry no behaviour.
const VOLATILE_KEYS = new Set([
  'at', 'processId', 'seconds', 'startedAt', 'finishedAt', 'startedAtUtc', 'finishedAtUtc', 'createdAt', 'decidedAt',
  'durationMs', 'durationSeconds', 'environment', 'pluginVersions', 'claudeVersion', 'harnessCommit', 'machine',
]);

const GUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export class Tokeniser {
  private readonly replacements: [string, string][] = [];
  private readonly sessions = new Map<string, string>();

  constructor(location: RunLocation) {
    const add = (value: string | null, token: string) => {
      if (!value) return;
      for (const variant of pathVariants(value)) this.replacements.push([variant, token]);
    };
    add(location.runDir, '<run>');
    add(location.workspaceDir, '<workspace>');
    add(location.harnessRoot, '<harness>');
    // Longest first, so a run directory inside the harness root is not cut in half.
    this.replacements.sort((a, b) => b[0].length - a[0].length);
  }

  nameSession(sessionId: string, label: string): void {
    if (!this.sessions.has(sessionId.toLowerCase())) this.sessions.set(sessionId.toLowerCase(), `<session:${label}>`);
  }

  sessionLabel(sessionId: string): string {
    return this.sessions.get(sessionId.toLowerCase()) ?? '<session:?>';
  }

  text(input: string): string {
    let out = input;
    for (const [from, to] of this.replacements) out = out.split(from).join(to);
    out = out.replace(GUID, (match) => this.sessions.get(match.toLowerCase()) ?? '<guid>');
    return out
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?/g, '<time>')
      .replace(/\b\d{8}-\d{6}\b/g, '<stamp>')
      .replace(/\b(localhost|127\.0\.0\.1):\d{2,5}\b/g, '$1:<port>')
      .replace(/\b[0-9a-f]{40}\b/g, '<sha>');
  }

  value(input: unknown): unknown {
    if (typeof input === 'string') return this.text(input);
    if (Array.isArray(input)) return input.map((item) => this.value(item));
    if (input && typeof input === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input).sort()) {
        if (VOLATILE_KEYS.has(key) || /Seconds$/.test(key)) continue;
        out[key] = this.value((input as Record<string, unknown>)[key]);
      }
      return out;
    }
    return input;
  }
}

function pathVariants(value: string): string[] {
  const resolved = path.resolve(value);
  const back = resolved.replace(/\//g, '\\');
  const forward = resolved.replace(/\\/g, '/');
  const variants = new Set([value, resolved, back, forward, back.replace(/\\/g, '\\\\')]);
  for (const v of [...variants]) {
    if (/^[A-Za-z]:/.test(v)) variants.add(v[0].toLowerCase() + v.slice(1)).add(v[0].toUpperCase() + v.slice(1));
  }
  return [...variants].filter((v) => v.length > 3);
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
}

async function readJsonLines(file: string): Promise<Record<string, unknown>[]> {
  if (!existsSync(file)) return [];
  return (await readFile(file, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

// Work packages in one group start and end concurrently, so their events interleave differently on every run. Within
// each unbroken block of wp-start/wp-end events, order by package id and then event.
function stableJournalOrder(events: Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let block: Record<string, unknown>[] = [];
  const flush = () => {
    block.sort((a, b) => `${a.workPackageId}|${a.event}`.localeCompare(`${b.workPackageId}|${b.event}`));
    out.push(...block);
    block = [];
  };
  for (const event of events) {
    if (event.event === 'wp-start' || event.event === 'wp-end' || event.event === 'wp-retry') block.push(event);
    else {
      flush();
      out.push(event);
    }
  }
  flush();
  return out;
}

async function listFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else out.push(full);
  }
  return out.sort();
}

function parseStubLog(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\w+)\s{2,}(.*)$/.exec(line);
    if (match) fields[match[1]] = match[2];
  }
  return fields;
}

const TEXT_EVIDENCE = /(^|[\\/])(prompt-[^\\/]+\.md|requirements\.md|judge-[^\\/]+\.prompt\.md|FIX-BRIEF[^\\/]*\.md|stage-spec\.resolved\.json)$/;

export async function normaliseRun(location: RunLocation): Promise<ParityRecord> {
  const tokens = new Tokeniser(location);
  const journalRaw = await readJsonLines(path.join(location.runDir, 'run-journal.jsonl'));

  // Name sessions by what they are, not by their random id.
  for (const event of journalRaw) {
    const sessionId = typeof event.sessionId === 'string' ? event.sessionId : null;
    if (!sessionId) continue;
    if (event.event === 'wp-start') tokens.nameSession(sessionId, `${event.workPackageId}#${event.attempt ?? 1}`);
    if (event.event === 'judge') tokens.nameSession(sessionId, `judge-${event.kind}#${event.attempt ?? 1}`);
  }

  const evidenceDir = path.join(location.runDir, 'evidence');
  const evidence = await listFiles(evidenceDir);

  const gates: ParityRecord['gates'] = {};
  const judges: ParityRecord['judges'] = {};
  const texts: ParityRecord['texts'] = {};
  for (const file of evidence) {
    const relative = path.relative(evidenceDir, file).split(path.sep).join('/');
    const stage = relative.split('/')[0];
    const name = path.basename(file);
    const gateMatch = /^gate-(.+)\.json$/.exec(name);
    if (gateMatch) {
      const gate = (await readJson(file)) as Record<string, unknown>;
      const findings = Array.isArray(gate.findings) ? (gate.findings as Record<string, unknown>[]) : [];
      (gates[stage] ??= {})[gateMatch[1]] = {
        passed: gate.passed,
        minor: gate.minor ?? false,
        findings: findings
          .map((f) => ({ requirement: tokens.value(f.requirement), severity: f.severity }))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      };
    } else if (/^judge-(merged|static|runtime)-\d+\.json$/.test(name)) {
      judges[relative] = tokens.value(await readJson(file));
    } else if (TEXT_EVIDENCE.test(name)) {
      texts[relative] = tokens.text((await readFile(file, 'utf8')).replace(/\r\n/g, '\n'));
    }
  }

  const claudeCalls: ClaudeCall[] = [];
  if (location.workspaceDir) {
    for (const file of await listFiles(path.join(location.workspaceDir, '.harness'))) {
      const match = /stub-([0-9a-f-]{36})\.log$/i.exec(file);
      if (!match) continue;
      const fields = parseStubLog(await readFile(file, 'utf8'));
      claudeCalls.push({
        session: tokens.sessionLabel(match[1]),
        role: fields.role ?? '',
        mode: fields.mode ?? '',
        arguments: tokens.text(fields.arguments ?? ''),
      });
    }
    claudeCalls.sort((a, b) => a.session.localeCompare(b.session));
  }

  let git: ParityRecord['git'] = null;
  if (location.workspaceDir && existsSync(path.join(location.workspaceDir, '.git'))) {
    const run = (args: string[]) =>
      execFileSync('git', ['-C', location.workspaceDir!, ...args], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    git = { tags: run(['tag', '--list']).sort(), commits: run(['log', '--format=%s']).map((s) => tokens.text(s)) };
  }

  const resultFile = path.join(location.runDir, 'build-result.json');
  const result = existsSync(resultFile) ? tokens.value(await readJson(resultFile)) : null;

  return {
    schemaVersion: 1,
    exitCode: location.exitCode,
    journal: stableJournalOrder(journalRaw).map((event) => tokens.value(event)),
    result,
    gates,
    judges,
    claudeCalls,
    texts,
    git,
  };
}

export function serialiseRecord(record: ParityRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

//   node tools/parity/normalise.ts --run <runDir> --harness <root> [--workspace <dir>] [--exit <code>] --out <file>
async function cli(): Promise<number> {
  const { values } = parseArgs({
    options: {
      run: { type: 'string' },
      workspace: { type: 'string' },
      harness: { type: 'string' },
      exit: { type: 'string', default: '0' },
      out: { type: 'string' },
    },
  });
  if (!values.run || !values.harness || !values.out) {
    console.error('usage: node tools/parity/normalise.ts --run <runDir> --harness <root> [--workspace <dir>] [--exit <code>] --out <file>');
    return 2;
  }
  const record = await normaliseRun({
    runDir: values.run,
    workspaceDir: values.workspace ?? null,
    harnessRoot: values.harness,
    exitCode: Number(values.exit),
  });
  await writeFile(values.out, serialiseRecord(record), 'utf8');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await cli();
}
