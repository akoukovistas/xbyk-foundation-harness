// JSON files and values with the POC's PowerShell semantics (scripts/modules/utils.psm1: Read-JsonFile,
// Write-JsonFile, Get-PropertyValue; and the ConvertFrom-Json / ConvertTo-Json / [string] / -eq behaviour that
// scripts/modules/claude.psm1 leans on). The output of toPsJson is byte-identical to PowerShell 7's ConvertTo-Json
// (Newtonsoft, indented with two spaces), so files the parity goldens compare - stage-spec.resolved.json, the e2e
// tables, every {{spec:...}} value in a prompt, the permission denials of a Claude run - come out as the POC wrote them.
//
// The number model. ConvertFrom-Json keeps each number token's kind: with '.', 'e' or 'E' it is a Double, otherwise an
// Int64 (a BigInteger past Int64). JSON.parse forgets that, so parseJson(text, { preserveNumbers: true }) returns:
//   - an integer token as a plain number while it is a safe integer, else a JsonBigInteger holding its exact text;
//   - a double token as a plain number when it has a fraction, else a JsonDouble (`1.0`, `1e2`, `-0.0`), because
//     ConvertTo-Json writes an integral Double back as `1.0` and [string] prints it in the Double format.
// Everywhere else a plain JavaScript number is an Int64 when it is an integer below 2^63 and a Double otherwise.
// Doubles print in .NET's two formats: 'R' (round trip, scientific from 1E+17) in JSON and 'G' (scientific from
// 1E+15) for [string]; both switch to scientific below 1E-04. Read numbers with psDouble/psInt, never typeof.
//
// The object model. ConvertFrom-Json -AsHashtable (Read-JsonFile; the default here) gives OrderedHashtables: keys are
// matched exactly and [string] of one is its type name. Plain ConvertFrom-Json (Get-ClaudeResult) gives
// PSCustomObjects: keys match without regard to case and [string] reads '@{a=1; b=x}'. Functions where this matters
// take PsValueOptions; pass PS_CUSTOM_OBJECT for values read the second way.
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
   * the value is written back (Resolve-StageSpec, Add-RevisionRoute) or rendered into a prompt or evidence text.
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
  return psPipeline(parseJson(raw, options));
}

/**
 * What PowerShell's pipeline does to an array on its way in or out of a cmdlet: an empty one sends nothing (null) and
 * a one-element one sends its element.
 */
export function psPipeline(value: unknown): unknown {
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
 * one-element one as its element. Returns the path. The POC passes a -Depth no value reaches, so none is applied.
 */
export async function writeJsonFile(file: string, value: unknown, options: WriteJsonOptions = {}): Promise<string> {
  const eol = options.eol ?? os.EOL;
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, toPsJson(psPipeline(value), { eol }) + eol, 'utf8');
  return file;
}

export interface PsJsonOptions {
  /** ConvertTo-Json -Compress. */
  compress?: boolean;
  eol?: string;
  /**
   * ConvertTo-Json -Depth: a container nested deeper than this is written as its [string] form, the way a
   * PSCustomObject (what plain ConvertFrom-Json produced) prints. Default: no limit.
   */
  depth?: number;
}

