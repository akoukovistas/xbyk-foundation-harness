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

test('the file walk leaves out gitignored files but keeps tracked ones, and ignores nothing outside a repository (POC #11)', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = await workspace();
  await writeText(path.join(dir, 'scratch', 'ApiDump.csproj'), '<Project />\n');
  await writeText(path.join(dir, 'Acme.Web', 'Acme.Web.csproj'), '<Project />\n');
  await writeText(path.join(dir, 'Acme.Web', 'forced.log'), 'tracked although ignored\n');
  const listed = async () => (await walkFiles(dir)).map((file) => path.relative(dir, file).split(path.sep).join('/')).filter((rel) => !rel.startsWith('stage-spec'));
  const outside = await listed();
  assert.ok(outside.includes('scratch/ApiDump.csproj'), 'no repository: nothing is ignored');

  await writeText(path.join(dir, '.gitignore'), 'scratch/\n*.log\n');
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-f', 'Acme.Web/forced.log');
  const inside = await listed();
  assert.ok(!inside.includes('scratch/ApiDump.csproj'));
  assert.ok(inside.includes('Acme.Web/Acme.Web.csproj'));
  assert.ok(inside.includes('Acme.Web/forced.log'), 'a tracked file is never ignored');
  assert.ok((await walkFiles(dir, { includeIgnored: true })).some((file) => file.endsWith('ApiDump.csproj')));
});
