import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { getHeartbeatPath, startHeartbeat, stopHeartbeat } from '../../src/core/heartbeat.ts';

const dirs: string[] = [];
afterEach(async () => {
  stopHeartbeat();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const newRun = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-heartbeat-'));
  dirs.push(dir);
  return path.join(dir, 'run');
};

test('beats at once with the POC line shape, creating the run folder', async () => {
  const runPath = await newRun();
  const heartbeat = startHeartbeat(runPath, { label: '20261020-085710-demo', keepAwake: false });
  assert.equal(heartbeat.path, getHeartbeatPath(runPath));
  const lines = (await readFile(heartbeat.path, 'utf8')).split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(line), ['at', 'label', 'workingSetMb']);
  assert.equal(line.label, '20261020-085710-demo');
  assert.match(line.at, /\.\d{7}\+00:00$/);
  assert.ok(line.workingSetMb > 0 && Number.isInteger(line.workingSetMb * 10));
});

test('a second start returns the running heartbeat, and stop says whether one was running', async () => {
  const first = startHeartbeat(await newRun(), { keepAwake: false });
  assert.equal(startHeartbeat(await newRun(), { keepAwake: false }), first);
  assert.equal(stopHeartbeat(), true);
  assert.equal(stopHeartbeat(), false);
});

test('refuses an interval outside 5-600 seconds, as the POC ValidateRange did', async () => {
  const runPath = await newRun();
  assert.throws(() => startHeartbeat(runPath, { intervalSeconds: 4, keepAwake: false }), RangeError);
  assert.throws(() => startHeartbeat(runPath, { intervalSeconds: 601, keepAwake: false }), RangeError);
});
