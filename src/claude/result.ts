// Reads what a headless Claude Code run left behind: the result record, the tool calls it made, how it used the
// Kentico Docs MCP and skills, its final text and its permission denials. Port of the parsing half of the POC's
// scripts/modules/claude.psm1 (Get-ClaudeResult, Get-ClaudeToolUse, Get-BestPracticeUse, Get-ClaudeResultText,
// Get-PermissionDenial, Get-RepeatedPermissionDenial).
//
// This is a parity port: run records are compared with goldens recorded from the POC, so the PowerShell semantics
// these functions lean on (case-insensitive -eq/-match/-like, truthiness, [string] casts, .NET regex classes,
// ConvertFrom-Json/ConvertTo-Json number handling) come from src/core/json.ts and src/core/text.ts. Claude's output is
// read by plain ConvertFrom-Json, so every value here is a PSCustomObject (PS_CUSTOM_OBJECT) with PowerShell's numbers.
import { existsSync, statSync } from 'node:fs';

import {
  getPropertyValue, parseJson, psArray, psCustomObjectString, psElementString, psEquals, psJson, psNotEquals, psTruthy,
  PS_CUSTOM_OBJECT,
} from '../core/json.ts';
import { dotnetTrim, getTruncatedText, NET_SPACE, readTextFile, splitLines } from '../core/text.ts';

export type OutputFormat = 'text' | 'json' | 'stream-json';

export interface ReadOptions {
  /** Where Write-Warning output goes; default stderr with PowerShell's 'WARNING: ' prefix. */
  warn?: (message: string) => void;
}

const defaultWarn = (message: string) => console.warn(`WARNING: ${message}`);

/** Test-Path -LiteralPath <file> -PathType Leaf. */
export function isFile(file: string): boolean {
  try {
    return existsSync(file) && statSync(file).isFile();
  } catch {
    return false;
  }
}

/** ConvertFrom-Json of one line or document of Claude output: numbers keep their PowerShell kind. */
export function parseClaudeJson(text: string): unknown {
  return parseJson(text, { preserveNumbers: true });
}

/** Get-PropertyValue on a value read from Claude output (PSCustomObject: names match without regard to case). */
export function getClaudeProperty(input: unknown, name: string, fallback: unknown = null): unknown {
  return getPropertyValue(input, name, fallback, PS_CUSTOM_OBJECT);
}

// ---------------------------------------------------------------------------------------------------------------
// Result record
// ---------------------------------------------------------------------------------------------------------------

// -match is case-insensitive, and the POC matches anywhere in the line.
const RESULT_TYPE = new RegExp(`"type"${NET_SPACE}*:${NET_SPACE}*"result"`, 'iu');

/**
 * Get-ClaudeResult on text already read: the last {"type":"result"} line of a stream-json run, or the whole text
 * for the json format. Null when there is none or it does not parse (a killed run's last line is often partial;
 * an earlier result line is then deliberately not used, as in the POC).
 */
export function parseClaudeResult(raw: string, format: OutputFormat = 'json', source = 'Claude stdout', options: ReadOptions = {}): unknown {
  const warn = options.warn ?? defaultWarn;
  if (!raw || !dotnetTrim(raw)) return null;

  if (format === 'stream-json') {
    let resultLine: string | null = null;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = dotnetTrim(line);
      if (!trimmed.startsWith('{')) continue;
      if (!RESULT_TYPE.test(trimmed)) continue;
      resultLine = trimmed;
    }
    if (!resultLine) {
      warn(`No stream-json result line found in ${source}.`);
      return null;
    }
    try {
      return parseClaudeJson(resultLine);
    } catch (error) {
      warn(`The stream-json result line in ${source} is not valid JSON: ${(error as Error).message}`);
      return null;
    }
  }

  try {
    return parseClaudeJson(raw);
  } catch (error) {
    warn(`Claude stdout is not valid JSON (${source}): ${(error as Error).message}`);
    return null;
  }
}

/** Get-ClaudeResult: the result record in a run's stdout file, or null when the file is missing or unparsable. */
export async function getClaudeResult(outputFile: string, format: OutputFormat = 'json', options: ReadOptions = {}): Promise<unknown> {
  if (!isFile(outputFile)) return null;
  return parseClaudeResult(await readTextFile(outputFile), format, outputFile, options);
}

/** The tool_use blocks of a complete assistant message line, or none for any other line. */
function toolUseBlocks(line: string, mustContain: string): unknown[] {
  // Only complete assistant messages: partial-message events would count each call twice. The prefix and the
  // containment checks are ordinal (case-sensitive), unlike the -eq comparisons that follow them.
  if (!line.startsWith('{"type":"assistant"') || !line.includes(mustContain)) return [];
  let message: unknown;
  try {
    message = parseClaudeJson(line);
  } catch {
    return [];
  }
  return psArray(getClaudeProperty(message, 'message.content', []));
}

