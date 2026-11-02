// Freezes a green stage: serialize the content, scan the staged diff for secrets, commit, prove the tree is clean,
// tag stage-NN-green and back the database up. Port of the POC's scripts/Save-StageCheckpoint.ps1.
//
// A stage is only green when the next stage can start from it: the CI repository on disk matches the database
// (content that is not serialized does not exist for the next stage), the working tree has nothing left over, and no
// generated secret reached the commit. The database backup is what makes a poisoned later stage recoverable.
//
// The POC threw on a failed checkpoint; this returns outcome 'failed' with the POC's message as failureReason. The POC
// updated workspace-info.json (not gitignored) after the commit, so the stage's own record landed in the next stage's
// commit and the tree read ` M workspace-info.json` between stages (Kentico/xbyk-foundation-poc#10 item 3). Here the
// record is written before `git add`, so the green commit holds it, and put back when the checkpoint fails.
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { psArray, psString } from '../core/json.ts';
import { roundTripTimestamp, writeJournalEvent } from '../core/journal.ts';
import { runNative } from '../core/proc.ts';
import { backupDatabase, sqlTargetForWorkspace } from '../platform/sql/index.ts';
import type { CheckpointOptions, CheckpointResult, SaveStageCheckpoint } from '../pipeline/contracts.ts';
import { scanStagedDiff } from './git.ts';
import { readWorkspaceInfo, saveWorkspaceInfo } from './info.ts';
import { readWorkspaceSecret } from './secrets.ts';
import { stopSite } from './site.ts';

export interface CheckpointRecord {
  stageId: string;
  stageNumber: string;
  commit: string;
  tag: string;
  backupPath: string | null;
  checkpointAt: string;
}

export interface CheckpointHooks {
  /** Warnings the POC wrote with Write-Warning (nothing to commit, a failed backup). */
  onWarning?: (message: string) => void;
}

export const saveStageCheckpoint: SaveStageCheckpoint = (options) => saveStageCheckpointWith(options);

