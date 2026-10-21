// D-14 through the whole stage pipeline: a gate pass collects the blockers of every gate that can run into one fix
// brief, skips (and says so) the gates that need a gate that failed, and is not green while anything was skipped.
// Runs the blocking parity scenario (real stage 02 manifest, Claude stub, fake workspace side) with the build gate
// failing as well as the static gate.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { getJournalEvents } from '../../src/core/journal.ts';
import { loadScenarios, runScenario } from './parity-harness.ts';

const scenario = (await loadScenarios()).find((s) => s.id === 'blocking')!;
const run = await runScenario(scenario, {}, {
  build: { passed: false, minor: false, findings: [{ requirement: 'The solution builds', severity: 'blocker', evidence: 'Program.cs(12,5): error CS0103' }] },
  'e2e-lint': { passed: false, minor: false, findings: [{ requirement: 'Every required e2e spec file exists', severity: 'blocker', evidence: 'tests/e2e/pages.spec.ts is missing' }] },
});
after(() => run.cleanup());

const STAGE = '02-brochure_site';
const RUNTIME = ['codegen', 'unit', 'ci-store', 'boot', 'smoke', 'e2e', 'a11y', 'design', 'chrome'];

describe('a gate pass with a failed build (D-14)', () => {
  it('runs every gate that does not need the build, and skips the rest', () => {
    const events = getJournalEvents(run.runDir, { event: 'gate', stageId: STAGE }).filter((e) => e.gate !== 'mcp');
    const firstPass = events.slice(0, 9);
    assert.deepEqual(firstPass.map((e) => `${e.gate}:${e.skipped === true ? 'skipped' : e.passed}`), [
      'static:false', 'build:false', 'codegen:skipped', 'unit:skipped', 'e2e-lint:false', 'ci-store:skipped', 'ci-xml:true', 'boot:skipped', 'smoke:skipped',
    ]);
    assert.deepEqual(firstPass.find((e) => e.gate === 'smoke')?.skippedBecause, ['boot']);
  });

  it('hands the blockers of every gate that ran to one fix brief, naming the skipped gates', async () => {
    const brief = await readFile(path.join(run.runDir, 'evidence', STAGE, 'FIX-BRIEF-1.md'), 'utf8');
    assert.deepEqual([...brief.matchAll(/Reported by: gate (\S+)/g)].map((m) => m[1]), ['static', 'build', 'e2e-lint']);
    assert.match(brief, /-Gate static,build,e2e-lint >/);
    assert.match(brief, /Not checked yet, because a gate they need did not pass: codegen \(needs build\), unit \(needs build\), ci-store \(needs build\), boot \(needs build\), smoke \(needs boot\), e2e \(needs boot\), a11y \(needs boot\), design \(needs boot\), chrome \(needs boot\)\./);
    const fix = getJournalEvents(run.runDir, { event: 'fix', stageId: STAGE });
    assert.equal(fix.length, 1);
    assert.equal(fix[0].blockerCount, 3);
  });

  it('records the skipped gates as skipped, not passed, and the stage as failed', async () => {
    const result = JSON.parse(await readFile(path.join(run.runDir, 'build-result.json'), 'utf8')) as { stages: { outcome: string; gateResults: { gate: string; passed: boolean; skipped?: boolean }[] }[] };
    const stage = result.stages[0];
    assert.equal(stage.outcome, 'failed');
    assert.deepEqual(stage.gateResults.filter((g) => g.skipped).map((g) => g.gate), RUNTIME);
    assert.ok(stage.gateResults.filter((g) => g.skipped).every((g) => g.passed === false));
    assert.equal(run.exitCode, 1);
  });
});
