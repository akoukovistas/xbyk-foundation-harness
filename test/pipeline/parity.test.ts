// T1 parity: every scenario of parity/scenarios.json run through the Node pipeline with the Node Claude stub and a fake
// workspace side, normalised by tools/parity/normalise.ts and compared section by section with the POC golden.
//
// What the fakes stand in for (and so what this test cannot prove; the end-to-end run does): step 01 (its downgrade and
// checkpoint events are replayed from the golden), the checkpoint (a plain git commit and tag with the POC's journal
// record), the site, and every gate's own verdict (each gate answers what the golden recorded for it). Everything else
// - which gates run in which order, the minor downgrade, every Claude call, the retries, the judge, the fix brief, the
// journal and build-result.json - is the pipeline's own.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { diffValues } from '../../tools/parity/compare.ts';
import { applyKnownDifferences, parallelGateIds } from '../../tools/parity/known-differences.ts';
import type { ParityRecord } from '../../tools/parity/normalise.ts';
import { loadGolden, loadScenarios, portable, runScenario, type ScenarioRun } from './parity-harness.ts';

// The deliberate differences D-02 (the compose-pages page list) and D-14 (a gate pass runs past a failed gate) are
// applied by tools/parity/known-differences.ts, exactly as the end-to-end comparison (record-node.ts) applies them.
//
// The one key the Node journal fills differently on purpose: the stage-start `manifest` names the pack folder or the
// profile instead of a stages.psd1 path (feature packs replace the manifest).
const MANIFESTS: Record<string, string> = {
  '<harness>/packs/_profiles/dryrun.json': 'scripts/stubs/stages.dryrun.psd1',
  '<harness>/packs': '<harness>/stages/stages.psd1',
};

function mapManifest(record: ParityRecord): ParityRecord {
  const journal = record.journal.map((event) => {
    const e = event as Record<string, unknown>;
    return e.event === 'stage-start' && typeof e.manifest === 'string' && e.manifest in MANIFESTS ? { ...e, manifest: MANIFESTS[e.manifest] } : e;
  });
  return { ...record, journal };
}

function explain(section: string, expected: unknown, actual: unknown): string {
  const differences = diffValues(expected, actual);
  return `${section}: ${differences.length} difference(s)\n${differences.slice(0, 15).map((d) => `  ${d.path}\n    expected ${JSON.stringify(d.expected)}\n    actual   ${JSON.stringify(d.actual)}`).join('\n')}`;
}

// The scenarios run one after the other before any test is declared: each steers the stub through the process
// environment (CLAUDE_STUB_MODE, CLAUDE_STUB_COST), as the POC's did.
const scenarios = await loadScenarios();
const runs = new Map<string, ScenarioRun>();
for (const scenario of scenarios) runs.set(scenario.id, await runScenario(scenario));
after(async () => {
  for (const run of runs.values()) await run.cleanup();
});

for (const scenario of scenarios) {
  describe(`parity: ${scenario.id} (${scenario.summary})`, async () => {
    const run = runs.get(scenario.id)!;
    const { golden, node: actual } = applyKnownDifferences(portable(await loadGolden(scenario.id)), mapManifest(portable(run.record)), await parallelGateIds());

    it('exits with the code the POC did', () => {
      assert.equal(run.exitCode, scenario.expectExit);
      assert.equal(actual.exitCode, golden.exitCode);
    });

    for (const section of ['journal', 'claudeCalls', 'texts', 'judges', 'result', 'gates', 'git'] as const) {
      it(`${section} equals the golden`, () => {
        const differences = diffValues(golden[section], actual[section]);
        assert.equal(differences.length, 0, explain(section, golden[section], actual[section]));
      });
    }
  });
}

// The deliberate differences themselves, so the projection above cannot hide that they happened.
describe('parity: the deliberate differences are present in the Node record', () => {
  it('D-02: the compose-pages prompts list each page with its path, design and source', () => {
    const texts = portable(runs.get('success')!.record).texts;
    assert.match(texts['02-brochure_site/prompt-02.4-1.md'], /^- `about` \(en-US\) at `\/about`, design `build_resources\/html_design\/design\/about\.html`, source \S+$/m);
    assert.doesNotMatch(texts['02-brochure_site/prompt-02.4-1.md'], /\(IsFixedSize\)/);
  });

  it('D-14: the blocking pass runs the gates after the failed static gate', () => {
    const gates = (runs.get('blocking')!.record.journal as Record<string, unknown>[]).filter((e) => e.event === 'gate').map((e) => `${e.gate}:${e.passed}`);
    assert.deepEqual(gates.slice(0, 4), ['mcp:true', 'static:false', 'build:true', 'codegen:true']);
  });
});
