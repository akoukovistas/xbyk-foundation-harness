import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseMcpListOutput } from '../../src/claude/mcp-list.ts';

describe('ConvertFrom-McpListOutput', () => {
  test('parses names with spaces and every health state', () => {
    const states = parseMcpListOutput(
      [
        'Checking MCP server health...',
        '',
        'claude.ai Kentico Docs MCP: https://docs.kentico.com/mcp - OK Connected',
        'claude.ai Figma: https://mcp.figma.com/mcp - ! Needs authentication',
        'xperience-management-mcp: npx @kentico/management-api-mcp@latest - Pending approval (run `claude` to approve)',
      ].join('\r\n'),
    );
    assert.equal(states.get('claude.ai Kentico Docs MCP'), 'connected');
    assert.equal(states.get('claude.ai Figma'), 'needs-authentication');
    assert.equal(states.get('xperience-management-mcp'), 'not-connected');
  });

  test('returns nothing for output with no servers', () => {
    assert.equal(parseMcpListOutput('No MCP servers configured.').size, 0);
  });

  // Beyond the POC tests: the [ordered]@{} behaviour callers rely on.
  test('looks names up case-insensitively, keeps listing order and treats failures as not connected', () => {
    const states = parseMcpListOutput(
      'playwright: npx @playwright/mcp - ✓ Connected\nkentico-feedback: https://x - ✗ Failed to connect\nold: x - Disconnected\nPlaywright: npx - ✓ Connected\n',
    );
    assert.deepEqual([...states.keys()], ['Playwright', 'kentico-feedback', 'old']);
    assert.equal(states.get('PLAYWRIGHT'), 'connected');
    assert.equal(states.has('Kentico-Feedback'), true);
    assert.equal(states.get('kentico-feedback'), 'not-connected');
    assert.equal(states.get('old'), 'not-connected');
  });
});
