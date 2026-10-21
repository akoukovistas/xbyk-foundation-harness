// kfb build/resume --detach: the launcher construction for Windows and POSIX, the child's arguments and run folder, the
// refusals that start nothing, and one real detached launch of a trivial command (kfb version), never a build.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { buildCommand, detachedChildArguments, parseBuildArguments, plannedRunDir } from '../../src/cli/commands/build.ts';
import {
  defaultLauncher, DETACHED_RUN_COMMAND, FORWARDED_ENV, KFB_BIN, launchDetached, readDetachRecord, scheduledTaskXml, spawnLaunch, windowsTaskAction,
} from '../../src/cli/detach.ts';
import { quiet } from '../brief/helpers.ts';

async function temp(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-detach-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Windows: a hidden Windows PowerShell runs node kfb.mjs __detached-run <spec>, quoted for paths with spaces and quotes', () => {
  const action = windowsTaskAction({ nodePath: 'C:\\Program Files\\nodejs\\node.exe', binPath: "C:\\o'brien\\kfb\\bin\\kfb.mjs", specPath: 'C:\\runs\\r 1\\detached\\build.spec.json', systemRoot: 'C:\\Windows' });
  assert.equal(action.command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.match(action.arguments, /^-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand [A-Za-z0-9+/=]+$/);
  const encoded = action.arguments.split(' ').at(-1)!;
  const script = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.equal(script, `& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\o''brien\\kfb\\bin\\kfb.mjs' '${DETACHED_RUN_COMMAND}' 'C:\\runs\\r 1\\detached\\build.spec.json'; exit $LASTEXITCODE`);
  assert.equal(action.script, script);
});

test('Windows: the one-shot task runs as the signed-in user, on battery, with no time limit, and escapes XML', () => {
  const definition = scheduledTaskXml({ taskName: 'kfb-r1-build-x', command: 'C:\\ps.exe', arguments: '-A "b" <c> & d', workingDirectory: 'C:\\w', userId: 'CORP\\me', description: 'kfb build' });
  for (const expected of [
    '<URI>\\kfb-r1-build-x</URI>', '<UserId>CORP\\me</UserId>', '<LogonType>InteractiveToken</LogonType>', '<RunLevel>LeastPrivilege</RunLevel>',
    '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>', '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', '<AllowStartOnDemand>true</AllowStartOnDemand>', '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '<Arguments>-A &quot;b&quot; &lt;c&gt; &amp; d</Arguments>', '<WorkingDirectory>C:\\w</WorkingDirectory>',
  ]) assert.ok(definition.includes(expected), expected);
  assert.ok(!definition.includes('<Triggers>'), 'started on demand only');
  assert.match(definition, /^<\?xml version="1.0" encoding="UTF-16"\?>\r\n/);
});

test('POSIX: a detached spawn (setsid) with stdio closed; the launcher choice and its override', () => {
  const launch = spawnLaunch({ nodePath: '/usr/bin/node', binPath: '/opt/kfb/bin/kfb.mjs', specPath: '/runs/r/detached/build.spec.json', cwd: '/work' });
  assert.deepEqual(launch, {
    command: '/usr/bin/node',
    args: ['/opt/kfb/bin/kfb.mjs', DETACHED_RUN_COMMAND, '/runs/r/detached/build.spec.json'],
    spawnOptions: { detached: true, stdio: 'ignore', cwd: '/work', windowsHide: true },
  });
  assert.equal(defaultLauncher('win32', {}), 'scheduled-task');
  assert.equal(defaultLauncher('darwin', {}), 'spawn');
  assert.equal(defaultLauncher('linux', {}), 'spawn');
  assert.equal(defaultLauncher('win32', { KFB_DETACH_LAUNCHER: 'spawn' }), 'spawn');
  assert.throws(() => defaultLauncher('win32', { KFB_DETACH_LAUNCHER: 'wmi' }), /scheduled-task or spawn/);
});

test('only licence-path, kfb and stub variables are forwarded to a scheduled task, never a token', () => {
  for (const name of ['XBYK_LICENSE_FILE', 'KFB_RUNS_ROOT', 'KFB_CLAUDE_COMMAND', 'CLAUDE_STUB_MODE', 'PATH', 'Path', 'CI']) assert.ok(FORWARDED_ENV.test(name), name);
  for (const name of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'NODE_OPTIONS']) assert.ok(!FORWARDED_ENV.test(name), name);
});

test('the child gets the caller\'s arguments minus --detach/--json, plus the runs root and run id it must use', () => {
  assert.deepEqual(
    detachedChildArguments('build', ['--brief', 'b', '--detach', '--json', '--runs-root', 'old', '--run-id=x', '--dry-run'], '/runs', '20261022-120000-acme'),
    ['build', '--brief', 'b', '--dry-run', '--runs-root', '/runs', '--run-id', '20261022-120000-acme'],
  );
  assert.deepEqual(detachedChildArguments('resume', ['C:\\w', '--detach'], 'C:\\runs', null), ['resume', 'C:\\w', '--runs-root', 'C:\\runs']);
  assert.equal(parseBuildArguments('build', ['--inputs', 'i', '--project', 'Acme', '--detach', '--json']).detach, true);
  assert.throws(() => parseBuildArguments('build', ['--inputs', 'i', '--json']), /--json applies to --detach/);
  assert.throws(() => parseBuildArguments('build', ['--inputs', 'i', '--run-id', '../escape']), /--run-id/);
});

