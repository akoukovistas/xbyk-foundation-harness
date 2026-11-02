import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { linkProblemsOf, referencesOf, run, runSummaryOf } from '../../src/gates/builtin/migration.ts';
import type { GateContext } from '../../src/pipeline/contracts.ts';

test('the migrator summary is its last JSON line with the four counts', () => {
  assert.deepEqual(runSummaryOf('starting\n{"progress":1}\n{"created":3,"updated":0,"unchanged":5,"failed":1}\n'), { created: 3, updated: 0, unchanged: 5, failed: 1 });
  assert.equal(runSummaryOf('{"created":3}\nno summary'), null);
});

test('links: a source-host link to a page the build serves and a source-host image are problems; an off-site link is not', () => {
  const html = `<a href="https://www.acme.test/About">a</a> <a href='https://www.acme.test/not-migrated'>b</a>
    <img src="https://www.acme.test/getmedia/1/x.png"> <a href="/pricing?x=1">c</a> <a href="https://docs.acme.test/">d</a> <a href="mailto:x@y">e</a>`;
  assert.equal(referencesOf(html).length, 6);
  const result = linkProblemsOf(html, 'http://localhost:5000/', 'http://localhost:5000', new Set(['www.acme.test']), new Set(['/about', '/']));
  assert.deepEqual(result.problems, [
    { kind: 'source-link', page: 'http://localhost:5000/', target: 'https://www.acme.test/About' },
    { kind: 'source-asset', page: 'http://localhost:5000/', target: 'https://www.acme.test/getmedia/1/x.png' },
  ]);
  assert.deepEqual(result.internal, ['/pricing']);
});

test('no migrator is a blocker, before the site is started', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-migration-gate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const specPath = path.join(dir, 'spec.json');
  await writeFile(specPath, JSON.stringify({ migration: { index: 'migration/MIGRATION.json' }, acceptance: [{ id: 'A-08-01', gate: 'migration', check: 'migrated()==2' }] }), 'utf8');
  const context = { workspacePath: dir, stageId: '08-migration', specPath, logPath: path.join(dir, 'gate.log'), outPath: path.join(dir, 'gate.json') } as unknown as GateContext;
  const result = await run(context);
  assert.equal(result.passed, false);
  assert.equal(result.findings[0].requirement, 'A-08-01');
  assert.match(result.findings[0].evidence, /tools[\\/]migrate[\\/]run\.mjs does not exist/);
  assert.ok((await readFile(context.outPath, 'utf8')).length > 0);
});
