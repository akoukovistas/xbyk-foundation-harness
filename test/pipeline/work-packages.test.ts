// The work-package half of scripts/Invoke-StagePipeline.ps1: fan-out, continuation prompts, lost resumes, group order
// and what a resumed stage keeps, continues or restarts.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { computeResumePoint, type ResumePoint } from '../../src/core/resume.ts';
import type { JournalRecord } from '../../src/core/journal.ts';
import type { PlannedStage, WorkPackage } from '../../src/packs/types.ts';
import { silentLogger, type PipelineContext } from '../../src/pipeline/context.ts';
import { getWorkPackageSessions, newContinuationPrompt, nextGroup, planWorkPackages, resolveLostResume, retryWaitMinutes } from '../../src/pipeline/work-packages.ts';

const wp = (id: string, extra: Partial<WorkPackage> = {}): WorkPackage => ({
  id, name: id, template: 't.md.tmpl', dependsOn: [], group: 'A', owns: 'content', builds: false, budgetUsd: 10, timeoutMinutes: 30, ...extra,
});

const stage = (packages: WorkPackage[], perLanguageUsd?: number): PlannedStage => ({
  id: '02', slug: 'brochure_site', stageId: '02-brochure_site', order: 20, when: { always: true }, packId: 'p', packDir: '.',
  budget: { maxUsd: 100, fixFractions: [0.4], ...(perLanguageUsd ? { perLanguageUsd } : {}) }, timeouts: { builderMinutes: 60, fixMinutes: [30] },
  maxFixAttempts: 1, builder: { model: 'opus', effort: 'high' }, workPackages: packages, gates: { order: [], minor: [] },
  judge: { static: false, runtime: false, model: 'opus', effort: 'medium', budgetUsd: 1, timeoutMinutes: 5 },
});

const spec = {
  primaryLanguage: 'en-US',
  languages: [{ culture: 'en-US' }, { culture: 'de-DE', displayName: 'German' }, { culture: 'cs-CZ' }],
  routes: [{ routeKey: 'home' }, { routeKey: 'about' }, { routeKey: 'about/team' }, { routeKey: 'contact' }],
};

describe('getWorkPackageSessions (Get-WorkPackageSession)', () => {
  it('is one session for a plain package', () => {
    assert.deepEqual(getWorkPackageSessions(wp('02.1'), stage([]), spec).map((s) => [s.sessionKey, s.budgetUsd, s.language]), [['02.1', 10, null]]);
  });

  it('is one session per non-primary language, on the stage per-language budget', () => {
    const sessions = getWorkPackageSessions(wp('03.2', { fanOut: { kind: 'perLanguage' } }), stage([], 25), spec);
    assert.deepEqual(sessions.map((s) => [s.sessionKey, s.language, s.languageDisplay, s.budgetUsd]), [['03.2-de-DE', 'de-DE', 'German', 25], ['03.2-cs-CZ', 'cs-CZ', 'cs-CZ', 25]]);
  });

  it('has no session for a per-language package when the spec has no extra language (POC #23, D-28)', () => {
    const warnings: string[] = [];
    const sessions = getWorkPackageSessions(wp('06.2a', { fanOut: { kind: 'perLanguage' } }), stage([]), { primaryLanguage: 'en-US', languages: [{ culture: 'en-US' }] }, (m) => warnings.push(m));
    assert.deepEqual(sessions, []);
    assert.match(warnings[0], /06\.2a .*skipped/);
  });

  it('is one session per page shard, sections kept together', () => {
    const sessions = getWorkPackageSessions(wp('02.4', { fanOut: { kind: 'pageShards', count: 3 } }), stage([]), spec);
    assert.deepEqual(sessions.map((s) => [s.sessionKey, s.pageShardLabel, (s.pageShard as { routeKey: string }[]).map((r) => r.routeKey)]), [
      ['02.4-1', '1 of 3', ['about', 'about/team']], ['02.4-2', '2 of 3', ['contact']], ['02.4-3', '3 of 3', ['home']],
    ]);
  });
});

