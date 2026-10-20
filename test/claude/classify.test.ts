import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { getRecordedTerminalState, getTerminalStateClass, type TerminalStateInput } from '../../src/claude/classify.ts';

interface TerminalStateCase {
  name: string;
  input: Omit<TerminalStateInput, 'claudeResult'>;
  result: Record<string, unknown> | null;
  expected: string;
}

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'claude', 'terminal-state-cases.json');
const { baseResult, cases } = JSON.parse(await readFile(fixture, 'utf8')) as { baseResult: object; cases: TerminalStateCase[] };

describe('Get-TerminalStateClass', () => {
  for (const c of cases) {
    test(c.name, () => {
      const claudeResult = c.result === null ? null : { ...baseResult, ...c.result };
      assert.equal(getTerminalStateClass({ ...c.input, claudeResult }), c.expected);
    });
  }
});

describe('Get-RecordedTerminalState', () => {
  const dirs: string[] = [];
  after(async () => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

  test('re-reads a session recorded as permission from its kept stdout and finds it completed', async () => {
    // Run 20261012-114844, 02.1: recorded as permission by the older text rule, finished its work with two denials.
    const directory = await mkdtemp(path.join(tmpdir(), 'kfb-recorded-'));
    dirs.push(directory);
    const stdout = path.join(directory, 'out.jsonl');
    const resultLine = JSON.stringify({
      type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', total_cost_usd: 6.2,
      result: "The model is built. Two commands were refused because this session can't approve permission prompts; I used Grep instead.",
      permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'python -c x' } }, { tool_name: 'Bash', tool_input: { command: 'stop; run' } }],
    });
    await writeFile(stdout, `{"type":"system"}\r\n${resultLine}\r\n`, 'utf8');
    const resultFile = path.join(directory, 'result.json');
    await writeFile(resultFile, JSON.stringify({ stdoutFile: stdout, stderrFile: '', exitCode: 0, timedOut: false, outcome: 'permission' }, null, 2), 'utf8');
    assert.equal(await getRecordedTerminalState(resultFile), 'completed');
  });

  test('returns null when the evidence is gone', async () => {
    assert.equal(await getRecordedTerminalState(path.join(tmpdir(), 'kfb-no-such-dir', 'missing.json')), null);
  });
});
