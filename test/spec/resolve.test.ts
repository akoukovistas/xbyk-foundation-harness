// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'Resolve-StageSpec'.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { writeJsonFile } from '../../src/core/json.ts';
import { resolveStageSpec } from '../../src/spec/resolve.ts';
import { northwindSpec } from './northwind-spec.ts';

describe('Resolve-StageSpec', () => {
  let workPath = '';
  let specPath = '';

  beforeEach(async () => {
    workPath = await mkdtemp(path.join(os.tmpdir(), 'resolve-'));
    specPath = path.join(workPath, 'stage-spec.json');
    await writeJsonFile(specPath, northwindSpec());
  });

  afterEach(async () => {
    await rm(workPath, { recursive: true, force: true });
  });

  it('fills the channel origin from the reserved port and writes the run block', async () => {
    const outPath = path.join(workPath, 'stage-spec.resolved.json');
    const resolved = await resolveStageSpec({
      specPath,
      originByPortRole: { primary: 'http://localhost:5000', secondary: 'http://localhost:5001' },
      run: { runId: 'r1', workspacePath: 'C:\\ws', projectName: 'Northwind', database: 'db' },
      outputPath: outPath,
    });
    const channels = resolved.channels as Record<string, unknown>[];
    assert.equal(channels[0].origin, 'http://localhost:5000');
    assert.equal((resolved.run as Record<string, unknown>).runId, 'r1');
    const written = JSON.parse(await readFile(outPath, 'utf8')) as { channels: { origin: string }[] };
    assert.equal(written.channels[0].origin, 'http://localhost:5000');
  });

  it('refuses a channel whose portRole the workspace never reserved', async () => {
    await assert.rejects(
      resolveStageSpec({ specPath, originByPortRole: { secondary: 'http://localhost:5001' }, run: { runId: 'r1' }, outputPath: path.join(workPath, 'out.json') }),
      /portRole/,
    );
  });

  // Port-specific.
  it('matches port roles without regard to case and keeps a double written as 1.0', async () => {
    await writeFile(specPath, '\uFEFF{ "ratio": 1.0, "channels": [ { "codeName": "A", "portRole": "Primary" } ] }', 'utf8');
    const outPath = path.join(workPath, 'out.json');
    await resolveStageSpec({ specPath, originByPortRole: { primary: 'http://localhost:1' }, run: {}, outputPath: outPath, eol: '\n' });
    assert.equal(
      await readFile(outPath, 'utf8'),
      '{\n  "ratio": 1.0,\n  "channels": [\n    {\n      "codeName": "A",\n      "portRole": "Primary",\n      "origin": "http://localhost:1"\n    }\n  ],\n  "run": {}\n}\n',
    );
  });

  it('refuses a missing, empty or channel-less spec', async () => {
    const outputPath = path.join(workPath, 'out.json');
    await assert.rejects(resolveStageSpec({ specPath: path.join(workPath, 'nope.json'), originByPortRole: {}, run: {}, outputPath }), /not found/);
    await writeFile(specPath, '  ', 'utf8');
    await assert.rejects(resolveStageSpec({ specPath, originByPortRole: {}, run: {}, outputPath }), /empty or unreadable/);
    await writeFile(specPath, '{"a":1}', 'utf8');
    await assert.rejects(resolveStageSpec({ specPath, originByPortRole: {}, run: {}, outputPath }), /has no channels/);
  });
});
