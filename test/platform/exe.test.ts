import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { runNative } from '../../src/core/proc.ts';
import { findExecutable, nativeCommand, quoteForCmdShim, ToolNotFoundError } from '../../src/platform/exe.ts';

const isWindows = process.platform === 'win32';
let root: string;
// A space in the folder, as in C:\Program Files\nodejs\npm.cmd.
let toolDir: string;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-exe-'));
  toolDir = path.join(root, 'tool dir');
  await mkdir(toolDir);
  await writeFile(path.join(toolDir, 'echo.js'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

const withToolDir = () => ({ PATH: `${toolDir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}` });

test('finds node on PATH', () => {
  const found = findExecutable('node');
  assert.ok(found);
  assert.equal(path.basename(found).toLowerCase(), isWindows ? 'node.exe' : 'node');
});

test('names the tool that is missing', () => {
  assert.equal(findExecutable('kfb-no-such-tool'), null);
  assert.throws(() => nativeCommand('kfb-no-such-tool'), (e: unknown) => e instanceof ToolNotFoundError && e.tool === 'kfb-no-such-tool');
});

test('on Windows prefers a PATHEXT match and never the extensionless sh script beside it', { skip: !isWindows }, async () => {
  await writeFile(path.join(toolDir, 'kfbtool'), '#!/bin/sh\n');
  await writeFile(path.join(toolDir, 'kfbtool.cmd'), '@echo off\r\n');
  const env = { ...withToolDir(), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.equal(findExecutable('kfbtool', env), path.join(toolDir, 'kfbtool.cmd'));
  assert.equal(findExecutable('kfbtool.cmd', env), path.join(toolDir, 'kfbtool.cmd'));
});

test('on POSIX skips a file that is not executable', { skip: isWindows }, async () => {
  const script = path.join(toolDir, 'kfbscript');
  await writeFile(script, '#!/bin/sh\necho hi\n');
  await chmod(script, 0o644);
  assert.equal(findExecutable('kfbscript', withToolDir()), null);
  await chmod(script, 0o755);
  assert.equal(findExecutable('kfbscript', withToolDir()), script);
});

test('routes a batch shim through cmd.exe and leaves an executable alone', { skip: !isWindows }, async () => {
  await writeFile(path.join(toolDir, 'echoargs.cmd'), '@ECHO OFF\r\nSETLOCAL\r\n"node" "%~dp0\\echo.js" %*\r\n');
  const shim = nativeCommand('echoargs', ['a b'], withToolDir());
  assert.match(shim.file, /cmd\.exe$/i);
  assert.deepEqual(shim.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(shim.windowsVerbatimArguments, true);
  const node = nativeCommand('node', ['a b']);
  assert.deepEqual([node.args, node.windowsVerbatimArguments], [['a b'], false]);
  assert.throws(() => quoteForCmdShim('two\nlines'), /line break/);
});

test('an npm-style .cmd shim receives arguments with spaces, quotes and cmd metacharacters intact', { skip: !isWindows }, async () => {
  // The shim re-parses %* exactly as npm.cmd, npx.cmd and a global claude.cmd do.
  await writeFile(path.join(toolDir, 'echoargs.cmd'), '@ECHO OFF\r\nSETLOCAL\r\n"node" "%~dp0\\echo.js" %*\r\n');
  const bs = '\\';
  const args = ['with space', 'say "hi"', 'a&b|c', '100%', '%PATH%', 'x^y', '!bang!', `trail${bs}`, `back${bs}"q`, '', '<>()', "it's", 'x"&echo pwned&"y'];
  const result = await runNative('echoargs', args, { cwd: root, logFile: path.join(root, 'logs', 'echo.log'), env: withToolDir(), timeoutMs: 30_000 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
});

test('the real npm shim runs', { skip: !isWindows || !findExecutable('npm') }, async () => {
  const result = await runNative('npm', ['--version'], { cwd: root, logFile: path.join(root, 'logs', 'npm.log'), timeoutMs: 60_000 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+/);
});
