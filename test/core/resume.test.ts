import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { writeJournalEvent, type JournalEventInput, type JournalEventType } from '../../src/core/journal.ts';
import { getResumePoint } from '../../src/core/resume.ts';

const STAGE = '02-brochure_site';
let runPath: string;
const write = (event: JournalEventType, input: JournalEventInput = {}) => writeJournalEvent(runPath, event, input);

beforeEach(async () => {
  runPath = await mkdtemp(path.join(tmpdir(), 'kfb-resume-'));
});
afterEach(async () => {
  await rm(runPath, { recursive: true, force: true });
});

test('a run with no journal resumes from nothing', () => {
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedStageIds, []);
  assert.equal(point.lastEvent, null);
  assert.equal(point.journalEntryCount, 0);
});

test('treats a matched start and green end as completed', () => {
  write('stage-start', { stageId: STAGE });
  write('stage-end', { stageId: STAGE, data: { outcome: 'green' } });
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedStageIds, [STAGE]);
  assert.deepEqual(point.inProgressStageIds, []);
  assert.equal(point.journalEntryCount, 2);
  assert.equal(point.lastEvent?.event, 'stage-end');
});

test('treats an unmatched start as in progress - that is what a resume re-enters', () => {
  write('stage-start', { stageId: STAGE });
  write('stage-start', { stageId: '03-localization' });
  write('stage-end', { stageId: STAGE, data: { outcome: 'green' } });
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedStageIds, [STAGE]);
  assert.deepEqual(point.inProgressStageIds, ['03-localization']);
});

test('treats a green stage started again, for a revision, as in progress until it ends again', () => {
  // associationsite 02 revision: the run stopped before the judges; the resume skipped the stage as green and kept no verdict.
  write('stage-start', { stageId: STAGE });
  write('stage-end', { stageId: STAGE, data: { outcome: 'green' } });
  write('stage-start', { stageId: STAGE });
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedStageIds, []);
  assert.deepEqual(point.inProgressStageIds, [STAGE]);
  write('stage-end', { stageId: STAGE, data: { outcome: 'green' } });
  assert.deepEqual(getResumePoint(runPath).completedStageIds, [STAGE]);
});

test('does not treat a failed stage as completed', () => {
  write('stage-start', { stageId: STAGE });
  write('stage-end', { stageId: STAGE, data: { outcome: 'failed' } });
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedStageIds, []);
  assert.deepEqual(point.failedStageIds, [STAGE]);
  assert.deepEqual(point.inProgressStageIds, []);
});

test('reports a session that started and never ended, with its session id, so a resume continues it', () => {
  // koukovistas 02: a reboot killed the harness under 02.2 and 02.3; the resume would have started both again from nothing.
  write('wp-start', { stageId: STAGE, workPackageId: '02.1', data: { sessionId: 's1', attempt: 1 } });
  write('wp-end', { stageId: STAGE, workPackageId: '02.1', data: { outcome: 'completed' } });
  write('wp-start', { stageId: STAGE, workPackageId: '02.2', data: { sessionId: 's2', attempt: 1 } });
  write('wp-end', { stageId: STAGE, workPackageId: '02.3', data: { outcome: 'timeout' } });
  write('wp-start', { stageId: STAGE, workPackageId: '02.3', data: { sessionId: 's3', attempt: 2 } });
  const point = getResumePoint(runPath);
  assert.deepEqual(Object.keys(point.interruptedWorkPackages).sort(), [`${STAGE}/02.2`, `${STAGE}/02.3`]);
  assert.equal(point.interruptedWorkPackages[`${STAGE}/02.2`].sessionId, 's2');
  assert.equal(point.interruptedWorkPackages[`${STAGE}/02.3`].attempt, 2);
});

test('records the work packages a resume may skip', () => {
  write('wp-end', { stageId: STAGE, workPackageId: '02.1', data: { outcome: 'completed' } });
  write('wp-end', { stageId: STAGE, workPackageId: '02.2', data: { outcome: 'timeout' } });
  assert.deepEqual(getResumePoint(runPath).completedWorkPackages, [`${STAGE}/02.1`]);
});

test("remembers each package's last end so a resume can continue a timed-out session", () => {
  // Koukovistas build 3: 02.2 hit its two-hour window with the work nearly done; a restart would have thrown it away.
  write('wp-end', {
    stageId: STAGE,
    workPackageId: '02.2',
    data: { outcome: 'timeout', terminalStateClass: 'timeout', sessionId: 'sess-2', attempt: 1, costUsd: 0, seconds: 7202 },
  });
  write('wp-end', {
    stageId: STAGE,
    workPackageId: '02.3',
    data: { outcome: 'completed', terminalStateClass: 'completed', sessionId: 'sess-3', attempt: 1, costUsd: 19.0, seconds: 1264 },
  });
  const point = getResumePoint(runPath);
  assert.equal(point.lastWorkPackageEnd[`${STAGE}/02.2`].terminalStateClass, 'timeout');
  assert.equal(point.lastWorkPackageEnd[`${STAGE}/02.2`].sessionId, 'sess-2');
  assert.equal(point.lastWorkPackageEnd[`${STAGE}/02.3`].costUsd, 19.0);
  assert.deepEqual(point.completedWorkPackages, [`${STAGE}/02.3`]);
});

test('counts a stage that went green after a failed attempt as completed', () => {
  write('stage-start', { stageId: STAGE });
  write('stage-end', { stageId: STAGE, data: { outcome: 'failed' } });
  write('stage-start', { stageId: STAGE });
  write('stage-end', { stageId: STAGE, data: { outcome: 'green' } });
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedStageIds, [STAGE]);
  assert.deepEqual(point.failedStageIds, []);
});

test('defaults a wp-end without detail the way the POC casts did', () => {
  // [int] attempt defaults to 1, [double] cost and seconds to 0, terminalStateClass to the outcome.
  write('wp-end', { stageId: STAGE, workPackageId: '02.4', data: { outcome: 'budget' } });
  assert.deepEqual(getResumePoint(runPath).lastWorkPackageEnd[`${STAGE}/02.4`], {
    outcome: 'budget',
    terminalStateClass: 'budget',
    sessionId: '',
    attempt: 1,
    costUsd: 0,
    seconds: 0,
    resultFile: '',
  });
});

test('a completed package that later fails is no longer skippable, and stage events without ids are ignored', () => {
  write('wp-end', { stageId: STAGE, workPackageId: '02.1', data: { outcome: 'completed' } });
  write('wp-end', { stageId: STAGE, workPackageId: '02.1', data: { outcome: 'error' } });
  write('stage-start');
  write('wp-start', { stageId: STAGE });
  const point = getResumePoint(runPath);
  assert.deepEqual(point.completedWorkPackages, []);
  assert.deepEqual(point.inProgressStageIds, []);
  assert.deepEqual(point.interruptedWorkPackages, {});
});
