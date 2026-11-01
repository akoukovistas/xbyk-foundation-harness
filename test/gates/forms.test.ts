// The forms gate's definition reader and its empty-spec pass (POC scripts/tests/forms.Tests.ps1 @ e30db6e). The SQL and
// browser halves need a running site and database: they are exercised by a real stage 07 run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { formDefinitionFields, run } from '../../src/gates/builtin/forms.ts';

test('the definition reader returns the visitor fields in definition order, without the key and the system timestamps', () => {
  const definition = `<form version="2">
  <field column="NewsletterID" columntype="integer" isPK="true" system="true" />
  <field column="FirstName" columntype="text" allowempty="true" visible="true"><properties><fieldcaption>First name</fieldcaption></properties></field>
  <field column="EmailAddress" columntype="text" />
  <field column="FormInserted" columntype="datetime" system="true" />
  <field column="FormUpdated" columntype="datetime" />
</form>`;
  assert.deepEqual(formDefinitionFields(definition), [{ name: 'FirstName', required: false }, { name: 'EmailAddress', required: true }]);
  assert.deepEqual(formDefinitionFields(''), []);
  assert.deepEqual(formDefinitionFields(null), []);
});

test('the gate passes without touching the database when the spec lists no forms', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-forms-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const specPath = path.join(dir, 'stage-spec.resolved.json');
  await writeFile(specPath, JSON.stringify({ forms: { items: [], notifications: 'placeholder' }, acceptance: [] }), 'utf8');
  const outPath = path.join(dir, 'gate-forms.json');
  // No workspace-info.json: a gate that reached for the database would fail here.
  const result = await run({
    gateId: 'forms', stageId: '07-forms', specPath, workspacePath: dir, outPath, logPath: path.join(dir, 'gate-forms.log'),
    minor: false, definition: { runner: 'builtin', builtin: 'forms' },
  });
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
  assert.equal(JSON.parse(readFileSync(outPath, 'utf8')).gate, 'forms');
  assert.equal(readFileSync(path.join(dir, 'gate-forms.log'), 'utf8').trim(), 'The spec lists no forms.');
});
