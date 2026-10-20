import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import {
  getBestPracticeUse,
  getClaudeResult,
  getClaudeResultText,
  getClaudeToolUse,
  getPermissionDenials,
  getRepeatedPermissionDenials,
  parseClaudeJson as parseJson,
  parseClaudeResult,
} from '../../src/claude/result.ts';
import { psJson } from '../../src/core/json.ts';

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kfb-claude-'));
});
after(async () => rm(dir, { recursive: true, force: true }));

let counter = 0;
// Set-Content on Windows: CRLF after every line.
async function writeLines(lines: string[]): Promise<string> {
  const file = path.join(dir, `out-${++counter}.jsonl`);
  await writeFile(file, lines.map((line) => `${line}\r\n`).join(''), 'utf8');
  return file;
}

const quiet = { warn: () => {} };

describe('Get-ClaudeResult', () => {
  test('takes the last result line of a stream', async () => {
    const file = await writeLines([
      '{"type":"system","subtype":"init","session_id":"s1"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}',
      '{"type":"result","session_id":"s1","is_error":false,"total_cost_usd":1.5,"num_turns":7}',
    ]);
    const result = (await getClaudeResult(file, 'stream-json')) as Record<string, unknown>;
    assert.equal(result.session_id, 's1');
    assert.equal(result.total_cost_usd, 1.5);
    assert.equal(result.num_turns, 7);
  });

  test('returns null when the stream was killed before its result line', async () => {
    const file = await writeLines(['{"type":"system","subtype":"init"}']);
    const warnings: string[] = [];
    assert.equal(await getClaudeResult(file, 'stream-json', { warn: (m) => warnings.push(m) }), null);
    assert.deepEqual(warnings, [`No stream-json result line found in ${file}.`]);
  });

  test('returns null for a file that does not exist', async () => {
    assert.equal(await getClaudeResult(path.join(tmpdir(), 'no-such-file.jsonl')), null);
  });

  test('parses the single-object json format', async () => {
    const file = await writeLines(['{"is_error":false,"session_id":"s2","total_cost_usd":0.25}']);
    assert.equal(((await getClaudeResult(file, 'json')) as Record<string, unknown>).session_id, 's2');
  });

  // Beyond the POC tests: a killed run's partial last result line is not replaced by an earlier one.
  test('returns null when the last result line is cut off, even after a complete one', () => {
    const raw = '{"type":"result","session_id":"a"}\n{"type":"result","session_id":"b","res';
    assert.equal(parseClaudeResult(raw, 'stream-json', 'x', quiet), null);
  });
});

describe('Get-BestPracticeUse', () => {
  test('counts Docs MCP calls, KentiCopilot skills and the Xperience code files a session edited', async () => {
    const file = await writeLines([
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__claude_ai_Kentico_Docs_MCP__kentico_docs_search","input":{"query":"IContentRetriever"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Skill","input":{"skill":"kentico-web-development:content-retrieval"}},{"type":"tool_use","name":"Skill","input":{"skill":"design-conventions"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"C:/ws/Associationsite.Web/Features/Home/HomeController.cs"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"C:/ws/Associationsite.Web.Tests/HomeTests.cs"}},{"type":"tool_use","name":"Edit","input":{"file_path":"C:/ws/Associationsite.Web/wwwroot/js/site.js"}}]}}',
    ]);
    const use = await getBestPracticeUse(file);
    assert.equal(use.docsMcpCalls, 1);
    assert.deepEqual(use.pluginSkills, ['kentico-web-development:content-retrieval']);
    assert.equal(use.codeFiles.length, 1);
    assert.equal(use.followed, true);
  });

  test('flags a session that edited Xperience code without the docs or a skill', async () => {
    const file = await writeLines([
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"C:/ws/Associationsite.Web/Views/Shared/_Layout.cshtml"}}]}}',
    ]);
    assert.equal((await getBestPracticeUse(file)).followed, false);
  });

  test('does not flag a session that changed no Xperience code', async () => {
    const file = await writeLines(['{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"git status"}}]}}']);
    assert.equal((await getBestPracticeUse(file)).followed, true);
  });
});

