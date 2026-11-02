// kfb ingest: an existing project (KX13, KX12, ...) into an ingest folder. `scan` reads it into a source inventory and
// runs the ingest gates (src/ingest/scan.ts); `run` starts the source site locally from a working copy so its pages
// can be captured (src/ingest/runtime/run.ts); `stop` stops it and puts back what it changed. Output contract in
// INGEST_USAGE. Exit codes: 0 ok (scan: the gates passed), 1 not (scan: gates not passed; run: the site did not
// start), 2 usage or harness error.
import { parseArgs } from 'node:util';

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { captureSite } from '../../ingest/capture.ts';
import type { SourceInventory, SourcePage } from '../../ingest/inventory.ts';
import { readKenticoPageData } from '../../ingest/platforms/kentico/records.ts';
import { writeMigrationRecords } from '../../ingest/records.ts';
import type { Slice } from '../../ingest/slice.ts';
import { resolveSqlTarget } from '../../platform/sql/index.ts';
import { runSource, runtimeFile, stopSource, type RuntimeRecord } from '../../ingest/runtime/run.ts';
import { scanSource, type ScanResult } from '../../ingest/scan.ts';

export const INGEST_USAGE = `Usage:
  kfb ingest [scan] --source <projectDir> --out <ingestDir> [--sql-server <instance> --database <name>] [--json]
  kfb ingest run    --source <projectDir> --out <ingestDir> --sql-server <instance> --database <name>
                    [--work-dir <dir>] [--port <n>] [--repair-attempts <n>] [--repair-budget-usd <n>] [--skip-frontend]
                    [--dry-run] [--json]
  kfb ingest capture --out <ingestDir> [--max-pages <n>] [--json]
  kfb ingest records --out <ingestDir> [--json]
  kfb ingest stop   --out <ingestDir> [--json]

scan  Reads an existing project - its code and its database (restored on a SQL Server you can reach) - into a source
      inventory, and runs the ingest gates: the source was recognised and read completely (I-xx), and every content
      type, Page Builder and Form Builder component, custom module, scheduled task, integration and site is mapped onto
      the foundation, dropped or deferred (M-xx). The project folder is only read; nothing in it is run.
run   Runs the source site locally so its pages can be captured: a working copy of the web project and the projects it
      references (git, one commit per change), feeds this machine can reach, projects and packages it cannot restore
      taken out, repair sessions for build errors left (claude, capped by --repair-budget-usd, default 10 USD each),
      stand-ins for configuration the source keeps out of git, the platform's database settings (each recorded),
      the frontend built with its own package manager, then started on a free port and probed.
      Writes <out>/runtime/runtime.json. Kentico Xperience 13 live sites so far.
capture  Renders the slice of the running site (\`run\`) the build covers page by page: the fewest live pages that show
      every page template, widget, section and page type, plus the pages the home page's navigation links to and their
      ancestors (inventory/slice.json). Writes <out>/capture/ in the crawl format kfb prepare --source ingest:<out> reads.
records  Writes what the migration stage brings over for every live page, not only the slice: <out>/migration/
      MIGRATION.json, one record per page (tree, URL, page type, rendered title, the page type's own fields, the Page
      Builder content and template) and the source code of the components the pages use. Needs the running site
      (\`run\`) and the database it reads.
stop  Stops the site \`run\` started and puts back the database settings it changed.

  --source   The project's root folder (a solution, a WordPress install, ...)
  --out      The ingest folder; a rescan keeps its mapping/source-mapping.json
  --sql-server, --database
             The project's database. scan reads it with SELECTs only (class definitions, page and widget usage, forms,
             modules, sites, media, URLs; never settings values, users, contacts or form submissions); run changes the
             settings it records
  --work-dir Where run puts the working copy (default <out>/runtime/src; keep it short on Windows)
  --dry-run  run: repair sessions use the Claude stub ($0; they change nothing)
  --json     Print one JSON object on stdout:
               scan { "schemaVersion": 1, "kind": "kfb-ingest", "exitCode", "error", "out", "platform", "version",
                      "coverage": { "code", "database" }, "counts": { "blockers", "minors", "refs", "decided" },
                      "files": { "inventory", "mapping", "checksJson", "checksMd" } }
               run, stop { "schemaVersion": 1, "kind": "kfb-ingest-run" | "kfb-ingest-stop", "exitCode", "error",
                      "runtime": <runtime.json> }

Exit codes: 0 ok (scan: the gates passed; run: the site answers), 1 not, 2 usage or harness error.`;

