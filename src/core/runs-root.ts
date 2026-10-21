// Where run folders live (runs/<runId>/), resolved the same way by every command that creates or looks for runs:
// kfb build, kfb resume (a workspace whose run folder is gone), kfb status --latest and the parity tools.
//
// Order: --runs-root, then KFB_RUNS_ROOT, then <repo>/runs when the tool runs from a git checkout (the developer
// layout; .gitignore keeps it out of commits), else a per-user data folder so an installed package (npx, a global
// install) never writes into the npm cache or node_modules:
//   Windows  %LOCALAPPDATA%\kfb\runs            (fallback %USERPROFILE%\AppData\Local\kfb\runs)
//   POSIX    $XDG_DATA_HOME/kfb/runs            (fallback ~/.local/share/kfb/runs; macOS included)
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The tool's own root (where bin/, src/ and package.json are). */
export const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export type RunsRootSource = 'option' | 'env' | 'checkout' | 'user-data';

export interface RunsRoot {
  path: string;
  source: RunsRootSource;
}

export interface RunsRootOptions {
  /** --runs-root, when given. */
  runsRoot?: string;
  env?: NodeJS.ProcessEnv;
  toolRoot?: string;
  platform?: NodeJS.Platform;
  home?: string;
}

/**
 * A git checkout of the tool: a .git entry (folder, or file for a worktree) at the tool root, and the tool root not
 * inside node_modules (an npm git dependency is cloned, then installed without its .git; this guards a copy that kept it).
 */
export function isGitCheckout(toolRoot: string = TOOL_ROOT): boolean {
  return existsSync(path.join(toolRoot, '.git')) && !toolRoot.split(/[\\/]/).includes('node_modules');
}

/** The per-user data folder for runs when the tool is installed rather than cloned. */
export function userDataRunsRoot(options: Pick<RunsRootOptions, 'env' | 'platform' | 'home'> = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(env.USERPROFILE || home, 'AppData', 'Local');
    return path.win32.join(local, 'kfb', 'runs');
  }
  const data = env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.posix.join(home, '.local', 'share');
  return path.posix.join(data, 'kfb', 'runs');
}

/** Resolves the runs root (see the header for the order). The folder is not created here. */
export function resolveRunsRoot(options: RunsRootOptions = {}): RunsRoot {
  const env = options.env ?? process.env;
  if (options.runsRoot) return { path: path.resolve(options.runsRoot), source: 'option' };
  if (env.KFB_RUNS_ROOT) return { path: path.resolve(env.KFB_RUNS_ROOT), source: 'env' };
  const toolRoot = options.toolRoot ?? TOOL_ROOT;
  if (isGitCheckout(toolRoot)) return { path: path.join(toolRoot, 'runs'), source: 'checkout' };
  return { path: userDataRunsRoot(options), source: 'user-data' };
}

/** A run folder: it has run.json or a journal. */
export function isRunDir(dir: string): boolean {
  return existsSync(path.join(dir, 'run.json')) || existsSync(path.join(dir, 'run-journal.jsonl'));
}

function lastActivityMs(dir: string): number {
  let latest = 0;
  for (const name of ['run-journal.jsonl', 'heartbeat.jsonl', 'run.json']) {
    try {
      latest = Math.max(latest, statSync(path.join(dir, name)).mtimeMs);
    } catch {
      // absent
    }
  }
  return latest;
}

/** Every run folder under the runs root, most recently active first (journal, heartbeat or run.json write time). */
export function listRunDirs(runsRoot: string): string[] {
  let names: string[];
  try {
    names = readdirSync(runsRoot);
  } catch {
    return [];
  }
  return names
    .map((name) => path.join(runsRoot, name))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory() && isRunDir(dir);
      } catch {
        return false;
      }
    })
    .map((dir) => ({ dir, at: lastActivityMs(dir) }))
    .sort((a, b) => b.at - a.at || path.basename(b.dir).localeCompare(path.basename(a.dir)))
    .map((entry) => entry.dir);
}

/** The most recently active run folder under the runs root, or null. */
export function latestRunDir(runsRoot: string): string | null {
  return listRunDirs(runsRoot)[0] ?? null;
}
