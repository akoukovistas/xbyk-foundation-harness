import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { specDisabledReason } from '../../src/pipeline/pipeline.ts';

// After a failed stage the pipeline refuses the next one; a stage its compiled spec turns off is reported as skipped
// with the spec's reason instead of blocked (a disabled stage 04 read as "blocked" in a run that never enabled it).
test('a disabled compiled spec gives its reason; an enabled or missing one gives none', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kfb-disabled-'));
  try {
    assert.equal(await specDisabledReason(null), null);
    assert.equal(await specDisabledReason(dir), null);
    await writeFile(path.join(dir, 'stage-spec.json'), JSON.stringify({ enabled: true }));
    assert.equal(await specDisabledReason(dir), null);
    await writeFile(path.join(dir, 'stage-spec.json'), JSON.stringify({ enabled: false, disabledReason: 'One channel only.' }));
    assert.equal(await specDisabledReason(dir), 'One channel only.');
    await writeFile(path.join(dir, 'stage-spec.json'), JSON.stringify({ enabled: false }));
    assert.equal(await specDisabledReason(dir), 'the spec says enabled:false');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
