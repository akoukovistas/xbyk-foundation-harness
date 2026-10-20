// Front matter for content/pages/<pageKey>/<culture>.md. No YAML dependency: the writer emits a small YAML subset
// (one `key: value` per line, strings JSON-quoted, one level of nesting for `_prov`) and the reader accepts that
// subset plus unquoted strings, which is what a person editing the file by hand writes. The body below the closing
// `---` is kept byte for byte.

export interface ParsedMarkdown {
  data: Record<string, unknown> | null;
  body: string;
  error?: string;
}

function formatScalar(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value ?? null);
}

export function formatFrontMatter(data: Record<string, unknown>): string {
  const lines = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const [inner, innerValue] of Object.entries(value)) {
        if (innerValue !== undefined) lines.push(`  ${inner}: ${formatScalar(innerValue)}`);
      }
    } else {
      lines.push(`${key}: ${formatScalar(value)}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

function parseScalar(raw: string): unknown {
  const text = raw.trim();
  if (text === '') return '';
  if (/^["[{]/.test(text) || /^(true|false|null)$/.test(text) || /^-?\d+(\.\d+)?$/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (/^'.*'$/.test(text)) return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

export function parseFrontMatter(text: string): ParsedMarkdown {
  const source = text.replace(/^﻿/, '');
  const open = /^---\r?\n/.exec(source);
  if (!open) return { data: null, body: source };
  const close = /\r?\n---(\r?\n|$)/.exec(source.slice(open[0].length - 1));
  if (!close) return { data: null, body: source, error: 'front matter has no closing ---' };
  const headerEnd = open[0].length - 1 + close.index;
  const header = source.slice(open[0].length, headerEnd);
  const body = source.slice(headerEnd + close[0].length);
  const data: Record<string, unknown> = {};
  let nested: Record<string, unknown> | null = null;
  for (const line of header.split(/\r?\n/)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indented = /^\s+([^:\s][^:]*):\s?(.*)$/.exec(line);
    if (indented && nested) {
      nested[indented[1].trim()] = parseScalar(indented[2]);
      continue;
    }
    const top = /^([^:\s][^:]*):\s?(.*)$/.exec(line);
    if (!top) return { data: null, body, error: `front matter line is not 'key: value': ${line}` };
    if (top[2].trim() === '') {
      nested = {};
      data[top[1].trim()] = nested;
    } else {
      nested = null;
      data[top[1].trim()] = parseScalar(top[2]);
    }
  }
  return { data, body };
}
