import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { compareStages, diffArgv, main, renderReport, scrub, summariseStage } from '../../tools/parity/compare-runs.ts';
import type { RunInput } from '../../tools/parity/compare-runs.ts';

const STAGE = '02-brochure_site';
const root = await mkdtemp(path.join(tmpdir(), 'kfb-r2-'));
after(() => rm(root, { recursive: true, force: true }));

interface RunOptions {
  promptLine?: string;
  budget?: number;
  stageSeconds?: number;
  tokens?: number;
  fixAttempts?: number;
  terminalStateClass?: string;
  runtimeVerdict?: string;
  recordCommand?: boolean;
  claude?: string;
}

const at = (seconds: number) => new Date(Date.UTC(2026, 9, 20, 12, 0, 0) + seconds * 1000).toISOString();
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** A minimal run folder of either harness: journal, build result, environment and stage evidence. */
async function makeRun(name: string, options: RunOptions = {}): Promise<RunInput> {
  const harnessRoot = path.join(root, name, 'harness');
  const runDir = path.join(harnessRoot, 'runs', `20261020-120000-${name}`);
  const workspaceDir = path.join(root, name, 'ws');
  const evidence = path.join(runDir, 'evidence', STAGE);
  await mkdir(path.join(evidence, 'gates'), { recursive: true });
  await mkdir(path.join(workspaceDir, '.claude'), { recursive: true });
  await mkdir(path.join(workspaceDir, '.harness'), { recursive: true });
  await mkdir(path.join(runDir, 'stages', STAGE, 'build_resources'), { recursive: true });
  await writeFile(path.join(workspaceDir, '.claude', 'settings.json'), json({ permissions: { allow: ['Bash(git:*)'] } }));
  await writeFile(path.join(workspaceDir, '.harness', 'mcp-servers.json'), json({ mcpServers: { 'xperience-management-mcp': {} } }));

  const sessionId = randomUUID();
  const fixSessionId = sessionId;
  const budget = options.budget ?? 120;
  const command = [
    'claude', '-p', '--model', 'opus', '--max-budget-usd', String(budget),
    '--mcp-config', path.join(workspaceDir, '.harness', 'mcp-servers.json'),
    '--add-dir', path.join(runDir, 'stages', STAGE, 'build_resources'),
    '--output-format', 'stream-json', '--verbose', '--session-id', sessionId,
    '--debug-file', path.join(evidence, 'builder-02.1-1.debug.log'),
  ].join(' ');
  const tokens = options.tokens ?? 1000;
  const builder = (wp: string, cls: string) => ({
    stageId: STAGE,
    workPackageId: wp,
    attempt: 1,
    sessionId,
    resumedSessionId: '',
    wallClockSeconds: 100,
    outcome: cls === 'completed' ? 'completed' : 'failed',
    terminalStateClass: cls,
    model: 'opus',
    effort: 'high',
    claudeVersion: options.claude ?? '2.1.304 (Claude Code)',
    totalCostUsd: 1.5,
    usage: { input_tokens: tokens / 10, output_tokens: tokens / 10, cache_creation_input_tokens: tokens * 0.3, cache_read_input_tokens: tokens / 2 },
    rateLimitEvents: 0,
    maxBudgetUsd: budget,
    debugFile: path.join(evidence, 'builder-02.1-1.debug.log'),
    ...(options.recordCommand === false ? {} : { command }),
  });
  await writeFile(path.join(evidence, 'builder-02.1-1.result.json'), json(builder('02.1', options.terminalStateClass ?? 'completed')));
  await writeFile(path.join(evidence, 'prompt-02.1.md'), `# 02.1\r\nRead ${path.join(runDir, 'stages')} first.\r\n${options.promptLine ?? 'Build the model.'}\r\n`);
  await writeFile(path.join(evidence, 'requirements.md'), `Workspace ${workspaceDir} on http://localhost:51234/\n`);
  await writeFile(path.join(evidence, 'stage-spec.resolved.json'), json({ stage: STAGE }));
  await writeFile(path.join(evidence, 'judge-static-1.prompt.md'), 'judge\n');
  for (const gate of ['static', 'build']) await writeFile(path.join(evidence, 'gates', `gate-${gate}.json`), json({ gate, passed: true, findings: [] }));
  await writeFile(path.join(evidence, 'judge-static-1.json'), json({ kind: 'static', attempt: 1, verdict: 'pass', blockerCount: 0 }));
  await writeFile(path.join(evidence, 'judge-runtime-1.json'), json({ kind: 'runtime', attempt: 1, verdict: options.runtimeVerdict ?? 'pass', blockerCount: 0 }));

  const fixes = options.fixAttempts ?? 0;
  const stageSeconds = options.stageSeconds ?? 1000;
  const events: Record<string, unknown>[] = [
    { at: at(0), event: 'run-start', stageId: '' },
    { at: at(500), event: 'checkpoint', stageId: '01-foundation' },
    { at: at(1000), event: 'stage-start', stageId: STAGE },
    { at: at(1001), event: 'wp-start', stageId: STAGE, workPackageId: '02.1', attempt: 1, sessionId },
    { at: at(1101), event: 'wp-end', stageId: STAGE, workPackageId: '02.1', attempt: 1, sessionId },
    { at: at(1102), event: 'gate', stageId: STAGE, gate: 'static', passed: fixes === 0, blockerCount: fixes === 0 ? 0 : 1 },
  ];
  for (let i = 1; i <= fixes; i++) {
    events.push({ at: at(1103), event: 'fix', stageId: STAGE, attempt: i });
    events.push({ at: at(1104), event: 'wp-start', stageId: STAGE, workPackageId: `fix${i}`, attempt: 1, sessionId: fixSessionId });
  }
  events.push({ at: at(1000 + stageSeconds), event: 'checkpoint', stageId: STAGE });
  events.push({ at: at(1000 + stageSeconds), event: 'stage-end', stageId: STAGE, outcome: 'green' });
  await writeFile(path.join(runDir, 'run-journal.jsonl'), events.map((e) => JSON.stringify(e)).join('\r\n'));
  await writeFile(path.join(runDir, 'environment.json'), `\uFEFF${json({ claude: options.claude ?? '2.1.304 (Claude Code)', licenseFile: 'C:\\secret\\license.txt', machine: 'HOST' })}`);
  await writeFile(path.join(runDir, 'build-result.json'), json({
    harnessCommit: '2e335aefa53e7f4981413cda0c46fc12b4e4aef4',
    budget: { capUsd: 1200 },
    stages: [{ id: STAGE, outcome: 'green', fixAttempts: fixes }],
  }));
  return { runDir, harnessRoot, workspaceDir };
}

