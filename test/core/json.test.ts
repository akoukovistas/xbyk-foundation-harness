// Read-JsonFile / Write-JsonFile / ConvertTo-Json semantics. Expected values were produced by PowerShell 7.6 with the
// POC baseline's utils.psm1.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  dotnetDouble, getPropertyValue, JsonDouble, parseJson, psEquals, psInt, psString, psTruthy, readJsonFile, toPsJson, writeJsonFile,
} from '../../src/core/json.ts';

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kfb-json-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('Read-JsonFile', () => {
  it('returns null for a missing or blank file and ignores a BOM', async () => {
    const file = path.join(dir, 'r.json');
    assert.equal(await readJsonFile(path.join(dir, 'missing.json')), null);
    await writeFile(file, ' \r\n', 'utf8');
    assert.equal(await readJsonFile(file), null);
    await writeFile(file, '\uFEFF{"a":1}', 'utf8');
    assert.deepEqual(await readJsonFile(file), { a: 1 });
  });

  it('enumerates a top-level array as the pipeline does', async () => {
    const file = path.join(dir, 'a.json');
    const read = async (text: string) => {
      await writeFile(file, text, 'utf8');
      return readJsonFile(file);
    };
    assert.equal(await read('[]'), null);
    assert.equal(await read('[1]'), 1);
    assert.deepEqual(await read('[1,2]'), [1, 2]);
    assert.deepEqual(await read('[[1,2]]'), [1, 2]);
    assert.equal(await read('null'), null);
  });
});

describe('Write-JsonFile and ConvertTo-Json', () => {
  it('writes indented JSON with a trailing newline and no BOM, creating the folder', async () => {
    const file = path.join(dir, 'deep', 'w.json');
    assert.equal(await writeJsonFile(file, { a: [1], b: {} }, { eol: '\r\n' }), file);
    assert.equal(await readFile(file, 'utf8'), '{\r\n  "a": [\r\n    1\r\n  ],\r\n  "b": {}\r\n}\r\n');
  });

  it('unrolls a top-level array like the pipeline', async () => {
    const file = path.join(dir, 'u.json');
    await writeJsonFile(file, [], { eol: '\n' });
    assert.equal(await readFile(file, 'utf8'), 'null\n');
    await writeJsonFile(file, [{ x: 1 }], { eol: '\n' });
    assert.equal(await readFile(file, 'utf8'), '{\n  "x": 1\n}\n');
  });

  it('escapes and formats numbers as Newtonsoft does', () => {
    assert.equal(toPsJson('x\u2028y\u0085<>&\'\u001b\u007fé"\\\t', { compress: true }), '"x\\u2028y\\u0085<>&\'\\u001b\u007fé\\"\\\\\\t"');
    const values = [1e15, 1e16, 1e17, 9.9e16, 0.0001, 0.00001, 1.5e-7, 123456.789, 5e-324, 1.7976931348623157e308, 1.23e20, 0.5];
    assert.deepEqual(values.map((v) => toPsJson(new JsonDouble(v))), [
      '1000000000000000.0', '10000000000000000.0', '1E+17', '99000000000000000.0', '0.0001', '1E-05', '1.5E-07', '123456.789', '5E-324',
      '1.7976931348623157E+308', '1.23E+20', '0.5',
    ]);
    assert.equal(toPsJson(new JsonDouble(-0)), '-0.0');
    assert.equal(toPsJson(Number.POSITIVE_INFINITY), '"Infinity"');
  });

  it('round-trips doubles, big integers and integers when numbers are preserved', () => {
    const text = '{"a":1.0,"b":1e2,"c":-0.0,"d":10000000000000000000000,"e":3,"f":0.25}';
    assert.equal(toPsJson(parseJson(text, { preserveNumbers: true }), { compress: true }), '{"a":1.0,"b":100.0,"c":-0.0,"d":10000000000000000000000,"e":3,"f":0.25}');
    assert.equal(toPsJson(parseJson(text), { compress: true }), '{"a":1,"b":100,"c":0,"d":1E+22,"e":3,"f":0.25}');
  });
});

describe('PowerShell value semantics', () => {
  it('casts to string, int and bool as PowerShell does', () => {
    assert.equal(psString(true), 'True');
    assert.equal(psString(['a', 1, null, false]), 'a 1  False');
    assert.equal(psString(new JsonDouble(52)), '52');
    assert.equal(dotnetDouble(1e-5), '1E-05');
    assert.deepEqual([2.5, 3.5, -2.5, '7', null, true].map(psInt), [2, 4, -2, 7, 0, 1]);
    assert.deepEqual([[], [0], [1, 0], {}, '', '0', 0].map(psTruthy), [false, false, true, true, false, true, false]);
    assert.equal(psEquals('Primary', 'primary'), true);
    assert.equal(psEquals(null, 'x'), false);
  });

  it('reads dotted properties with a fallback, exact keys by default', () => {
    const value = { a: { b: [1, 2] }, c: null, D: 'x' };
    assert.deepEqual(getPropertyValue(value, 'a.b'), [1, 2]);
    assert.equal(getPropertyValue(value, 'a.b.Count'), 2);
    assert.equal(getPropertyValue(value, 'c', 'fallback'), 'fallback');
    assert.equal(getPropertyValue(value, 'a.x.y', 'fallback'), 'fallback');
    assert.equal(getPropertyValue(value, 'd'), null);
    assert.equal(getPropertyValue(value, 'd', null, { ignoreCase: true }), 'x');
  });
});
