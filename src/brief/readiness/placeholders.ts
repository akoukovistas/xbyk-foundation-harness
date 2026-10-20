// R-07: placeholder copy. A build made from placeholder copy looks finished and is not; the judge cannot tell, so
// readiness has to. Each pattern is a shape that real customer copy almost never has.
import { createHash } from 'node:crypto';

export interface PlaceholderHit {
  kind: string;
  match: string;
}

const PATTERNS: { kind: string; pattern: RegExp }[] = [
  { kind: 'lorem ipsum', pattern: /\blorem ipsum\b|\bdolor sit amet\b|\bconsectetur adipiscing\b/i },
  {
    kind: 'design-tool default text',
    pattern: /\b(?:heading|headline|title|subheading|subtitle|body(?: text)?|text|copy|caption|label|description|button(?: text| label)?|name|quote)\s+goes\s+here\b/i,
  },
  { kind: 'design-tool default text', pattern: /\b(?:your|add (?:a |an |your )?)(?:heading|headline|title|subheading|text|copy|description|tagline)\s+here\b/i },
  { kind: 'design-tool default text', pattern: /\b(?:placeholder text|sample text|dummy text|type something|enter text here|click to edit|insert text)\b/i },
  { kind: '[TBD] marker', pattern: /\[(?:TBD|TBC|TODO|PLACEHOLDER|INSERT[^\]\n]*|ADD [^\]\n]*|X{2,})\]/i },
  { kind: '[TBD] marker', pattern: /\b(?:TBD|TBC)\b/ },
  {
    kind: 'example address',
    pattern: /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|[A-Za-z0-9-]+\.(?:example|test|invalid))\b/i,
  },
  { kind: 'example address', pattern: /\bhttps?:\/\/(?:www\.)?example\.(?:com|org|net)\b/i },
  // 555-01xx is the fictional range; a NANP-shaped 555 number is a film number.
  { kind: '555 phone number', pattern: /\b555[\s.-]?01\d{2}\b/ },
  { kind: '555 phone number', pattern: /(?:\(\d{3}\)\s?|\b\d{3}[\s.-])555[\s.-]\d{4}\b/ },
];

/** Every kind of placeholder in the text, with its first match. */
export function findPlaceholders(text: string): PlaceholderHit[] {
  const hits: PlaceholderHit[] = [];
  for (const { kind, pattern } of PATTERNS) {
    if (hits.some((hit) => hit.kind === kind)) continue;
    const match = pattern.exec(text);
    if (match) hits.push({ kind, match: match[0] });
  }
  return hits;
}

/**
 * The copy of a page without what differs between two crawled copies of the same template: headings, quoted
 * source headers, `Source:` lines and whitespace. Two pages left with the same text were filled from one template.
 */
export function normaliseBody(body: string): string {
  return body
    .split(/\r?\n/)
    .filter((line) => !/^\s*(#|>|Source:)/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Groups of two or more pages whose normalised copy is identical (and long enough to mean something). */
export function identicalBodies(pages: { where: string; group: string; body: string }[], minLength = 80): string[][] {
  const byHash = new Map<string, { where: string; group: string }[]>();
  for (const page of pages) {
    const text = normaliseBody(page.body);
    if (text.length < minLength) continue;
    const hash = createHash('sha256').update(text).digest('hex');
    byHash.set(hash, [...(byHash.get(hash) ?? []), page]);
  }
  return [...byHash.values()].filter((list) => new Set(list.map((p) => p.group)).size > 1).map((list) => list.map((p) => p.where));
}
