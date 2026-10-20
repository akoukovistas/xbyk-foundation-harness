import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { parseBuildArguments, resolveBriefBuildOptions, buildCommand } from '../../src/cli/commands/build.ts';
import { main, usage } from '../../src/cli/main.ts';
import { makeDemoRun, quiet, readJsonFile, tempDir } from './helpers.ts';

test('usage lists the brief commands', () => {
  for (const name of ['init', 'prepare', 'ready', 'confirm', 'compile']) assert.match(usage(), new RegExp(`\\n  ${name}\\s`));
});

test('kfb init / prepare / ready / confirm / compile through the dispatcher, with their exit codes', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const run = await makeDemoRun(root, { padAcceptance: true });

  assert.equal((await quiet(() => main(['init', path.join(root, 'empty'), '--brand', 'Acme Ltd', '--prefix', 'Acme']))).value, 0);
  assert.equal((await readJsonFile(path.join(root, 'empty', 'brief.json'))).project.slug, 'acme-ltd');
  const badInit = await quiet(() => main(['init', path.join(root, 'bad'), '--brand', 'X', '--prefix', 'x']));
  assert.equal(badInit.value, 2);
  assert.match(badInit.err, /PascalCase[\s\S]*Usage: kfb init/);

  assert.equal((await quiet(() => main(['prepare', '--brief', brief, '--source', `poc-run:${run}`]))).value, 0);
  assert.equal((await quiet(() => main(['prepare', '--brief', brief]))).value, 2);
  assert.equal((await quiet(() => main(['prepare', '--brief', brief, '--source', `poc-run:${run}`, '--bogus']))).value, 2);

  const notReady = await quiet(() => main(['ready', '--brief', brief]));
  assert.equal(notReady.value, 1);
  assert.match(notReady.out, /Readiness: not-ready[\s\S]*DECIDE  \[R-08\] Content rights/);
  assert.equal((await quiet(() => main(['compile', '--brief', brief]))).value, 1);

  const confirmed = await quiet(() => main(['confirm', '--brief', brief, '--content-rights', 'confirmed', '--placeholders', 'accept', '--note', 'owner, 2026-10-20']));
  assert.equal(confirmed.value, 0);
  assert.match(confirmed.out, /Recorded: contentRights = confirmed\nRecorded: placeholders = accept/);
  assert.equal((await quiet(() => main(['confirm', '--brief', brief, '--second-channel', 'elsewhere']))).value, 2);

  const ready = await quiet(() => main(['ready', '--brief', brief, '--json']));
  assert.equal(ready.value, 0);
  assert.equal(JSON.parse(ready.out).verdict, 'ready-with-warnings');
  assert.match(await readFile(path.join(brief, 'readiness', 'READINESS.md'), 'utf8'), /Verdict: \*\*ready-with-warnings\*\*/);

  const compiled = await quiet(() => main(['compile', '--brief', brief, '--preview']));
  assert.equal(compiled.value, 0);
  assert.match(compiled.out, /Stage plan \(precompiled, readiness ready-with-warnings/);
  assert.equal((await quiet(() => main(['compile', '--brief', brief]))).value, 0);
});

test('kfb build --brief resolves to the compiled stages with the brief\'s project and confirmed scope', async (t) => {
  assert.throws(() => parseBuildArguments('build', ['--brief', 'b', '--inputs', 'i']), /not both/);
  assert.throws(() => parseBuildArguments('resume', ['C:\\w', '--brief', 'b']), /use kfb build --brief/);
  assert.equal(parseBuildArguments('build', ['--brief', 'b']).briefDir, 'b');

  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const run = await makeDemoRun(root, { padAcceptance: true });
  await quiet(() => main(['prepare', '--brief', brief, '--source', `poc-run:${run}`]));
  // Not ready: refused before anything runs (no run folder, no workspace).
  const refused = await quiet(() => buildCommand('build', ['--brief', brief, '--dry-run']));
  assert.equal(refused.value, 2);
  assert.match(refused.err, /no readiness verdict yet/);

  await quiet(() => main(['confirm', '--brief', brief, '--content-rights', 'confirmed', '--placeholders', 'accept', '--languages', 'cs-CZ', '--second-channel', 'regional']));
  await quiet(() => main(['ready', '--brief', brief]));
  const options = await resolveBriefBuildOptions({ ...parseBuildArguments('build', ['--brief', brief, '--dry-run']), briefDir: brief });
  assert.equal(options.buildResourcesPath, path.join(path.resolve(brief), 'compiled', 'stages'));
  assert.equal(options.projectName, 'Northwind');
  assert.equal(options.brand, 'Northwind Bikes');
  assert.equal(options.primaryLanguage, 'en-US');
  assert.deepEqual(options.languages, ['cs-CZ']);
  assert.equal(options.secondChannel, 'regional');
  assert.equal(options.dryRun, true);
  assert.equal('briefDir' in options, false);
  // Command-line values win over the brief's.
  const overridden = await resolveBriefBuildOptions({ ...parseBuildArguments('build', ['--brief', brief, '--project', 'Other', '--languages', 'de-DE']), briefDir: brief });
  assert.equal(overridden.projectName, 'Other');
  assert.deepEqual(overridden.languages, ['de-DE']);
});
