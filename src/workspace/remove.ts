// Removes one foundation workspace: stops the site, drops the database, deletes the folder. Port of Remove-OneWorkspace
// in the POC's scripts/Remove-FoundationWorkspace.ps1 (the bulk -All mode and the run-evidence removal are the CLI's).
//
// Order matters. The site holds the build output and a database connection, so it goes first; the database is dropped
// before the folder, because workspace-info.json is the only record of which database belongs to which workspace.
import { lstatSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';

import { isPlainObject, psString, readJsonFile } from '../core/json.ts';
import { dropDatabase, sqlTargetForWorkspace } from '../platform/sql/index.ts';
import { removeLink } from './build-resources.ts';
import { stopSite } from './site.ts';

export interface RemoveWorkspaceResult {
  workspacePath: string;
  siteStopped: boolean;
  databaseDropped: boolean;
  warnings: string[];
}

export async function removeWorkspace(workspacePath: string, options: { keepDatabase?: boolean } = {}): Promise<RemoveWorkspaceResult> {
  const fullPath = path.resolve(workspacePath);
  const result: RemoveWorkspaceResult = { workspacePath: fullPath, siteStopped: false, databaseDropped: false, warnings: [] };
  const info = await readJsonFile(path.join(fullPath, 'workspace-info.json')).catch(() => null);
  const secret = await readJsonFile(path.join(fullPath, '.harness', 'secrets.json')).catch(() => null);

  try {
    result.siteStopped = Boolean((await stopSite(fullPath)).stopped);
  } catch (error) {
    result.warnings.push(`Stopping the site failed, continuing: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!isPlainObject(info)) {
    result.warnings.push(`No workspace-info.json in ${fullPath}; the database (if any) cannot be identified and is left in place.`);
  } else if (!options.keepDatabase) {
    const databaseName = psString(info.databaseName);
    try {
      await dropDatabase(sqlTargetForWorkspace(info, isPlainObject(secret) ? secret : null), databaseName);
      result.databaseDropped = true;
    } catch (error) {
      result.warnings.push(`Dropping ${databaseName} failed; it is still on ${psString(info.sqlServer)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // The stage-input link goes first and on its own, so deleting the folder can never walk into the inputs.
  const link = path.join(fullPath, 'build_resources');
  if (lstatOrNull(link)?.isSymbolicLink()) removeLink(link);
  await rm(fullPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  return result;
}

function lstatOrNull(file: string) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}
