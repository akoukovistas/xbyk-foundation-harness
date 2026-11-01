// Reads an existing project into a source inventory: lists its files, recognises the platform and runs that
// platform's adapter. Platforms without an adapter yet still get their projects, configuration key names and frontend,
// with a finding that says what was not read.
import path from 'node:path';

import { resolveSqlTarget } from '../platform/sql/index.ts';
import { listSourceFiles } from './files.ts';
import { newInventory, type SourceInventory } from './inventory.ts';
import { readKenticoCode } from './platforms/kentico/code.ts';
import { readKenticoDatabase } from './platforms/kentico/database.ts';
import { detectPlatform } from './platforms/detect.ts';

export interface ReadSourceOptions {
  /** The project's root folder (a solution, a WordPress install, ...). */
  root: string;
  /** The project's database, restored somewhere the harness can read it: a SQL Server instance and a database name. */
  database?: { server: string; name: string };
  log?: (line: string) => void;
}

export async function readSourceCode(options: ReadSourceOptions): Promise<SourceInventory> {
  const root = path.resolve(options.root);
  const log = options.log ?? (() => {});
  const files = await listSourceFiles(root);
  const detection = await detectPlatform(root, files);
  log(`  ${files.length} file(s); platform ${detection.platform}${detection.version ? ` ${detection.version}` : ''}`);
  const inventory = newInventory(detection.platform, root, detection.evidence);
  inventory.source.version = detection.version;
  if (detection.platform === 'kx13' || detection.platform === 'kx12') {
    await readKenticoCode(inventory, root, files);
    if (options.database) {
      log(`  reading database ${options.database.name} on ${options.database.server}`);
      await readKenticoDatabase(inventory, { target: resolveSqlTarget(options.database.server), database: options.database.name, server: options.database.server });
    }
  } else {
    inventory.findings.push({ severity: 'warning', message: `No code adapter for platform '${detection.platform}' yet: only the file list was read.` });
  }
  return inventory;
}
