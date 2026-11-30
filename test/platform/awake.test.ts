import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

import { isProcessAlive } from '../../src/core/proc.ts';
import { requestSystemAwake } from '../../src/platform/awake.ts';

const supported = process.platform === 'win32' || process.platform === 'darwin';

async function waitUntilGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isProcessAlive(pid);
}

test('asks the OS to keep the machine and display awake, and lets go on release', { skip: !supported }, async () => {
  const handle = requestSystemAwake();
  assert.equal(await handle.accepted, true);
  assert.ok(handle.pid);
  handle.release();
  handle.release();
  assert.equal(await waitUntilGone(handle.pid, 10_000), true);
});

test('holds the request only as long as the process it was taken for', { skip: !supported }, async () => {
  const target = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { stdio: 'ignore' });
  // Listen from the start: on a busy machine the helper can take longer to accept than the target lives.
  const exited = new Promise((resolve) => target.once('exit', resolve));
  const handle = requestSystemAwake(target.pid);
  try {
    assert.equal(await handle.accepted, true);
    await exited;
    assert.equal(await waitUntilGone(handle.pid!, 10_000), true);
  } finally {
    handle.release();
  }
});

test('is a no-op where there is no mechanism', async () => {
  const handle = requestSystemAwake(process.pid, 'linux');
  assert.equal(await handle.accepted, false);
  assert.equal(handle.pid, undefined);
  handle.release();
});
