// Filesystem helpers shared by the gates. Everything is async and nothing throws on a missing path:
// a gate reports what it found, and "the folder is not there" is a finding, not a crash.

import { spawnSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

// claude-local-artifacts/ holds a session's own scratch notes and logs (verify.log quotes gate evidence); it is not
// workspace source, so no gate reads it.
const DEFAULT_SKIP = new Set(['node_modules', 'bin', 'obj', '.git', '.vs', '.harness', 'playwright-report', 'test-results', 'claude-local-artifacts']);

export async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The files among `files` (absolute, under `root`) that git ignores. A tracked file is never ignored, and a root
 * outside a git repository (a hand-made fixture) or a missing git ignores nothing.
 */
export function gitIgnoredFiles(root, files) {
  if (files.length === 0) return new Set();
  const relativePaths = files.map((file) => path.relative(root, file).split(path.sep).join('/'));
  const run = spawnSync('git', ['-c', 'core.quotePath=false', 'check-ignore', '--stdin', '-z'], {
    cwd: root, input: `${relativePaths.join('\0')}\0`, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  // 0: some ignored, 1: none ignored, anything else: not a repository or no git.
  if (run.status !== 0) return new Set();
  const ignored = new Set(run.stdout.split('\0').filter(Boolean));
  return new Set(files.filter((_, index) => ignored.has(relativePaths[index])));
}

/**
 * Every file under `root`, as absolute paths. Missing root yields nothing. Gitignored files are left out: a gate
 * judges what the stage commits, not a builder's scratch or build output (Kentico/xbyk-foundation-poc#11 - a
 * throwaway .csproj under a gitignored folder failed the static gate as a blocker).
 */
export async function walkFiles(root, { skip = DEFAULT_SKIP, filter = null, maxDepth = 32, includeIgnored = false } = {}) {
  const found = [];
  async function descend(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue;
        await descend(full, depth + 1);
      } else if (entry.isFile()) {
        if (!filter || filter(full)) found.push(full);
      }
    }
  }
  await descend(root, 0);
  if (!includeIgnored) {
    const ignored = gitIgnoredFiles(root, found);
    if (ignored.size > 0) return found.filter((file) => !ignored.has(file)).sort();
  }
  return found.sort();
}

/** Read a text file, or null when it is not there. */
export async function readTextOrNull(target) {
  try {
    return await readFile(target, 'utf8');
  } catch {
    return null;
  }
}

export async function readJsonOrNull(target) {
  const text = await readTextOrNull(target);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A path relative to the workspace, with forward slashes — what a finding should quote. */
export function relative(workspace, target) {
  return path.relative(workspace, target).split(path.sep).join('/');
}

/** Extension test that is not fooled by case. */
export function hasExtension(target, ...extensions) {
  const ext = path.extname(target).toLowerCase();
  return extensions.some((candidate) => ext === (candidate.startsWith('.') ? candidate.toLowerCase() : `.${candidate.toLowerCase()}`));
}

/**
 * The web project folder, `<workspace>/<Prefix>.Web`, or the workspace itself when the convention does
 * not hold (a gate should still do something useful on a hand-made fixture).
 */
export async function webProjectDir(workspace, prefix) {
  const candidate = path.join(workspace, `${prefix}.Web`);
  return (await isDirectory(candidate)) ? candidate : workspace;
}

/** `<web project>/App_Data/CIRepository`, wherever the web project turned out to be. */
export async function ciRepositoryDir(workspace, prefix) {
  const web = await webProjectDir(workspace, prefix);
  const nested = path.join(web, 'App_Data', 'CIRepository');
  if (await isDirectory(nested)) return nested;
  const flat = path.join(workspace, 'App_Data', 'CIRepository');
  return (await isDirectory(flat)) ? flat : nested;
}

/** Truncate evidence so a fix prompt stays readable. */
export function shorten(lines, limit = 12) {
  const list = Array.isArray(lines) ? lines : [lines];
  if (list.length <= limit) return list.join('\n');
  return `${list.slice(0, limit).join('\n')}\n… and ${list.length - limit} more`;
}
