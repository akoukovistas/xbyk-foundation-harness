import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { diffValues } from '../../tools/parity/compare.ts';
import { pocGatePassView, withCarriedPocChanges, withoutPageLists } from '../../tools/parity/known-differences.ts';
import { normaliseRun, Tokeniser, type ParityRecord } from '../../tools/parity/normalise.ts';

test('paths, timestamps, stamps and ports become tokens in every spelling', () => {
  const runDir = path.join(tmpdir(), 'runs', '20261020-085830-demo');
  const tokens = new Tokeniser({ runDir, workspaceDir: null, harnessRoot: path.join(tmpdir()), exitCode: 0 });
  const json = JSON.stringify(path.join(runDir, 'evidence'));
  assert.equal(tokens.text(json), JSON.stringify(`<run>${path.sep}evidence`));
  assert.equal(tokens.text(path.join(runDir, 'evidence')), `<run>${path.sep}evidence`);
  assert.equal(tokens.text('at 2026-10-20T09:00:41.6415047+00:00 on http://localhost:57023/'), 'at <time> on http://localhost:<port>/');
  assert.equal(tokens.text('Xbyk.Demo.20261020-105755'), 'Xbyk.Demo.<stamp>');
});

test('a session is named by its work package, any other GUID is anonymous', () => {
  const tokens = new Tokeniser({ runDir: path.join(tmpdir(), 'r'), workspaceDir: null, harnessRoot: tmpdir(), exitCode: 0 });
  tokens.nameSession('655FDFC5-3633-4186-8b32-f22f1905aef9', '02.1#1');
  assert.equal(tokens.text('655fdfc5-3633-4186-8b32-f22f1905aef9 and 92c1c97e-1d7e-4e19-bb8b-5a00eb2c6b32'), '<session:02.1#1> and <guid>');
});

test('volatile keys are dropped and object keys sorted', () => {
  const tokens = new Tokeniser({ runDir: path.join(tmpdir(), 'r'), workspaceDir: null, harnessRoot: tmpdir(), exitCode: 0 });
  assert.deepEqual(tokens.value({ z: 1, at: 'x', processId: 7, seconds: 1.2, a: { finishedAt: 'y', b: 2 } }), { a: { b: 2 }, z: 1 });
});

