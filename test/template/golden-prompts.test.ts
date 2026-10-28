// Parity: the work-package prompts and requirements.md rendered by the port from the golden's resolved spec must be
// byte-identical to what the POC rendered for the same spec (parity/goldens/success.json, demo-3page fixture, dry-run
// profile). Both sides are normalised the same way: CRLF to LF and the Tokeniser of tools/parity/normalise.ts.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseJson } from '../../src/core/json.ts';
import { loadPackSet, REPO_ROOT } from '../../src/packs/loader.ts';
import { resolveStageSpec } from '../../src/spec/resolve.ts';
import { expandPromptTemplateFile } from '../../src/template/expand.ts';
import { formatPageShard, splitPageShard } from '../../src/template/shards.ts';
import { testPromptSymmetry } from '../../src/template/symmetry.ts';
import { newPromptValueMap, setPromptValue } from '../../src/template/values.ts';
import { withCarriedPocChanges } from '../../tools/parity/known-differences.ts';
import { type ParityRecord, Tokeniser } from '../../tools/parity/normalise.ts';

const STAGE = '02-brochure_site';

// Invoke-StagePipeline.ps1 passes this table as the WORKSPACE_TOOLS extra; it is pipeline state, not spec, so the test
// carries it until the pipeline is ported.
const WORKSPACE_TOOLS = [
  '| Task | Command |',
  '| --- | --- |',
  '| Pick up a code change | `pwsh -File tools/Restart-Site.ps1` |',
  '| Regenerate model classes | `pwsh -File scripts/regen-models.ps1` |',
  '| Check your own work | `pwsh -File scripts/verify.ps1` |',
  "| Management API without MCP | `pwsh -File tools/Invoke-ManagementApi.ps1 -Method POST -Path v1/... -Body '{...}'` |",
].join('\n');

// D-24 (tools/parity/known-differences.ts): the golden moved forward to the POC fixes carried after the baseline.
async function golden() {
  const record = withCarriedPocChanges(JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'goldens', 'success.json'), 'utf8')) as ParityRecord);
  // The golden spec is already tokenised (<port>, <workspace>, <stamp>); rendering from it puts the same tokens where
  // the POC had the concrete values, and the tokeniser below handles anything the templates themselves contain.
  const spec = parseJson(record.texts[`${STAGE}/stage-spec.resolved.json`], { preserveNumbers: true });
  return { texts: record.texts, spec };
}

const tokens = new Tokeniser({ runDir: path.join(REPO_ROOT, '.no-run'), workspaceDir: null, harnessRoot: path.join(REPO_ROOT, '.no-harness'), exitCode: 0 });
// Set-Content appends a newline; the normaliser turns CRLF into LF.
const normalise = (rendered: string) => tokens.text(`${rendered}\n`.replace(/\r\n/g, '\n'));

async function renderStage() {
  const { spec } = await golden();
  const packs = await loadPackSet({ profile: 'dryrun' });
  const stage = packs.stages.find((s) => s.stageId === STAGE);
  assert.ok(stage, 'the dry-run profile plans stage 02');

  const values = newPromptValueMap(spec, { WORKSPACE_TOOLS });
  const rendered = new Map<string, string>();
  rendered.set('requirements.md', await expandPromptTemplateFile(path.join(stage.packDir, 'requirements.md.tmpl'), { values, spec }));
  const symmetry: string[] = [];
  for (const wp of stage.workPackages) {
    const sessions: { key: string; shard?: unknown[]; label?: string }[] = [];
    if (wp.fanOut?.kind === 'pageShards' && wp.fanOut.count > 1) {
      const shards = splitPageShard(spec, wp.fanOut.count);
      shards.forEach((shard, index) => sessions.push({ key: `${wp.id}-${index + 1}`, shard, label: `${index + 1} of ${shards.length}` }));
    } else {
      sessions.push({ key: wp.id });
    }
    for (const session of sessions) {
      // `@{} + $promptValues`, then the package slots: a copy, so one package's slots never leak into the next.
      const packageValues = new Map(values);
      setPromptValue(packageValues, 'WP_ID', wp.id);
      setPromptValue(packageValues, 'WP_NAME', wp.name);
      setPromptValue(packageValues, 'WORK_PACKAGE_ID', wp.id);
      setPromptValue(packageValues, 'WORK_PACKAGE_NAME', wp.name);
      setPromptValue(packageValues, 'WORK_PACKAGE_OWNS', wp.owns);
      if (session.shard) {
        // The POC's rendering (D-02): this test proves the port can still reproduce the POC's prompts byte for byte.
        setPromptValue(packageValues, 'PAGE_SHARD', formatPageShard(session.shard, { pocHashtableVariants: true }));
        setPromptValue(packageValues, 'PAGE_SHARD_LABEL', session.label);
        setPromptValue(packageValues, 'SESSION_KEY', session.key);
      }
      const text = await expandPromptTemplateFile(path.join(stage.packDir, wp.template), { values: packageValues, spec });
      rendered.set(`prompt-${session.key}.md`, text);
      symmetry.push(...testPromptSymmetry(text, spec, `prompt-${session.key}.md`));
    }
  }
  return { rendered, symmetry };
}

describe('golden prompts (parity with the POC)', async () => {
  const { texts } = await golden();
  const { rendered, symmetry } = await renderStage();

  it('renders exactly the prompt files the POC rendered for stage 02', () => {
    const expected = Object.keys(texts)
      .filter((key) => key.startsWith(`${STAGE}/`) && /\/(prompt-[^/]+\.md|requirements\.md)$/.test(key))
      .map((key) => key.slice(STAGE.length + 1))
      .sort();
    assert.deepEqual([...rendered.keys()].sort(), expected);
  });

  for (const [name, text] of rendered) {
    it(`${name} is byte-identical to the golden`, () => {
      assert.equal(normalise(text), texts[`${STAGE}/${name}`]);
    });
  }

  it('every rendered prompt points at the stage inputs', () => {
    assert.deepEqual(symmetry, []);
  });

  it('stage-spec.resolved.json from the demo-3page fixture is byte-identical to the golden', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'kfb-resolve-'));
    try {
      const workspace = path.join(root, 'ws');
      const outputPath = path.join(root, 'stage-spec.resolved.json');
      await resolveStageSpec({
        specPath: path.join(REPO_ROOT, 'fixtures', 'demo-3page', 'stage-spec.json'),
        originByPortRole: { primary: 'http://localhost:51234', secondary: '' },
        run: { runId: '20261020-101500-demo', workspacePath: workspace, projectName: 'Demo', database: 'Xbyk.Demo.20261020-101500' },
        outputPath,
      });
      const workspaceTokens = new Tokeniser({ runDir: path.join(root, 'run'), workspaceDir: workspace, harnessRoot: path.join(root, 'harness'), exitCode: 0 });
      const written = (await readFile(outputPath, 'utf8')).replace(/\r\n/g, '\n');
      assert.equal(workspaceTokens.text(written), texts[`${STAGE}/stage-spec.resolved.json`]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
