// The stage checkpoint (POC scripts/Save-StageCheckpoint.ps1) with a fake dotnet for the CI store and real git.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { getJournalEvents } from '../../src/core/journal.ts';
import { readJsonFile, writeJsonFile } from '../../src/core/json.ts';
import { saveStageCheckpointWith } from '../../src/workspace/checkpoint.ts';
import { createFakeTools, useFakePath, type FakeTools } from './fake-tools.ts';

const PASSWORD = 'Xq7!vD9-mK2#pL4$wR6^tY8*';
let root: string;
let fake: FakeTools;
let restorePath: () => void;
let counter = 0;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-checkpoint-'));
  fake = createFakeTools(path.join(root, 'bin'), ['dotnet']);
  restorePath = useFakePath(fake);
});

after(async () => {
  restorePath();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout.trim();

async function newWorkspace(sqlServer = 'container', recorded = { stage: '01-foundation', gitTags: ['stage-01-green'] }): Promise<{ path: string; runDir: string }> {
  const workspace = path.join(root, `ws${++counter}`);
  mkdirSync(path.join(workspace, 'Demo.Web'), { recursive: true });
  await writeJsonFile(path.join(workspace, 'workspace-info.json'), {
    stage: recorded.stage,
    projectPath: 'Demo.Web',
    sqlServer,
    databaseName: 'Xbyk.Demo.20261020-120000',
    gitTags: recorded.gitTags,
  });
  await writeJsonFile(path.join(workspace, '.harness', 'secrets.json'), {
    AdminUserName: 'administrator',
    AdminPassword: PASSWORD,
    HashStringSalt: '0f8fad5b-d9cb-469f-a165-70867728950e',
    ManagementApiSecret: '7c9e6679742540de944be07fc1f90ae7',
  });
  writeFileSync(path.join(workspace, '.gitignore'), '.harness/\n');
  git(workspace, 'init', '--initial-branch=main');
  git(workspace, 'config', 'user.name', 'XbyK foundation build');
  git(workspace, 'config', 'user.email', 'foundation-build@localhost');
  git(workspace, 'add', '-A');
  git(workspace, 'commit', '-q', '-m', 'chore: foundation scaffold (stage 01)');
  git(workspace, 'tag', 'stage-01-green');
  return { path: workspace, runDir: path.join(root, `run${counter}`) };
}

const options = (ws: { path: string; runDir: string }) => ({
  workspacePath: ws.path,
  runDir: ws.runDir,
  stageId: '02-brochure_site',
  stageNumber: '02',
  message: 'stage 02: 02-brochure_site',
  tag: 'stage-02-green',
  skipDatabaseBackup: true,
});

test('serializes, commits, tags, records and journals a green stage', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/@global/a.xml': '<a />' } }]);
  const result = await saveStageCheckpointWith(options(ws));
  assert.equal(result.outcome, 'green', result.failureReason ?? '');
  assert.equal(result.tag, 'stage-02-green');
  assert.equal(result.commit, git(ws.path, 'rev-parse', 'HEAD'));
  assert.equal(result.backupPath, null);
  assert.equal(result.journaled, true);
  assert.deepEqual(git(ws.path, 'log', '--format=%s').split('\n'), ['stage 02: 02-brochure_site', 'chore: foundation scaffold (stage 01)']);
  assert.deepEqual(git(ws.path, 'tag', '--list').split('\n'), ['stage-01-green', 'stage-02-green']);
  const call = fake.calls('dotnet').at(-1)!;
  assert.deepEqual(call.args, ['run', '--no-build', '--no-launch-profile', '--kxp-ci-store']);
  assert.equal(call.env.ASPNETCORE_ENVIRONMENT, 'Development');

  const info = (await readJsonFile(path.join(ws.path, 'workspace-info.json'))) as Record<string, unknown>;
  assert.equal(info.stage, '02-brochure_site');
  assert.deepEqual(info.gitTags, ['stage-01-green', 'stage-02-green']);
  // The record is part of the stage's own commit, so the tree is clean between stages (POC #10 item 3).
  assert.equal(git(ws.path, 'status', '--porcelain'), '');
  assert.deepEqual(JSON.parse(git(ws.path, 'show', 'stage-02-green:workspace-info.json')).gitTags, ['stage-01-green', 'stage-02-green']);

  const [event] = getJournalEvents(ws.runDir, { event: 'checkpoint' });
  assert.deepEqual(Object.keys(event).slice(5), ['stageNumber', 'commit', 'tag', 'backupPath', 'checkpointAt']);
  assert.equal(event.stageId, '02-brochure_site');
  assert.equal(event.commit, result.commit);
});

test('refuses a staged diff that carries a generated secret, naming the line and label only', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/leak.xml': `<p>${PASSWORD}</p>\n` } }]);
  const result = await saveStageCheckpointWith(options(ws));
  assert.equal(result.outcome, 'failed');
  assert.match(result.failureReason!, /^Refusing to checkpoint 02-brochure_site: the staged diff carries generated secrets \(1 occurrence\(s\): line \d+: adminPassword value present\)\. Remove them and re-run\.$/);
  assert.ok(!result.failureReason!.includes(PASSWORD));
  assert.deepEqual(git(ws.path, 'tag', '--list').split('\n'), ['stage-01-green']);
  assert.deepEqual(getJournalEvents(ws.runDir), []);
  // The stage is not green, so its record is put back.
  const info = (await readJsonFile(path.join(ws.path, 'workspace-info.json'))) as Record<string, unknown>;
  assert.equal(info.stage, '01-foundation');
  assert.deepEqual(info.gitTags, ['stage-01-green']);
});

