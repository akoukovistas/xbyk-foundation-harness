// The site lifecycle (POC scripts/modules/site.psm1) against a fake dotnet that serves the health endpoint.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { readJsonFile, writeJsonFile } from '../../src/core/json.ts';
import { isProcessAlive, killTree } from '../../src/core/proc.ts';
import { clearTcpPortReservation, newTcpPortReservation } from '../../src/platform/ports.ts';
import {
  bindingPorts,
  findPortListeners,
  getSiteStatus,
  restartSite,
  siteHealthUrl,
  siteProcessNames,
  sitePidPath,
  startSite,
  stopSite,
  waitSiteReady,
} from '../../src/workspace/site.ts';
import { createFakeTools, useFakePath, type FakeTools } from './fake-tools.ts';

const isWindows = process.platform === 'win32';
let root: string;
let fake: FakeTools;
let restorePath: () => void;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-site-'));
  fake = createFakeTools(path.join(root, 'bin'), ['dotnet']);
  restorePath = useFakePath(fake);
  siteProcessNames.push(isWindows ? 'cmd' : 'node');
});

after(async () => {
  restorePath();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function newWorkspace(name: string): Promise<{ path: string; bindingUrls: string }> {
  const workspace = path.join(root, name);
  const ports = [await newTcpPortReservation(), await newTcpPortReservation()];
  await clearTcpPortReservation();
  const bindingUrls = ports.map((port) => `http://localhost:${port}`).join(';');
  await writeJsonFile(path.join(workspace, 'workspace-info.json'), { projectPath: 'Demo.Web', solutionPath: 'Demo.slnx', bindingUrls });
  return { path: workspace, bindingUrls };
}

test('siteHealthUrl and bindingPorts read the bindings as the POC wrote them', () => {
  assert.equal(siteHealthUrl('http://localhost:5000/'), 'http://localhost:5000/_harness/health');
  assert.deepEqual(bindingPorts('http://localhost:5000;https://localhost:5001; http://localhost'), [5000, 5001, 80]);
});

test('starts the site, keeps the POC record, reuses a healthy site, and stops it freeing the ports', async () => {
  const ws = await newWorkspace('lifecycle');
  fake.set('dotnet', [{ match: 'run --project', serve: true }]);
  const started = await startSite(ws.path, { timeoutSeconds: 30 });
  try {
    assert.equal(started.running, true);
    assert.equal(started.healthy, true);
    assert.equal(started.url, ws.bindingUrls.split(';')[0]);
    const record = (await readJsonFile(sitePidPath(ws.path))) as Record<string, unknown>;
    assert.deepEqual(Object.keys(record), ['processId', 'startedAt', 'bindingUrls', 'healthUrl', 'projectPath', 'outLog', 'errLog']);
    assert.equal(record.processId, started.pid);
    assert.equal(record.healthUrl, siteHealthUrl(ws.bindingUrls.split(';')[0]));
    assert.equal(record.outLog, path.join(ws.path, '.harness', 'site.out.log'));
    assert.match(readFileSync(String(record.outLog), 'utf8'), /Now listening on/, 'the log is written while the site runs');

    const again = await startSite(ws.path, { timeoutSeconds: 30 });
    assert.equal(again.pid, started.pid, 'a healthy site is reused');
    assert.equal(fake.calls('dotnet').filter((call) => call.args[0] === 'run').length, 1);
  } finally {
    const stopped = await stopSite(ws.path);
    assert.equal(stopped.stopped, true);
  }
  assert.equal(existsSync(sitePidPath(ws.path)), false);
  assert.equal(isProcessAlive(started.pid!), false);
  assert.deepEqual(await findPortListeners(bindingPorts(ws.bindingUrls)), []);
  const status = await getSiteStatus(ws.path);
  assert.deepEqual([status.running, status.healthy, status.pid], [false, false, null]);
});

test('restart rebuilds the solution and starts a new process', async () => {
  const ws = await newWorkspace('restart');
  fake.set('dotnet', [{ match: 'run --project', serve: true }, { match: 'build Demo.slnx', stdout: 'Build succeeded.\n' }]);
  const first = await startSite(ws.path, { timeoutSeconds: 30 });
  try {
    const second = await restartSite(ws.path, { timeoutSeconds: 30 });
    assert.notEqual(second.pid, first.pid);
    assert.equal(second.healthy, true);
    assert.ok(fake.calls('dotnet').some((call) => call.args.join(' ') === 'build Demo.slnx'));
    assert.ok(existsSync(path.join(ws.path, '.harness', 'restart-build.log')));
  } finally {
    await stopSite(ws.path);
  }
});

test('a failed rebuild stops the restart', async () => {
  const ws = await newWorkspace('restart-fail');
  fake.set('dotnet', [{ match: 'build Demo.slnx', stdout: 'error CS1002\n', exit: 1 }]);
  await assert.rejects(restartSite(ws.path), /dotnet build Demo\.slnx failed with exit code 1\. See .*restart-build\.log\./);
});

test('a site that never answers is killed and its record removed after the timeout', async () => {
  const ws = await newWorkspace('silent');
  fake.set('dotnet', [{ match: 'run --project', sleepMs: 60_000 }]);
  await assert.rejects(startSite(ws.path, { timeoutSeconds: 3 }), /was not ready within 3 seconds \(last probe: .+\)\. See .*site\.err\.log\./);
  assert.equal(existsSync(sitePidPath(ws.path)), false);
});

test('a stale record naming an unrelated process does not get that process killed', async () => {
  const ws = await newWorkspace('stale');
  const bystander = isWindows
    ? spawn('ping', ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
    : spawn('sleep', ['30'], { stdio: 'ignore' });
  await new Promise((resolve) => bystander.once('spawn', resolve));
  try {
    await writeJsonFile(sitePidPath(ws.path), { processId: bystander.pid, startedAt: '', bindingUrls: ws.bindingUrls, healthUrl: siteHealthUrl(ws.bindingUrls.split(';')[0]), projectPath: 'Demo.Web', outLog: '', errLog: '' });
    assert.equal((await getSiteStatus(ws.path)).running, false);
    const stopped = await stopSite(ws.path);
    assert.equal(stopped.stopped, false);
    assert.equal(isProcessAlive(bystander.pid!), true);
    assert.equal(existsSync(sitePidPath(ws.path)), false, 'the stale record is cleared');
  } finally {
    await killTree(bystander.pid!);
  }
});

test('stop with no record is a no-op; start without bindings refuses', async () => {
  const ws = await newWorkspace('empty');
  assert.equal((await stopSite(ws.path)).stopped, false);
  const bare = path.join(root, 'bare');
  await writeJsonFile(path.join(bare, 'workspace-info.json'), {});
  await assert.rejects(startSite(bare), /Cannot start the site: projectPath\/bindingUrls are neither given nor recorded/);
});

test('waitSiteReady fails fast when the process exits', async () => {
  await assert.rejects(waitSiteReady('http://127.0.0.1:1/_harness/health', { exited: () => 3, logPath: 'x.log' }), /The site process exited early with code 3\. See x\.log\./);
});
