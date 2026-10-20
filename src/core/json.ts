// JSON files and values with the POC's PowerShell semantics (scripts/modules/utils.psm1: Read-JsonFile,
// Write-JsonFile, Get-PropertyValue). The output of toPsJson is byte-identical to PowerShell 7's ConvertTo-Json
// (Newtonsoft, indented with two spaces), so files the parity goldens compare - stage-spec.resolved.json, the e2e
// tables and every {{spec:...}} value in a prompt - come out the same as the POC wrote them.
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { dotnetTrim } from './text.ts';

/**
 * A JSON number PowerShell holds as a double although its value is integral (`52.0`, `1e2`, `-0.0`). ConvertTo-Json
 * writes it back as `52.0`, which a plain JavaScript number cannot remember. Only produced when reading with
 * `preserveNumbers`.
 */
export class JsonDouble {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
  valueOf(): number {
    return this.value;
  }
  toJSON(): number {
    return this.value;
  }
}

/** An integer beyond JavaScript's safe range; PowerShell keeps it exactly (Int64 or BigInteger). */
export class JsonBigInteger {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  valueOf(): number {
    return Number(this.text);
  }
  toJSON(): number {
    return Number(this.text);
  }
}

export interface ParseOptions {
  /**
   * Keep what a plain number loses: integral doubles become JsonDouble, unsafe integers JsonBigInteger. Use it when
   * the value is written back (Resolve-StageSpec, Add-RevisionRoute) or rendered into a prompt.
   */
  preserveNumbers?: boolean;
}

/** JSON.parse with PowerShell's number model when asked. */
export function parseJson(text: string, options: ParseOptions = {}): unknown {
  if (!options.preserveNumbers) return JSON.parse(text);
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number' || !context?.source) return value;
    const source = context.source;
    if (/[.eE]/.test(source)) {
      return Number.isInteger(value) || Object.is(value, -0) ? new JsonDouble(value) : value;
    }
    return Number.isSafeInteger(value) ? value : new JsonBigInteger(source);
  });
}

export interface ReadJsonOptions extends ParseOptions {}

/**
 * Read-JsonFile: null when the file does not exist or is blank. A UTF-8 BOM is ignored. Like `$raw | ConvertFrom-Json`,
 * a top-level array is enumerated: an empty one reads as null and a one-element one as its element.
 */
export async function readJsonFile(file: string, options: ReadJsonOptions = {}): Promise<unknown> {
  if (!existsSync(file) || !statSync(file).isFile()) return null;
  const raw = (await readFile(file, 'utf8')).replace(/^﻿/, '');
  if (!dotnetTrim(raw)) return null;
  return enumerateTopLevel(parseJson(raw, options));
}

// What PowerShell's pipeline does to an array on its way in or out of a cmdlet.
function enumerateTopLevel(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  if (value.length === 0) return null;
  return value.length === 1 ? value[0] : value;
}

export interface WriteJsonOptions {
  /** Line ending, default the platform's (PowerShell writes Environment.NewLine). */
  eol?: string;
}

/**
 * Write-JsonFile: `$InputObject | ConvertTo-Json | Set-Content -Encoding UTF8` - UTF-8 without a BOM, a trailing
 * newline, the parent directory created. Piping enumerates a top-level array: an empty one is written as `null` and a
 * one-element one as its element. Returns the path. ConvertTo-Json's -Depth truncation is not reproduced.
 */
export async function writeJsonFile(file: string, value: unknown, options: WriteJsonOptions = {}): Promise<string> {
  const eol = options.eol ?? os.EOL;
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, toPsJson(enumerateTopLevel(value), { eol }) + eol, 'utf8');
  return file;
}

export interface PsJsonOptions {
  /** ConvertTo-Json -Compress. */
  compress?: boolean;
  eol?: string;
}

