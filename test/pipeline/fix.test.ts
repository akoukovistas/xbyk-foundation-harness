// Ported from the POC's scripts/tests/fix-brief.Tests.ps1 and the fix, judge-summary and revision Its of
// scripts/tests/pipeline.Tests.ps1: gate blockers reach the fix brief with their requirement, source and evidence,
// the brief names the gates to re-run, and a revision keeps the rest of the stage intact.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { getJournalEvents, writeJournalEvent } from '../../src/core/journal.ts';
import { copyGateLogToWorkspace, getBlockerFindings, getFixPrompt, getRevisionPrompt, hasStartedFix } from '../../src/pipeline/fix.ts';
import { toJudgeSummary } from '../../src/pipeline/judge.ts';

async function withTemp<T>(action: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-fix-'));
  try {
    return await action(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('getBlockerFindings and getFixPrompt', () => {
  it('carries a gate blocker into the brief with its requirement, gate and evidence', () => {
    // Koukovistas build 9: the design gate's blocker reached the builder as an empty template.
    const gate = {
      gate: 'design', passed: false, logPath: 'C:\\evidence\\gates\\design.log',
      findings: [
        { requirement: 'Every archetype representative matches its design', severity: 'blocker',
          evidence: 'home: [serving] Block "Working with me" is missing\ninner: [serving] Block "AI Adoption Workshop" is missing', reproduce: 'node verify/gates/design.mjs --only compare' },
        { requirement: 'Style deltas are reviewed', severity: 'minor', evidence: 'styling differs' },
      ],
    };
    const blockers = getBlockerFindings([gate], []);
    assert.equal(blockers.length, 1);
    const prompt = getFixPrompt(blockers, '02-brochure_site', 1);
    assert.match(prompt, /Requirement: Every archetype representative matches its design/);
    assert.match(prompt, /Reported by: gate design/);
    assert.match(prompt, /AI Adoption Workshop/);
    // The gate's own reproduce runs from the harness, which the builder cannot read; the brief gives the workspace command.
    assert.doesNotMatch(prompt, /node verify\/gates\/design\.mjs/);
    assert.match(prompt, /Reproduce: pwsh -File scripts\/verify\.ps1 -Gate design > claude-local-artifacts\/verify\.log 2>&1/);
    assert.doesNotMatch(prompt, /\*>/);
  });

  it('names every reporting gate once and includes judge blockers', () => {
    const gates = [
      { gate: 'ci-xml', passed: false, logPath: 'x', findings: [{ requirement: 'A', severity: 'blocker', evidence: 'a' }, { requirement: 'B', severity: 'blocker', evidence: 'b' }] },
      { gate: 'smoke', passed: false, logPath: 'y', findings: [{ requirement: 'C', severity: 'blocker', evidence: 'c' }] },
    ];
    const judges = [{ kind: 'static', findings: [{ requirement: 'D', severity: 'blocker', evidence: 'd' }] }];
    const blockers = getBlockerFindings(gates, judges);
    assert.equal(blockers.length, 4);
    const prompt = getFixPrompt(blockers, '02-brochure_site', 2);
    assert.match(prompt, /-Gate ci-xml,smoke /);
    assert.match(prompt, /Reported by: static judge/);
    assert.match(prompt, /fix attempt 2/);
  });

  it('falls back to the core gates when only a judge reported', () => {
    const prompt = getFixPrompt(getBlockerFindings([], [{ kind: 'runtime', findings: [{ requirement: 'R', severity: 'blocker', evidence: 'e' }] }]), '02-brochure_site');
    assert.match(prompt, /-Gate static,build,unit,ci-xml,smoke /);
    assert.doesNotMatch(prompt, /Reproduce:/);
  });

  it('keeps the first 30 evidence lines', () => {
    const evidence = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\r\n');
    const prompt = getFixPrompt(getBlockerFindings([{ gate: 'unit', logPath: 'l', findings: [{ requirement: 'R', severity: 'blocker', evidence }] }]), 's');
    assert.match(prompt, / {2}line 30\n {2}```/);
    assert.doesNotMatch(prompt, /line 31/);
  });

  it('copies a failed gate log into the workspace and points the brief there', async () => {
    // Koukovistas fix 2: the builder's tail of the harness-side design.log was denied (no approval surface).
    await withTemp(async (dir) => {
      const workspace = path.join(dir, 'ws');
      const log = path.join(dir, 'design.log');
      await writeFile(log, 'design log\n');
      const results = [
        { gate: 'design', passed: false, logPath: log, findings: [{ requirement: 'R', severity: 'blocker', evidence: 'e' }] },
        { gate: 'smoke', passed: true, logPath: 'C:\\nope\\smoke.log', findings: [] },
      ];
      const copied = (await copyGateLogToWorkspace(results, workspace)) as { logPath: string }[];
      assert.equal(copied.length, 2);
      assert.equal(copied[0].logPath, '.harness/gates/design.log');
      assert.equal(await readFile(path.join(workspace, '.harness', 'gates', 'design.log'), 'utf8'), 'design log\n');
      assert.equal(copied[1].logPath, 'C:\\nope\\smoke.log');
      assert.match(getFixPrompt(getBlockerFindings(copied, []), '02-brochure_site'), /Reported by: gate design \(log: \.harness\/gates\/design\.log\)/);
    });
  });
});

describe('fix passes after an interrupted fix', () => {
  it('says the brief replaces any earlier fix instruction in the conversation', () => {
    // eventsite 04: a resumed fix session finished the interrupted brief (merging stage 02 content) instead of the new one.
    const brief = getFixPrompt([{ requirement: "Every route of one channel returns 404 on another channel's origin", source: 'gate smoke', evidence: 'home returned 200', reproduce: null }], '04-multi_channel', 1);
    assert.match(brief, /replaces any earlier fix instruction in this conversation/);
    assert.match(brief, /do not finish an earlier, interrupted fix/);
  });

  it('finds a fix an earlier run of the stage started, so the next fix does not continue that session', async () => {
    await withTemp(async (runDir) => {
      writeJournalEvent(runDir, 'wp-start', { stageId: '04-multi_channel', workPackageId: 'fix1' });
      writeJournalEvent(runDir, 'wp-start', { stageId: '02-brochure_site', workPackageId: 'fix1' });
      assert.equal(hasStartedFix(runDir, '04-multi_channel'), true);
      assert.equal(hasStartedFix(runDir, '05-integrations'), false);
    });
  });
});

describe('toJudgeSummary (ConvertTo-JudgeSummary)', () => {
  it('summarises a judge result that carries no cost instead of throwing', () => {
    // eventsite stage 04: "The property 'costUsd' cannot be found on this object" ended a stage whose judges passed.
    const summary = toJudgeSummary({ kind: 'runtime', verdict: 'pass' });
    assert.equal(summary.costUsd, 0);
    assert.equal(summary.blockerCount, 0);
    assert.equal(summary.verdict, 'pass');
  });
});

describe('revising a green stage', () => {
  it("wraps the owner's brief in rules that keep the rest of the stage intact", () => {
    // eventsite stage 04: the Europe cards showed the US copy; the owner asked for exactly that to change.
    const prompt = getRevisionPrompt('04-multi_channel', "Use the Europe site's own card copy.\n");
    assert.match(prompt, /Make exactly these changes/);
    assert.match(prompt, /never merge or delete existing content items/);
    assert.match(prompt, /## The owner's brief\s+Use the Europe site's own card copy\.$/);
  });

  it('journals the revision', async () => {
    await withTemp(async (runDir) => {
      await mkdir(runDir, { recursive: true });
      writeJournalEvent(runDir, 'revise', { stageId: '04-multi_channel', data: { brief: 'REVISION-BRIEF.md' } });
      assert.equal(getJournalEvents(runDir, { event: 'revise' }).length, 1);
    });
  });
});