interface IngestOutput {
  schemaVersion: 1;
  kind: 'kfb-ingest' | 'kfb-ingest-run' | 'kfb-ingest-capture' | 'kfb-ingest-records' | 'kfb-ingest-stop';
  capture?: { dir: string; pages: number; captured: number; assets: number; failures: number };
  records?: { dir: string; live: number; designed: number; toMigrate: number; notRendered: number };
  exitCode: 0 | 1 | 2;
  error: string | null;
  out?: string;
  platform?: string;
  version?: string | null;
  coverage?: { code: boolean; database: boolean };
  counts?: ScanResult['report']['counts'];
  files?: ScanResult['files'];
  runtime?: RuntimeRecord;
}

const SUBCOMMANDS = ['scan', 'run', 'capture', 'records', 'stop'] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

export async function ingestCommand(argv: string[]): Promise<number> {
  const sub: Subcommand = (SUBCOMMANDS as readonly string[]).includes(argv[0]) ? (argv[0] as Subcommand) : 'scan';
  const args = sub === 'scan' && argv[0] !== 'scan' ? argv : argv.slice(1);
  const kind = sub === 'scan' ? 'kfb-ingest' : sub === 'run' ? 'kfb-ingest-run' : sub === 'capture' ? 'kfb-ingest-capture' : sub === 'records' ? 'kfb-ingest-records' : 'kfb-ingest-stop';
  let json = args.includes('--json');
  const emit = (output: IngestOutput): number => {
    if (json) console.log(JSON.stringify(output, null, 2));
    else if (output.error) console.error(`kfb ingest ${sub}: ${output.error}${output.exitCode === 2 && /usage/i.test(output.error) ? `\n\n${INGEST_USAGE}` : ''}`);
    return output.exitCode;
  };
  const fail = (exitCode: 1 | 2, error: string) => emit({ schemaVersion: 1, kind, exitCode, error });
  let values;
  try {
    values = parseArgs({
      args, strict: true,
      options: {
        source: { type: 'string' }, out: { type: 'string' }, 'sql-server': { type: 'string' }, database: { type: 'string' },
        'work-dir': { type: 'string' }, port: { type: 'string' }, 'repair-attempts': { type: 'string' }, 'repair-budget-usd': { type: 'string' },
        'skip-frontend': { type: 'boolean' }, 'max-pages': { type: 'string' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }).values;
  } catch (error) {
    return fail(2, `usage: ${(error as Error).message}`);
  }
  json = values.json ?? false;
  if (values.help) {
    console.log(INGEST_USAGE);
    return 0;
  }
  const log = (line: string) => (json ? console.error(line) : console.log(line));
  if (!values.out) return fail(2, 'usage: --out is required');
  try {
    if (sub === 'stop') {
      const runtime = await stopSource(values.out, log);
      if (!json) log(`Stopped; the database settings are back as they were.`);
      return emit({ schemaVersion: 1, kind, exitCode: 0, error: null, runtime });
    }
    if (sub === 'capture') {
      const runtime = existsSync(runtimeFile(values.out)) ? (JSON.parse(await readFile(runtimeFile(values.out), 'utf8')) as RuntimeRecord) : null;
      if (!runtime || runtime.state !== 'running' || !runtime.url) return fail(1, 'no running site: start it with kfb ingest run first');
      const pagesFile = path.join(values.out, 'inventory', 'pages.json');
      if (!existsSync(pagesFile)) return fail(1, 'no page list: scan the source with its database first (kfb ingest scan --sql-server --database)');
      const pages = (JSON.parse(await readFile(pagesFile, 'utf8')) as { pages: SourcePage[] }).pages;
      const inventory = JSON.parse(await readFile(path.join(values.out, 'inventory', 'source-inventory.json'), 'utf8')) as SourceInventory;
      const culture = inventory.sites[0]?.defaultCulture ?? pages[0]?.culture ?? 'en-US';
      const result = await captureSite({ out: values.out, url: runtime.url, pages, culture, max: values['max-pages'] ? Number(values['max-pages']) : undefined, log });
      if (!json) log(`Captured ${result.captured} of ${result.slice.pages.length} page(s) and ${result.assets} asset(s) into ${result.dir}${result.failures.length ? `; ${result.failures.length} failed` : ''}`);
      return emit({
        schemaVersion: 1, kind, exitCode: result.failures.length === 0 ? 0 : 1, error: result.failures.length ? `${result.failures.length} page(s) failed to render` : null,
        capture: { dir: result.dir, pages: result.slice.pages.length, captured: result.captured, assets: result.assets, failures: result.failures.length },
      });
    }
    if (sub === 'records') {
      const runtime = existsSync(runtimeFile(values.out)) ? (JSON.parse(await readFile(runtimeFile(values.out), 'utf8')) as RuntimeRecord) : null;
      if (!runtime || runtime.state !== 'running' || !runtime.url || !runtime.database) return fail(1, 'no running site with its database: start it with kfb ingest run first');
      const pagesFile = path.join(values.out, 'inventory', 'pages.json');
      if (!existsSync(pagesFile)) return fail(1, 'no page list: scan the source with its database first (kfb ingest scan --sql-server --database)');
      const pages = (JSON.parse(await readFile(pagesFile, 'utf8')) as { pages: SourcePage[] }).pages;
      const inventory = JSON.parse(await readFile(path.join(values.out, 'inventory', 'source-inventory.json'), 'utf8')) as SourceInventory;
      if (inventory.source.platform !== 'kx13') return fail(1, `records: no adapter for ${inventory.source.platform} yet (Kentico Xperience 13 so far)`);
      const culture = inventory.sites[0]?.defaultCulture ?? pages[0]?.culture ?? 'en-US';
      const sliceFile = path.join(values.out, 'inventory', 'slice.json');
      const slice = existsSync(sliceFile) ? (JSON.parse(await readFile(sliceFile, 'utf8')) as Slice) : null;
      const live = pages.filter((page) => page.published && !page.secured && page.culture === culture);
      log(`Reading ${live.length} live page(s) from ${runtime.database.name}`);
      const data = await readKenticoPageData(resolveSqlTarget(runtime.database.server), runtime.database.name, live);
      const index = await writeMigrationRecords({ out: values.out, inventory, pages, culture, slice, data, url: runtime.url, log });
      const notRendered = index.records.filter((record) => record.sourceStatus !== 200).length;
      const dir = path.join(values.out, 'migration');
      if (!json) log(`Wrote ${index.records.length} record(s) into ${dir}: ${index.counts.toMigrate} to migrate, ${index.counts.designed} already designed; ${notRendered} did not answer 200 on the source`);
      return emit({
        schemaVersion: 1, kind, exitCode: 0, error: null,
        records: { dir, live: index.counts.live, designed: index.counts.designed, toMigrate: index.counts.toMigrate, notRendered },
      });
    }
    if (!values.source) return fail(2, 'usage: --source is required');
    if (Boolean(values['sql-server']) !== Boolean(values.database)) return fail(2, 'usage: --sql-server and --database go together');
    const database = values.database ? { server: values['sql-server']!, name: values.database } : undefined;
    const result = await scanSource({ source: values.source, out: values.out, database, log });
    const { report, inventory } = result;
    if (sub === 'scan') {
      if (!json) {
        log(`${inventory.source.platform}${inventory.source.version ? ` ${inventory.source.version}` : ''}: ${inventory.projects.length} project(s), ${inventory.contentTypes.length} content type(s), ${inventory.components.length} component(s), ${inventory.modules.length} custom module(s), ${inventory.integrations.length} integration(s)`);
        log(`Ingest checks ${report.passed ? 'passed' : 'not passed'}: ${report.counts.blockers} blocker(s), ${report.counts.minors} minor; ${report.counts.decided} of ${report.counts.refs} entries decided`);
        log(`Written: ${result.files.inventory}, ${result.files.checksMd}`);
      }
      return emit({
        schemaVersion: 1, kind, exitCode: report.passed ? 0 : 1, error: null, out: result.out, platform: inventory.source.platform,
        version: inventory.source.version, coverage: inventory.coverage, counts: report.counts, files: result.files,
      });
    }
    const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));
    const runtime = await runSource({
      inventory, out: values.out, database, workDir: values['work-dir'], port: number(values.port), repairAttempts: number(values['repair-attempts']),
      repairBudgetUsd: number(values['repair-budget-usd']), skipFrontend: values['skip-frontend'] ?? false, claude: values['dry-run'] ? { dryRun: true } : undefined, log,
    });
    if (!json) {
      log(runtime.state === 'running' ? `Running at ${runtime.url} (pid ${runtime.pid}); stop with: kfb ingest stop --out ${values.out}` : `Not running: ${runtime.failure}`);
      for (const change of runtime.changes) log(`  ${change.kind.padEnd(16)} ${change.target}: ${change.detail.split('\n')[0]}`);
    }
    return emit({ schemaVersion: 1, kind, exitCode: runtime.state === 'running' ? 0 : 1, error: runtime.state === 'running' ? null : runtime.failure ?? 'failed', runtime });
  } catch (error) {
    return fail(2, (error as Error).message);
  }
}