/** ConvertTo-Json -AsArray formatting of any value (no pipeline enumeration; callers do that themselves). */
export function toPsJson(value: unknown, options: PsJsonOptions = {}): string {
  const eol = options.eol ?? os.EOL;
  const compress = options.compress ?? false;
  const maxDepth = options.depth ?? Number.POSITIVE_INFINITY;
  const write = (current: unknown, indent: string, depth: number): string => {
    if (current === null || current === undefined) return 'null';
    if (typeof current === 'string') return quoteJson(current);
    if (typeof current === 'boolean') return current ? 'true' : 'false';
    if (typeof current === 'number') return jsonNumber(current);
    if (typeof current === 'bigint') return current.toString();
    if (current instanceof JsonDouble) return jsonDouble(current.value);
    if (current instanceof JsonBigInteger) return current.text;
    if (current instanceof Date) return quoteJson(dateText(current));
    // Past -Depth a container is written as its [string] form (with a warning, which the POC discards).
    if (depth > maxDepth) return quoteJson(psCustomObjectString(current));
    const inner = indent + '  ';
    if (Array.isArray(current)) {
      if (current.length === 0) return '[]';
      const items = current.map((item) => write(item, inner, depth + 1));
      return compress ? `[${items.join(',')}]` : `[${eol}${items.map((i) => inner + i).join(`,${eol}`)}${eol}${indent}]`;
    }
    const entries = objectEntries(current);
    if (entries.length === 0) return '{}';
    const items = entries.map(([key, item]) => `${quoteJson(key)}:${compress ? '' : ' '}${write(item, inner, depth + 1)}`);
    return compress ? `{${items.join(',')}}` : `{${eol}${items.map((i) => inner + i).join(`,${eol}`)}${eol}${indent}}`;
  };
  return write(value, '', 0);
}

/**
 * `$value | ConvertTo-Json -Depth <depth> -Compress`. The pipe unrolls an array: an empty one sends nothing (null) and
 * a one-element one is written as its element. JavaScript orders integer-like keys first; PowerShell keeps the source
 * order (no Claude tool input has such keys).
 */
export function psJson(value: unknown, depth: number): string | null {
  if (Array.isArray(value) && value.length === 0) return null;
  return toPsJson(psPipeline(value), { compress: true, depth });
}

function objectEntries(value: unknown): (readonly [string, unknown])[] {
  return value instanceof Map ? [...value.entries()].map(([k, v]) => [String(k), v] as const) : Object.entries(value as object);
}

// Newtonsoft's default escaping: control characters, the quote, the backslash, NEL and the two Unicode line breaks.
// '<', '>', '&', '\'' and non-ASCII stay as they are, and a lone surrogate is written raw (JSON.stringify escapes it).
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

// A plain JavaScript number is an Int64 when it is an integer in range, a Double otherwise.
function isInt64(value: number): boolean {
  return Number.isInteger(value) && Math.abs(value) < INT64_LIMIT;
}

function jsonNumber(value: number): string {
  return isInt64(value) ? BigInt(value).toString() : jsonDouble(value);
}

// Newtonsoft writes a double with the round-trip format and makes sure it reads back as one.
function jsonDouble(value: number): string {
  if (!Number.isFinite(value)) return quoteJson(dotnetDouble(value));
  const text = dotnetDouble(value);
  return /[.E]/.test(text) ? text : `${text}.0`;
}

/**
 * A double as .NET prints it with the invariant culture: the shortest round-trip digits, in fixed notation for a
 * decimal exponent in [-4, limit) and scientific (`1E+17`, `1.5E-07`) outside it. Format 'R' (ToString("R"), what
 * Newtonsoft writes) has limit 17; 'G' (ToString(), what [string] and string interpolation print) has limit 15.
 */
