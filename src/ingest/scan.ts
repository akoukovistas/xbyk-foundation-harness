// kfb ingest: an existing project into an ingest folder - its source inventory and the ingest gates' report - so
// the agent phases and the owner can decide every entry before a brief is written from it.
//
//   <out>/inventory/source-inventory.json   what the code (and, once read, the database) holds
//   <out>/inventory/pages.json              every page with a URL, from the database (Kentico)
//   <out>/mapping/source-mapping.json       the decisions (kept across rescans; agents and the owner write it)
//   <out>/INGEST-CHECKS.json, .md           the ingest gates
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { formatIngestReport, runIngestGates, type IngestReport, type SourceMapping } from './gates.ts';
import type { SourceInventory } from './inventory.ts';
import { resolveSqlTarget } from '../platform/sql/index.ts';
import { readKenticoPages } from './platforms/kentico/pages.ts';
import { readSourceCode } from './read-source.ts';

export const INGEST_PATHS = {
  inventory: 'inventory/source-inventory.json',
  pages: 'inventory/pages.json',
  mapping: 'mapping/source-mapping.json',
  checksJson: 'INGEST-CHECKS.json',
  checksMd: 'INGEST-CHECKS.md',
} as const;

export interface ScanOptions {
  source: string;
  out: string;
  database?: { server: string; name: string };
  log?: (line: string) => void;
}

export interface ScanResult {
  out: string;
  inventory: SourceInventory;
  report: IngestReport;
  files: Record<keyof typeof INGEST_PATHS, string>;
}

const at = (out: string, relative: string) => path.join(out, ...relative.split('/'));

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export async function readMapping(out: string): Promise<SourceMapping | null> {
  const file = at(out, INGEST_PATHS.mapping);
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as SourceMapping) : null;
}

export async function scanSource(options: ScanOptions): Promise<ScanResult> {
  const out = path.resolve(options.out);
  const log = options.log ?? (() => {});
  if (!existsSync(options.source)) throw new Error(`Source project not found: ${options.source}`);
  if (path.resolve(options.source) === out || out.startsWith(`${path.resolve(options.source)}${path.sep}`)) {
    throw new Error('--out must be outside the source project: the source is input and is never written to.');
  }
  log(`Reading ${path.resolve(options.source)}`);
  const inventory = await readSourceCode({ root: options.source, database: options.database, log });
  const report = runIngestGates(inventory, await readMapping(out));
  if (options.database && inventory.coverage.database && (inventory.source.platform === 'kx13' || inventory.source.platform === 'kx12')) {
    const pages = await readKenticoPages(resolveSqlTarget(options.database.server), options.database.name);
    await writeJson(at(out, INGEST_PATHS.pages), { schemaVersion: 1, kind: 'source-pages', pages });
    log(`  ${pages.length} page(s) with a URL, ${pages.filter((p) => p.published).length} live`);
  }
  const files = {
    inventory: at(out, INGEST_PATHS.inventory),
    pages: at(out, INGEST_PATHS.pages),
    mapping: at(out, INGEST_PATHS.mapping),
    checksJson: at(out, INGEST_PATHS.checksJson),
    checksMd: at(out, INGEST_PATHS.checksMd),
  };
  await writeJson(files.inventory, inventory);
  await writeJson(files.checksJson, report);
  await writeFile(files.checksMd, formatIngestReport(report, inventory), 'utf8');
  return { out, inventory, report, files };
}
