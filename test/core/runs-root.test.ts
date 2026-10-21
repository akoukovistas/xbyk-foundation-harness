import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { isGitCheckout, latestRunDir, listRunDirs, resolveRunsRoot, TOOL_ROOT, userDataRunsRoot } from '../../src/core/runs-root.ts';

async function temp(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-runs-root-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('the order: --runs-root, KFB_RUNS_ROOT, <tool>/runs in a git checkout, else the user data folder', async (t) => {
  const root = await temp(t);
  const checkout = path.join(root, 'checkout');
  const installed = path.join(root, 'node_modules', '@kentico', 'foundation-tool');
  await mkdir(path.join(checkout, '.git'), { recursive: true });
  await mkdir(installed, { recursive: true });
  const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };

  assert.deepEqual(resolveRunsRoot({ runsRoot: path.join(root, 'x'), env: { KFB_RUNS_ROOT: path.join(root, 'y') }, toolRoot: checkout }), { path: path.join(root, 'x'), source: 'option' });
  assert.deepEqual(resolveRunsRoot({ env: { KFB_RUNS_ROOT: path.join(root, 'y') }, toolRoot: checkout }), { path: path.join(root, 'y'), source: 'env' });
  assert.deepEqual(resolveRunsRoot({ env, toolRoot: checkout }), { path: path.join(checkout, 'runs'), source: 'checkout' });
  assert.deepEqual(resolveRunsRoot({ env, toolRoot: installed, platform: 'win32' }), { path: 'C:\\Users\\me\\AppData\\Local\\kfb\\runs', source: 'user-data' });
  // A copy inside node_modules that kept its .git is still an install.
  await mkdir(path.join(installed, '.git'));
  assert.equal(isGitCheckout(installed), false);
  assert.equal(isGitCheckout(checkout), true);
  // This repository is run from a checkout in development and CI.
  assert.equal(isGitCheckout(TOOL_ROOT), true);
});

test('the user data folder per platform', () => {
  assert.equal(userDataRunsRoot({ platform: 'win32', env: { LOCALAPPDATA: 'D:\\Local' } }), 'D:\\Local\\kfb\\runs');
  assert.equal(userDataRunsRoot({ platform: 'win32', env: { USERPROFILE: 'C:\\Users\\me' } }), 'C:\\Users\\me\\AppData\\Local\\kfb\\runs');
  assert.equal(userDataRunsRoot({ platform: 'darwin', env: {}, home: '/Users/me' }), '/Users/me/.local/share/kfb/runs');
  assert.equal(userDataRunsRoot({ platform: 'linux', env: { XDG_DATA_HOME: '/data' }, home: '/home/me' }), '/data/kfb/runs');
  // A relative XDG_DATA_HOME is invalid per the spec and ignored.
  assert.equal(userDataRunsRoot({ platform: 'linux', env: { XDG_DATA_HOME: 'rel' }, home: '/home/me' }), '/home/me/.local/share/kfb/runs');
});

test('listRunDirs: only run folders, most recently active first; latestRunDir picks it', async (t) => {
  const root = await temp(t);
  assert.equal(latestRunDir(path.join(root, 'missing')), null);
  const make = async (name: string, file: string, seconds: number) => {
    await mkdir(path.join(root, name), { recursive: true });
    await writeFile(path.join(root, name, file), '{}\n');
    const at = new Date(Date.UTC(2026, 9, 20, 12, 0, seconds));
    await utimes(path.join(root, name, file), at, at);
  };
  await make('20261020-100000-old', 'run.json', 1);
  await make('20261020-090000-active', 'run-journal.jsonl', 30);
  await make('not-a-run', 'notes.txt', 59);
  await writeFile(path.join(root, 'stray.log'), 'x');
  assert.deepEqual(listRunDirs(root).map((d) => path.basename(d)), ['20261020-090000-active', '20261020-100000-old']);
  assert.equal(path.basename(latestRunDir(root)!), '20261020-090000-active');
});
