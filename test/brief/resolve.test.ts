// kfb resolve: settles a conflict prepare recorded, records who and when, and clears readiness R-11; prepare and
// compile --json print their documented summary objects.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { prepareBrief } from '../../src/brief/adapters/index.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { alternateOf, pickOption, resolveConflict, ResolveRefused, type Conflict } from '../../src/brief/resolve.ts';
import { main } from '../../src/cli/main.ts';
import { salesProject, writeText } from './adapters/helpers.ts';
import { makeDemoRun, quiet, readJsonFile, tempDir, writeJsonFile } from './helpers.ts';

const CONFLICTS = path.join('readiness', 'CONFLICTS.json');

/** sales-cli then markdown with a different /about/ copy: prepare records an unresolved copy conflict (a tie). */
async function briefWithCopyConflict(t: Parameters<typeof tempDir>[0]): Promise<{ brief: string; conflict: Conflict }> {
  const { root, project } = await salesProject(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `sales-cli:${project}` });
  const notes = path.join(root, 'pages');
  await writeText(path.join(notes, 'about.md'), '---\nrouteKey: about\npath: /about/\narchetype: content\ntitle: About Northwind\n---\n# About Northwind\n\nRewritten by the owner.\n');
  await prepareBrief(brief, { source: `markdown:${notes}` });
  const conflict = (await readJsonFile(path.join(brief, CONFLICTS))).conflicts.find((c: Conflict) => /copy of about/.test(c.topic));
  assert.equal(conflict.resolved, false);
  return { brief, conflict };
}

test('pickOption: a number, the exact text, or a source id named as a whole token', () => {
  const conflict: Conflict = { id: 'C-01', topic: 't', resolved: false, options: ['keep "A" from markdown (deterministic, high)', 'take "B" from markdown-2 (deterministic, high)'] };
  assert.equal(pickOption(conflict, '2'), 1);
  assert.equal(pickOption(conflict, 'take "B" from markdown-2 (deterministic, high)'), 1);
  assert.equal(pickOption(conflict, 'markdown'), 0);
  assert.equal(pickOption(conflict, 'markdown-2'), 1);
  assert.throws(() => pickOption(conflict, '3'), /options 1-2/);
  assert.throws(() => pickOption(conflict, 'figma'), /not an option of C-01[\s\S]*1\. keep/);
  assert.throws(() => pickOption({ ...conflict, options: ['from x', 'also from x'] }, 'x'), /names several options/);
  assert.throws(() => pickOption({ id: 'C-02', topic: 't', resolved: false }, '1'), /lists no options/);
  assert.deepEqual(alternateOf({ id: 'C', topic: 't', resolved: false, where: 'content/pages/about/en-US.md; the other copy is sources/markdown/alternates/content/pages/about/en-US.md' }),
    { file: 'content/pages/about/en-US.md', alternate: 'sources/markdown/alternates/content/pages/about/en-US.md' });
});

test('keeping the other copy swaps it into the brief, records who and when, and R-11 stops blocking', async (t) => {
  const { brief, conflict } = await briefWithCopyConflict(t);
  const before = await runReadiness(brief);
  assert.ok(before.report.findings.some((f) => f.check === 'R-11' && f.group === 'decide' && f.message.includes(conflict.id)));
  assert.match(before.report.findings.find((f) => f.check === 'R-11' && f.group === 'decide')!.answer ?? '', /kfb resolve --brief <dir> --conflict C-\d+ --keep/);

  const run = await quiet(() => main(['resolve', '--brief', brief, '--conflict', conflict.id, '--keep', 'markdown', '--note', 'owner, 2026-10-22', '--by', 'owner via agent', '--json']));
  assert.equal(run.value, 0, run.err);
  const out = JSON.parse(run.out);
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.kind, 'kfb-resolve');
  assert.equal(out.exitCode, 0);
  assert.equal(out.error, null);
  assert.equal(out.conflictId, conflict.id);
  assert.equal(out.kept.index, 2);
  assert.equal(out.applied.action, 'swapped-alternate');
  assert.equal(out.resolvedBy, 'owner via agent');
  assert.match(out.next, /^kfb ready --brief /);
  assert.match(await readFile(path.join(brief, 'content', 'pages', 'about', 'en-US.md'), 'utf8'), /Rewritten by the owner/);
  assert.match(await readFile(path.join(brief, 'sources', 'markdown', 'alternates', 'content', 'pages', 'about', 'en-US.md'), 'utf8'), /founded in 2019/);

  const saved = (await readJsonFile(path.join(brief, CONFLICTS))).conflicts.find((c: Conflict) => c.id === conflict.id);
  assert.equal(saved.resolved, true);
  assert.equal(saved.kept, 2);
  assert.equal(saved.resolvedBy, 'owner via agent');
  assert.equal(saved.note, 'owner, 2026-10-22');
  assert.ok(!Number.isNaN(Date.parse(saved.resolvedAt)));
  assert.match(saved.resolution, /^kept option 2: take the markdown copy from markdown \(deterministic, high\) \(owner, 2026-10-22\)$/);

  const after = await runReadiness(brief);
  assert.ok(!after.report.findings.some((f) => f.check === 'R-11' && f.group === 'decide'));
  assert.ok(after.report.findings.some((f) => f.check === 'R-11' && f.severity === 'info' && f.message.includes(conflict.id)));

  // Already resolved: refused, exit 1.
  const again = await quiet(() => main(['resolve', '--brief', brief, '--conflict', conflict.id, '--keep', '1', '--json']));
  assert.equal(again.value, 1);
  assert.match(JSON.parse(again.out).error, /^refused: conflict C-\d+ is already resolved/);
});

