import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { newClaudeSessionId } from '../../src/claude/session.ts';
import { parseClaudeVersion } from '../../src/claude/version.ts';

describe('New-ClaudeSessionId', () => {
  test('returns a GUID the CLI will accept for --session-id', () => {
    assert.match(newClaudeSessionId(), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.notEqual(newClaudeSessionId(), newClaudeSessionId());
  });
});

// Not in the POC tests: Get-ClaudeVersion had none, since it runs the CLI.
describe('Get-ClaudeVersion (parsing)', () => {
  test('joins the output lines with spaces and trims', () => {
    assert.equal(parseClaudeVersion('2.1.296 (Claude Code)\r\n'), '2.1.296 (Claude Code)');
    assert.equal(parseClaudeVersion('  2.1.296 (Claude Code)\nwarning: update available\n'), '2.1.296 (Claude Code) warning: update available');
    assert.equal(parseClaudeVersion(''), '');
  });
});
