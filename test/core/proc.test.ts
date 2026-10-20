import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { assertExitCode, isProcessAlive, killTree, NativeCommandError, runNative } from '../../src/core/proc.ts';

const isWindows = process.platform === 'win32';
let root: string;
let treeScript: string;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-proc-'));
  // A child that starts a grandchild which ignores SIGTERM, records the grandchild's pid, then idles.
  treeScript = path.join(root, 'tree.cjs');
  await writeFile(
    treeScript,
    [
      "const { spawn } = require('node:child_process');",
      "const grandchild = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"], { stdio: 'ignore' });",
      "require('node:fs').writeFileSync(process.argv[2], String(grandchild.pid));",
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  );
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await delay(50);
  }
  return check();
}

const node = (code: string) => ['-e', code];

test('logs the command, the directory, stdout and then stderr, and returns them', async () => {
  const logFile = path.join(root, 'logs', 'out.log');
  const result = await runNative('node', node("console.log('to stdout'); console.error('to stderr')"), { cwd: root, logFile });
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout.trim(), 'to stdout');
  assert.equal(result.stderr.trim(), 'to stderr');
  const log = await readFile(logFile, 'utf8');
  assert.ok(log.startsWith(`# node -e console.log('to stdout'); console.error('to stderr')\n# cwd: ${root}\n`));
  assert.ok(log.indexOf('to stdout') < log.indexOf('to stderr'));
  assert.ok(!existsSync(`${logFile}.stderr.tmp`));
  assert.equal(typeof result.seconds, 'number');
});

test('passes the exit code through and asserts it like Assert-LastExitCode', async () => {
  const result = await runNative('node', node('process.exit(3)'), { cwd: root, logFile: path.join(root, 'logs', 'exit.log') });
  assert.equal(result.exitCode, 3);
  assert.throws(() => assertExitCode(result, 'node exits 3'), (e: unknown) =>
    e instanceof NativeCommandError && e.exitCode === 3 && e.message === 'Command failed with exit code 3: node exits 3');
  assert.doesNotThrow(() => assertExitCode({ exitCode: 0, command: 'ok' }));
});

test('sets extra environment variables on the child only', async () => {
  const result = await runNative('node', node('console.log(process.env.KFB_PROC_TEST)'), {
    cwd: root,
    logFile: path.join(root, 'logs', 'env.log'),
    env: { KFB_PROC_TEST: 'from the harness' },
  });
  assert.equal(result.stdout.trim(), 'from the harness');
  assert.equal(process.env.KFB_PROC_TEST, undefined);
});

test('rejects when the working directory does not exist, leaving no timer behind', async () => {
  await assert.rejects(runNative('node', node('0'), { cwd: path.join(root, 'missing'), logFile: path.join(root, 'logs', 'missing.log') }));
});

test('killTree kills a grandchild that ignores SIGTERM', async () => {
  const pidFile = path.join(root, 'kill-tree.pid');
  // POSIX: its own process group, as runNative spawns every tool.
  const child = spawn(process.execPath, [treeScript, pidFile], { stdio: 'ignore', detached: !isWindows, windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  assert.ok(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0, 10_000), 'the grandchild started');
  const grandchild = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(isProcessAlive(grandchild));

  await killTree(child.pid!, { graceMs: 500 });
  await exited;
  assert.ok(await waitFor(() => !isProcessAlive(grandchild), 5_000), 'the grandchild is gone');
  assert.equal(isProcessAlive(child.pid!), false);
});

test('a timeout kills the whole tree and reports exit code 124', async () => {
  const pidFile = path.join(root, 'timeout.pid');
  const runPromise = runNative('node', [treeScript, pidFile], { cwd: root, logFile: path.join(root, 'logs', 'timeout.log'), timeoutMs: 3_000, killGraceMs: 500 });
  assert.ok(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').length > 0, 10_000), 'the grandchild started');
  const grandchild = Number(readFileSync(pidFile, 'utf8'));

  const result = await runPromise;
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, 124);
  // runNative returns only once the tree is gone.
  assert.ok(await waitFor(() => !isProcessAlive(grandchild), 2_000), 'the grandchild is gone');
});

test('redacted values never reach the log, the returned command or the returned output', async () => {
  const logFile = path.join(root, 'logs', 'redact.log');
  const secret = 's3cr3t-Value!';
  const result = await runNative('node', node(`console.log('out ' + process.argv[1]); console.error('err ' + process.argv[1])`).concat(secret), {
    cwd: root,
    logFile,
    redact: [secret, '', undefined],
  });
  assert.equal(result.exitCode, 0);
  const log = await readFile(logFile, 'utf8');
  assert.ok(!log.includes(secret));
  assert.ok(!result.command.includes(secret) && result.command.endsWith(' ***'));
  assert.equal(result.stdout.trim(), 'out ***');
  assert.equal(result.stderr.trim(), 'err ***');
  assert.match(log, /out \*\*\*[\s\S]*err \*\*\*/);
});
