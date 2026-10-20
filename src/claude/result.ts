// Reads what a headless Claude Code run left behind: the result record, the tool calls it made, how it used the
// Kentico Docs MCP and skills, its final text and its permission denials. Port of the parsing half of the POC's
// scripts/modules/claude.psm1 (Get-ClaudeResult, Get-ClaudeToolUse, Get-BestPracticeUse, Get-ClaudeResultText,
// Get-PermissionDenial, Get-RepeatedPermissionDenial).
//
// This is a parity port: run records are compared with goldens recorded from the POC, so the PowerShell semantics
// these functions lean on (case-insensitive -eq/-match/-like, truthiness, [string] casts, .NET regex classes,
// ConvertFrom-Json/ConvertTo-Json number handling) are reproduced by the helpers in the first half of this file.
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

export type OutputFormat = 'text' | 'json' | 'stream-json';

export interface ReadOptions {
  /** Where Write-Warning output goes; default stderr with PowerShell's 'WARNING: ' prefix. */
  warn?: (message: string) => void;
}

const defaultWarn = (message: string) => console.warn(`WARNING: ${message}`);

// ---------------------------------------------------------------------------------------------------------------
// PowerShell semantics
// ---------------------------------------------------------------------------------------------------------------

// .NET's \s and Char.IsWhiteSpace: JS \s and String.trim() also take U+FEFF but not U+0085.
export const NET_SPACE = '[\\t\\n\\v\\f\\r\\x85\\p{Z}]';
export const NET_NON_SPACE = '[^\\t\\n\\v\\f\\r\\x85\\p{Z}]';
// .NET's \b is Unicode-aware (word = letters, Mn, Nd, Pc, plus ZWJ/ZWNJ); JS \b only knows [A-Za-z0-9_], so
// "é429" would be a 429 to JS and not to the POC. Use these lookarounds (with the u flag) in place of \b.
const NET_WORD = '[\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}\\u200C\\u200D]';
export const NET_WORD_START = `(?<!${NET_WORD})`;
export const NET_WORD_END = `(?!${NET_WORD})`;

const NET_TRIM = new RegExp(`^${NET_SPACE}+|${NET_SPACE}+$`, 'gu');

/** String.Trim() as .NET does it. */
export function netTrim(text: string): string {
  return text.replace(NET_TRIM, '');
}

/** Get-Content -Encoding UTF8 and StreamReader both drop a leading UTF-8 byte order mark. */
async function readText(file: string): Promise<string> {
  return (await readFile(file, 'utf8')).replace(/^﻿/, '');
}

