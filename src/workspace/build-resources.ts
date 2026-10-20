// Points <workspace>/build_resources at one stage's inputs (POC Set-WorkspaceBuildResource,
// scripts/modules/workspace.psm1). Step 01 mounts stage 02's inputs; a later stage carries them forward and may add to
// them (stage 04's second-channel mirror). Without re-pointing, builders and the design gate read the stage 02 copy and
// find nothing of the new channel (eventsite stage 04).
//
// The link is a junction on Windows (no privilege needed, unlike a symbolic link) and a directory symlink elsewhere.
// It is replaced, never followed: removing it must not touch the inputs it pointed at, and a real folder in its place
// is refused.
import { cpSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmdirSync, statSync, symlinkSync, unlinkSync, type Stats } from 'node:fs';
import path from 'node:path';

import type { LinkBuildResources } from '../pipeline/contracts.ts';

const isWindows = process.platform === 'win32';

function normalise(target: string): string {
  const stripped = target.replace(/^\\\\\?\\/, '').replace(/^\\\?\?\\/, '');
  const resolved = path.resolve(stripped).replace(/[\\/]+$/, '');
  return isWindows ? resolved.toLowerCase() : resolved;
}

function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/** Removes a symbolic link or junction without following it. */
export function removeLink(link: string): void {
  try {
    unlinkSync(link);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A directory junction or directory symlink on Windows: rmdir removes the link itself, not the target's content.
    if (code === 'EPERM' || code === 'EISDIR') rmdirSync(link);
    else throw error;
  }
}

/** Creates a junction (Windows) or directory symlink (POSIX) at `link` pointing at `target`. */
export function createDirectoryLink(target: string, link: string): void {
  symlinkSync(path.resolve(target), link, isWindows ? 'junction' : 'dir');
}

/** Every folder named `assets` under a folder, at any depth, in traversal order (Get-ChildItem -Recurse -Filter). */
function findAssetFolders(root: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(folder, entry.name);
      if (isWindows ? entry.name.toLowerCase() === 'assets' : entry.name === 'assets') found.push(full);
      walk(full);
    }
  };
  walk(root);
  return found;
}

/**
 * Copy-Item -Recurse -Force of a folder into an existing destination folder: it lands as <destination>/<name>, merged
 * with what is there.
 */
export function copyFolderInto(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  cpSync(source, path.join(destination, path.basename(source)), { recursive: true, force: true });
}

/**
 * Re-points the link and, when the project folder is given, copies every `assets` folder under html_design into
 * App_Data/UploadedAssets, keeping its place (the Management API uploads assets by server-local path). Returns false
 * when the link already pointed there (nothing changed).
 */
export const linkBuildResources: LinkBuildResources = async ({ workspacePath, buildResourcesPath, projectPath }) => {
  const target = path.resolve(buildResourcesPath);
  if (!statSync(target).isDirectory()) throw new Error(`Build resources folder not found: ${buildResourcesPath}`);
  const link = path.join(workspacePath, 'build_resources');
  const existing = lstatOrNull(link);
  if (existing) {
    if (!existing.isSymbolicLink()) throw new Error(`${link} is a real folder, not the stage-input junction; refusing to replace it.`);
    if (normalise(readlinkSync(link)) === normalise(target)) return false;
    removeLink(link);
  }
  createDirectoryLink(target, link);

  if (projectPath) {
    const uploads = path.join(projectPath, 'App_Data', 'UploadedAssets');
    const designRoot = path.join(target, 'html_design');
    for (const assets of findAssetFolders(designRoot)) {
      const relative = path.relative(designRoot, assets);
      copyFolderInto(assets, path.join(uploads, path.dirname(relative)));
    }
  }
  return true;
};
