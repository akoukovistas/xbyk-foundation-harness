import assert from 'node:assert/strict';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE } from '../e2e-lint.mjs';
import { workspace, spec, writeSpec, argv, writeText, evidenceOf } from './helpers/fixture.mjs';

async function run(workspaceDir, specValue, extra = []) {
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, argv: argv(specPath, workspaceDir, extra) });
}

test('the fixture suite passes', async () => {
  const dir = await workspace();
  const { result, exitCode } = await run(dir, await spec());
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a navigation inside a loop inside a test is a blocker naming the line', async () => {
  const dir = await workspace();
  await writeText(
    path.join(dir, 'tests', 'e2e', 'routes.page.spec.ts'),
    `import { expect, test } from '@playwright/test';
import { allLocalizedRoutes } from './routes.ts';

test('every route renders', async ({ page }) => {
  for (const route of allLocalizedRoutes) {
    await page.goto(route.path);
    await expect(page).toHaveTitle(/\\S/);
  }
});
`,
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'no-navigation-in-loop']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-16');
  assert.match(result.findings[0].evidence, /routes\.page\.spec\.ts:5: a 'for' loop inside the test started at line 4/);
});

test('a loop with no navigation in it is left alone', async () => {
  const dir = await workspace();
  const { result } = await run(dir, await spec(), ['--only', 'no-navigation-in-loop']);
  assert.deepEqual(result.findings, []);
});

test('a navigation inside a string or a comment is not a navigation', async () => {
  const dir = await workspace();
  await writeText(
    path.join(dir, 'tests', 'e2e', 'notes.page.spec.ts'),
    `import { test } from '@playwright/test';
test('documents the rule', async () => {
  // for (const route of routes) { await page.goto(route.path); }
  const bad = 'for (const r of rs) { await page.goto(r.path); }';
  void bad;
});
`,
  );
  const { result } = await run(dir, await spec(), ['--only', 'no-navigation-in-loop']);
  assert.deepEqual(result.findings, []);
});

test('a missing required spec file is a blocker', async () => {
  const dir = await workspace();
  await rm(path.join(dir, 'tests', 'e2e', 'render.page.spec.ts'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'required-specs']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /Missing from tests\/e2e: render\.page\.spec\.ts/);
});

test('stage 03 requires its localization spec, unless localization is disabled', async () => {
  const dir = await workspace();
  const enabled = await spec();
  enabled.stageNumber = '03';
  enabled.stageId = '03-localization';
  enabled.localization = { enabled: true, mode: 'port', slugPolicy: 'containers-only' };
  const first = await run(dir, enabled, ['--only', 'required-specs']);
  assert.equal(first.exitCode, 1);
  assert.match(first.result.findings[0].evidence, /localization\.page\.spec\.ts/);

  const disabled = { ...enabled, localization: { enabled: false, mode: 'none' } };
  const second = await run(dir, disabled, ['--only', 'required-specs']);
  assert.deepEqual(second.result.findings, []);
});

test('a missing generated table is a blocker', async () => {
  const dir = await workspace();
  await rm(path.join(dir, 'tests', 'e2e', 'channels.ts'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'generated-tables']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /missing generated tables: channels\.ts/);
});

test('a spec that hard-codes paths instead of reading the tables is a warning', async () => {
  const dir = await workspace();
  await writeText(
    path.join(dir, 'tests', 'e2e', 'ad-hoc.page.spec.ts'),
    `import { expect, test } from '@playwright/test';
test('the about page', async ({ page }) => {
  await page.goto('/about');
  await expect(page).toHaveTitle(/About/);
});
`,
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'generated-tables']);
  assert.equal(exitCode, 0);
  assert.equal(result.findings[0].severity, 'minor');
  assert.match(result.findings[0].evidence, /ad-hoc\.page\.spec\.ts: navigates to hard-coded paths/);
});
