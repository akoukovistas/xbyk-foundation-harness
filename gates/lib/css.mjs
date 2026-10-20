// Reading tokens out of a stylesheet, for the design gate's token bar.
//
// The bar is the mechanical half of "recognisably like the customer's site": the body and heading font
// stacks match the design's, six of the design's top eight colours appear in the compiled stylesheet
// within dE00 <= 8, and the container width is within 10%. Everything qualitative about likeness is the
// runtime judge's, not this file's.
//
// These are frequency counts over declaration text, not a parsed CSSOM. The design mirror's stylesheet
// and the site's compiled stylesheet are both large, machine-produced files; what matters is which
// colours and stacks they use a lot, and that survives a crude reading.

import { parseColor, toHex } from './color.mjs';

/** Every colour literal in a stylesheet, counted, most used first. */
export function colorFrequency(css) {
  const counts = new Map();
  const pattern = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g;
  for (const match of String(css ?? '').matchAll(pattern)) {
    const parsed = parseColor(match[0]);
    if (!parsed || parsed.a < 0.5) continue;
    const key = toHex(parsed);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([color, count]) => ({ color, count }))
    .sort((a, b) => b.count - a.count || a.color.localeCompare(b.color));
}

/** The most used colours, excluding the near-monochrome ends that every stylesheet shares. */
export function dominantColors(css, limit = 8) {
  return colorFrequency(css)
    .filter(({ color }) => !isNearMonochromeExtreme(color))
    .slice(0, limit)
    .map(({ color }) => color);
}

function isNearMonochromeExtreme(hex) {
  const rgb = parseColor(hex);
  if (!rgb) return false;
  const max = Math.max(rgb.r, rgb.g, rgb.b);
  const min = Math.min(rgb.r, rgb.g, rgb.b);
  const grey = max - min <= 8;
  return grey && (max >= 247 || max <= 8);
}

/** Every `font-family` declaration, as a list of families, in source order. */
export function fontStacks(css) {
  return [...String(css ?? '').matchAll(/font-family\s*:\s*([^;}]+)/gi)].map((match) => splitStack(match[1]));
}

/** A `--font-…` custom property's value, which is where a Tailwind v4 `@theme` puts a stack. */
export function themeFontTokens(css) {
  const tokens = {};
  for (const match of String(css ?? '').matchAll(/--font-([a-z0-9-]+)\s*:\s*([^;}]+)/gi)) {
    tokens[match[1].toLowerCase()] = splitStack(match[2]);
  }
  return tokens;
}

export function splitStack(value) {
  return String(value ?? '')
    .split(',')
    .map((family) => family.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter((family) => family.length > 0 && !family.startsWith('var('));
}

/**
 * The font stack a selector resolves to, taking the last matching declaration — good enough for the
 * two selectors the bar cares about, `body` and `h1`.
 */
export function stackFor(css, selector) {
  const text = String(css ?? '');
  const pattern = new RegExp(`(^|[},])\\s*([^{}]*\\b${selector}\\b[^{}]*)\\{([^}]*)\\}`, 'gi');
  let stack = null;
  for (const match of text.matchAll(pattern)) {
    const declaration = /font-family\s*:\s*([^;}]+)/i.exec(match[3]);
    if (declaration) stack = splitStack(declaration[1]);
  }
  return stack;
}

/** Two stacks agree when their first two real families agree. */
export function stacksAgree(a, b) {
  if (!a || !b) return false;
  const head = (stack) => stack.filter((family) => !isGenericFamily(family)).slice(0, 2);
  const left = head(a);
  const right = head(b);
  if (left.length === 0 || right.length === 0) return false;
  return left.every((family, index) => right[index] === family);
}

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'inherit', 'initial']);

export function isGenericFamily(family) {
  return GENERIC.has(String(family ?? '').trim().toLowerCase());
}

/** Every `max-width` in pixels, counted — the most frequent one is the container width. */
export function containerWidths(css) {
  const counts = new Map();
  for (const match of String(css ?? '').matchAll(/max-width\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
    const width = Math.round(Number.parseFloat(match[1]));
    if (width < 480 || width > 2400) continue;
    counts.set(width, (counts.get(width) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  return ranked.map(([width, count]) => ({ width, count }));
}

export function dominantContainerWidth(css) {
  return containerWidths(css)[0]?.width ?? null;
}
