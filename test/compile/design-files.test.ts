import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { LoadedBrief } from '../../src/brief/load.ts';
import { repairDesignFiles } from '../../src/compile/compile.ts';
import type { StageSpec } from '../../src/spec/validate.ts';

test('designFiles the spec writer got wrong are replaced by the brief\'s reference, or dropped', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-design-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const html = path.join(dir, 'build_resources', 'html_design');
  await mkdir(path.join(html, 'design'), { recursive: true });
  for (const name of ['home.html', 'blog-listing.html', 'post.html']) await writeFile(path.join(html, 'design', name), '<html></html>');
  const brief = { archetypes: { schemaVersion: 1, archetypes: [
    { id: 'home', status: 'captured-unverified', reference: 'home.html', _prov: { source: 's', method: 'agentic', confidence: 'medium' } },
    { id: 'listing', status: 'captured-unverified', reference: 'blog-listing.html', _prov: { source: 's', method: 'agentic', confidence: 'medium' } },
  ] } } as unknown as LoadedBrief;
  const spec = { designFiles: [
    { archetype: 'home', file: 'html_design/home.html' },
    { archetype: 'listing', file: 'html_design/blog.html' },
    { archetype: 'article', file: 'design/post.html' },
    { archetype: 'event', file: 'html_design/events.html' },
  ] } as unknown as StageSpec;
  const warnings: string[] = [];
  assert.equal(repairDesignFiles(spec, html, brief, '02-brochure_site', warnings), true);
  assert.deepEqual(spec.designFiles, [
    { archetype: 'home', file: 'design/home.html' },
    { archetype: 'listing', file: 'design/blog-listing.html' },
    { archetype: 'article', file: 'design/post.html' },
  ]);
  assert.equal(warnings.length, 3);
  assert.match(warnings[2], /"event".*dropped/);
  assert.equal(repairDesignFiles(spec, html, brief, '02-brochure_site', []), false, 'a correct list is left alone');
});
