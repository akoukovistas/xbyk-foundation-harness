// The POC's utils.psm1 helpers have no unit tests of their own; these pin the ported behaviour, with expected values
// taken from PowerShell 7.6 on the POC baseline.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  compareText, convertToSlug, dotnetTrim, getAttemptArtifactFileName, getTailText, getTruncatedText, newRunId, sortUniqueText, splitLines,
} from '../../src/core/text.ts';

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kfb-text-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ConvertTo-Slug and New-RunId', () => {
  it('lowercases and hyphenates as the POC does, including its .NET casing corners', () => {
    assert.equal(convertToSlug('  Northwind Bikes!  '), 'northwind-bikes');
    assert.equal(convertToSlug('Café_Ölé--2024'), 'caf-l-2024');
    // PowerShell: 'Kſİ Ä_b--C' -> 'k-İ-b-c' (the Kelvin sign lowercases to k; U+0130 survives as a letter).
    assert.equal(convertToSlug('Kſİ Ä_b--C'), 'k-İ-b-c');
  });

  it('stamps a run id in UTC', () => {
    assert.equal(newRunId('Demo Site', new Date(Date.UTC(2026, 9, 20, 7, 5, 9))), '20261020-070509-demo-site');
  });
});

describe('Get-TruncatedText', () => {
  it('marks text cut at the maximum length and passes short or empty text through', () => {
    assert.equal(getTruncatedText('abcdef', 3), 'abc\n[... truncated at 3 characters]');
    assert.equal(getTruncatedText('abc', 3), 'abc');
    assert.equal(getTruncatedText('', 3), '');
    assert.equal(getTruncatedText(null, 3), null);
  });
});

describe('Get-TailText', () => {
  it('returns the last lines that are not Node colour warnings or blank', async () => {
    const file = path.join(dir, 'e2e.log');
    await writeFile(file, [
      'one', 'two', "(node:1) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.",
      '  (Use `node --trace-warnings ...` to show where the warning was created)', '   ', 'three\rfour', 'five', '',
    ].join('\r\n'), 'utf8');
    assert.equal(await getTailText(file, 3), 'three\nfour\nfive');
    assert.equal(await getTailText(path.join(dir, 'missing.log')), '');
  });

  it('splits lines as Get-Content does', () => {
    assert.deepEqual(splitLines('a\r\nb\rc\n'), ['a', 'b', 'c']);
    assert.deepEqual(splitLines(''), []);
  });
});

describe('Get-AttemptArtifactFileName', () => {
  it('names a per-attempt artifact and refuses an unknown kind', () => {
    assert.equal(getAttemptArtifactFileName('judge-verdict', 2), 'judge-verdict-2.json');
    assert.equal(getAttemptArtifactFileName('Run-Result', 1), 'Run-Result-1.json');
    assert.throws(() => getAttemptArtifactFileName('verdict', 1), /does not belong to the set/);
  });
});

describe('.NET string semantics', () => {
  it('trims .NET whitespace, which includes NEL but not the BOM', () => {
    assert.equal(dotnetTrim('\u0085 x 　'), 'x');
    assert.equal(dotnetTrim('﻿x'), '﻿x');
  });

  it('sorts like Sort-Object: culture order, case ignored, stable, nulls dropped', () => {
    const input = ['about-us', 'aboutus', 'about', 'Zeta', 'zeta', 'éclair', 'eclair', '_x', 'x1', 'x10', 'x2', 'a.b', 'a_b', 'ab', 'News', 'news'];
    assert.equal([...input].sort(compareText).join(' '), '_x a_b a.b ab about about-us aboutus eclair éclair News news x1 x10 x2 Zeta zeta');
    assert.deepEqual(sortUniqueText(['b', null, 'A', 'a', 'B']), ['A', 'b']);
  });
});