export async function saveStageCheckpointWith(options: CheckpointOptions, hooks: CheckpointHooks = {}): Promise<CheckpointResult> {
  const warn = hooks.onWarning ?? ((message: string) => process.emitWarning(message));
  const { stageId, stageNumber } = options;
  if (!/^\d{2}$/.test(stageNumber)) throw new Error(`Cannot validate argument on parameter 'StageNumber'. The argument "${stageNumber}" does not match the "^\\d{2}$" pattern.`);
  const workspacePath = path.resolve(options.workspacePath);
  const info = await readWorkspaceInfo(workspacePath);
  const secret = await readWorkspaceSecret(workspacePath);
  const projectPath = psString(info.projectPath);
  const tag = options.tag || `stage-${stageNumber}-green`;
  const message = options.message || `stage ${stageNumber}: ${stageId}`;
  const licenseFile = options.licenseFile ?? (psString(info.licenseFile) || undefined);
  const journal = options.journal !== false && Boolean(options.runDir);
  const harnessLog = (name: string) => path.join(workspacePath, '.harness', name);
  const originalInfo = structuredClone(info);
  // Set while the stage's record is written but not committed: a failure then puts the previous record back. Once
  // committed it stays (git tags, not this record, say which stages are green: greenStageNumbers in src/pipeline/run.ts).
  let uncommittedInfo = false;
  const failed = async (failureReason: string): Promise<CheckpointResult> => {
    if (uncommittedInfo) await saveWorkspaceInfo(workspacePath, originalInfo);
    return { outcome: 'failed', commit: null, tag: null, backupPath: null, failureReason, journaled: false };
  };
  const git = (args: string[], log: string) => runNative('git', args, { cwd: workspacePath, logFile: harnessLog(log), timeoutMs: 10 * 60_000 });

  // 1. The app must not be running while content is serialized.
  await stopSite(workspacePath);

  // 2. Serialize the content.
  const store = await runNative('dotnet', ['run', '--no-build', '--no-launch-profile', '--kxp-ci-store'], {
    cwd: path.join(workspacePath, projectPath),
    logFile: harnessLog(`checkpoint-${stageNumber}-ci-store.log`),
    env: { ASPNETCORE_ENVIRONMENT: 'Development' },
    timeoutMs: 30 * 60_000,
  });
  if (store.exitCode !== 0) {
    return await failed(`--kxp-ci-store failed (exit ${store.exitCode}). See ${store.logPath}. The stage cannot be checkpointed: the next stage would start from stale content.`);
  }

  // The stage's record goes into its own commit.
  info.stage = stageId;
  const tags = psArray(info.gitTags).map((value) => psString(value));
  if (!tags.includes(tag)) tags.push(tag);
  info.gitTags = tags;
  await saveWorkspaceInfo(workspacePath, info);
  uncommittedInfo = true;

  const add = await git(['add', '-A'], 'checkpoint-git.log');
  if (add.exitCode !== 0) return await failed(`Command failed with exit code ${add.exitCode}: git add -A in ${workspacePath}`);

  // 3. Nothing generated may carry a secret into history.
  const leaks = await scanStagedDiff(workspacePath, {
    adminPassword: psString(secret.AdminPassword),
    hashStringSalt: psString(secret.HashStringSalt),
    managementApiSecret: psString(secret.ManagementApiSecret),
  }, licenseFile);
  if (leaks.length > 0) {
    return await failed(`Refusing to checkpoint ${stageId}: the staged diff carries generated secrets (${leaks.length} occurrence(s): ${leaks.join('; ')}). Remove them and re-run.`);
  }

  const staged = (await git(['diff', '--cached', '--name-only'], 'checkpoint-git.log')).stdout.trim();
  if (staged) {
    const commit = await git(['commit', '-q', '-m', message], 'checkpoint-git-commit.log');
    if (commit.exitCode !== 0) return await failed(`Command failed with exit code ${commit.exitCode}: git commit in ${workspacePath}`);
  } else {
    warn(`Nothing to commit for ${stageId}; tagging the current HEAD.`);
  }
  uncommittedInfo = false;

  // 4. A clean tree is the proof that everything the stage produced is committed.
  const status = (await git(['status', '--porcelain'], 'checkpoint-git.log')).stdout.trim();
  if (status) return await failed(`The working tree is not clean after committing ${stageId}:\n${status}`);

  const tagged = await git(['tag', '-f', tag], 'checkpoint-git.log');
  if (tagged.exitCode !== 0) return await failed(`Command failed with exit code ${tagged.exitCode}: git tag ${tag} in ${workspacePath}`);
  const commit = (await git(['rev-parse', 'HEAD'], 'checkpoint-git.log')).stdout.trim();

  // 5. A database backup is what makes a poisoned later stage recoverable.
  let backupPath: string | null = null;
  if (!options.skipDatabaseBackup) {
    const databaseName = psString(info.databaseName);
    const backupDirectory = harnessLog('backups');
    mkdirSync(backupDirectory, { recursive: true });
    backupPath = path.join(backupDirectory, `${databaseName}-stage-${stageNumber}.bak`);
    try {
      await backupDatabase(sqlTargetForWorkspace(info, secret), databaseName, backupPath, `${databaseName} after stage ${stageNumber}`);
    } catch (error) {
      warn(`Database backup failed, so this stage is not recoverable by restore: ${error instanceof Error ? error.message : String(error)}`);
      backupPath = null;
    }
  }

  const record: CheckpointRecord = { stageId, stageNumber, commit, tag, backupPath, checkpointAt: roundTripTimestamp() };
  if (journal) writeJournalEvent(options.runDir, 'checkpoint', { stageId, data: { ...record } });
  return { outcome: 'green', commit, tag, backupPath, failureReason: null, journaled: journal };
}
