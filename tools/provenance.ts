// Provenance ledger for files carried over from other repositories (see PROVENANCE.md).
//
//   node tools/provenance.ts check                 every pinned file still matches its recorded hash
//   node tools/provenance.ts record <path> <note>  re-hash a pinned file after a deliberate edit and log why
//
// Text files are hashed with CRLF normalised to LF so a Windows and a macOS checkout agree.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ProvenanceSource {
  repo: string;
  commit: string;
  note?: string;
}

export interface ProvenanceFile {
  source: string;
  from: string;
  sha256: string;
  pinned: boolean;
  edits?: string[];
}

export interface Provenance {
  schemaVersion: 1;
  sources: Record<string, ProvenanceSource>;
  files: Record<string, ProvenanceFile>;
}

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = path.join(REPO_ROOT, 'provenance.json');

export function hashContent(bytes: Buffer): string {
  const isBinary = bytes.subarray(0, 8000).includes(0);
  const normalised = isBinary ? bytes : Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  return createHash('sha256').update(normalised).digest('hex');
}

export async function hashFile(file: string): Promise<string> {
  return hashContent(await readFile(file));
}

export async function readLedger(): Promise<Provenance> {
  return JSON.parse(await readFile(LEDGER, 'utf8')) as Provenance;
}

export async function writeLedger(ledger: Provenance): Promise<void> {
  const sorted = Object.fromEntries(Object.entries(ledger.files).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(LEDGER, `${JSON.stringify({ ...ledger, files: sorted }, null, 2)}\n`, 'utf8');
}

export interface Drift {
  path: string;
  problem: 'missing' | 'changed';
}

export async function findDrift(ledger: Provenance, root = REPO_ROOT): Promise<Drift[]> {
  const drift: Drift[] = [];
  for (const [relative, entry] of Object.entries(ledger.files)) {
    if (!entry.pinned) continue;
    let actual: string;
    try {
      actual = await hashFile(path.join(root, relative));
    } catch {
      drift.push({ path: relative, problem: 'missing' });
      continue;
    }
    if (actual !== entry.sha256) drift.push({ path: relative, problem: 'changed' });
  }
  return drift;
}

async function cli(args: string[]): Promise<number> {
  const [command, target, ...note] = args;
  const ledger = await readLedger();
  if (command === 'check') {
    const drift = await findDrift(ledger);
    for (const d of drift) {
      console.error(`${d.problem}: ${d.path} (${ledger.files[d.path].source}:${ledger.files[d.path].from})`);
    }
    if (drift.length > 0) {
      console.error(`\n${drift.length} pinned file(s) drifted. Edit carried-over files only on purpose, then run:`);
      console.error('  node tools/provenance.ts record <path> "<what changed and why>"');
      return 1;
    }
    console.log(`provenance: ${Object.values(ledger.files).filter((f) => f.pinned).length} pinned files match`);
    return 0;
  }
  if (command === 'record' && target && note.length > 0) {
    const key = target.replace(/\\/g, '/');
    const entry = ledger.files[key];
    if (!entry) {
      console.error(`${key} is not in provenance.json`);
      return 2;
    }
    entry.sha256 = await hashFile(path.join(REPO_ROOT, key));
    entry.edits = [...(entry.edits ?? []), note.join(' ')];
    await writeLedger(ledger);
    console.log(`recorded ${key}`);
    return 0;
  }
  console.error('usage: node tools/provenance.ts check | record <path> "<note>"');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await cli(process.argv.slice(2));
}
