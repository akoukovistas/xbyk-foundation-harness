import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { EXIT, main, usage } from '../../src/cli/main.ts';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../../bin/kfb.mjs', import.meta.url));

test('the bin shim prints the package version', async () => {
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const { stdout } = await run(process.execPath, [BIN, '--version']);
  assert.equal(stdout.trim(), version);
});

test('an unknown command is a harness error, not a red stage', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await main(['no-such-command']), EXIT.harnessError);
  } finally {
    console.error = original;
  }
});

test('usage lists every command with its summary', () => {
  assert.match(usage(), /version\s+Print the kfb version/);
});
