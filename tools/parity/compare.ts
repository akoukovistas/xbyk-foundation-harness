// Compares two normalised parity records and lists every difference by JSON path.
//
//   node tools/parity/compare.ts <expected.json> <actual.json>
//
// Exit 0 when equal, 1 when they differ.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Difference {
  path: string;
  expected: unknown;
  actual: unknown;
}

export function diffValues(expected: unknown, actual: unknown, at = '$'): Difference[] {
  if (Object.is(expected, actual)) return [];
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const out: Difference[] = [];
    for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
      if (i >= expected.length) out.push({ path: `${at}[${i}]`, expected: undefined, actual: actual[i] });
      else if (i >= actual.length) out.push({ path: `${at}[${i}]`, expected: expected[i], actual: undefined });
      else out.push(...diffValues(expected[i], actual[i], `${at}[${i}]`));
    }
    return out;
  }
  if (isObject(expected) && isObject(actual)) {
    const out: Difference[] = [];
    for (const key of [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort()) {
      out.push(...diffValues(expected[key], actual[key], `${at}.${key}`));
    }
    return out;
  }
  if (typeof expected === 'string' && typeof actual === 'string') {
    // Long texts (rendered prompts): point at the first differing line instead of printing both whole.
    const a = expected.split('\n');
    const b = actual.split('\n');
    const line = a.findIndex((text, i) => text !== b[i]);
    const index = line === -1 ? a.length : line;
    return [{ path: `${at} (line ${index + 1})`, expected: a[index], actual: b[index] }];
  }
  return [{ path: at, expected, actual }];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function main(argv: string[]): Promise<number> {
  if (argv.length !== 2) {
    console.error('usage: node tools/parity/compare.ts <expected.json> <actual.json>');
    return 2;
  }
  const [expected, actual] = await Promise.all(argv.map(async (f) => JSON.parse(await readFile(f, 'utf8'))));
  const differences = diffValues(expected, actual);
  for (const d of differences.slice(0, 50)) {
    console.log(`${d.path}\n  expected: ${JSON.stringify(d.expected)}\n  actual:   ${JSON.stringify(d.actual)}`);
  }
  if (differences.length > 50) console.log(`... and ${differences.length - 50} more`);
  console.log(differences.length === 0 ? 'parity: equal' : `parity: ${differences.length} difference(s)`);
  return differences.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
