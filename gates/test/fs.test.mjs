// Port-owned (not carried over from the POC): what the gates' file walk leaves out.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { walkFiles } from '../lib/fs.mjs';
import { checks, GATE } from '../static.mjs';
import { workspace, spec, writeSpec, argv, writeText } from './helpers/fixture.mjs';

test('the file walk skips claude-local-artifacts, .harness, node_modules, bin and obj', async () => {
  const dir = await workspace();
  for (const folder of ['claude-local-artifacts', '.harness', 'node_modules', 'bin', 'obj']) {
    await writeText(path.join(dir, folder, 'note.txt'), 'x\n');
  }
  await writeText(path.join(dir, 'docs', 'note.txt'), 'x\n');
  const notes = (await walkFiles(dir)).filter((file) => path.basename(file) === 'note.txt').map((file) => path.relative(dir, file).split(path.sep).join('/'));
  assert.deepEqual(notes, ['docs/note.txt']);
});

test("the static gate does not read a session's claude-local-artifacts (POC #11)", async () => {
  const dir = await workspace();
  // A session's scratch script there is not the workspace's; the same script anywhere else is (the control).
  const script = 'dotnet run --project Acme.Web --urls "http://localhost:5099"\n';
  await writeText(path.join(dir, 'claude-local-artifacts', 'try-start.ps1'), script);
  const specPath = await writeSpec(await spec());
  const gate = () => runGate({ gate: GATE, checks, argv: argv(specPath, dir, ['--only', 'dotnet-run-urls']) });
  const skipped = await gate();
  assert.deepEqual(skipped.result.findings, []);
  assert.equal(skipped.exitCode, 0);

  await writeText(path.join(dir, 'scratch', 'try-start.ps1'), script);
  const control = await gate();
  assert.equal(control.exitCode, 1);
  assert.match(control.result.findings[0].evidence, /scratch/);
  assert.doesNotMatch(control.result.findings[0].evidence, /claude-local-artifacts/);
});