/** Test-Path -LiteralPath <file> -PathType Leaf. */
export function isFile(file: string): boolean {
  try {
    return existsSync(file) && statSync(file).isFile();
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Get-PropertyValue (utils.psm1): reads a dotted property path, returning `fallback` when a segment is missing or
 * the value is null. PSObject property lookup is case-insensitive, so an exact key wins and any casing is accepted.
 * Scalars and arrays have no JSON properties here; PowerShell would expose .NET members such as 'Length', which no
 * caller asks for.
 */
export function getProperty(input: unknown, name: string, fallback: unknown = null): unknown {
  let current: unknown = input;
  for (const segment of name.split('.')) {
    if (current === null || current === undefined) return fallback;
    if (!isRecord(current)) return fallback;
    if (Object.prototype.hasOwnProperty.call(current, segment)) {
      current = current[segment];
      continue;
    }
    const lower = segment.toLowerCase();
    const key = Object.keys(current).find((k) => k.toLowerCase() === lower);
    if (key === undefined) return fallback;
    current = current[key];
  }
  return current === null || current === undefined ? fallback : current;
}

/** @(...) around a value a function returned: null is empty, an array stays, anything else is one element. */
export function asArray(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** LanguagePrimitives.IsTrue, i.e. `if ($x)`, `-not $x` and `[bool] $x`: a one-element array is its element. */
export function psTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length === 0 ? false : value.length === 1 ? psTruthy(value[0]) : true;
  return true;
}

/** `$value -eq 'text'`: case-insensitive for strings, the right side converted to the left's type, a filter on arrays. */
export function psEquals(value: unknown, text: string): boolean {
  if (Array.isArray(value)) return psTruthy(value.filter((item) => psEquals(item, text)));
  if (typeof value === 'string') return value.toLowerCase() === text.toLowerCase();
  // [bool] 'tool_use' is $true, so $true -eq 'tool_use' holds.
  if (typeof value === 'boolean') return value === (text.length > 0);
  if (typeof value === 'number') return text.trim() !== '' && Number(text) === value;
  return false;
}

/** `$value -ne 'text'`, which on an array is the filter of the elements that differ. */
export function psNotEquals(value: unknown, text: string): boolean {
  if (Array.isArray(value)) return psTruthy(value.filter((item) => !psEquals(item, text)));
  return value !== null && value !== undefined ? !psEquals(value, text) : true;
}

/** A finite double as ToString() ('G', scientific from 1E+15) or ToString('R') (from 1E+17) prints it, invariant culture. */
function netDouble(value: number, roundTrip: boolean): string {
  if (Object.is(value, -0)) return '-0';
  const [mantissa, exponentText] = value.toExponential().split('e');
  const exponent = Number(exponentText);
  if (exponent > -5 && exponent < (roundTrip ? 17 : 15)) return String(value);
  return `${mantissa}E${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
}

/** [string] of a number when it is not known whether ConvertFrom-Json made it an Int64 or a Double. */
function numberText(value: number): string {
  return Number.isInteger(value) && Math.abs(value) < 1e15 && !Object.is(value, -0) ? String(value) : netDouble(value, false);
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return numberText(value);
  return String(value);
}

// Inside a [string] conversion a nested PSCustomObject renders as '' and an array as its type name.
function nestedText(value: unknown): string {
  if (Array.isArray(value)) return 'System.Object[]';
  if (isRecord(value)) return '';
  return scalarText(value);
}

/**
 * [string] $value and "$value": arrays join with a space, a PSCustomObject reads '@{a=1; b=x}' (or '' when it has
 * no properties). ConvertFrom-Json also turns ISO date strings into DateTime, which [string] then prints in
 * invariant format; that is not reproduced (no Claude result field is a bare timestamp).
 */
export function psString(value: unknown): string {
  if (Array.isArray(value)) return value.map(nestedText).join(' ');
  if (isRecord(value)) {
    const entries = Object.entries(value);
    return entries.length === 0 ? '' : `@{${entries.map(([k, v]) => `${k}=${nestedText(v)}`).join('; ')}}`;
  }
  return scalarText(value);
}

/** [int] $value: banker's rounding, $null is 0, out of range throws as the cast does. */
export function psInt(value: unknown): number {
  const number = psDouble(value);
  const rounded = Math.round(number);
  const result = Math.abs(number % 1) === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
  if (!Number.isFinite(result) || result > 2147483647 || result < -2147483648) {
    throw new TypeError(`Cannot convert value "${psString(value)}" to type "System.Int32".`);
  }
  return result;
}

/** [double] $value: $null and '' are 0, a non-numeric string throws. */
export function psDouble(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    if (netTrim(value) === '') return 0;
    const number = Number(netTrim(value));
    if (!Number.isNaN(number)) return number;
  }
  throw new TypeError(`Cannot convert value "${psString(value)}" to type "System.Double".`);
}

// ConvertFrom-Json (Newtonsoft) keeps a number token's kind: with '.', 'e' or 'E' it is a Double, otherwise an Int64
// (or BigInteger). JSON.parse forgets that, and ConvertTo-Json prints a Double 2.0 as "2.0" and 1e-7 as "1E-07", so
// the source text of every number is kept here, keyed by the object or array that holds it.
const numberSources = new WeakMap<object, Map<string, string>>();

/** JSON.parse that remembers each number's source text for psJson. */
export function parseJson(text: string): unknown {
  return JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
    if (typeof value === 'number' && context?.source !== undefined) {
      let sources = numberSources.get(this);
      if (!sources) numberSources.set(this, (sources = new Map()));
      sources.set(key, context.source);
    }
    return value;
  });
}

function jsonNumber(value: number, holder: object | undefined, key: string): string {
  const source = holder ? numberSources.get(holder)?.get(key) : undefined;
  const isDouble = source !== undefined ? /[.eE]/.test(source) : !Number.isSafeInteger(value);
  if (!isDouble) return source !== undefined ? BigInt(source).toString() : String(value);
  // Newtonsoft writes ToString('R') and adds '.0' when that looks like an integer.
  const text = netDouble(value, true);
  return /[.E]/.test(text) ? text : `${text}.0`;
}

// Newtonsoft's default escaping: control characters, quote, backslash, and U+0085/U+2028/U+2029; '<', '>', '&',
// '\'' and non-ASCII stay as they are. A lone surrogate is written raw (JSON.stringify would escape it).
function jsonString(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const code = text.charCodeAt(i);
    if (char === '"') out += '\\"';
    else if (char === '\\') out += '\\\\';
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (char === '\t') out += '\\t';
    else if (char === '\b') out += '\\b';
    else if (char === '\f') out += '\\f';
    else if (code < 0x20 || code === 0x85 || code === 0x2028 || code === 0x2029) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += char;
  }
  return `${out}"`;
}

function jsonValue(value: unknown, depth: number, maxDepth: number, holder: object | undefined, key: string): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return jsonNumber(value, holder, key);
  if (typeof value === 'string') return jsonString(value);
  // Past -Depth a container is written as its [string] form (with a warning, which the POC discards).
  if (depth > maxDepth) return jsonString(psString(value));
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => jsonValue(item, depth + 1, maxDepth, value, String(index))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const members = Object.keys(record).map((k) => `${jsonString(k)}:${jsonValue(record[k], depth + 1, maxDepth, record, k)}`);
  return `{${members.join(',')}}`;
}

/**
 * `$value | ConvertTo-Json -Depth <depth> -Compress` for a value read with parseJson. The pipe unrolls an array: an
 * empty one sends nothing (null), a one-element array is written as its element. JS orders integer-like keys
 * first; PowerShell keeps the source order (no Claude tool input has such keys).
 */
export function psJson(value: unknown, depth: number, holder?: object, key = ''): string | null {
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.length === 1) return jsonValue(value[0], 0, depth, value, '0');
  }
  return jsonValue(value, 0, depth, holder, key);
}

