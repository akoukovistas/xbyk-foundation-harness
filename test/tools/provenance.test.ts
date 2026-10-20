import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { findDrift, hashContent, readLedger, type Provenance } from '../../tools/provenance.ts';

test('a CRLF and an LF checkout of the same text hash the same', () => {
  assert.equal(hashContent(Buffer.from('a\r\nb\r\n')), hashContent(Buffer.from('a\nb\n')));
});

test('binary content is hashed byte for byte', () => {
  assert.notEqual(hashContent(Buffer.from([0, 13, 10])), hashContent(Buffer.from([0, 10])));
});

test('every pinned file in the repository matches the ledger', async () => {
  assert.deepEqual(await findDrift(await readLedger()), []);
});

test('a changed or missing pinned file is reported; an unpinned one is not', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kfb-prov-'));
  try {
    await writeFile(path.join(root, 'kept.md'), 'same\n');
    await writeFile(path.join(root, 'changed.md'), 'edited\n');
    await writeFile(path.join(root, 'loose.md'), 'edited\n');
    const entry = (text: string, pinned = true) =>
      ({ source: 'poc', from: 'x', sha256: hashContent(Buffer.from(text)), pinned });
    const ledger: Provenance = {
      schemaVersion: 1,
      sources: { poc: { repo: 'r', commit: 'c' } },
      files: {
        'kept.md': entry('same\n'),
        'changed.md': entry('original\n'),
        'gone.md': entry('x'),
        'loose.md': entry('original\n', false),
      },
    };
    assert.deepEqual(await findDrift(ledger, root), [
      { path: 'changed.md', problem: 'changed' },
      { path: 'gone.md', problem: 'missing' },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
