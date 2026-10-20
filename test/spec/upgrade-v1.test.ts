import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from '../../src/packs/loader.ts';
import { isStageSpecV1, upgradeStageSpecV1 } from '../../src/spec/upgrade-v1.ts';
import { validateStageSpec } from '../../src/spec/validate.ts';

const fixture = async (name: string) => JSON.parse(await readFile(path.join(REPO_ROOT, 'fixtures', name, 'stage-spec.json'), 'utf8'));

test('the golden fixtures are valid v1 and upgrade to valid v2 with only schemaVersion changed', async () => {
  for (const name of ['demo-3page', 'amc-02']) {
    const v1 = await fixture(name);
    assert.deepEqual(validateStageSpec(v1), { version: 1, errors: [] }, name);
    assert.equal(isStageSpecV1(v1), true);
    const v2 = upgradeStageSpecV1(v1);
    assert.deepEqual(validateStageSpec(v2), { version: 2, errors: [] }, name);
    assert.equal(v1.schemaVersion, 1); // the input is untouched
    assert.deepEqual(Object.keys(v2), Object.keys(v1));
    assert.deepEqual({ ...v2, schemaVersion: 1 }, v1);
    assert.deepEqual(upgradeStageSpecV1(v2), v2);
  }
});

test('v2 makes sourceUrl optional; v1 still requires it', async () => {
  const v1 = await fixture('demo-3page');
  delete v1.sourceUrl;
  assert.match(validateStageSpec(v1).errors.join('\n'), /sourceUrl/);
  assert.deepEqual(validateStageSpec(upgradeStageSpecV1(v1)).errors, []);
  assert.match(validateStageSpec({ ...upgradeStageSpecV1(v1), sourceUrl: 'not a url' }).errors.join('\n'), /format/);
});

test('v2 opens stage ids, numbers and acceptance ids to feature-pack stages; v1 keeps 02-06', async () => {
  const v2 = upgradeStageSpecV1(await fixture('demo-3page'));
  const forms = { ...v2, stageId: '07a-forms', stageNumber: '07a', acceptance: v2.acceptance.map((a, i) => ({ ...a, id: `A-07a-${String(i + 1).padStart(2, '0')}` })) };
  assert.deepEqual(validateStageSpec(forms).errors, []);
  assert.notDeepEqual(validateStageSpec({ ...forms, schemaVersion: 1 }).errors, []);
  assert.match(validateStageSpec({ ...forms, stageId: 'forms' }).errors.join('\n'), /stageId/);
  assert.match(validateStageSpec({ ...forms, stageNumber: '7' }).errors.join('\n'), /stageNumber/);
});

test('an unknown schema version is one clear error, and upgrade refuses it', () => {
  assert.deepEqual(validateStageSpec({ schemaVersion: 3 }), { version: null, errors: ['/schemaVersion must be one of 1, 2, got 3'] });
  assert.throws(() => upgradeStageSpecV1({ schemaVersion: 3 }), /not a stage spec v1 or v2/);
});
