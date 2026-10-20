// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'New-LikenessAcceptance' and
// 'Get-JudgeGradedAcceptanceId'.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getJudgeGradedAcceptanceId } from '../../src/spec/judge-ids.ts';
import { newLikenessAcceptance } from '../../src/spec/likeness.ts';
import { northwindSpec } from './northwind-spec.ts';

describe('New-LikenessAcceptance', () => {
  it('gives the runtime judge a likeness item when the stage has design files', () => {
    const item = newLikenessAcceptance({ stageId: '02-brochure_site', designFiles: [{ file: 'design/home.html' }] });
    assert.ok(item);
    assert.equal(item.id, 'A-02-LIKENESS');
    assert.equal(item.gate, 'runtime-judge');
    assert.equal(item.severity, 'blocker');
  });

  it('gives none to a stage without design files', () => {
    assert.equal(newLikenessAcceptance({ stageId: '06-admin_localization', designFiles: [] }), null);
  });

  // Port-specific.
  it('numbers the item 00 when the spec has no stage id, and keeps the POC key order', () => {
    const item = newLikenessAcceptance({ designFiles: [{}] });
    assert.deepEqual(Object.keys(item ?? {}), ['id', 'gate', 'severity', 'text']);
    assert.equal(item?.id, 'A-00-LIKENESS');
  });
});

describe('Get-JudgeGradedAcceptanceId', () => {
  it('separates the static judge from the runtime judge', () => {
    const spec = northwindSpec();
    assert.deepEqual(getJudgeGradedAcceptanceId(spec, 'static'), ['A-02-05']);
    assert.deepEqual(getJudgeGradedAcceptanceId(spec, 'runtime'), ['A-02-06']);
    assert.equal(getJudgeGradedAcceptanceId(spec, 'any').length, 2);
  });

  // Port-specific: ValidateSet and -in both ignore case.
  it('reads the kind and the gate without regard to case and refuses an unknown kind', () => {
    assert.deepEqual(getJudgeGradedAcceptanceId({ acceptance: [{ id: 'X', gate: 'Judge' }] }, 'STATIC'), ['X']);
    assert.throws(() => getJudgeGradedAcceptanceId({}, 'both'), /does not belong to the set/);
  });
});
