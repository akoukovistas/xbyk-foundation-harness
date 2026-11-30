// Preflight: the design comparer's Playwright and its Chromium (POC #11). A fake vendor/design-validation stands in, so
// the checks are proven without touching the real browser install.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { checkDesignValidation, feedbackMcpCheck } from '../../src/pipeline/environment.ts';

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

/** A harness root whose vendor/design-validation has a Playwright that reports `executable` as Chromium's path. */
async function harness(executable: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'kfb-env-'));
  roots.push(root);
  const vendor = path.join(root, 'vendor', 'design-validation');
  await mkdir(vendor, { recursive: true });
  await writeFile(path.join(vendor, 'package.json'), JSON.stringify({ name: 'design-validation-scripts', private: true, type: 'module' }));
  if (executable !== null) {
    const playwright = path.join(vendor, 'node_modules', 'playwright');
    await mkdir(playwright, { recursive: true });
    await writeFile(path.join(playwright, 'package.json'), JSON.stringify({ name: 'playwright', version: '1.61.1', main: 'index.js' }));
    await writeFile(path.join(playwright, 'index.js'), `exports.chromium = { executablePath: () => ${JSON.stringify(executable)} };\n`);
  }
  return root;
}

describe('checkDesignValidation (preflight)', () => {
  it('blocks when the comparer has no Playwright, naming the install and browser commands', async () => {
    const checks = await checkDesignValidation(await harness(null));
    assert.equal(checks.length, 1);
    assert.equal(checks[0].status, 'blocker');
    assert.match(checks[0].detail, /node_modules[\\/]playwright is missing/);
    assert.match(checks[0].remedy ?? '', /^npm --prefix \S*design-validation ci && npm --prefix \S*design-validation exec -- playwright install chromium$/);
  });

  it("blocks when Playwright's Chromium is not where Playwright says it is", async () => {
    const root = await harness(path.join(tmpdir(), 'kfb-no-such-browser', 'chrome.exe'));
    const checks = await checkDesignValidation(root);
    assert.deepEqual(checks.map((c) => [c.name, c.status]), [['Design comparer (Playwright)', 'ok'], ['Playwright Chromium', 'blocker']]);
    assert.match(checks[1].detail, /kfb-no-such-browser/);
    assert.match(checks[1].remedy ?? '', /exec -- playwright install chromium$/);
  });

  it('passes when the browser Playwright names exists', async () => {
    const root = await harness('');
    const browser = path.join(root, 'chrome.exe');
    await writeFile(browser, '');
    const vendorPlaywright = path.join(root, 'vendor', 'design-validation', 'node_modules', 'playwright', 'index.js');
    await writeFile(vendorPlaywright, `exports.chromium = { executablePath: () => ${JSON.stringify(browser)} };\n`);
    const checks = await checkDesignValidation(root);
    assert.deepEqual(checks.map((c) => c.status), ['ok', 'ok']);
    assert.equal(checks[1].detail, browser);
  });
});

describe('feedbackMcpCheck (preflight)', () => {
  it('is ok when connected', () => {
    assert.deepEqual(feedbackMcpCheck('connected').status, 'ok');
  });

  it('warns, never blocks, when no key is set up, naming how to add one', () => {
    const check = feedbackMcpCheck(undefined);
    assert.equal(check.status, 'warning');
    assert.match(check.detail, /not registered \(no key set up\).*expected of Kentico partners/);
    assert.match(check.remedy ?? '', /claude mcp add --scope user --transport http kentico-feedback https:\/\/feedback-mcp\.kentico\.ai\/mcp --header "Authorization: Bearer <key>"/);
  });

  it('tells a registered server that fails apart from a missing one', () => {
    assert.match(feedbackMcpCheck('not-connected').detail, /registered but not connected/);
    assert.match(feedbackMcpCheck('needs-authentication').detail, /registered but needs authentication/);
    assert.match(feedbackMcpCheck('not-connected').remedy ?? '', /claude mcp list/);
  });
});
