import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { diffValues } from '../../tools/parity/compare.ts';
import { normaliseRun, Tokeniser } from '../../tools/parity/normalise.ts';

test('paths, timestamps, stamps and ports become tokens in every spelling', () => {
  const runDir = path.join(tmpdir(), 'runs', '20261020-085830-demo');
  const tokens = new Tokeniser({ runDir, workspaceDir: null, harnessRoot: path.join(tmpdir()), exitCode: 0 });
  const json = JSON.stringify(path.join(runDir, 'evidence'));
  assert.equal(tokens.text(json), JSON.stringify(`<run>${path.sep}evidence`));
  assert.equal(tokens.text(path.join(runDir, 'evidence')), `<run>${path.sep}evidence`);
  assert.equal(tokens.text('at 2026-10-20T09:00:41.6415047+00:00 on http://localhost:57023/'), 'at <time> on http://localhost:<port>/');
  assert.equal(tokens.text('Xbyk.Demo.20261020-105755'), 'Xbyk.Demo.<stamp>');
});

test('a session is named by its work package, any other GUID is anonymous', () => {
  const tokens = new Tokeniser({ runDir: path.join(tmpdir(), 'r'), workspaceDir: null, harnessRoot: tmpdir(), exitCode: 0 });
  tokens.nameSession('655FDFC5-3633-4186-8b32-f22f1905aef9', '02.1#1');
  assert.equal(tokens.text('655fdfc5-3633-4186-8b32-f22f1905aef9 and 92c1c97e-1d7e-4e19-bb8b-5a00eb2c6b32'), '<session:02.1#1> and <guid>');
});

test('volatile keys are dropped and object keys sorted', () => {
  const tokens = new Tokeniser({ runDir: path.join(tmpdir(), 'r'), workspaceDir: null, harnessRoot: tmpdir(), exitCode: 0 });
  assert.deepEqual(tokens.value({ z: 1, at: 'x', processId: 7, seconds: 1.2, a: { finishedAt: 'y', b: 2 } }), { a: { b: 2 }, z: 1 });
});

test('concurrent work package events compare equal whatever order they landed in', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kfb-parity-'));
  try {
    const journal = (order: string[]) => [
      { event: 'stage-start', stageId: '02' },
      ...order.map((id) => ({ event: 'wp-start', stageId: '02', workPackageId: id, at: Math.random() })),
      { event: 'gate', stageId: '02', gate: 'static' },
    ].map((e) => JSON.stringify(e)).join('\n');
    const record = async (order: string[], name: string) => {
      const runDir = path.join(root, name);
      await mkdir(runDir);
      await writeFile(path.join(runDir, 'run-journal.jsonl'), journal(order));
      return normaliseRun({ runDir, workspaceDir: null, harnessRoot: root, exitCode: 0 });
    };
    const a = await record(['02.4-1', '02.4-2', '02.4-3'], 'a');
    const b = await record(['02.4-3', '02.4-1', '02.4-2'], 'b');
    assert.deepEqual(diffValues(a, b), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a text difference points at the first differing line', () => {
  assert.deepEqual(diffValues({ t: 'a\nb\nc' }, { t: 'a\nB\nc' }), [{ path: '$.t (line 2)', expected: 'b', actual: 'B' }]);
  assert.deepEqual(diffValues([1, 2], [1]), [{ path: '$[1]', expected: 2, actual: undefined }]);
});
