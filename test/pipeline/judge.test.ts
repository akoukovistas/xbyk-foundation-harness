// The judge's deterministic half (scripts/Invoke-StageJudge.ps1): verdict parsing, coverage of the graded ids, the
// merged verdict, the gate table it is shown and the criteria hash that refuses a judge over changed criteria.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  getContentModelBody, getCriteriaHash, getGateResultBody, mergeJudgeVerdicts, parseVerdictText, runJudge, testVerdictCoverage, VERDICT_SCHEMA,
} from '../../src/pipeline/judge.ts';
import { silentLogger, type PipelineContext } from '../../src/pipeline/context.ts';

async function withTemp<T>(action: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-judge-'));
  try {
    return await action(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const verdict = (extra: Record<string, unknown> = {}) => JSON.stringify({ verdict: 'pass', summary: 's', findings: [], checkedRequirements: [], ...extra });

describe('parseVerdictText (ConvertFrom-VerdictText)', () => {
  it('reads a verdict, with or without a markdown fence', () => {
    assert.equal(parseVerdictText(verdict())?.verdict, 'pass');
    assert.equal(parseVerdictText(`\`\`\`json\n${verdict({ verdict: 'fail' })}\n\`\`\``)?.verdict, 'fail');
  });

  it('accepts "no findings" as the shape of a pass, but not a missing findings key', () => {
    assert.ok(parseVerdictText(verdict({ findings: [] })));
    assert.equal(parseVerdictText(JSON.stringify({ verdict: 'pass', summary: 's' })), null);
  });

  it('refuses text that is not JSON, a verdict outside pass|fail and a severity outside blocker|minor', () => {
    const warnings: string[] = [];
    assert.equal(parseVerdictText('All good!', (m) => warnings.push(m)), null);
    assert.equal(parseVerdictText(verdict({ verdict: 'maybe' })), null);
    assert.equal(parseVerdictText(verdict({ findings: [{ requirement: 'r', severity: 'major', evidence: 'e' }] }), (m) => warnings.push(m)), null);
    assert.equal(warnings.length, 2);
    assert.equal(parseVerdictText(''), null);
  });
});

describe('testVerdictCoverage (Test-VerdictCoverage)', () => {
  it('needs every required id graded exactly once, by id or named in the requirement', () => {
    const checked = { checkedRequirements: [{ id: 'A-02-05', requirement: 'x', status: 'met' }, { id: 'other', requirement: 'covers a-02-06 too', status: 'met' }, { id: 'A-02-07', requirement: '', status: 'met' }, { id: 'a-02-07', requirement: '', status: 'unmet' }] };
    assert.deepEqual(testVerdictCoverage(['A-02-05', 'A-02-06', 'A-02-07', 'A-02-08'], checked), ['A-02-07 was graded 2 times', 'A-02-08 was not graded']);
  });
});

describe('mergeJudgeVerdicts', () => {
  it('fails when any judge fails and gathers their findings and graded items', () => {
    const merged = mergeJudgeVerdicts('02-brochure_site', 2, [
      { kind: 'static', verdict: 'pass', blockerCount: 0, costUsd: 1, findings: [], checkedRequirements: [{ id: 'A' }] },
      { kind: 'runtime', verdict: 'fail', blockerCount: 1, findings: [{ requirement: 'r', severity: 'blocker' }], checkedRequirements: [{ id: 'B' }] },
    ]);
    assert.deepEqual(merged, {
      stageId: '02-brochure_site', attempt: 2, verdict: 'fail',
      judges: [{ kind: 'static', verdict: 'pass', blockerCount: 0, costUsd: 1 }, { kind: 'runtime', verdict: 'fail', blockerCount: 1, costUsd: 0 }],
      findings: [{ requirement: 'r', severity: 'blocker' }],
      checkedRequirements: [{ id: 'A' }, { id: 'B' }],
    });
  });
});

describe('the judge prompt inputs', () => {
  it('tables the gates that ran, in file order, with PowerShell booleans', async () => {
    await withTemp(async (evidence) => {
      assert.equal(await getGateResultBody(evidence), '(No deterministic gate has run for this stage yet.)');
      await mkdir(path.join(evidence, 'gates'));
      await writeFile(path.join(evidence, 'gates', 'gate-e2e.json'), JSON.stringify({ gate: 'e2e', passed: true, findings: [] }));
      await writeFile(path.join(evidence, 'gates', 'gate-e2e-lint.json'), JSON.stringify({ gate: 'e2e-lint', passed: false, findings: [{ requirement: 'b', severity: 'blocker' }, { requirement: 'a', severity: 'minor' }] }));
      const body = await getGateResultBody(evidence);
      assert.deepEqual(body.split('\n').slice(0, 4), ['| Gate | Passed | Findings |', '| --- | --- | --- |', '| e2e-lint | False | blocker: b; minor: a |', '| e2e | True | - |']);
    });
  });

  it('inlines only the content-model documents the spec names', async () => {
    await withTemp(async (stageInput) => {
      await mkdir(path.join(stageInput, 'build_resources', 'content_model'), { recursive: true });
      await writeFile(path.join(stageInput, 'build_resources', 'content_model', 'types.md'), '\n# Types\n\n');
      assert.equal(await getContentModelBody(stageInput, { contentModelDocs: ['types.md', 'gone.md'] }), '## types.md\n\n# Types\n\n## gone.md\n\n(missing from the stage inputs)');
      assert.equal(await getContentModelBody(stageInput, {}), '(No content model documents are named for this stage.)');
    });
  });

  it('hashes every criteria file by its relative path', async () => {
    await withTemp(async (stageInput) => {
      await mkdir(path.join(stageInput, 'build_resources'), { recursive: true });
      await writeFile(path.join(stageInput, 'stage-spec.json'), '{}');
      await writeFile(path.join(stageInput, 'build_resources', 'a.md'), 'abc');
      assert.deepEqual(await getCriteriaHash(stageInput), {
        'build_resources/a.md': 'BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD',
        'stage-spec.json': '44136FA355B3678A1146AD16F7E8649E94FB4FC21FE77E8310C060F61CAAFF8A',
      });
    });
  });

  it('refuses to judge criteria changed or removed since the stage recorded them; an added file is fine (POC #9 item 3)', async () => {
    await withTemp(async (dir) => {
      const stageInput = path.join(dir, 'stage');
      const evidence = path.join(dir, 'evidence');
      await mkdir(path.join(stageInput, 'build_resources'), { recursive: true });
      await mkdir(evidence);
      await writeFile(path.join(stageInput, 'stage-spec.json'), '{}');
      await writeFile(path.join(stageInput, 'build_resources', 'a.md'), 'abc');
      const criteriaHashPath = path.join(evidence, 'criteria-hash.json');
      await writeFile(criteriaHashPath, JSON.stringify(await getCriteriaHash(stageInput)));
      const ctx = { workspacePath: dir, log: silentLogger } as PipelineContext;
      const judge = () => runJudge(ctx, { stageId: '02-brochure_site', specPath: path.join(stageInput, 'stage-spec.json'), stageInputPath: stageInput, evidencePath: evidence, kind: 'static', criteriaHashPath });

      await writeFile(path.join(stageInput, 'build_resources', 'new.md'), 'added by a builder');
      assert.equal((await judge()).skipped, true);
      await writeFile(path.join(stageInput, 'build_resources', 'a.md'), 'abd');
      await assert.rejects(judge(), /changed since the run started \(changed: build_resources\/a\.md; removed: \)\. Refusing to judge\./);
    });
  });

  it('keeps the verdict schema the POC renders into every judge prompt', () => {
    assert.ok(VERDICT_SCHEMA.startsWith('{\n  "type": "object",\n  "required": ["verdict", "summary", "findings", "checkedRequirements"],'));
    assert.doesNotThrow(() => JSON.parse(VERDICT_SCHEMA));
  });
});
