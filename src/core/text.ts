// Small text helpers shared by every harness module, ported from the POC's scripts/modules/utils.psm1
// (ConvertTo-Slug, New-RunId, Get-TruncatedText, Get-TailText, Get-AttemptArtifactFileName), plus the .NET string
// semantics the ports need: whitespace, word boundaries, culture-aware ordering and Sort-Object -Unique.
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

// .NET Char.IsWhiteSpace, which is also what \s matches in a .NET regex. JavaScript's set differs by U+0085 and U+FEFF.
export const DOTNET_WHITESPACE = '\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const TRIM = new RegExp(`^[${DOTNET_WHITESPACE}]+|[${DOTNET_WHITESPACE}]+$`, 'g');

// Regex pieces for porting a .NET pattern: NET_SPACE for \s, NET_NON_SPACE for \S.
export const NET_SPACE = `[${DOTNET_WHITESPACE}]`;
export const NET_NON_SPACE = `[^${DOTNET_WHITESPACE}]`;
// .NET's \b is Unicode-aware (word = letters, Mn, Nd, Pc, plus ZWJ/ZWNJ); JS \b only knows [A-Za-z0-9_], so "é429"
// would be a 429 to JS and not to the POC. Use these lookarounds, with the u flag, in place of \b.
const NET_WORD = '[\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}\\u200C\\u200D]';
export const NET_WORD_START = `(?<!${NET_WORD})`;
export const NET_WORD_END = `(?!${NET_WORD})`;

/** .NET String.Trim(). */
export function dotnetTrim(text: string): string {
  return text.replace(TRIM, '');
}

/** A text file as Get-Content -Raw -Encoding UTF8 and StreamReader read it: UTF-8 with a leading BOM dropped. */
export async function readTextFile(file: string): Promise<string> {
  return (await readFile(file, 'utf8')).replace(/^﻿/, '');
}

/**
 * PowerShell's default string ordering (Sort-Object, en-US): culture-aware and case-insensitive. Array.prototype.sort
 * is stable, like Sort-Object, so strings that differ only in case keep their input order.
 */
export function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'en-US', { sensitivity: 'accent' });
}

/** `$values | Sort-Object -Unique` for strings: nulls dropped, sorted, duplicates removed without regard to case. */
export function sortUniqueText(values: readonly (string | null | undefined)[]): string[] {
  const sorted = values.filter((v): v is string => v !== null && v !== undefined).sort(compareText);
  return sorted.filter((value, index) => index === 0 || compareText(sorted[index - 1], value) !== 0);
}

/** ConvertTo-Slug: lowercase, hyphen-separated, filesystem-safe form of a name. */
export function convertToSlug(text: string): string {
  // ToLowerInvariant maps one UTF-16 unit to one, so a character whose lowercase is longer (U+0130) stays as it is; the
  // case-insensitive .NET class [^a-z0-9] then counts that U+0130 as a letter.
  let lower = '';
  for (const char of text) {
    const mapped = char.toLowerCase();
    lower += mapped.length === char.length ? mapped : char;
  }
  return lower.replace(/[^a-z0-9İ]+/g, '-').replace(/^-+|-+$/g, '');
}

/** New-RunId: '<utc yyyyMMdd-HHmmss>-<slug>'. */
export function newRunId(projectName: string, now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${stamp}-${convertToSlug(projectName)}`;
}

/** Get-TruncatedText: shortens text to a maximum length, marking that it was cut. */
export function getTruncatedText<T extends string | null | undefined>(text: T, maximumLength = 2000): T | string {
  if (!text) return text;
  if (text.length <= maximumLength) return text;
  return `${text.substring(0, maximumLength)}\n[... truncated at ${maximumLength} characters]`;
}

// Playwright workers each print Node's NO_COLOR/FORCE_COLOR warning; it is noise in a tail of e2e evidence.
const TAIL_NOISE = new RegExp(`Warning: The 'NO_COLOR' env is ignored|^[${DOTNET_WHITESPACE}]*\\(Use \`node --trace-warnings|^[${DOTNET_WHITESPACE}]*$`, 'i');

/** Get-TailText: the last lines of a text file that are not runtime noise, or '' when it is missing or unreadable. */
export async function getTailText(file: string, lineCount = 30): Promise<string> {
  if (!existsSync(file) || !statSync(file).isFile()) return '';
  let text: string;
  try {
    text = (await readFile(file, 'utf8')).replace(/^﻿/, '');
  } catch {
    return '';
  }
  const lines = splitLines(text).filter((line) => !TAIL_NOISE.test(line));
  return lineCount > 0 ? lines.slice(-lineCount).join('\n') : '';
}

/** Lines as Get-Content reads them: CRLF, LF and lone CR all end a line, and a final line ending adds no empty line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (/(\r\n|\n|\r)$/.test(text)) lines.pop();
  return lines;
}

const ATTEMPT_KINDS = ['run-result', 'judge-verdict', 'judge-merged'] as const;
export type AttemptArtifactKind = (typeof ATTEMPT_KINDS)[number];

/** Get-AttemptArtifactFileName: name of a per-attempt evidence artifact. The kind is checked without regard to case. */
export function getAttemptArtifactFileName(kind: AttemptArtifactKind | string, attempt: number): string {
  if (!ATTEMPT_KINDS.some((k) => k === kind.toLowerCase())) {
    throw new Error(`Cannot validate argument on parameter 'Kind'. The argument "${kind}" does not belong to the set "${ATTEMPT_KINDS.join(',')}".`);
  }
  if (!Number.isInteger(attempt)) throw new Error(`Cannot convert value "${attempt}" to type "System.Int32".`);
  return `${kind}-${attempt}.json`;
}