test('concurrent work package events compare equal whatever order they landed in', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kfb-parity-'));
  try {
    const journal = (order: string[]) => [
      { event: 'stage-start', stageId: '02' },
      ...order.map((id) => ({ event: 'wp-start', stageId: '02', workPackageId: id, at: Math.random() })),
      { event: 'gate', stageId: '02', gate: 'static' },
    ].map((e) => JSON.stringify(e)).join('\n');
    const record = async (order: string[], name: string) => {
      const runDir = path.join(root, name);
      await mkdir(runDir);
      await writeFile(path.join(runDir, 'run-journal.jsonl'), journal(order));
      return normaliseRun({ runDir, workspaceDir: null, harnessRoot: root, exitCode: 0 });
    };
    const a = await record(['02.4-1', '02.4-2', '02.4-3'], 'a');
    const b = await record(['02.4-3', '02.4-1', '02.4-2'], 'b');
    assert.deepEqual(diffValues(a, b), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a text difference points at the first differing line', () => {
  assert.deepEqual(diffValues({ t: 'a\nb\nc' }, { t: 'a\nB\nc' }), [{ path: '$.t (line 2)', expected: 'b', actual: 'B' }]);
  assert.deepEqual(diffValues([1, 2], [1]), [{ path: '$[1]', expected: 2, actual: undefined }]);
});

// ------------------------------------------------- deliberate differences ---

const recordWith = (part: Partial<ParityRecord>): ParityRecord => ({
  schemaVersion: 1, exitCode: 1, journal: [], result: null, gates: {}, judges: {}, claudeCalls: [], texts: {}, git: null, ...part,
});

const brief = (blocks: [string, string][], gates: string, skipped = '') => [
  'Verification of stage 02 found the following requirements are not met (fix attempt 1).',
  'This brief replaces any earlier fix instruction.',
  '',
  blocks.map(([gate, requirement]) => `- Requirement: ${requirement}\n  Reported by: gate ${gate} (log: .harness/gates/${gate}.log)\n  Evidence it is not met:\n  \`\`\`\n  no\n  \`\`\``).join('\n\n'),
  '',
  ...(skipped ? [skipped, ''] : []),
  'Make the workspace meet these requirements.',
  `Then run the gates that reported them: \`pwsh -File scripts/verify.ps1 -Gate ${gates} > claude-local-artifacts/verify.log 2>&1; cat claude-local-artifacts/verify.log\``,
].join('\n');

test('D-14: a Node record projected onto the POC gate pass equals the POC record', () => {
  const gate = (name: string, passed: boolean, extra: object = {}) => ({ event: 'gate', stageId: '02', gate: name, passed, blockerCount: passed ? 0 : 1, ...extra });
  const pass = (n: number) => ({ event: 'fix', stageId: '02', attempt: n, blockerCount: 0 });
  const poc = recordWith({
    journal: [{ event: 'stage-start', stageId: '02' }, gate('mcp', true), gate('static', false), { ...pass(1), blockerCount: 1 }, gate('static', false), { event: 'stage-end', stageId: '02' }],
    texts: { '02/FIX-BRIEF-1.md': brief([['static', 'S']], 'static') },
    gates: { '02': { mcp: { passed: true, minor: false, findings: [] }, static: { passed: false, minor: false, findings: [] } } },
    result: { stages: [{ id: '02', gateResults: [{ gate: 'static', passed: false }] }] },
  });
  const node = recordWith({
    journal: [{ event: 'stage-start', stageId: '02' }, gate('mcp', true), gate('static', false), gate('build', false), gate('boot', false, { skipped: true }),
      { ...pass(1), blockerCount: 2 }, gate('static', false), gate('build', true), gate('boot', true), { event: 'stage-end', stageId: '02' }],
    texts: { '02/FIX-BRIEF-1.md': brief([['static', 'S'], ['build', 'B']], 'static,build', 'Not checked yet, because a gate they need did not pass: boot (needs build). The harness runs them in the next pass.') },
    gates: { '02': {
      mcp: { passed: true, minor: false, findings: [] }, static: { passed: false, minor: false, findings: [] },
      build: { passed: true, minor: false, findings: [] }, boot: { passed: true, minor: false, findings: [] }, design: { passed: false, minor: false, findings: [] },
    } },
    result: { stages: [{ id: '02', gateResults: [{ gate: 'static', passed: false }, { gate: 'build', passed: true }, { gate: 'boot', passed: true }, { gate: 'design', passed: false }] }] },
  });
  assert.deepEqual(diffValues(poc, pocGatePassView(node, new Set(['design']))), []);
});

test('D-14: the projection keeps the parallel gates of a pass whose sequential gates all passed', () => {
  const node = recordWith({
    journal: [{ event: 'stage-start', stageId: '02' }, { event: 'gate', stageId: '02', gate: 'static', passed: true }, { event: 'stage-end', stageId: '02' }],
    gates: { '02': { static: { passed: true, minor: false, findings: [] }, design: { passed: false, minor: false, findings: [] } } },
  });
  assert.deepEqual(Object.keys(pocGatePassView(node, new Set(['design'])).gates['02']), ['static', 'design']);
});

test('D-02: only the page-list lines of the compose-pages prompts are dropped', () => {
  const prompt = (line: string) => `# Compose\n\n## Your pages\n\n${line}\n\n## Inputs\n`;
  const poc = recordWith({ texts: { '02/prompt-02.4-1.md': prompt('- `about` (Count) at ``, design `build_resources/html_design/(none)`, source -'), '02/prompt-02.1.md': 'a' } });
  const node = recordWith({ texts: { '02/prompt-02.4-1.md': prompt('- `about` (en-US) at `/about`, design `build_resources/html_design/design/about.html`, source https://x/about'), '02/prompt-02.1.md': 'a' } });
  assert.deepEqual(diffValues(withoutPageLists(poc), withoutPageLists(node)), []);
  // Anything else in those prompts, and the same line in any other prompt, is still compared.
  const changed = recordWith({ texts: { ...node.texts, '02/prompt-02.4-1.md': node.texts['02/prompt-02.4-1.md'].replace('## Inputs', '## Input') } });
  assert.equal(diffValues(withoutPageLists(poc), withoutPageLists(changed)).length, 1);
  const elsewhere = recordWith({ texts: { '02/prompt-02.1.md': '- `about` (en-US) at `/about`, design `d`, source s' } });
  assert.equal(withoutPageLists(elsewhere).texts['02/prompt-02.1.md'], '- `about` (en-US) at `/about`, design `d`, source s');
});

test('D-24: the golden moves forward to the carried POC fixes, and nothing else changes', () => {
  const fixCall = (budget: number, attempt: number) => ({ session: '<session:02.5#1>', role: 'builder', mode: 'success', arguments: `-p --max-budget-usd ${budget} --debug-file <run>/evidence/02-brochure_site/builder-fix${attempt}-1.debug.log` });
  const golden = recordWith({
    journal: [
      { event: 'wp-start', stageId: '02-brochure_site', workPackageId: 'fix1', maxBudgetUsd: 260 },
      { event: 'wp-start', stageId: '02-brochure_site', workPackageId: 'fix2', maxBudgetUsd: 0.6 },
      { event: 'wp-start', stageId: '02-brochure_site', workPackageId: '02.5', maxBudgetUsd: 260 },
      { event: 'wp-start', stageId: '03-localization', workPackageId: 'fix1', maxBudgetUsd: 260 },
    ],
    claudeCalls: [fixCall(260, 1), fixCall(195, 2), { session: '<session:02.1#1>', role: 'builder', mode: 'success', arguments: '-p --max-budget-usd 260' }],
    texts: {
      '02-brochure_site/prompt-02.5.md': 'changes they asked for, checks every page against its design, and writes the tests.',
      '02-brochure_site/prompt-02.1.md': 'changes they asked for, checks every page against its design, and writes the tests.',
      '02-brochure_site/stage-spec.resolved.json': '{ "NorthwindWeb|en-US": 3 }',
    },
  });
  const carried = withCarriedPocChanges(golden);
  assert.deepEqual((carried.journal as { maxBudgetUsd: number }[]).map((e) => e.maxBudgetUsd), [280, 1.2, 260, 260]);
  assert.deepEqual(carried.claudeCalls.map((c) => c.arguments.split(' ')[2]), ['280', '210', '260']);
  assert.equal(carried.texts['02-brochure_site/prompt-02.5.md'], 'changes they asked for, writes the tests, and then checks every page against its design once.');
  assert.equal(carried.texts['02-brochure_site/prompt-02.1.md'], golden.texts['02-brochure_site/prompt-02.1.md']);
  assert.equal(carried.texts['02-brochure_site/stage-spec.resolved.json'], '{ "NorthwindWeb:en-US": 3 }');
});