test('two runs that differ only in paths, sessions and ports pass every criterion with ratios of 1', async () => {
  const poc = await summariseStage(await makeRun('same-poc'), STAGE);
  const node = await summariseStage(await makeRun('same-node'), STAGE);
  const comparison = compareStages(poc, node);
  assert.deepEqual(comparison.criteria.map((c) => c.verdict), Array(7).fill('PASS'));
  assert.match(comparison.criteria[4].detail, /ratio 1\.000/);
  assert.match(comparison.criteria[5].detail, /ratio 1\.000/);
  assert.equal(poc.builders[0].argvSource, 'recorded');
  assert.match(poc.builders[0].argv!, /--session-id <session:02\.1#1> --debug-file <run>/);
  assert.equal(poc.totalTokens.total, 1000);
});

test('each criterion fails on its own difference, and the report shows no content or absolute path', async () => {
  const poc = await summariseStage(await makeRun('diff-poc', { fixAttempts: 1 }), STAGE);
  const node = await summariseStage(await makeRun('diff-node', {
    promptLine: 'Secret site copy that must not leak.',
    budget: 60,
    stageSeconds: 1300,
    tokens: 1400,
    fixAttempts: 3,
    terminalStateClass: 'timeout',
    runtimeVerdict: 'fail',
    claude: '2.1.306 (Claude Code)',
  }), STAGE);
  const comparison = compareStages(poc, node);
  const verdicts = Object.fromEntries(comparison.criteria.map((c) => [c.id, c.verdict]));
  assert.deepEqual(verdicts, { 1: 'FAIL', 2: 'FAIL', 3: 'FAIL', 4: 'FAIL', 5: 'FAIL', 6: 'FAIL', 7: 'FAIL' });
  assert.deepEqual(comparison.promptDiffs.find((d) => d.file === 'prompt-02.1.md'), {
    file: 'prompt-02.1.md', status: 'differs', line: 3, pocLines: 4, nodeLines: 4,
    pocHash: comparison.promptDiffs[0].pocHash, nodeHash: comparison.promptDiffs[0].nodeHash,
  });
  assert.deepEqual(comparison.argvDiffs.find((d) => d.key === '02.1#1')?.differences, ['#5 (after --max-budget-usd): `120` -> `60`']);
  assert.equal(comparison.argvDiffs.find((d) => d.key === 'fix1#1'), undefined, 'fix sessions have no result record here');

  const report = renderReport(comparison);
  assert.doesNotMatch(report, /Secret site copy/);
  assert.doesNotMatch(report, /[A-Za-z]:\\|license|HOST|localhost:\d/);
  assert.ok(!report.includes(root), 'no absolute path');
  assert.match(report, /Claude CLI versions differ: POC 2\.1\.304 \(Claude Code\), Node 2\.1\.306/);
  assert.match(report, /Overall: \*\*FAIL\*\* \(0\/7 criteria\)/);
});

test('fix passes allow one more than the POC, tokens allow 30 %, wall time 25 %', async () => {
  const poc = await summariseStage(await makeRun('edge-poc', { fixAttempts: 1 }), STAGE);
  const node = await summariseStage(await makeRun('edge-node', { fixAttempts: 2, tokens: 1300, stageSeconds: 1250 }), STAGE);
  const verdicts = compareStages(poc, node).criteria.map((c) => c.verdict);
  assert.deepEqual(verdicts.slice(3, 6), ['PASS', 'PASS', 'PASS']);
});

test('a result record without its command is reconstructed with the shared argument builder', async () => {
  const input = await makeRun('rebuild', { recordCommand: false });
  const summary = await summariseStage(input, STAGE);
  assert.equal(summary.builders[0].argvSource, 'reconstructed');
  const argv = summary.builders[0].argv!;
  assert.match(argv, /^claude -p --include-partial-messages --model opus --effort high /);
  assert.match(argv, /--allowedTools Bash\(git:\*\) mcp__xperience-management-mcp mcp__claude_ai_Kentico_Docs_MCP mcp__playwright /);
  assert.match(argv, /--add-dir <run>[\\/]stages[\\/]02-brochure_site[\\/]build_resources --output-format stream-json --verbose --session-id <session:02\.1#1>/);
});

test('scrub and diffArgv keep paths and ports out', () => {
  assert.equal(scrub('see C:\\Users\\me\\x.log and /Users/me/y on localhost:5001'), 'see <abs-path> and <abs-path> on localhost:<port>');
  assert.deepEqual(diffArgv('claude -p --a 1', 'claude -p --a 1 --b'), ['token count 4 -> 5', '#4 (after --a): (none) -> `--b`']);
});

test('the CLI writes the report and exits 1 when a criterion fails', async () => {
  const poc = await makeRun('cli-poc');
  const node = await makeRun('cli-node', { budget: 90 });
  const out = path.join(root, 'reports', 'r2.md');
  const log = console.log;
  console.log = () => {};
  try {
    const code = await main([
      '--poc', poc.runDir, '--poc-harness', poc.harnessRoot, '--poc-workspace', poc.workspaceDir!,
      '--node', node.runDir, '--node-harness', node.harnessRoot, '--node-workspace', node.workspaceDir!,
      '--stage', STAGE, '--out', out,
    ]);
    assert.equal(code, 1);
    assert.equal(await main(['--poc', poc.runDir]), 2);
  } finally {
    console.log = log;
  }
  assert.match(await readFile(out, 'utf8'), /\| 2 \| Claude argument vectors identical for the same work package \| \*\*FAIL\*\*/);
});