test('a value kfb resolve cannot apply needs --edited; option 1 needs no edit; unknown ids are usage errors', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root, { padAcceptance: true })}` });
  await writeJsonFile(path.join(brief, CONFLICTS), {
    schemaVersion: 1,
    conflicts: [
      { id: 'C-01', topic: 'route "about" title: the brief and the markdown source disagree', where: 'sitemap/routes.json', options: ['keep "About" from sales-cli (deterministic, high)', 'take "About us" from markdown (deterministic, high)'], resolved: false },
      { id: 'C-02', topic: 'project brand', where: 'brief.json project', options: ["keep 'Acme'", "use 'Acme Ltd'"], resolved: false },
    ],
  });

  const refused = await quiet(() => main(['resolve', '--brief', brief, '--conflict', 'C-01', '--keep', 'markdown']));
  assert.equal(refused.value, 1);
  assert.match(refused.err, /refused: keeping "take "About us" from markdown[\s\S]*sitemap\/routes\.json[\s\S]*--edited/);
  const edited = await resolveConflict(brief, { conflictId: 'c-01', keep: 'markdown', edited: true, now: new Date('2026-10-22T09:00:00Z') });
  assert.deepEqual(edited.applied, { action: 'edited-by-caller' });
  assert.equal(edited.resolvedAt, '2026-10-22T09:00:00.000Z');
  assert.match(edited.resolvedBy, / via kfb resolve$/);
  assert.deepEqual(edited.unresolved, ['C-02']);

  const human = await quiet(() => main(['resolve', '--brief', brief, '--conflict', 'C-02', '--keep', '1']));
  assert.equal(human.value, 0);
  assert.match(human.out, /Resolved C-02 \(project brand\): kept option 1: keep 'Acme'[\s\S]*0 unresolved conflict\(s\) left/);

  const unknown = await quiet(() => main(['resolve', '--brief', brief, '--conflict', 'C-09', '--keep', '1', '--json']));
  assert.equal(unknown.value, 2);
  assert.match(JSON.parse(unknown.out).error, /no conflict 'C-09'.*have C-01, C-02/);
  assert.equal((await quiet(() => main(['resolve', '--brief', brief, '--conflict', 'C-01']))).value, 2);
  await assert.rejects(resolveConflict(brief, { conflictId: 'C-01', keep: '1' }), ResolveRefused);
});

test('prepare --json and compile --json print one summary object; errors keep the shape', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const run = await makeDemoRun(root, { padAcceptance: true });

  const prepared = await quiet(() => main(['prepare', '--brief', brief, '--source', `poc-run:${run}`, '--json']));
  assert.equal(prepared.value, 0, prepared.err);
  const p = JSON.parse(prepared.out);
  assert.equal(p.kind, 'kfb-prepare');
  assert.equal(p.exitCode, 0);
  assert.equal(p.sources.length, 1);
  assert.equal(p.sources[0].kind, 'poc-run');
  assert.equal(p.sources[0].created, true);
  assert.deepEqual(p.sources[0].stages.map((s: { stageId: string }) => s.stageId), ['02-brochure_site']);
  assert.match(p.next, /^kfb ready --brief /);

  const badSource = await quiet(() => main(['prepare', '--brief', brief, '--source', 'figma:x', '--json']));
  assert.equal(badSource.value, 2);
  const bad = JSON.parse(badSource.out);
  assert.equal(bad.kind, 'kfb-prepare');
  assert.deepEqual(bad.sources, []);
  assert.match(bad.error, /unknown source kind 'figma'/);

  const refused = await quiet(() => main(['compile', '--brief', brief, '--json']));
  assert.equal(refused.value, 1);
  const r = JSON.parse(refused.out);
  assert.equal(r.kind, 'kfb-compile');
  assert.match(r.error, /^refused: /);

  await quiet(() => main(['confirm', '--brief', brief, '--placeholders', 'accept']));
  await quiet(() => main(['ready', '--brief', brief]));
  const compiled = await quiet(() => main(['compile', '--brief', brief, '--json']));
  assert.equal(compiled.value, 0, compiled.err);
  const c = JSON.parse(compiled.out);
  assert.equal(c.schemaVersion, 1);
  assert.equal(c.kind, 'kfb-compile');
  assert.equal(c.mode, 'precompiled');
  assert.equal(c.written, true);
  assert.equal(c.verdict, 'ready-with-warnings');
  assert.deepEqual(c.stages.map((s: { stageId: string }) => s.stageId), ['02-brochure_site']);
  assert.equal(c.compiledRecord, path.join(path.resolve(brief), 'compiled', 'COMPILED.json'));
  assert.match(c.next, /^kfb build --brief /);
  const preview = JSON.parse((await quiet(() => main(['compile', '--brief', brief, '--preview', '--json']))).out);
  assert.equal(preview.written, false);
  assert.equal(preview.next, null);
});