/** ConvertTo-Json -AsArray formatting of any value (no pipeline enumeration; callers do that themselves). */
export function toPsJson(value: unknown, options: PsJsonOptions = {}): string {
  const eol = options.eol ?? os.EOL;
  const compress = options.compress ?? false;
  const write = (current: unknown, indent: string): string => {
    if (current === null || current === undefined) return 'null';
    if (typeof current === 'string') return quoteJson(current);
    if (typeof current === 'boolean') return current ? 'true' : 'false';
    if (typeof current === 'number') return jsonNumber(current);
    if (typeof current === 'bigint') return current.toString();
    if (current instanceof JsonDouble) return jsonDouble(current.value);
    if (current instanceof JsonBigInteger) return current.text;
    if (current instanceof Date) return quoteJson(dateText(current));
    const inner = indent + '  ';
    if (Array.isArray(current)) {
      if (current.length === 0) return '[]';
      const items = current.map((item) => write(item, inner));
      return compress ? `[${items.join(',')}]` : `[${eol}${items.map((i) => inner + i).join(`,${eol}`)}${eol}${indent}]`;
    }
    const entries = current instanceof Map ? [...current.entries()].map(([k, v]) => [String(k), v] as const) : Object.entries(current as object);
    if (entries.length === 0) return '{}';
    const items = entries.map(([key, item]) => `${quoteJson(key)}:${compress ? '' : ' '}${write(item, inner)}`);
    return compress ? `{${items.join(',')}}` : `{${eol}${items.map((i) => inner + i).join(`,${eol}`)}${eol}${indent}}`;
  };
  return write(value, '');
}

// Newtonsoft's default escaping: control characters, the quote, the backslash, NEL and the two Unicode line breaks.
export function quoteJson(text: string): string {
  let out = '"';
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    switch (code) {
      case 0x22: out += '\\"'; break;
      case 0x5c: out += '\\\\'; break;
      case 0x08: out += '\\b'; break;
      case 0x09: out += '\\t'; break;
      case 0x0a: out += '\\n'; break;
      case 0x0c: out += '\\f'; break;
      case 0x0d: out += '\\r'; break;
      default:
        out += code < 0x20 || code === 0x85 || code === 0x2028 || code === 0x2029
          ? `\\u${code.toString(16).padStart(4, '0')}`
          : text[index];
    }
  }
  return `${out}"`;
}

const INT64_LIMIT = 2 ** 63;

// A JavaScript number in JSON: integral values are PowerShell integers, everything else a double.
function jsonNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < INT64_LIMIT) return BigInt(value).toString();
  return jsonDouble(value);
}

// Newtonsoft writes a double with the round-trip format and makes sure it reads back as one.
function jsonDouble(value: number): string {
  if (!Number.isFinite(value)) return quoteJson(dotnetDouble(value));
  const text = dotnetDouble(value);
  return /[.E]/.test(text) ? text : `${text}.0`;
}

/**
 * .NET's double.ToString("R", InvariantCulture): the shortest round-trip digits, fixed notation for a decimal exponent
 * in [-4, 17), scientific (`1E+17`, `1.5E-07`) outside it.
 */
export function dotnetDouble(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity';
  if (value === 0) return Object.is(value, -0) ? '-0' : '0';
  const sign = value < 0 ? '-' : '';
  const [mantissa, exponentText] = Math.abs(value).toExponential().split('e');
  const digits = mantissa.replace('.', '');
  const exponent = Number(exponentText);
  if (exponent >= 17 || exponent < -4) {
    const scientific = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${scientific}E${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  if (exponent < 0) return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
  const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, '0');
  const fraction = digits.slice(exponent + 1);
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

function dateText(value: Date): string {
  return value.toISOString().replace(/\.?0+Z$/, 'Z');
}

// ---------------------------------------------------------------- PowerShell value semantics ---

/** PowerShell's `[string]` cast and string interpolation of a JSON value. */
export function psString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) < INT64_LIMIT ? BigInt(value).toString() : dotnetDouble(value);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof JsonDouble) return dotnetDouble(value.value);
  if (value instanceof JsonBigInteger) return value.text;
  if (Array.isArray(value)) return value.map(psString).join(' ');
  return 'System.Management.Automation.OrderedHashtable';
}

