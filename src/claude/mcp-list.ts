// Parses `claude mcp list`. Port of ConvertFrom-McpListOutput in the POC's scripts/modules/claude.psm1.
import { dotnetTrim, NET_NON_SPACE, NET_SPACE, NET_WORD_START } from '../core/text.ts';

export type McpState = 'connected' | 'needs-authentication' | 'not-connected';

/**
 * Server name -> state, in listing order. Like the POC's [ordered]@{} it ignores case: get('Playwright') finds
 * 'playwright', and a later spelling of a name replaces the key but keeps its position.
 */
export class McpServerStates extends Map<string, McpState> {
  get(name: string): McpState | undefined {
    const key = this.keyFor(name);
    return key === undefined ? undefined : super.get(key);
  }

  has(name: string): boolean {
    return this.keyFor(name) !== undefined;
  }

  delete(name: string): boolean {
    const key = this.keyFor(name);
    return key === undefined ? false : super.delete(key);
  }

  set(name: string, state: McpState): this {
    const key = this.keyFor(name);
    if (key === undefined || key === name) return super.set(name, state);
    // OrderedDictionary's indexer replaces the entry in place, new spelling included.
    const entries = [...super.entries()].map(([k, v]): [string, McpState] => (k === key ? [name, state] : [k, v]));
    super.clear();
    for (const [k, v] of entries) super.set(k, v);
    return this;
  }

  private keyFor(name: string): string | undefined {
    const lower = name.toLowerCase();
    for (const key of super.keys()) if (key.toLowerCase() === lower) return key;
    return undefined;
  }
}

const SERVER_LINE = new RegExp(`^${NET_SPACE}*(?<name>[^:]{1,120}?)${NET_SPACE}*:${NET_SPACE}*${NET_NON_SPACE}`, 'u');
const NOT_A_SERVER = /^(Checking|MCP|No MCP)/i;
const FAILED = new RegExp(`${NET_WORD_START}fail|${NET_WORD_START}error|disconnect`, 'iu');

/**
 * ConvertFrom-McpListOutput: 'claude mcp list' as server name -> 'connected', 'needs-authentication' or
 * 'not-connected'. Names may contain spaces, as the claude.ai connectors do.
 */
export function parseMcpListOutput(text: string): McpServerStates {
  const states = new McpServerStates();
  for (const line of text.split(/\r?\n/)) {
    const match = SERVER_LINE.exec(line);
    if (!match) continue;
    const name = dotnetTrim(match.groups?.name ?? '');
    if (!name || NOT_A_SERVER.test(name)) continue;
    if (/needs authentication/i.test(line)) states.set(name, 'needs-authentication');
    else if (/connected/i.test(line) && !FAILED.test(line)) states.set(name, 'connected');
    else states.set(name, 'not-connected');
  }
  return states;
}
