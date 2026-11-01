// kfb ingest run / stop: the source site, running locally from a working copy against its restored database, so its
// pages can be captured like a live URL (design, chrome, copy as rendered). The recipe, in order:
//
//   1 working copy      the web project's project closure, committed as the unchanged baseline (workcopy.ts)
//   2 feeds             a nuget.config of the feeds that answer, nothing from this machine's own config (dotnet.ts)
//   3 restore           a project whose packages cannot be restored and that the site only wires in is dropped;
//                       otherwise its unrestorable packages are removed (remedies.ts)
//   4 build             errors left go to a repair session, at most `repairAttempts` times (repair.ts)
//   5 configuration     stand-ins for required files the source keeps out of git; the platform's database settings,
//                       each recorded with the value it replaced (kentico.ts)
//   6 frontend          the bundles the site serves, built with the lockfile's package manager (frontend.ts)
//   7 start and probe   on a free port; the home page must answer below 500
//
// Every change to the working copy is its own commit; <ingest>/runtime/runtime.json lists them all, with the URL, the
// process and what `kfb ingest stop` puts back in the database.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ClaudeCommandOptions } from '../../claude/runner.ts';
import { isProcessAlive, killTree } from '../../core/proc.ts';
import { clearTcpPortReservation, newTcpPortReservation } from '../../platform/ports.ts';
import { resolveSqlTarget } from '../../platform/sql/index.ts';
import type { SourceInventory } from '../inventory.ts';
import { dotnet, isolateFeeds, unresolvedPackages, type DotnetError, type FeedProbe } from './dotnet.ts';
import { buildFrontend, planFrontend } from './frontend.ts';
import { connectionStringName, kenticoSiteEnv, prepareKenticoDatabase, revertDatabase, standInConfigFiles, type DatabaseRevert, type RuntimeChange } from './kentico.ts';
import { applyDrop, planDrop, removePackages } from './remedies.ts';
import { runRepairSession, type RepairResult } from './repair.ts';
import { commitChange, createWorkCopy } from './workcopy.ts';

export const RUNTIME_DIR = 'runtime';

export interface RuntimeRecord {
  schemaVersion: 1;
  kind: 'source-runtime';
  state: 'running' | 'failed' | 'stopped';
  platform: string;
  workCopy: { dir: string; baseline: string; projects: string[] };
  webProject: string;
  url: string | null;
  pid: number | null;
  startedAt: string;
  stoppedAt?: string;
  failure?: string;
  feeds: FeedProbe[];
  changes: RuntimeChange[];
  repairs: (RepairResult & { attempt: number })[];
  database: { server: string; name: string; reverts: DatabaseRevert[] } | null;
  logs: string;
}

export interface RunOptions {
  inventory: SourceInventory;
  out: string;
  /** Where the working copy goes; default <out>/runtime/src. Keep it short on Windows. */
  workDir?: string;
  database?: { server: string; name: string };
  port?: number;
  repairAttempts?: number;
  repairBudgetUsd?: number;
  claude?: ClaudeCommandOptions;
  skipFrontend?: boolean;
  /** Seconds to wait for the home page. */
  startTimeoutSeconds?: number;
  log?: (line: string) => void;
  /** Stands in for fetch (feeds, probe) in tests. */
  fetcher?: typeof fetch;
}

export const runtimeFile = (out: string) => path.join(out, RUNTIME_DIR, 'runtime.json');