describe('newContinuationPrompt and resolveLostResume', () => {
  it('prefixes the original brief with why the previous session stopped', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kfb-wp-'));
    try {
      await writeFile(path.join(dir, 'prompt-02.1.md'), '﻿# Brief\n');
      const timeout = await readFile(await newContinuationPrompt(dir, '02.1', 2, 'timeout'), 'utf8');
      assert.match(timeout, /^Your previous session on this work package reached its time window/);
      assert.ok(timeout.endsWith('verification is the finish line.\nThe original brief follows.\n\n# Brief\n\n'));
      assert.equal(path.basename(await newContinuationPrompt(dir, '02.1', 3, 'interrupted')), 'prompt-02.1-retry3.md');
      assert.match(await readFile(path.join(dir, 'prompt-02.1-retry3.md'), 'utf8'), /cut off when the build machine stopped/);
      assert.match(await readFile(await newContinuationPrompt(dir, '02.1', 4, 'api-error'), 'utf8'), /^Your previous session on this work package was interrupted by an API rate limit or error\./);

      const stderrFile = path.join(dir, 'err.log');
      await writeFile(stderrFile, 'Error: No conversation found with session ID: abc\n');
      const base = { stageId: '02', workPackageId: '02.1', attempt: 2, sessionId: 'abc', wallClockSeconds: 1, totalCostUsd: 0, resultText: '', stderrFile };
      assert.equal((await resolveLostResume({ ...base, outcome: 'unknown', terminalStateClass: 'unknown' })).terminalStateClass, 'resume-lost');
      assert.equal((await resolveLostResume({ ...base, outcome: 'api-error', terminalStateClass: 'api-error' })).terminalStateClass, 'api-error');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('nextGroup', () => {
  it('takes the ready packages of the first ready package group', () => {
    const packages = [wp('02.1'), wp('02.2', { group: 'B', dependsOn: ['02.1'] }), wp('02.3', { group: 'B', dependsOn: ['02.1'] }), wp('02.4', { group: 'C', dependsOn: ['02.2', '02.3'] })];
    assert.deepEqual(nextGroup(packages, new Set())?.batch.map((p) => p.id), ['02.1']);
    assert.deepEqual(nextGroup(packages.slice(1), new Set(['02.1']))?.batch.map((p) => p.id), ['02.2', '02.3']);
    assert.equal(nextGroup([wp('02.9', { dependsOn: ['02.8'] })], new Set()), null);
  });
});

describe('planWorkPackages (resume)', () => {
  const ctx = { log: silentLogger } as PipelineContext;
  const end = (workPackageId: string, outcome: string, sessionId: string, attempt = 1): JournalRecord => ({
    at: '', event: 'wp-end', stageId: '02-brochure_site', workPackageId, processId: 1, outcome, terminalStateClass: outcome, sessionId, attempt, costUsd: 1.5, seconds: 60,
  });
  const packages = [
    wp('02.1', { owns: 'code' }),
    wp('02.2', { group: 'B', dependsOn: ['02.1'] }),
    wp('02.3', { group: 'B', dependsOn: ['02.1'] }),
    wp('02.4', { group: 'C', dependsOn: ['02.2', '02.3'], fanOut: { kind: 'pageShards', count: 3 } }),
    wp('02.5', { group: 'D', dependsOn: ['02.4'], completedBy: ['02.4'] }),
  ];
  const plan = (point: ResumePoint | null) => {
    const s = stage(packages);
    const sessions = packages.flatMap((p) => getWorkPackageSessions(p, s, spec));
    return planWorkPackages(ctx, s, '02-brochure_site', sessions, point);
  };

  it('runs everything on a fresh entry', async () => {
    const result = await plan(null);
    assert.deepEqual(result.remaining.map((p) => p.id), ['02.1', '02.2', '02.3', '02.4', '02.5']);
    assert.equal(result.kept.length, 0);
  });

  it('keeps completed sessions, continues interrupted and timed-out ones, restarts unknown ends', async () => {
    const point = computeResumePoint([
      end('02.1', 'completed', 's1'),
      end('02.2', 'timeout', 's2', 1),
      end('02.3', 'unknown', 's3', 2),
      { at: '', event: 'wp-start', stageId: '02-brochure_site', workPackageId: '02.4-1', processId: 1, sessionId: 's41', attempt: 1 },
      end('02.4-2', 'completed', 's42'),
    ]);
    const result = await plan(point);
    assert.deepEqual(result.kept.map((r) => [r.workPackageId, r.sessionId, r.totalCostUsd, r.keptFromEarlierRun]), [['02.1', 's1', 1.5, true], ['02.4-2', 's42', 1.5, true]]);
    assert.deepEqual([...result.completedPackages], ['02.1']);
    assert.deepEqual(result.remaining.map((p) => p.id), ['02.2', '02.3', '02.4', '02.5']);
    assert.deepEqual(Object.fromEntries(result.resumeState), {
      '02.2': { sessionId: 's2', attempt: 1, reason: 'timeout' },
      '02.3': { sessionId: '', attempt: 2, reason: 'unknown' },
      '02.4-1': { sessionId: 's41', attempt: 1, reason: 'interrupted' },
    });
  });

  it('keeps the shards and the compose package a workspace built before sharding completed under the old ids', async () => {
    const result = await plan(computeResumePoint([end('02.4', 'completed', 'old-compose')]));
    // 02.4-n fall back to the package's own id; 02.5 replaced the old single compose session, 02.4.
    assert.deepEqual(result.kept.map((r) => [r.workPackageId, r.sessionId]), [['02.4-1', 'old-compose'], ['02.4-2', 'old-compose'], ['02.4-3', 'old-compose'], ['02.5', 'old-compose']]);
    assert.deepEqual([...result.completedPackages], ['02.4', '02.5']);
  });
});

describe('planWorkPackages (a package with no session)', () => {
  it('journals it as skipped and counts it as done, so the package that depends on it still runs', async () => {
    const runDir = await mkdtemp(path.join(tmpdir(), 'kfb-skip-'));
    try {
      const ctx = { log: silentLogger, runDir } as PipelineContext;
      const single = { primaryLanguage: 'en-US', languages: [{ culture: 'en-US' }] };
      const packages = [wp('06.1'), wp('06.2a', { group: 'B', dependsOn: ['06.1'], fanOut: { kind: 'perLanguage' } }), wp('06.3', { group: 'C', dependsOn: ['06.1', '06.2a'] })];
      const s = stage(packages);
      const result = await planWorkPackages(ctx, s, '06-admin_localization', packages.flatMap((p) => getWorkPackageSessions(p, s, single)), null);
      assert.deepEqual(result.skippedPackages, ['06.2a']);
      assert.deepEqual(result.remaining.map((p) => p.id), ['06.1', '06.3']);
      assert.deepEqual(nextGroup(result.remaining.slice(1), new Set([...result.completedPackages, '06.1']))?.batch.map((p) => p.id), ['06.3']);
      const journal = (await readFile(path.join(runDir, 'run-journal.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(journal.map((e) => [e.event, e.workPackageId]), [['wp-skip', '06.2a']]);
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });
});

describe('retryWaitMinutes', () => {
  const ctx = { rateLimitBackoffMinutes: [5, 15, 30] };

  it('steps through the backoffs and stays on the last one', () => {
    assert.deepEqual([1, 2, 3, 4].map((attempt) => retryWaitMinutes(ctx, attempt)), [5, 15, 30, 30]);
  });

  it('waits until a named usage-limit reset, plus two minutes, when that is later than the backoff', () => {
    const inAnHour = Math.floor(Date.now() / 1000) + 3600;
    assert.equal(retryWaitMinutes(ctx, 1, inAnHour), 62);
    assert.equal(retryWaitMinutes(ctx, 3, Math.floor(Date.now() / 1000) - 60), 30);
  });
});

describe('a session that went silent (POC #14: Modern Standby)', () => {
  it('is continued in its own session with a prompt that says it went silent, in the run and on a resume', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kfb-idle-'));
    try {
      await writeFile(path.join(dir, 'prompt-02.2.md'), '# Brief\n', 'utf8');
      const prompt = await readFile(await newContinuationPrompt(dir, '02.2', 2, 'idle-timeout'), 'utf8');
      assert.match(prompt, /^Your previous session on this work package went silent and was stopped \(the build machine may have slept/);
      assert.match(prompt, /\nThe original brief follows\.\n\n# Brief\n/);

      const ctx = { log: silentLogger } as PipelineContext;
      const packages = [wp('02.2')];
      const s = stage(packages);
      const point = computeResumePoint([{
        at: '', event: 'wp-end', stageId: '02-brochure_site', workPackageId: '02.2', processId: 1, outcome: 'idle-timeout', terminalStateClass: 'idle-timeout', sessionId: 's2', attempt: 1, costUsd: 0, seconds: 2400,
      }]);
      const plan = await planWorkPackages(ctx, s, '02-brochure_site', packages.flatMap((p) => getWorkPackageSessions(p, s, spec)), point);
      assert.deepEqual(Object.fromEntries(plan.resumeState), { '02.2': { sessionId: 's2', attempt: 1, reason: 'idle-timeout' } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
