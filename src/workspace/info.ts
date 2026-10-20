// The workspace record every harness step reads (POC scripts/modules/workspace.psm1: Save-WorkspaceInfo,
// Read-WorkspaceInfo). It never carries a secret; those belong in .harness/secrets.json.
import path from 'node:path';

import { psTruthy, readJsonFile, writeJsonFile, type WriteJsonOptions } from '../core/json.ts';

const FORBIDDEN_KEYS = ['adminPassword', 'managementApiSecret', 'hashStringSalt', 'secret', 'password'];

export function workspaceInfoPath(workspacePath: string): string {
  return path.join(workspacePath, 'workspace-info.json');
}

/** Writes workspace-info.json and returns its path. Refuses a secret-named key, compared without regard to case. */
export async function saveWorkspaceInfo(workspacePath: string, info: Record<string, unknown>, options: WriteJsonOptions = {}): Promise<string> {
  for (const key of Object.keys(info)) {
    if (FORBIDDEN_KEYS.some((forbidden) => forbidden.toUpperCase() === key.toUpperCase())) {
      throw new Error(`workspace-info.json must not carry '${key}'; secrets belong in .harness/secrets.json.`);
    }
  }
  return writeJsonFile(workspaceInfoPath(workspacePath), info, options);
}

/** Reads workspace-info.json, throwing when the folder is not a workspace. */
export async function readWorkspaceInfo(workspacePath: string): Promise<Record<string, unknown>> {
  const info = await readJsonFile(workspaceInfoPath(workspacePath));
  if (!psTruthy(info)) throw new Error(`Not an initialized workspace (workspace-info.json missing): ${workspacePath}`);
  return info as Record<string, unknown>;
}