async function saveRecord(out: string, record: RuntimeRecord): Promise<void> {
  await writeFile(runtimeFile(out), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

/** The web project to run: a web-SDK project that references the Kentico web app package, else the first web project. */
export function webProjectOf(inventory: SourceInventory): string | null {
  const web = inventory.projects.filter((p) => p.role === 'web');
  return (web.find((p) => p.packages.some((pkg) => /AspNetCore\.WebApp|Kentico\.Content\.Web\.Mvc/i.test(pkg.name))) ?? web[0])?.file ?? null;
}

const describe = (errors: readonly DotnetError[]) => errors.slice(0, 5).map((e) => `${e.code} ${e.file ?? e.project ?? ''}: ${e.message}`).join('; ');

export async function runSource(options: RunOptions): Promise<RuntimeRecord> {
  const log = options.log ?? (() => {});
  const { inventory } = options;
  if (inventory.source.platform !== 'kx13') throw new Error(`kfb ingest run supports Kentico Xperience 13 live sites so far; this source is '${inventory.source.platform}'.`);
  const webProject = webProjectOf(inventory);
  if (!webProject) throw new Error('The inventory has no web project to run.');
  if (!options.database) throw new Error('kfb ingest run needs the restored database (--sql-server and --database).');
  const runtimeDir = path.join(options.out, RUNTIME_DIR);
  const logs = path.join(runtimeDir, 'logs');
  await mkdir(logs, { recursive: true });
  const target = resolveSqlTarget(options.database.server);
  const changes: RuntimeChange[] = [];

  // ---- 1 working copy
  const dir = path.resolve(options.workDir ?? path.join(runtimeDir, 'src'));
  log(`  working copy ${dir}`);
  const work = await createWorkCopy(inventory.source.root, webProject, dir, logs);
  const record: RuntimeRecord = {
    schemaVersion: 1, kind: 'source-runtime', state: 'failed', platform: inventory.source.platform,
    workCopy: { dir, baseline: work.baseline, projects: work.projects }, webProject, url: null, pid: null, startedAt: new Date().toISOString(),
    feeds: [], changes, repairs: [], database: { server: options.database.server, name: options.database.name, reverts: [] }, logs,
  };
  const fail = async (failure: string): Promise<RuntimeRecord> => {
    record.state = 'failed';
    record.failure = failure;
    await saveRecord(options.out, record);
    return record;
  };

  // ---- 2 feeds
  record.feeds = await isolateFeeds(dir, options.fetcher);
  for (const feed of record.feeds.filter((f) => !f.reachable)) {
    changes.push({ kind: 'feed-removed', target: feed.name, detail: `${feed.url} does not answer without credentials (${feed.status})` });
  }
  await commitChange(dir, 'Package feeds: only those this machine can reach', logs);

  // ---- 3 restore, with remedies
  let restore = await dotnet(dir, ['restore', webProject], path.join(logs, 'restore-1.log'));
  for (let round = 2; !restore.ok && round <= 4; round++) {
    const unresolved = unresolvedPackages(restore.errors);
    if (unresolved.length === 0) break;
    const byProject = new Map<string, string[]>();
    for (const entry of unresolved) {
      const project = entry.project && work.projects.includes(entry.project) ? entry.project : webProject;
      byProject.set(project, [...new Set([...(byProject.get(project) ?? []), entry.name])]);
    }
    const before = changes.length;
    for (const [project, packages] of byProject) {
      const plan = project === webProject ? null : await planDrop(dir, project, work.projects);
      if (plan && plan.blockers.length === 0) {
        const change = await applyDrop(dir, plan, work.projects);
        changes.push({ kind: 'project-dropped', target: change.target, detail: change.detail });
        work.projects = work.projects.filter((p) => p !== project);
        await commitChange(dir, `Drop ${project}: ${change.detail}`, logs);
        log(`  dropped ${project} (${packages.join(', ')} cannot be restored)`);
      } else {
        const change = await removePackages(dir, project, packages);
        if (change) {
          changes.push({ kind: 'package-removed', target: project, detail: change.detail });
          await commitChange(dir, `${project}: ${change.detail}`, logs);
          log(`  ${project}: removed ${packages.join(', ')}${plan ? ` (used at ${plan.blockers[0]?.file}:${plan.blockers[0]?.line})` : ''}`);
        }
      }
    }
    if (changes.length === before) break;
    restore = await dotnet(dir, ['restore', webProject], path.join(logs, `restore-${round}.log`));
  }
  record.workCopy.projects = work.projects;
  if (!restore.ok) return fail(`restore fails: ${describe(restore.errors)}`);

  // ---- 4 build, with repair sessions
  let build = await dotnet(dir, ['build', webProject, '--no-restore'], path.join(logs, 'build-1.log'));
  for (let attempt = 1; !build.ok && attempt <= (options.repairAttempts ?? 2); attempt++) {
    log(`  build: ${build.errors.length} error(s); repair session ${attempt}`);
    const repair = await runRepairSession({
      dir, webProject, errors: build.errors, changes: changes.map((c) => `${c.kind} ${c.target}: ${c.detail}`), logDir: logs, attempt,
      claude: options.claude, maxBudgetUsd: options.repairBudgetUsd,
    });
    record.repairs.push({ ...repair, attempt });
    await commitChange(dir, `Repair session ${attempt}: ${repair.summary.split('\n')[0].slice(0, 120) || 'no summary'}`, logs);
    changes.push({ kind: 'repair', target: `session ${repair.sessionId}`, detail: repair.summary.slice(0, 2000) || repair.terminalState });
    build = await dotnet(dir, ['build', webProject], path.join(logs, `build-${attempt + 1}.log`));
  }
  if (!build.ok) return fail(`build fails: ${describe(build.errors)}`);

  // ---- 5 configuration and database settings
  const projectDir = path.join(dir, path.posix.dirname(webProject));
  const port = options.port ?? await newTcpPortReservation();
  const url = `http://localhost:${port}`;
  changes.push(...await standInConfigFiles(projectDir, path.posix.dirname(webProject)));
  await commitChange(dir, 'Stand-ins for configuration files the source keeps out of version control', logs);
  const prepared = await prepareKenticoDatabase({ target, database: options.database.name, site: inventory.sites[0]?.codeName, url });
  changes.push(...prepared.changes);
  record.database!.reverts = prepared.reverts;
  await saveRecord(options.out, record);

  // ---- 6 frontend
  if (!options.skipFrontend) {
    const webDir = path.posix.dirname(webProject);
    const roots = inventory.frontend.map((f) => f.root).filter((root) => root === webDir || root.startsWith(`${webDir}/`)).sort((a, b) => a.split('/').length - b.split('/').length);
    const plan = roots.length > 0 ? planFrontend(path.join(dir, roots[0])) : null;
    if (plan?.build) {
      log(`  frontend ${roots[0]} (${plan.manager} ${plan.script})`);
      const built = await buildFrontend(plan, logs);
      if (!built.ok) return fail(`the frontend ${built.step} failed; see ${built.logFile}`);
      changes.push({ kind: 'frontend-build', target: roots[0], detail: `${plan.manager} install and ${plan.script} (${Math.round(built.seconds)} s)` });
    }
  }

  // ---- 7 start and probe
  const siteLog = path.join(logs, 'site.log');
  const env = { ...process.env, ...kenticoSiteEnv(target, options.database.name, await connectionStringName(projectDir), url) };
  // The reservation holds the port open until released; Kestrel binds it next.
  await clearTcpPortReservation();
  record.pid = startDetached(['dotnet', 'run', '--no-build', '--no-launch-profile'], projectDir, env, siteLog);
  record.url = url;
  await saveRecord(options.out, record);
  log(`  starting ${url} (pid ${record.pid})`);
  const fetcher = options.fetcher ?? fetch;
  const deadline = Date.now() + (options.startTimeoutSeconds ?? 300) * 1000;
  let status = 0;
  while (Date.now() < deadline) {
    if (record.pid !== null && !isProcessAlive(record.pid)) return fail(`the site exited; see ${siteLog}: ${firstFailure(siteLog)}`);
    try {
      status = (await fetcher(`${url}/`, { redirect: 'manual', signal: AbortSignal.timeout(60_000) })).status;
      if (status < 500) break;
    } catch {
      status = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (status === 0 || status >= 500) {
    if (record.pid !== null) await killTree(record.pid).catch(() => {});
    return fail(`the home page answers ${status === 0 ? 'nothing' : status}; see ${siteLog}: ${firstFailure(siteLog)}`);
  }
  record.state = 'running';
  delete record.failure;
  await saveRecord(options.out, record);
  return record;
}

/**
 * Starts a long-running process that outlives this one, its output in `logFile` (and, on Windows, its error stream in
 * `<logFile>.err`). Returns its process id. Windows: a child spawned detached gets no console, and .NET then writes
 * nothing even to a redirected handle, so PowerShell's Start-Process starts it with a hidden window and does the
 * redirection. POSIX: a detached child inherits the file handle.
 */
export function startDetached(argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv, logFile: string): number | null {
  // The child runs in `cwd`: a relative log path would point somewhere else.
  logFile = path.resolve(logFile);
  if (process.platform === 'win32') {
    const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
    const argumentList = argv.slice(1).map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg)).join(' ');
    // The started process would inherit any pipe PowerShell holds, and a synchronous call would then wait for the site
    // to exit: PowerShell gets no pipes and writes the process id to a file.
    const pidFile = `${logFile}.pid`;
    rmSync(pidFile, { force: true });
    const script = [
      `$p = Start-Process -FilePath ${literal(argv[0])}`,
      argumentList ? `-ArgumentList ${literal(argumentList)}` : '',
      `-WorkingDirectory ${literal(cwd)} -WindowStyle Hidden -PassThru`,
      `-RedirectStandardOutput ${literal(logFile)} -RedirectStandardError ${literal(`${logFile}.err`)};`,
      `Set-Content -LiteralPath ${literal(pidFile)} -Value $p.Id`,
    ].filter(Boolean).join(' ');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { cwd, env, stdio: 'ignore', windowsHide: true, timeout: 60_000 });
    const pid = existsSync(pidFile) ? Number.parseInt(readFileSync(pidFile, 'utf8').trim(), 10) : Number.NaN;
    if (result.status !== 0 || !Number.isFinite(pid)) throw new Error(`Could not start ${argv.join(' ')} (PowerShell exit ${result.status ?? result.error?.message}).`);
    return pid;
  }
  const fd = openSync(logFile, 'w');
  const child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  child.unref();
  return child.pid ?? null;
}

/** The first unhandled exception in a site log, for the failure message. */
function firstFailure(file: string): string {
  if (!existsSync(file)) return 'no log';
  const text = `${readFileSync(file, 'utf8')}
${existsSync(`${file}.err`) ? readFileSync(`${file}.err`, 'utf8') : ''}`;
  const match = /(?:fail:|Unhandled exception\.)[\s\S]*?(\w+(?:\.\w+)*Exception: [^\r\n]+)/.exec(text);
  return match ? match[1].slice(0, 300) : text.trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 300);
}

/** Stops the site and puts the database settings back. */
export async function stopSource(out: string, log: (line: string) => void = () => {}): Promise<RuntimeRecord> {
  const file = runtimeFile(out);
  if (!existsSync(file)) throw new Error(`No runtime in ${out} (kfb ingest run writes ${file}).`);
  const record = JSON.parse(await readFile(file, 'utf8')) as RuntimeRecord;
  if (record.pid !== null && isProcessAlive(record.pid)) {
    await killTree(record.pid);
    log(`  stopped pid ${record.pid}`);
  }
  if (record.database && record.database.reverts.length > 0) {
    await revertDatabase(resolveSqlTarget(record.database.server), record.database.name, record.database.reverts);
    log(`  database settings put back (${record.database.reverts.length})`);
    record.database.reverts = [];
  }
  record.state = 'stopped';
  record.stoppedAt = new Date().toISOString();
  await saveRecord(out, record);
  return record;
}