export function dotnetDouble(value: number, format: 'R' | 'G' = 'R'): string {
  if (Number.isNaN(value)) return 'NaN';
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity';
  if (value === 0) return Object.is(value, -0) ? '-0' : '0';
  const sign = value < 0 ? '-' : '';
  const [mantissa, exponentText] = Math.abs(value).toExponential().split('e');
  const digits = mantissa.replace('.', '');
  const exponent = Number(exponentText);
  if (exponent >= (format === 'R' ? 17 : 15) || exponent < -4) {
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

export interface PsValueOptions {
  /**
   * How the objects were read: 'hashtable' (ConvertFrom-Json -AsHashtable, Read-JsonFile; the default) or
   * 'pscustomobject' (plain ConvertFrom-Json, Get-ClaudeResult).
   */
  objects?: 'hashtable' | 'pscustomobject';
  /** Match property names without regard to case. Default: true for PSCustomObjects, false for hashtables. */
  ignoreCase?: boolean;
}

/** Options for values read by plain ConvertFrom-Json, such as a Claude result record or stream line. */
export const PS_CUSTOM_OBJECT: Readonly<PsValueOptions> = Object.freeze({ objects: 'pscustomobject' });

export type PropertyOptions = PsValueOptions;

type ObjectModel = PsValueOptions['objects'];

const HASHTABLE_TYPE_NAME = 'System.Management.Automation.OrderedHashtable';

function scalarString(value: unknown): string | undefined {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return isInt64(value) ? BigInt(value).toString() : dotnetDouble(value, 'G');
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof JsonDouble) return dotnetDouble(value.value, 'G');
  if (value instanceof JsonBigInteger) return value.text;
  return undefined;
}

// [string] of a value inside an array or a PSCustomObject: an array prints its type name, an object its type name or
// '' for a PSCustomObject.
function elementString(value: unknown, objects: ObjectModel): string {
  const scalar = scalarString(value);
  if (scalar !== undefined) return scalar;
  if (Array.isArray(value)) return 'System.Object[]';
  return objects === 'pscustomobject' ? '' : HASHTABLE_TYPE_NAME;
}

function stringOf(value: unknown, objects: ObjectModel): string {
  const scalar = scalarString(value);
  if (scalar !== undefined) return scalar;
  if (Array.isArray(value)) return value.map((item) => elementString(item, objects)).join(' ');
  if (objects !== 'pscustomobject') return HASHTABLE_TYPE_NAME;
  const entries = objectEntries(value);
  return entries.length === 0 ? '' : `@{${entries.map(([key, item]) => `${key}=${elementString(item, objects)}`).join('; ')}}`;
}

/**
 * PowerShell's `[string]` cast and string interpolation of a value read as a hashtable: arrays join with a space (a
 * nested array prints 'System.Object[]'), an object prints its type name, a Double uses the 'G' format.
 */
export function psString(value: unknown): string {
  return stringOf(value, 'hashtable');
}

/** `[string]` of a value read by plain ConvertFrom-Json: a PSCustomObject reads '@{a=1; b=x}', or '' with no properties. */
export function psCustomObjectString(value: unknown): string {
  return stringOf(value, 'pscustomobject');
}

/** `[string]` of one element of an array, which is how `-join` renders each item. */
export function psElementString(value: unknown, options: PsValueOptions = {}): string {
  return elementString(value, options.objects ?? 'hashtable');
}

// The number a [double] or [int] cast reads, or NaN when the cast throws.
function castNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof JsonDouble || value instanceof JsonBigInteger) return value.valueOf();
  if (typeof value === 'string') {
    const trimmed = dotnetTrim(value);
    return trimmed === '' ? 0 : Number(trimmed);
  }
  return Number.NaN;
}

/** PowerShell's `[double]` cast: null and '' are 0, numeric strings are read, anything else throws. */
export function psDouble(value: unknown): number {
  const number = castNumber(value);
  if (Number.isNaN(number)) throw new TypeError(`Cannot convert value "${psString(value)}" to type "System.Double".`);
  return number;
}

/** PowerShell's `[int]` cast: rounds half to even, reads numeric strings, throws on anything else or out of range. */
export function psInt(value: unknown): number {
  const number = castNumber(value);
  const floor = Math.floor(number);
  const difference = number - floor;
  const rounded = difference > 0.5 ? floor + 1 : difference < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
  if (!Number.isFinite(rounded) || rounded > 2147483647 || rounded < -2147483648) {
    throw new TypeError(`Cannot convert value "${psString(value)}" to type "System.Int32".`);
  }
  return rounded;
}

/** PowerShell truthiness (LanguagePrimitives.IsTrue: `if ($x)`, `-not $x`, `[bool] $x`): a one-element array is its element. */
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

