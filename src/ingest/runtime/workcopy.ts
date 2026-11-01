// The working copy a source site runs from: the web project and every project it references, transitively, under
// <ingest>/runtime/src with their relative paths, committed as an unchanged baseline. Everything the runtime step
// changes afterwards is a diff against that commit, so a person can see exactly what was taken out to make the site
// run here. The source project itself is never written to.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { runNative } from '../../core/proc.ts';

const SKIPPED = /[\\/](node_modules|bin|obj|\.vs|\.git)$/i;
// Files at the solution root that a project build reads.
const ROOT_FILES = /^(nuget\.config|global\.json|Directory\.(Build|Packages)\.(props|targets)|GlobalAssemblyInfo\.cs|.*\.snk)$/i;

/** The project files the web project needs, itself first (relative to the source root, forward slashes). */
export function projectClosure(sourceRoot: string, webProject: string): string[] {
  const root = path.resolve(sourceRoot);
  const found = new Map<string, string>();
  const todo = [path.resolve(root, webProject)];
  while (todo.length > 0) {
    const project = todo.shift()!;
    const key = project.toLowerCase();
    if (found.has(key) || !existsSync(project)) continue;
    found.set(key, path.relative(root, project).split(path.sep).join('/'));
    for (const match of readFileSync(project, 'utf8').matchAll(/ProjectReference\s+Include="([^"]+)"/g)) {
      todo.push(path.resolve(path.dirname(project), match[1].replace(/\\/g, '/')));
    }
  }
  return [...found.values()];
}

export interface WorkCopy {
  dir: string;
  projects: string[];
  baseline: string;
}

export const git = (dir: string, args: string[], logFile: string) =>
  runNative('git', ['-c', 'user.email=kfb-ingest@localhost', '-c', 'user.name=kfb ingest', '-c', 'core.autocrlf=false', ...args], { cwd: dir, logFile, timeoutMs: 10 * 60_000 });

/** Copies the closure into `dir` (emptied first) and commits it as the baseline. */
export async function createWorkCopy(sourceRoot: string, webProject: string, dir: string, logDir: string): Promise<WorkCopy> {
  const root = path.resolve(sourceRoot);
  const projects = projectClosure(root, webProject);
  if (projects.length === 0) throw new Error(`Web project not found: ${webProject} under ${root}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const project of projects) {
    const folder = path.posix.dirname(project);
    await cp(path.join(root, folder), path.join(dir, folder), { recursive: true, filter: (from) => !SKIPPED.test(from) });
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && ROOT_FILES.test(entry.name)) await cp(path.join(root, entry.name), path.join(dir, entry.name));
  }
  const log = path.join(logDir, 'workcopy-git.log');
  await git(dir, ['init', '-q'], log);
  await mkdir(path.join(dir, '.git', 'info'), { recursive: true });
  // Build output, restored packages and the local-only files the runtime step writes stay out of the record.
  await writeFile(path.join(dir, '.git', 'info', 'exclude'), ['bin/', 'obj/', 'node_modules/', '.kfb-local/', ''].join('\n'), 'utf8');
  await git(dir, ['add', '-A'], log);
  await git(dir, ['commit', '-q', '-m', 'The source project as found (baseline)'], log);
  const baseline = (await git(dir, ['rev-parse', 'HEAD'], log)).stdout.trim();
  return { dir, projects, baseline };
}

/** Commits what a runtime change did, so the working copy's history lists each one. */
export async function commitChange(dir: string, message: string, logDir: string): Promise<void> {
  const log = path.join(logDir, 'workcopy-git.log');
  await git(dir, ['add', '-A'], log);
  const staged = (await git(dir, ['diff', '--cached', '--name-only'], log)).stdout.trim();
  if (staged) await git(dir, ['commit', '-q', '-m', message], log);
}
