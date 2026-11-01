// kfb ingest: read an existing project (KX13, KX12, ...) into a source inventory and run the ingest gates
// (src/ingest/scan.ts). Output contract in INGEST_USAGE.
// Exit codes: 0 the ingest gates passed, 1 they did not, 2 usage or harness error.
import { parseArgs } from 'node:util';

import { scanSource, type ScanResult } from '../../ingest/scan.ts';

export const INGEST_USAGE = `Usage:
  kfb ingest --source <projectDir> --out <ingestDir> [--sql-server <instance> --database <name>] [--json]

Reads an existing project - its code and its database (restored on a SQL Server you can reach) - into a source inventory,
and runs the ingest gates: the source was recognised and read completely (I-xx), and every content type, Page
Builder and Form Builder component, custom module, scheduled task, integration and site is mapped onto the
foundation, dropped or deferred (M-xx). The project folder is only read; nothing in it is run.

  --source   The project's root folder (a solution, a WordPress install, ...)
  --out      The ingest folder; a rescan keeps its mapping/source-mapping.json
  --sql-server, --database
             The project's database: read with SELECTs only (class definitions, page and widget usage, forms, modules,
             sites, media, URLs); never settings values, users, contacts or form submissions
  --json     Print one JSON object on stdout:
               { "schemaVersion": 1, "kind": "kfb-ingest", "exitCode", "error", "out", "platform", "version",
                 "coverage": { "code", "database" }, "counts": { "blockers", "minors", "refs", "decided" },
                 "files": { "inventory", "mapping", "checksJson", "checksMd" } }

Exit codes: 0 the ingest gates passed, 1 they did not, 2 usage or harness error.`;

interface IngestOutput {
  schemaVersion: 1;
  kind: 'kfb-ingest';
  exitCode: 0 | 1 | 2;
  error: string | null;
  out?: string;
  platform?: string;
  version?: string | null;
  coverage?: { code: boolean; database: boolean };
  counts?: ScanResult['report']['counts'];
  files?: ScanResult['files'];
}

export async function ingestCommand(args: string[]): Promise<number> {
  let json = args.includes('--json');
  const emit = (output: IngestOutput): number => {
    if (json) console.log(JSON.stringify(output, null, 2));
    else if (output.error) console.error(`kfb ingest: ${output.error}${output.exitCode === 2 && /usage/i.test(output.error) ? `\n\n${INGEST_USAGE}` : ''}`);
    return output.exitCode;
  };
  let values;
  try {
    values = parseArgs({ args, strict: true, options: { source: { type: 'string' }, out: { type: 'string' }, 'sql-server': { type: 'string' }, database: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }).values;
  } catch (error) {
    return emit({ schemaVersion: 1, kind: 'kfb-ingest', exitCode: 2, error: `usage: ${(error as Error).message}` });
  }
  json = values.json ?? false;
  if (values.help) {
    console.log(INGEST_USAGE);
    return 0;
  }
  if (!values.source || !values.out) return emit({ schemaVersion: 1, kind: 'kfb-ingest', exitCode: 2, error: 'usage: --source and --out are required' });
  if (Boolean(values['sql-server']) !== Boolean(values.database)) return emit({ schemaVersion: 1, kind: 'kfb-ingest', exitCode: 2, error: 'usage: --sql-server and --database go together' });
  const database = values.database ? { server: values['sql-server']!, name: values.database } : undefined;
  const log = (line: string) => (json ? console.error(line) : console.log(line));
  try {
    const result = await scanSource({ source: values.source, out: values.out, database, log });
    const { report, inventory } = result;
    if (!json) {
      log(`${inventory.source.platform}${inventory.source.version ? ` ${inventory.source.version}` : ''}: ${inventory.projects.length} project(s), ${inventory.contentTypes.length} content type(s), ${inventory.components.length} component(s), ${inventory.modules.length} custom module(s), ${inventory.integrations.length} integration(s)`);
      log(`Ingest checks ${report.passed ? 'passed' : 'not passed'}: ${report.counts.blockers} blocker(s), ${report.counts.minors} minor; ${report.counts.decided} of ${report.counts.refs} entries decided`);
      log(`Written: ${result.files.inventory}, ${result.files.checksMd}`);
    }
    return emit({
      schemaVersion: 1, kind: 'kfb-ingest', exitCode: report.passed ? 0 : 1, error: null, out: result.out, platform: inventory.source.platform,
      version: inventory.source.version, coverage: inventory.coverage, counts: report.counts, files: result.files,
    });
  } catch (error) {
    return emit({ schemaVersion: 1, kind: 'kfb-ingest', exitCode: 2, error: (error as Error).message });
  }
}
