import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { getJournalEvents, getJournalPath, roundTripTimestamp, writeJournalEvent } from '../../src/core/journal.ts';

const JOURNAL_MODULE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'core', 'journal.ts');

let runPath: string;
beforeEach(async () => {
  runPath = await mkdtemp(path.join(tmpdir(), 'kfb-journal-'));
});
afterEach(async () => {
  await rm(runPath, { recursive: true, force: true });
});

test('appends one JSON line per event', () => {
  writeJournalEvent(runPath, 'run-start', { data: { runId: 'r1' } });
  writeJournalEvent(runPath, 'stage-start', { stageId: '02-brochure_site' });
  assert.equal(getJournalEvents(runPath).length, 2);
});

test('filters by event type and stage', () => {
  writeJournalEvent(runPath, 'stage-start', { stageId: '02-brochure_site' });
  writeJournalEvent(runPath, 'stage-start', { stageId: '03-localization' });
  const filtered = getJournalEvents(runPath, { event: 'stage-start', stageId: '03-localization' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].stageId, '03-localization');
});

test('returns nothing for a run folder with no journal', () => {
  assert.deepEqual(getJournalEvents(path.join(tmpdir(), 'no-such-run')), []);
});

test('writes the POC line shape: fixed keys first, "" for an absent stage, payload after in order', async () => {
  const record = writeJournalEvent(runPath, 'gate', { stageId: '02-brochure_site', data: { blockerCount: 0, gate: 'mcp', passed: true } });
  const line = (await readFile(getJournalPath(runPath), 'utf8')).trimEnd();
  assert.equal(line, JSON.stringify(record));
  assert.deepEqual(Object.keys(JSON.parse(line)), ['at', 'event', 'stageId', 'workPackageId', 'processId', 'blockerCount', 'gate', 'passed']);
  assert.match(record.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}\+00:00$/);
  assert.equal(record.workPackageId, '');
  assert.equal(record.processId, process.pid);
  assert.equal(roundTripTimestamp(new Date('2026-10-20T08:57:10.319Z')), '2026-10-20T08:57:10.3190000+00:00');
});

test('skips an unparsable line and keeps reading', async () => {
  writeJournalEvent(runPath, 'run-start');
  await writeFile(getJournalPath(runPath), '{"event":"run-sta\n', { flag: 'a' });
  writeJournalEvent(runPath, 'run-end');
  const skipped: string[] = [];
  const events = getJournalEvents(runPath, { onUnparsable: (line) => skipped.push(line) });
  assert.deepEqual(events.map((e) => e.event), ['run-start', 'run-end']);
  assert.equal(skipped.length, 1);
});

test('finds a fix an earlier run of the stage started (wp-start filtered by stage)', () => {
  // Ported from the POC's "Fix passes after an interrupted fix" journal half: eventsite 04.
  writeJournalEvent(runPath, 'wp-start', { stageId: '04-multi_channel', workPackageId: 'fix1' });
  writeJournalEvent(runPath, 'wp-start', { stageId: '02-brochure_site', workPackageId: 'fix1' });
  const fixes = (stageId: string) => getJournalEvents(runPath, { event: 'wp-start', stageId }).filter((e) => e.workPackageId.startsWith('fix'));
  assert.equal(fixes('04-multi_channel').length, 1);
  assert.equal(fixes('05-integrations').length, 0);
});

test('journals a revision', () => {
  writeJournalEvent(runPath, 'revise', { stageId: '04-multi_channel', data: { brief: 'REVISION-BRIEF.md' } });
  assert.equal(getJournalEvents(runPath, { event: 'revise' }).length, 1);
});

test('loses no line when two processes append at the same time', async () => {
  // The POC lost 02.2's wp-start on 2026-09-12 to concurrent writers; one O_APPEND write per line cannot interleave.
  const writer = path.join(runPath, 'writer.mjs');
  await writeFile(
    writer,
    [
      `const { writeJournalEvent } = await import(${JSON.stringify(pathToFileURL(JOURNAL_MODULE).href)});`,
      'const [runPath, count, tag] = process.argv.slice(2);',
      "for (let n = 1; n <= Number(count); n++) writeJournalEvent(runPath, 'gate', { stageId: tag, data: { n, pad: 'x'.repeat(2000) } });",
    ].join('\n'),
  );
  const run = (tag: string) =>
    new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [writer, runPath, '300', tag], { stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', resolve);
    });
  assert.deepEqual(await Promise.all([run('A'), run('B')]), [0, 0]);

  const lines = (await readFile(getJournalPath(runPath), 'utf8')).split('\n').filter(Boolean);
  assert.equal(lines.length, 600);
  const events = lines.map((line) => JSON.parse(line));
  assert.equal(events.filter((e) => e.stageId === 'A').length, 300);
  assert.equal(events.filter((e) => e.stageId === 'B').length, 300);
});