describe('Get-RepeatedPermissionDenial', () => {
  test('counts a tool refused three times, or five denials of any kind, and nothing less', () => {
    assert.equal(getRepeatedPermissionDenials(['Bash: a', 'PowerShell: b']).length, 0);
    assert.equal(getRepeatedPermissionDenials(['Bash: a', 'Bash: b', 'Bash: c']).length, 1);
    assert.equal(getRepeatedPermissionDenials(['Bash: a', 'Bash: b', 'PowerShell: c', 'PowerShell: d', 'mcp: e']).length, 5);
  });

  // Beyond the POC tests: Group-Object compares case-insensitively.
  test('groups tool names regardless of case', () => {
    assert.deepEqual(getRepeatedPermissionDenials(['Bash: a', 'bash: b', 'BASH: c']), ['Bash']);
  });
});

describe('Get-PermissionDenial', () => {
  test('renders each denial as tool plus input', () => {
    const denials = getPermissionDenials({ permission_denials: [{ tool_name: 'Write', tool_input: { file_path: 'C:\\x\\y.cs' } }] });
    assert.equal(denials.length, 1);
    assert.match(denials[0], /^Write:.*y\.cs/);
    assert.equal(denials[0], 'Write: {"file_path":"C:\\\\x\\\\y.cs"}');
  });

  test('returns nothing when the run was denied nothing', () => {
    assert.deepEqual(getPermissionDenials({ permission_denials: [] }), []);
  });

  // Beyond the POC tests: ConvertTo-Json -Depth 4 -Compress output, checked against pwsh 7.6.
  test('renders input the way ConvertTo-Json does', () => {
    const result = parseJson(
      '{"permission_denials":[{"tool":"Bash","tool_input":{"n":[1.0,1e5,1e-7,1.23e25,1e16,12345678901234567890,-0.0,3],"s":"x\\u2028<>&\'\\u001b\\u0085"}},{"tool_input":[{"x":1}]}]}',
    );
    assert.deepEqual(getPermissionDenials(result), [
      'Bash: {"n":[1.0,100000.0,1E-07,1.23E+25,10000000000000000.0,12345678901234567890,-0.0,3],"s":"x\\u2028<>&\'\\u001b\\u0085"}',
      'unknown: {"x":1}',
    ]);
  });

  test('writes containers past depth 4 as their [string] form and truncates at 300 characters', () => {
    const deep = parseJson('{"a":{"b":{"c":{"d":{"e":{"n":1.5,"b":true,"z":null,"arr":[1],"o":{"q":1}},"g":{},"h":[{"x":1},"s",null,true,2.5,[1]]}}}}}');
    assert.equal(
      psJson(deep, 4),
      '{"a":{"b":{"c":{"d":{"e":"@{n=1.5; b=True; z=; arr=System.Object[]; o=}","g":"","h":" s  True 2.5 System.Object[]"}}}}}',
    );
    const [long] = getPermissionDenials({ permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'x'.repeat(400) } }] });
    assert.equal(long, `Bash: {"command":"${'x'.repeat(288)}\n[... truncated at 300 characters]`);
  });
});

describe('Get-ClaudeResultText', () => {
  // Not in the POC tests: arrays join with newlines, anything else is [string].
  test('reads the result text, joining an array with newlines', () => {
    assert.equal(getClaudeResultText({ result: 'done' }), 'done');
    assert.equal(getClaudeResultText({ result: ['a', null, true] }), 'a\n\nTrue');
    assert.equal(getClaudeResultText(null), '');
  });
});

describe('Get-ClaudeToolUse', () => {
  test('returns each call from complete assistant messages only', async () => {
    const file = await writeLines([
      '{"type":"system","subtype":"init","tools":["mcp__kentico-feedback__submit_feedback"]}',
      '{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use","name":"mcp__kentico-feedback__submit_feedback"}}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"x"},{"type":"tool_use","name":"mcp__kentico-feedback__submit_feedback","input":{"surface":"kentico-docs-mcp","content":"first"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"a"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__kentico-feedback__submit_feedback","input":{"surface":"xperience-by-kentico","content":"second"}}]}}',
    ]);
    const calls = (await getClaudeToolUse(file, 'mcp__kentico-feedback__submit_feedback')) as Record<string, unknown>[];
    assert.equal(calls.length, 2);
    assert.equal(calls[0].content, 'first');
    assert.equal(calls[1].surface, 'xperience-by-kentico');
  });

  test('returns nothing for a missing file', async () => {
    assert.equal((await getClaudeToolUse(path.join(dir, 'none.jsonl'), 'x')).length, 0);
  });
});
