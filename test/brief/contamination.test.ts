// The exemplar contamination check: a spec carrying the benchmark's strings copied it, unless the customer's own inputs
// carry them too (a site set in Manrope may name Manrope).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { checkContamination } from '../../src/brief/readiness/stage-checks.ts';
import type { StageSpec } from '../../src/spec/validate.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function stage(designCss: string | null): Promise<string> {
  const resources = await mkdtemp(path.join(tmpdir(), 'kfb-contamination-'));
  dirs.push(resources);
  await mkdir(path.join(resources, 'content_model'), { recursive: true });
  await writeFile(path.join(resources, 'content_model', 'presentation.md'), '| Other | Manrope, weights 400 to 700 |\n');
  if (designCss !== null) {
    await mkdir(path.join(resources, 'html_design', 'design', 'css'), { recursive: true });
    await writeFile(path.join(resources, 'html_design', 'design', 'css', 'site.css'), designCss);
  }
  return resources;
}

const spec = { brand: 'Example Insiders', prefix: 'ExampleInsiders', contentModelDocs: ['presentation.md'] } as unknown as StageSpec;

describe('checkContamination', () => {
  it('fails a spec that names an exemplar string the customer never had', async () => {
    const check = await checkContamination(spec, await stage('body{font-family:Inter,sans-serif}'));
    assert.ok(check.findings.length > 0);
    assert.match(JSON.stringify(check), /Manrope/);
  });

  it('passes it when the stage’s own captured design uses that string', async () => {
    const check = await checkContamination(spec, await stage('.font-manrope{font-family:__Manrope_d2dc74,__Manrope_Fallback_d2dc74}'));
    assert.deepEqual(check.findings, [], JSON.stringify(check));
    assert.match(check.notes.join(' '), /not counted.*Manrope/);
  });
});
