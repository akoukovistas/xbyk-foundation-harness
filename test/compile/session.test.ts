import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync as isFile } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  convertFromSessionAnswer, invokeIngestSession, NO_TOOLS_SYSTEM_PROMPT, removeTrailingComma, SESSION_DEFAULTS, sessionArguments, SessionFailed,
} from '../../src/compile/session.ts';

async function scratch(t: { after: (fn: () => Promise<void>) => void }): Promise<{ run: string; work: string; prompt: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prompt = path.join(dir, 'prompt.md');
  await writeFile(prompt, 'Answer with a JSON object.\n', 'utf8');
  return { run: path.join(dir, 'run'), work: path.join(dir, 'work'), prompt };
}

test('the session settings are the POC ingest session settings (session.psm1)', () => {
  assert.deepEqual(SESSION_DEFAULTS, { model: 'opus', effort: 'high', maxBudgetUsd: 100, timeoutMinutes: 60, idleTimeoutMinutes: 15 });
  assert.deepEqual(sessionArguments('C:\\s\\mcp-none.json'), [
    '-p', '--model', 'opus', '--effort', 'high',
    '--tools', '',
    '--strict-mcp-config', '--mcp-config', 'C:\\s\\mcp-none.json',
    '--permission-prompts', 'none',
    '--append-system-prompt', NO_TOOLS_SYSTEM_PROMPT,
    '--max-budget-usd', '100',
  ]);
  assert.match(NO_TOOLS_SYSTEM_PROMPT, /^This session has no tools, no file system and no network access\./);
});

test('Remove-TrailingComma drops only commas before a closing bracket, outside strings', () => {
  assert.equal(removeTrailingComma('{"a": [1, 2, ], "b": "x,}", }'), '{"a": [1, 2 ], "b": "x,}" }');
  assert.equal(removeTrailingComma('{"a": "\\",]"}'), '{"a": "\\",]"}');
});

test('ConvertFrom-SessionAnswer strips fences and prose and repairs a trailing comma', () => {
  assert.equal(convertFromSessionAnswer('```json\n{"a": 1,}\n```', 'json'), '{"a": 1}\n');
  assert.equal(convertFromSessionAnswer('Here it is:\n{"a": {"b": 2}}\nDone.', 'json'), '{"a": {"b": 2}}\n');
  assert.throws(() => convertFromSessionAnswer('no object here', 'json'), /no JSON object/);
  assert.throws(() => convertFromSessionAnswer('{"a": nope}', 'json'), /not strictly valid JSON/);
  assert.equal(convertFromSessionAnswer('```markdown\n# Skill\n```', 'markdown'), '# Skill\n');
  assert.throws(() => convertFromSessionAnswer('   ', 'markdown'), /empty/);
});

test('a markdown phase on the stub: the answer and the record land where the POC put them', async (t) => {
  const { run, work, prompt } = await scratch(t);
  const destination = path.join(run, 'design', 'responses', 'P3-design-conventions.md');
  const record = await invokeIngestSession({
    runDir: run, promptFile: prompt, destination, kind: 'markdown', label: 'P3', claude: { dryRun: true }, workingDirectory: work,
  });
  assert.equal(record.terminalStateClass, 'completed');
  assert.equal(record.stub, true);
  assert.equal(record.retried, false);
  assert.equal(record.model, 'opus');
  // Every assistant text block, in order (Get-SessionAnswerText), not only the result record.
  assert.match(await readFile(destination, 'utf8'), /^Reading the stage inputs[\s\S]*Stub run complete/);
  const saved = JSON.parse(await readFile(path.join(run, 'sessions', 'P3.result.json'), 'utf8'));
  assert.equal(saved.sessionId, record.sessionId);
  // The stub logs the arguments it was given: the tool-less, server-less settings reached the CLI.
  const log = await readFile(path.join(work, '.harness', `stub-${record.sessionId}.log`), 'utf8');
  assert.match(log, /arguments\s+-p --model opus --effort high --tools {2}--strict-mcp-config --mcp-config .*mcp-none\.json --permission-prompts none --append-system-prompt This session has no tools/);
  assert.equal(await readFile(path.join(work, 'mcp-none.json'), 'utf8'), '{ "mcpServers": {} }\n');
});

test('an answer out of shape is resumed twice with the problem stated, then fails', async (t) => {
  const { run, work, prompt } = await scratch(t);
  await assert.rejects(invokeIngestSession({
    runDir: run, promptFile: prompt, destination: path.join(run, 'out.json'), kind: 'json', label: 'P4', claude: { dryRun: true }, workingDirectory: work,
  }), (error) => error instanceof SessionFailed && /answered out of shape after 2 corrections \(The answer contains no JSON object\.\)/.test(error.message));
  const saved = JSON.parse(await readFile(path.join(run, 'sessions', 'P4.result.json'), 'utf8'));
  assert.equal(saved.retried, true);
  assert.equal(saved.retryTerminalStateClass, 'completed');
  assert.match(await readFile(path.join(run, 'sessions', 'P4-retry.prompt.md'), 'utf8'), /^Your previous reply was not the required output \(The answer contains no JSON object\.\)\./);
  assert.ok(isFile(path.join(run, 'sessions', 'P4-retry2.prompt.md')), 'a second correction was asked for');
});

test('a retried answer that still fails its checks is corrected again, and reported if it never passes', async (t) => {
  const { run, work, prompt } = await scratch(t);
  let calls = 0;
  const record = await invokeIngestSession({
    runDir: run, promptFile: prompt, destination: path.join(run, 'skill.md'), kind: 'markdown', label: 'P3', claude: { dryRun: true }, workingDirectory: work,
    validate: async () => { calls++; return ['the skill is at most 80 lines (87 lines)']; },
  });
  assert.equal(calls, 3, 'the first answer and both corrections are checked');
  assert.deepEqual(record.checkProblems, ['the skill is at most 80 lines (87 lines)']);
  assert.ok(isFile(path.join(run, 'sessions', 'P3-retry2.prompt.md')));
});

test('a validator finding is sent back once; a service error is resumed once and then fails', async (t) => {
  const { run, work, prompt } = await scratch(t);
  const seen: string[] = [];
  const record = await invokeIngestSession({
    runDir: run, promptFile: prompt, destination: path.join(run, 'skill.md'), kind: 'markdown', label: 'P3', claude: { dryRun: true }, workingDirectory: work,
    validate: async (body) => {
      seen.push(body);
      return seen.length === 1 ? ['the skill is at most 80 lines (97 lines)'] : [];
    },
  });
  assert.equal(record.retried, true);
  assert.match(await readFile(path.join(run, 'sessions', 'P3-retry.prompt.md'), 'utf8'), /fails these checks, which the run cannot continue past: the skill is at most 80 lines \(97 lines\)/);

  const waits: number[] = [];
  await assert.rejects(invokeIngestSession({
    runDir: run, promptFile: prompt, destination: path.join(run, 'x.md'), kind: 'markdown', label: 'P5-03', claude: { dryRun: true }, workingDirectory: work,
    env: { CLAUDE_STUB_MODE: 'error' }, backoff: async (seconds) => { waits.push(seconds); },
  }), /Compile session P5-03 ended as api-error/);
  assert.deepEqual(waits, [30]);
  const saved = JSON.parse(await readFile(path.join(run, 'sessions', 'P5-03.result.json'), 'utf8'));
  assert.equal(saved.continued, true);
});