/** PowerShell's `[int]` cast: rounds half to even, reads numeric strings, throws on anything else. */
export function psInt(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const number = value instanceof JsonDouble || value instanceof JsonBigInteger ? value.valueOf() : typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || Math.abs(number) > 2147483647.5) {
    throw new Error(`Cannot convert value "${psString(value)}" to type "System.Int32".`);
  }
  const floor = Math.floor(number);
  const difference = number - floor;
  if (difference > 0.5) return floor + 1;
  if (difference < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** PowerShell truthiness (`if ($x)`, `-not $x`). */
export function psTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.length > 0;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (value instanceof JsonDouble) return value.value !== 0;
  if (Array.isArray(value)) {
    if (value.length === 0) return false;
    return value.length === 1 ? psTruthy(value[0]) : true;
  }
  return true;
}

/** PowerShell's `-eq` with a scalar on the left: strings compare without regard to case. */
export function psEquals(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined) return right === null || right === undefined;
  if (typeof left === 'string') {
    if (right === null || right === undefined) return false;
    return left.localeCompare(psString(right), 'en-US', { sensitivity: 'accent' }) === 0;
  }
  if (typeof left === 'boolean') return left === psTruthy(right);
  if (typeof left === 'number' || left instanceof JsonDouble) {
    const number = typeof right === 'string' ? (right.trim() === '' ? Number.NaN : Number(right)) : Number(right);
    return Number(left) === number;
  }
  return left === right;
}

/** `$value -in $set`. */
export function psIn(value: unknown, set: readonly unknown[]): boolean {
  return set.some((item) => psEquals(item, value));
}

/** `@($value)`: null is nothing, a scalar is one item, an array stays as it is. */
export function psArray(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof JsonDouble) &&
    !(value instanceof JsonBigInteger) && !(value instanceof Date) && !(value instanceof Map);
}

export interface PropertyOptions {
  /** PSCustomObject and literal hashtables match keys without regard to case; JSON read -AsHashtable does not. */
  ignoreCase?: boolean;
}

/** Looks up one key of an object as PowerShell would: own keys, plus Length/Count on arrays and Length on strings. */
export function getMember(current: unknown, name: string, options: PropertyOptions = {}): { found: boolean; value: unknown } {
  if (current === null || current === undefined) return { found: false, value: undefined };
  if (typeof current === 'string') return name === 'Length' || (options.ignoreCase && name.toLowerCase() === 'length') ? { found: true, value: current.length } : { found: false, value: undefined };
  if (Array.isArray(current)) {
    const member = ['Count', 'Length', 'LongLength'].find((m) => m === name || (options.ignoreCase && m.toLowerCase() === name.toLowerCase()));
    return member ? { found: true, value: current.length } : { found: false, value: undefined };
  }
  if (current instanceof Map) {
    const key = findKey([...current.keys()].map(String), name, options.ignoreCase);
    return key === undefined ? { found: false, value: undefined } : { found: true, value: current.get(key) };
  }
  if (!isPlainObject(current)) return { found: false, value: undefined };
  const key = findKey(Object.keys(current), name, options.ignoreCase);
  return key === undefined ? { found: false, value: undefined } : { found: true, value: current[key] };
}

function findKey(keys: string[], name: string, ignoreCase = false): string | undefined {
  if (keys.includes(name)) return name;
  if (!ignoreCase) return undefined;
  const lower = name.toLowerCase();
  return keys.find((key) => key.toLowerCase() === lower);
}

/**
 * Get-PropertyValue: reads a dotted path, returning `fallback` when any segment is missing or the value is null.
 * Keys are matched exactly, as in JSON read with -AsHashtable.
 */
export function getPropertyValue(input: unknown, name: string, fallback: unknown = null, options: PropertyOptions = {}): unknown {
  let current = input;
  for (const segment of name.split('.')) {
    if (current === null || current === undefined) return fallback;
    const member = getMember(current, segment, options);
    if (!member.found) return fallback;
    current = member.value;
  }
  return current === null || current === undefined ? fallback : current;
}
