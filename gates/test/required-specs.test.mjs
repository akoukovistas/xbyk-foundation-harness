// The required spec set exists twice: as data the gate enforces, and as prose with skeletons the
// builder is given. These tests keep the two from drifting apart.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { SPECS_ADDED_BY_STAGE, GENERATED_TABLES, requiredSpecs, requiredSpecsForSpec } from '../lib/required-specs.mjs';

const REFERENCE = fileURLToPath(new URL('../../packs/_shared/reference/required-specs.md', import.meta.url));

test('every stage adds at least one spec file and the set is cumulative', () => {
  for (const [stage, files] of Object.entries(SPECS_ADDED_BY_STAGE)) {
    assert.ok(files.length > 0, `stage ${stage} adds no spec file`);
    for (const file of files) assert.match(file, /\.spec\.ts$/);
  }
  assert.deepEqual(requiredSpecs('02'), SPECS_ADDED_BY_STAGE['02']);
  assert.equal(requiredSpecs('06').length, Object.values(SPECS_ADDED_BY_STAGE).flat().length);
  for (const file of requiredSpecs('04')) assert.ok(requiredSpecs('05').includes(file));
});

test('stage 03 is dropped from the required set when localization is disabled', () => {
  const enabled = { stageNumber: '05', localization: { enabled: true } };
  const disabled = { stageNumber: '05', localization: { enabled: false } };
  assert.ok(requiredSpecsForSpec(enabled).includes('localization.page.spec.ts'));
  assert.ok(!requiredSpecsForSpec(disabled).includes('localization.page.spec.ts'));
});

test('stages/reference/required-specs.md names every file the gate enforces', async () => {
  const prose = await readFile(REFERENCE, 'utf8');
  for (const file of requiredSpecs('06')) {
    assert.ok(prose.includes(file), `${file} is enforced by the gate but never named in required-specs.md`);
  }
  for (const table of GENERATED_TABLES) {
    assert.ok(prose.includes(table), `${table} is enforced by the gate but never named in required-specs.md`);
  }
});

test('required-specs.md names no spec file the gate does not enforce', async () => {
  const prose = await readFile(REFERENCE, 'utf8');
  const named = new Set([...prose.matchAll(/[a-z0-9-]+\.(?:page|a11y)\.spec\.ts/g)].map((match) => match[0]));
  const enforced = new Set(requiredSpecs('06'));
  for (const file of named) {
    assert.ok(enforced.has(file), `required-specs.md names ${file}, which lib/required-specs.mjs does not require`);
  }
});