/** Get-ClaudeToolUse: the inputs of every call a stream-json run made to one tool, in order. */
export async function getClaudeToolUse(outputFile: string, toolName: string): Promise<unknown[]> {
  if (!isFile(outputFile)) return [];
  const inputs: unknown[] = [];
  for (const line of splitLines(await readTextFile(outputFile))) {
    for (const block of toolUseBlocks(line, toolName)) {
      if (psEquals(getClaudeProperty(block, 'type'), 'tool_use') && psEquals(getClaudeProperty(block, 'name'), toolName)) {
        inputs.push(getClaudeProperty(block, 'input'));
      }
    }
  }
  return inputs;
}

export interface BestPracticeUse {
  docsMcpCalls: number;
  pluginSkills: string[];
  codeFiles: string[];
  followed: boolean;
}

// .NET '.' stops only at '\n'; JS '.' also stops at '\r', U+2028 and U+2029.
const DOCS_MCP = /^mcp__[^\n]*kentico[^\n]*docs|^mcp__[^\n]*docs[^\n]*kentico/iu;
// .NET '$' also matches before a final '\n'.
const CODE_FILE = /\.(cs|cshtml)(?=\n?$)/iu;
const TEST_PROJECT_FILE = /[\\/][^\\/]*\.Tests[\\/]/iu;

/**
 * Get-BestPracticeUse: how a stream-json run used the Kentico Docs MCP and the KentiCopilot skills, and which
 * Xperience code files it edited.
 */
export async function getBestPracticeUse(outputFile: string): Promise<BestPracticeUse> {
  let docsMcpCalls = 0;
  const pluginSkills: string[] = [];
  const codeFiles: string[] = [];
  if (isFile(outputFile)) {
    for (const line of splitLines(await readTextFile(outputFile))) {
      for (const block of toolUseBlocks(line, '"tool_use"')) {
        if (psNotEquals(getClaudeProperty(block, 'type'), 'tool_use')) continue;
        const name = psCustomObjectString(getClaudeProperty(block, 'name'));
        if (DOCS_MCP.test(name)) docsMcpCalls++;
        else if (psEquals(name, 'Skill')) {
          const skill = psCustomObjectString(getClaudeProperty(block, 'input.skill'));
          // -like is case-insensitive; List<string>.Contains is not.
          if (skill.toLowerCase().startsWith('kentico-') && !pluginSkills.includes(skill)) pluginSkills.push(skill);
        } else if (['Edit', 'Write', 'MultiEdit'].some((tool) => psEquals(name, tool))) {
          const file = psCustomObjectString(getClaudeProperty(block, 'input.file_path'));
          if (CODE_FILE.test(file) && !TEST_PROJECT_FILE.test(file) && !codeFiles.includes(file)) codeFiles.push(file);
        }
      }
    }
  }
  return {
    docsMcpCalls,
    pluginSkills,
    codeFiles,
    followed: codeFiles.length === 0 || (docsMcpCalls > 0 && pluginSkills.length > 0),
  };
}

/** Get-ClaudeResultText: the final assistant text of a run, from the result record. */
export function getClaudeResultText(claudeResult: unknown): string {
  const text = getClaudeProperty(claudeResult, 'result');
  if (Array.isArray(text)) return text.map((item) => psElementString(item, PS_CUSTOM_OBJECT)).join('\n');
  return psCustomObjectString(text);
}

/**
 * Get-PermissionDenial: the permission_denials the CLI reported, as 'tool: input' strings. A denial does not fail
 * a run, so the pipeline records them as evidence.
 */
export function getPermissionDenials(claudeResult: unknown): string[] {
  const denials = getClaudeProperty(claudeResult, 'permission_denials');
  if (!psTruthy(denials)) return [];
  return psArray(denials).map((denial) => {
    const toolName = getClaudeProperty(denial, 'tool_name', getClaudeProperty(denial, 'tool', 'unknown'));
    const input = getClaudeProperty(denial, 'tool_input');
    const rendered = input !== null ? (psJson(input, 4) ?? '') : '';
    return `${psCustomObjectString(toolName)}: ${getTruncatedText(rendered, 300)}`;
  });
}

/**
 * Get-RepeatedPermissionDenial: the denials that mark a session permission-blocked rather than inconvenienced. A
 * builder denied once or twice that switched tool has still done its work; a session is blocked when one tool keeps
 * being refused (3+) or the denials pile up (5+). The POC returns Group-Object groups in the first case and the
 * denials in the second, and every caller only counts them, so this returns the repeated tool names (one per tool,
 * grouped case-insensitively as Group-Object does) or the denials.
 */
export function getRepeatedPermissionDenials(denials: readonly string[] = []): string[] {
  const groups = new Map<string, { name: string; count: number }>();
  for (const denial of denials) {
    const name = String(denial ?? '').split(':')[0];
    const group = groups.get(name.toLowerCase());
    if (group) group.count++;
    else groups.set(name.toLowerCase(), { name, count: 1 });
  }
  const repeated = [...groups.values()].filter((group) => group.count >= 3).map((group) => group.name);
  if (denials.length >= 5 && repeated.length === 0) return [...denials];
  return repeated;
}
