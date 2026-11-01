// The source's frontend, built the way its lockfile says: the site serves bundles its repository does not hold (they
// are build output), so without this step pages render unstyled or fail on a missing asset manifest. The package
// manager comes from the lockfile, through npx, so nothing is installed globally.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { runNative } from '../../core/proc.ts';

export interface FrontendPlan {
  dir: string;
  manager: 'yarn1' | 'yarn' | 'pnpm' | 'npm';
  install: string[];
  build: string[] | null;
  script: string | null;
}

/** How to install and build the frontend in `dir` (a folder with package.json), or null when it has no package.json. */
export function planFrontend(dir: string): FrontendPlan | null {
  const manifest = path.join(dir, 'package.json');
  if (!existsSync(manifest)) return null;
  const scripts = (JSON.parse(readFileSync(manifest, 'utf8').replace(/^﻿/, '')) as { scripts?: Record<string, string> }).scripts ?? {};
  // `build`, else the first build-like script (build:prod, build:webpack ...).
  const script = 'build' in scripts ? 'build' : Object.keys(scripts).find((name) => /^build(:|$)/.test(name)) ?? null;
  const yarnLock = path.join(dir, 'yarn.lock');
  if (existsSync(yarnLock)) {
    const classic = /# yarn lockfile v1/.test(readFileSync(yarnLock, 'utf8').slice(0, 400));
    const yarn = classic ? ['npx', '--yes', 'yarn@1.22.22'] : ['npx', '--yes', 'yarn@4.5.3'];
    return {
      dir, manager: classic ? 'yarn1' : 'yarn', script,
      install: [...yarn, 'install', ...(classic ? ['--frozen-lockfile', '--non-interactive', '--network-timeout', '600000'] : ['--immutable'])],
      build: script ? [...yarn, 'run', script] : null,
    };
  }
  if (existsSync(path.join(dir, 'pnpm-lock.yaml'))) {
    return { dir, manager: 'pnpm', script, install: ['npx', '--yes', 'pnpm@9.15.0', 'install', '--frozen-lockfile'], build: script ? ['npx', '--yes', 'pnpm@9.15.0', 'run', script] : null };
  }
  const locked = existsSync(path.join(dir, 'package-lock.json'));
  return { dir, manager: 'npm', script, install: ['npm', locked ? 'ci' : 'install'], build: script ? ['npm', 'run', script] : null };
}

export interface FrontendResult {
  ok: boolean;
  step: 'install' | 'build' | 'done';
  logFile: string;
  seconds: number;
}

export async function buildFrontend(plan: FrontendPlan, logDir: string): Promise<FrontendResult> {
  const started = Date.now();
  const logOf = (step: string) => path.join(logDir, `frontend-${path.basename(plan.dir)}-${step}.log`);
  const run = (argv: string[], step: string) => runNative(argv[0], argv.slice(1), { cwd: plan.dir, logFile: logOf(step), timeoutMs: 30 * 60_000 });
  const seconds = () => (Date.now() - started) / 1000;
  if ((await run(plan.install, 'install')).exitCode !== 0) return { ok: false, step: 'install', logFile: logOf('install'), seconds: seconds() };
  if (plan.build && (await run(plan.build, 'build')).exitCode !== 0) return { ok: false, step: 'build', logFile: logOf('build'), seconds: seconds() };
  return { ok: true, step: 'done', logFile: logOf(plan.build ? 'build' : 'install'), seconds: seconds() };
}