/**
 * PowerShell's `-eq` as a condition. The right side is converted to the left side's type and strings compare without
 * regard to case. With an array on the left `-eq` filters it, and the condition is the truthiness of what matched (so
 * `@(0) -eq 0` is false).
 */
export function psEquals(left: unknown, right: unknown, options: PsValueOptions = {}): boolean {
  if (Array.isArray(left)) return psTruthy(left.filter((item) => psEquals(item, right, options)));
  if (left === null || left === undefined) return right === null || right === undefined;
  if (typeof left === 'string') {
    if (right === null || right === undefined) return false;
    return left.localeCompare(stringOf(right, options.objects), 'en-US', { sensitivity: 'accent' }) === 0;
  }
  if (typeof left === 'boolean') return left === psTruthy(right);
  if (typeof left === 'number' || left instanceof JsonDouble || left instanceof JsonBigInteger) {
    const number = typeof right === 'string' ? (dotnetTrim(right) === '' ? Number.NaN : Number(right)) : Number(right);
    return Number(left) === number;
  }
  return left === right;
}

/** PowerShell's `-ne` as a condition; with an array on the left, the truthiness of the elements that differ. */
export function psNotEquals(left: unknown, right: unknown, options: PsValueOptions = {}): boolean {
  if (Array.isArray(left)) return psTruthy(left.filter((item) => !psEquals(item, right, options)));
  return !psEquals(left, right, options);
}

/** `$value -in $set`. */
export function psIn(value: unknown, set: readonly unknown[], options: PsValueOptions = {}): boolean {
  return set.some((item) => psEquals(item, value, options));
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

/**
 * Looks up one key of an object as PowerShell would: own keys, plus Count/Length on arrays and Length on strings
 * (the adapted .NET members Get-PropertyValue sees through PSObject.Properties).
 */
export function getMember(current: unknown, name: string, options: PsValueOptions = {}): { found: boolean; value: unknown } {
  const ignoreCase = options.ignoreCase ?? options.objects === 'pscustomobject';
  if (current === null || current === undefined) return { found: false, value: undefined };
  if (typeof current === 'string') return name === 'Length' || (ignoreCase && name.toLowerCase() === 'length') ? { found: true, value: current.length } : { found: false, value: undefined };
  if (Array.isArray(current)) {
    const member = ['Count', 'Length', 'LongLength'].find((m) => m === name || (ignoreCase && m.toLowerCase() === name.toLowerCase()));
    return member ? { found: true, value: current.length } : { found: false, value: undefined };
  }
  if (current instanceof Map) {
    const key = findKey([...current.keys()].map(String), name, ignoreCase);
    return key === undefined ? { found: false, value: undefined } : { found: true, value: current.get(key) };
  }
  if (!isPlainObject(current)) return { found: false, value: undefined };
  const key = findKey(Object.keys(current), name, ignoreCase);
  return key === undefined ? { found: false, value: undefined } : { found: true, value: current[key] };
}

function findKey(keys: string[], name: string, ignoreCase: boolean): string | undefined {
  if (keys.includes(name)) return name;
  if (!ignoreCase) return undefined;
  const lower = name.toLowerCase();
  return keys.find((key) => key.toLowerCase() === lower);
}

/**
 * Get-PropertyValue: reads a dotted path, returning `fallback` when any segment is missing or the value is null.
 * Keys are matched exactly, as in JSON read with -AsHashtable, unless the options say otherwise (PS_CUSTOM_OBJECT).
 */
export function getPropertyValue(input: unknown, name: string, fallback: unknown = null, options: PsValueOptions = {}): unknown {
  let current = input;
  for (const segment of name.split('.')) {
    if (current === null || current === undefined) return fallback;
    const member = getMember(current, segment, options);
    if (!member.found) return fallback;
    current = member.value;
  }
  return current === null || current === undefined ? fallback : current;
}