test('plannedRunDir: a fresh build gets <timestamp>-<slug> or --run-id; a resume keeps the workspace\'s run folder', async (t) => {
  const root = await temp(t);
  const runsRoot = path.join(root, 'runs');
  const now = new Date(Date.UTC(2026, 9, 22, 8, 30, 5));
  assert.deepEqual(await plannedRunDir({ mode: 'build', buildResourcesPath: 'i', projectName: 'Acme', runsRoot }, now), {
    runDir: path.join(runsRoot, '20261022-083005-acme'), runsRoot, runId: '20261022-083005-acme', fresh: true,
  });
  assert.equal((await plannedRunDir({ mode: 'build', buildResourcesPath: 'i', projectName: 'Acme', runsRoot, runId: 'mine' })).runId, 'mine');
  await assert.rejects(plannedRunDir({ mode: 'build', buildResourcesPath: 'i', runsRoot }), /Pass --project/);
  await mkdir(path.join(runsRoot, 'used'), { recursive: true });
  await writeFile(path.join(runsRoot, 'used', 'run-journal.jsonl'), '{}\n');
  await assert.rejects(plannedRunDir({ mode: 'build', buildResourcesPath: 'i', projectName: 'Acme', runsRoot, runId: 'used' }), /already has a journal/);

  const workspace = path.join(root, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'workspace-info.json'), JSON.stringify({ projectName: 'Acme', runPath: path.join(runsRoot, 'used') }));
  assert.deepEqual(await plannedRunDir({ mode: 'resume', workspacePath: workspace, runsRoot }), { runDir: path.join(runsRoot, 'used'), runsRoot, runId: 'used', fresh: false });
  await writeFile(path.join(workspace, 'workspace-info.json'), JSON.stringify({ projectName: 'Acme', runPath: path.join(root, 'gone') }));
  assert.equal((await plannedRunDir({ mode: 'resume', workspacePath: workspace, runsRoot }, now)).runId, '20261022-083005-acme');
});

test('--detach refuses before starting anything: a usage error is 2, a brief that is not ready is 1, both as JSON', async (t) => {
  const root = await temp(t);
  const usage = await quiet(() => buildCommand('build', ['--detach', '--json', '--bogus']));
  assert.equal(usage.value, 2);
  const parsed = JSON.parse(usage.out);
  assert.equal(parsed.kind, 'kfb-detach');
  assert.equal(parsed.exitCode, 2);
  assert.match(parsed.error, /bogus/);
  const noProject = JSON.parse((await quiet(() => buildCommand('build', ['--inputs', root, '--detach', '--json', '--runs-root', path.join(root, 'runs')]))).out);
  assert.equal(noProject.exitCode, 2);
  assert.match(noProject.error, /Pass --project/);
  assert.equal(existsSync(path.join(root, 'runs')), false, 'nothing was created');
  const notABrief = await quiet(() => buildCommand('build', ['--brief', path.join(root, 'nope'), '--detach', '--json']));
  assert.equal(notABrief.value, 1);
  assert.equal(JSON.parse(notABrief.out).exitCode, 1);
});

test('a real detached launch: kfb version runs outside this process, logs to the run folder and records pid and exit', { timeout: 90_000 }, async (t) => {
  const runDir = path.join(await temp(t), 'run');
  const started = await launchDetached({ runDir, label: 'version', argv: ['version'], startTimeoutMs: 60_000 });
  assert.ok(started.pid > 0 && started.pid !== process.pid);
  assert.ok(started.launcherPid > 0 && started.launcherPid !== process.pid);
  assert.equal(started.launcher, defaultLauncher());
  assert.ok(started.logPath.startsWith(path.join(runDir, 'detached')));
  let record = readDetachRecord(started.recordPath);
  for (let i = 0; i < 150 && record?.exitCode === null; i++) {
    await delay(200);
    record = readDetachRecord(started.recordPath);
  }
  assert.equal(record?.exitCode, 0);
  assert.equal(record?.pid, started.pid);
  const { version } = JSON.parse(readFileSync(path.join(path.dirname(KFB_BIN), '..', 'package.json'), 'utf8'));
  const log = readFileSync(started.logPath, 'utf8');
  assert.match(log, /^# kfb version\n/);
  assert.ok(log.includes(`\n${version}\n`), log);
  assert.match(log, /# exit 0 at /);
  if (started.taskName) {
    // The launcher deleted the one-shot task once the command had started.
    let query = spawnSync('schtasks.exe', ['/Query', '/TN', started.taskName], { windowsHide: true });
    for (let i = 0; i < 25 && query.status === 0; i++) {
      await delay(200);
      query = spawnSync('schtasks.exe', ['/Query', '/TN', started.taskName], { windowsHide: true });
    }
    if (query.status === 0) spawnSync('schtasks.exe', ['/Delete', '/TN', started.taskName, '/F'], { windowsHide: true });
    assert.notEqual(query.status, 0, `task ${started.taskName} was left behind`);
  }
});

test('the spawn launcher (POSIX default, Windows fallback) runs the same way', { timeout: 60_000 }, async (t) => {
  const runDir = path.join(await temp(t), 'run');
  const started = await launchDetached({ runDir, label: 'version', argv: ['version'], launcher: 'spawn', startTimeoutMs: 30_000 });
  assert.equal(started.taskName, null);
  let record = readDetachRecord(started.recordPath);
  for (let i = 0; i < 150 && record?.exitCode === null; i++) {
    await delay(200);
    record = readDetachRecord(started.recordPath);
  }
  assert.equal(record?.exitCode, 0);
  assert.match(readFileSync(started.logPath, 'utf8'), /# detached via spawn at/);
});

test('__detached-run with a missing spec is a usage error', async () => {
  const { main } = await import('../../src/cli/main.ts');
  const run = await quiet(() => main([DETACHED_RUN_COMMAND, path.join(tmpdir(), 'no-such-spec.json')]));
  assert.equal(run.value, 2);
  assert.match(run.err, /spec file not found/);
});