/** Get-TruncatedText (utils.psm1). */
export function truncateText(text: string, maximumLength = 2000): string {
  if (!text || text.length <= maximumLength) return text;
  return `${text.substring(0, maximumLength)}\n[... truncated at ${maximumLength} characters]`;
}

/** [System.IO.File]::ReadLines: '\r\n', '\n' and a lone '\r' all end a line. */
function readLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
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
  if (!raw || !netTrim(raw)) return null;

  if (format === 'stream-json') {
    let resultLine: string | null = null;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = netTrim(line);
      if (!trimmed.startsWith('{')) continue;
      if (!RESULT_TYPE.test(trimmed)) continue;
      resultLine = trimmed;
    }
    if (!resultLine) {
      warn(`No stream-json result line found in ${source}.`);
      return null;
    }
    try {
      return parseJson(resultLine);
    } catch (error) {
      warn(`The stream-json result line in ${source} is not valid JSON: ${(error as Error).message}`);
      return null;
    }
  }

  try {
    return parseJson(raw);
  } catch (error) {
    warn(`Claude stdout is not valid JSON (${source}): ${(error as Error).message}`);
    return null;
  }
}

/** Get-ClaudeResult: the result record in a run's stdout file, or null when the file is missing or unparsable. */
export async function getClaudeResult(outputFile: string, format: OutputFormat = 'json', options: ReadOptions = {}): Promise<unknown> {
  if (!isFile(outputFile)) return null;
  return parseClaudeResult(await readText(outputFile), format, outputFile, options);
}

/** The tool_use blocks of a complete assistant message line, or none for any other line. */
function toolUseBlocks(line: string, mustContain: string): unknown[] {
  // Only complete assistant messages: partial-message events would count each call twice. The prefix and the
  // containment checks are ordinal (case-sensitive), unlike the -eq comparisons that follow them.
  if (!line.startsWith('{"type":"assistant"') || !line.includes(mustContain)) return [];
  let message: unknown;
  try {
    message = parseJson(line);
  } catch {
    return [];
  }
  return asArray(getProperty(message, 'message.content', []));
}

/** Get-ClaudeToolUse: the inputs of every call a stream-json run made to one tool, in order. */
export async function getClaudeToolUse(outputFile: string, toolName: string): Promise<unknown[]> {
  if (!isFile(outputFile)) return [];
  const inputs: unknown[] = [];
  for (const line of readLines(await readText(outputFile))) {
    for (const block of toolUseBlocks(line, toolName)) {
      if (psEquals(getProperty(block, 'type'), 'tool_use') && psEquals(getProperty(block, 'name'), toolName)) {
        inputs.push(getProperty(block, 'input'));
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
    for (const line of readLines(await readText(outputFile))) {
      for (const block of toolUseBlocks(line, '"tool_use"')) {
        if (psNotEquals(getProperty(block, 'type'), 'tool_use')) continue;
        const name = psString(getProperty(block, 'name'));
        if (DOCS_MCP.test(name)) docsMcpCalls++;
        else if (psEquals(name, 'Skill')) {
          const skill = psString(getProperty(block, 'input.skill'));
          // -like is case-insensitive; List<string>.Contains is not.
          if (skill.toLowerCase().startsWith('kentico-') && !pluginSkills.includes(skill)) pluginSkills.push(skill);
        } else if (['Edit', 'Write', 'MultiEdit'].some((tool) => psEquals(name, tool))) {
          const file = psString(getProperty(block, 'input.file_path'));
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
  const text = getProperty(claudeResult, 'result');
  if (Array.isArray(text)) return text.map(nestedText).join('\n');
  return psString(text);
}

/**
 * Get-PermissionDenial: the permission_denials the CLI reported, as 'tool: input' strings. A denial does not fail
 * a run, so the pipeline records them as evidence.
 */
export function getPermissionDenials(claudeResult: unknown): string[] {
  const denials = getProperty(claudeResult, 'permission_denials');
  if (!psTruthy(denials)) return [];
  return asArray(denials).map((denial) => {
    const toolName = getProperty(denial, 'tool_name', getProperty(denial, 'tool', 'unknown'));
    const input = getProperty(denial, 'tool_input');
    const rendered = input !== null ? (psJson(input, 4, denial as object, findKey(denial, 'tool_input')) ?? '') : '';
    return `${psString(toolName)}: ${truncateText(rendered, 300)}`;
  });
}

// The key getProperty matched, so psJson can find the number sources of a scalar tool_input.
function findKey(record: unknown, name: string): string {
  if (!isRecord(record) || Object.prototype.hasOwnProperty.call(record, name)) return name;
  return Object.keys(record).find((k) => k.toLowerCase() === name) ?? name;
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
