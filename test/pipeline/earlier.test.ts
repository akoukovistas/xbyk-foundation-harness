// What earlier invocations of a run did, for a resume: their spend and the stages they took green.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import type { JournalRecord } from '../../src/core/journal.ts';
import { earlierStageRecord, journalSpentUsd, STAGE_RECORD_FILE } from '../../src/pipeline/earlier.ts';

const event = (at: string, name: string, fields: Record<string, unknown> = {}): JournalRecord =>
  ({ at, event: name, stageId: '', workPackageId: '', processId: 1, ...fields }) as JournalRecord;

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('journalSpentUsd', () => {
  it('counts every builder, fix and judge session, not the stage totals that leave judges out', () => {
    const records = [
      event('1', 'wp-end', { costUsd: 10 }), event('2', 'judge', { phase: 'start' }), event('3', 'judge', { costUsd: 1.5 }),
      event('4', 'stage-end', { costUsd: 10 }), event('5', 'run-end', { spentUsd: 11.5 }), event('6', 'wp-end', { costUsd: 2.25 }),
    ];
    assert.equal(journalSpentUsd(records), 13.75);
  });
});

describe('earlierStageRecord', () => {
  it('takes the record the stage wrote beside its evidence, marked earlier', async () => {
    const runDir = await mkdtemp(path.join(tmpdir(), 'kfb-earlier-'));
    dirs.push(runDir);
    await mkdir(path.join(runDir, 'evidence', '02-site'), { recursive: true });
    await writeFile(path.join(runDir, 'evidence', '02-site', STAGE_RECORD_FILE), JSON.stringify({ id: '02-site', outcome: 'green', costUsd: 70, judges: [{ kind: 'static' }] }));
    const record = earlierStageRecord(runDir, '02-site', []);
    assert.deepEqual([record.outcome, record.costUsd, record.earlier, record.judges?.length], ['green', 70, true, 1]);
  });

  it('rebuilds a run without that file from its journal: the last attempt\'s gates, fixes, cost and commit', () => {
    const runDir = path.join(tmpdir(), 'kfb-earlier-none');
    const stage = { stageId: '05-search' };
    const record = earlierStageRecord(runDir, '05-search', [
      event('2026-11-30T09:00:00Z', 'stage-start', stage), event('2026-11-30T09:01:00Z', 'gate', { ...stage, gate: 'build', passed: false }),
      event('2026-11-30T09:10:00Z', 'stage-start', stage), event('2026-11-30T09:11:00Z', 'gate', { ...stage, gate: 'build', passed: true }),
      event('2026-11-30T09:12:00Z', 'gate', { ...stage, gate: 'search', passed: true }),
      event('2026-11-30T09:20:00Z', 'stage-end', { ...stage, outcome: 'green', fixAttempts: 1, costUsd: 21.4, commit: 'abc', tag: 'stage-05-green' }),
      event('2026-11-30T09:21:00Z', 'gate', { stageId: '07-forms', gate: 'forms', passed: true }),
    ]);
    assert.deepEqual(record.gateResults, [{ gate: 'build', passed: true }, { gate: 'search', passed: true }]);
    assert.deepEqual([record.outcome, record.fixAttempts, record.costUsd, record.commit, record.tag, record.stageSeconds, record.earlier],
      ['green', 1, 21.4, 'abc', 'stage-05-green', 600, true]);
    assert.equal(record.evidencePath, path.join(runDir, 'evidence', '05-search'));
  });
});