test('a failing CI store fails the checkpoint before anything is committed', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: '--kxp-ci-store', stderr: 'boom\n', exit: 1 }]);
  const result = await saveStageCheckpointWith(options(ws));
  assert.equal(result.outcome, 'failed');
  assert.equal(result.failureReason, `--kxp-ci-store failed (exit 1). See ${path.join(ws.path, '.harness', 'checkpoint-02-ci-store.log')}. The stage cannot be checkpointed: the next stage would start from stale content.`);
});

test('nothing to commit tags the current HEAD with a warning; a failed backup is a warning, not a failure', async () => {
  // A stage checkpointed again: its record already says so.
  const ws = await newWorkspace('container', { stage: '02-brochure_site', gitTags: ['stage-01-green', 'stage-02-green'] });
  fake.set('dotnet', [{ match: '--kxp-ci-store' }]);
  const warnings: string[] = [];
  const result = await saveStageCheckpointWith({ ...options(ws), skipDatabaseBackup: false, journal: false }, { onWarning: (message) => warnings.push(message) });
  assert.equal(result.outcome, 'green');
  assert.equal(result.commit, git(ws.path, 'rev-parse', 'stage-01-green'));
  assert.equal(result.backupPath, null);
  assert.equal(result.journaled, false);
  assert.equal(warnings[0], 'Nothing to commit for 02-brochure_site; tagging the current HEAD.');
  assert.match(warnings[1], /^Database backup failed, so this stage is not recoverable by restore: The container SQL target is not implemented yet/);
});

test('a dirty tree after the commit fails the checkpoint', async () => {
  const ws = await newWorkspace();
  // A post-commit hook stands in for anything that writes into the tree after the commit.
  fake.set('dotnet', [{ match: '--kxp-ci-store' }]);
  const hook = path.join(ws.path, '.git', 'hooks', 'post-commit');
  writeFileSync(hook, '#!/bin/sh\necho late > late.txt\n');
  writeFileSync(path.join(ws.path, 'new.txt'), 'x\n');
  const result = await saveStageCheckpointWith(options(ws));
  assert.equal(result.outcome, 'failed');
  assert.equal(result.failureReason, 'The working tree is not clean after committing 02-brochure_site:\n?? late.txt');
});
