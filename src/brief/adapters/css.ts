// Design tokens derived from stylesheets alone (the sales CLI captures no computed styles). Deterministic, no
// dependency: a small CSS reader walks rules (through @media / @supports / @layer), then the tokens are what the
// stylesheets declare most often - font stacks by role, @font-face families, colours by frequency (custom
// properties resolved), the container max-width, breakpoints and the heading/body type scale.
//
// This is weaker than the POC's computed-style frequency (a rule that never matches still counts), so every entry is
// confidence medium at best, and the container width falls to low when no container-like selector declares one.
// The output has the POC DESIGN-TOKENS.json shape the design gate's token bar and readiness R-05 read.
import type { Confidence, Prov } from '../types.ts';

export interface CssSource {
  /** Where the text came from, as the provenance ref should name it. */
  label: string;
  text: string;
}

interface Declaration {
  property: string;
  value: string;
}

interface Rule {
  selector: string;
  media: string[];
  declarations: Declaration[];
  source: string;
}

interface FontFace {
  declarations: Declaration[];
  source: string;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Index of the brace that closes the block opened at `open`, honouring strings. */
function matchBrace(css: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return css.length;
}

function parseDeclarations(block: string): Declaration[] {
  const out: Declaration[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  const push = (end: number) => {
    const text = block.slice(start, end);
    const colon = text.indexOf(':');
    if (colon > 0) {
      const property = text.slice(0, colon).trim().toLowerCase();
      const value = text.slice(colon + 1).replace(/!important\s*$/i, '').trim();
      if (property && value) out.push({ property, value });
    }
  };
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth <= 0) {
      push(i);
      start = i + 1;
    }
  }
  push(block.length);
  return out;
}

function parseBlock(css: string, media: string[], source: string, rules: Rule[], faces: FontFace[]): void {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    let prelude = css.slice(i, open).trim();
    // Statements before the block (@import ...; @charset ...;) end at a semicolon.
    const lastSemicolon = prelude.lastIndexOf(';');
    if (lastSemicolon >= 0 && prelude.startsWith('@')) prelude = prelude.slice(lastSemicolon + 1).trim();
    const close = matchBrace(css, open);
    const body = css.slice(open + 1, close);
    if (prelude.startsWith('@')) {
      const name = /^@([a-z-]+)/i.exec(prelude)?.[1]?.toLowerCase() ?? '';
      if (name === 'media' || name === 'supports' || name === 'layer' || name === 'container' || name === 'document') {
        parseBlock(body, name === 'media' ? [...media, prelude.slice(6).trim()] : media, source, rules, faces);
      } else if (name === 'font-face') {
        faces.push({ declarations: parseDeclarations(body), source });
      }
      // @keyframes, @page, @property, ...: not tokens
    } else if (prelude) {
      rules.push({ selector: prelude.replace(/\s+/g, ' '), media, declarations: parseDeclarations(body), source });
    }
    i = close + 1;
  }
}

export function parseCss(sources: CssSource[]): { rules: Rule[]; faces: FontFace[] } {
  const rules: Rule[] = [];
  const faces: FontFace[] = [];
  for (const { label, text } of sources) parseBlock(stripComments(text), [], label, rules, faces);
  return { rules, faces };
}

// ---------------------------------------------------------------------------------------------------- colours ---

const NAMED_COLOURS: Record<string, string> = { white: '#ffffff', black: '#000000' };

function hex2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** Every opaque colour literal in a value, as #rrggbb (translucent colours are left out of a palette). */
export function coloursIn(value: string): string[] {
  const out: string[] = [];
  for (const match of value.matchAll(/#([0-9a-f]{3,8})\b|\b(rgba?|hsla?)\(([^)]*)\)|\b(white|black)\b/gi)) {
    if (match[1]) {
      const h = match[1].toLowerCase();
      if (h.length === 3) out.push(`#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`);
      else if (h.length === 6) out.push(`#${h}`);
      else if (h.length === 8 && h.slice(6) === 'ff') out.push(`#${h.slice(0, 6)}`);
      else if (h.length === 4 && h[3] === 'f') out.push(`#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`);
      continue;
    }
    if (match[4]) {
      out.push(NAMED_COLOURS[match[4].toLowerCase()]);
      continue;
    }
    const parts = match[3].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3 || parts.some((p) => p.startsWith('var('))) continue;
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    if (!(alpha >= 0.999)) continue;
    if (match[2].toLowerCase().startsWith('rgb')) {
      const channel = (p: string) => (p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p));
      const rgb = parts.slice(0, 3).map(channel);
      if (rgb.every(Number.isFinite)) out.push(`#${rgb.map(hex2).join('')}`);
    } else {
      const h = parseFloat(parts[0]);
      const s = parseFloat(parts[1]) / 100;
      const l = parseFloat(parts[2]) / 100;
      if ([h, s, l].every(Number.isFinite)) out.push(`#${hslToRgb(((h % 360) + 360) % 360, s, l).map(hex2).join('')}`);
    }
  }
  return out;
}

function isNeutral(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return Math.max(r, g, b) - Math.min(r, g, b) < 16;
}

const COLOUR_PROPERTIES = /^(color|background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline(-color)?|fill|stroke|text-decoration(-color)?|caret-color|accent-color|box-shadow|column-rule(-color)?)$/;

// ------------------------------------------------------------------------------------------------------ fonts ---

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', 'inherit', 'initial', 'unset', 'revert', '-apple-system', 'blinkmacsystemfont']);
const ICON_FONT = /(icon|awesome|fontello|icomoon|glyph|dashicons|eicons|swiper|slick|material symbols|material icons|feather|ionicons|lineicons|bootstrap-icons)/i;

function familiesOf(stack: string): string[] {
  return stack.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
}

function stackFromFontShorthand(value: string): string | undefined {
  // font: [style] [weight] size[/line-height] family-list. The size has a unit or is a keyword; a bare number is the
  // weight (`font: 400 16px/1.5 Inter`), never the size.
  const match = /(?:^|\s)(?:[\d.]+(?:px|rem|em|%|pt|vw|vh|ex|ch)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)(?:\/\S+)?\s+(.+)$/i.exec(value);
  return match?.[1];
}

function roleOfSelector(selector: string): string[] {
  const roles: string[] = [];
  for (const part of selector.split(',').map((s) => s.trim().toLowerCase())) {
    if (/(^|[\s>+~])(html|body|:root)([\s.#:[>+~]|$)/.test(part) || part === 'body' || part === 'html') roles.push('body');
    if (/(^|[\s>+~,])h[1-6]([\s.#:[>+~]|$)|heading|title|display|headline/.test(part)) roles.push('heading');
    if (/(^|[\s>+~])(button|\.btn|\.button)/.test(part)) roles.push('button');
  }
  return [...new Set(roles)];
}

// ----------------------------------------------------------------------------------------------- the derivation ---

export interface DerivedTokens {
  tokens: Record<string, unknown>;
  confidence: Confidence;
  warnings: string[];
}

const CONTAINER_SELECTOR = /container|wrapper|wrap\b|inner|site-width|content-width|page-width|max-width|grid|row|layout|shell|boxed|constrain|site-wide|main|content/i;

function px(value: string, rootPx = 16): number | undefined {
  const match = /^(-?[\d.]+)(px|rem|em)?$/i.exec(value.trim());
  if (!match) return undefined;
  const n = parseFloat(match[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = (match[2] ?? 'px').toLowerCase();
  return unit === 'px' ? n : n * rootPx;
}

/**
 * Tokens from the stylesheets. `prov(ref, confidence)` makes the `_prov` of one entry; the caller adds the file's.
 */
export function deriveTokens(sources: CssSource[], prov: (ref: string, confidence: Confidence, note?: string) => Prov, pages: number): DerivedTokens {
  const warnings: string[] = [];
  const { rules, faces } = parseCss(sources);

  // ---- custom properties (last declaration wins, :root first)
  const variables = new Map<string, { value: string; source: string }>();
  for (const rule of rules) {
    for (const d of rule.declarations) if (d.property.startsWith('--') && rule.media.length === 0) variables.set(d.property, { value: d.value, source: `${rule.source} ${rule.selector}` });
  }
  const resolve = (value: string, depth = 0): string => (depth > 5 ? value : value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (_m, name: string, fallback?: string) => {
    const found = variables.get(name);
    return found ? resolve(found.value, depth + 1) : fallback ?? '';
  }));

  // ---- colours
  const colours = new Map<string, { occurrences: number; usedAs: Set<string>; cssVar?: string; source: Set<string> }>();
  const bump = (hex: string, usedAs: string, source: string, cssVar?: string) => {
    const entry = colours.get(hex) ?? { occurrences: 0, usedAs: new Set<string>(), source: new Set<string>() };
    entry.occurrences++;
    entry.usedAs.add(usedAs);
    entry.source.add(source);
    if (cssVar && !entry.cssVar) entry.cssVar = cssVar;
    colours.set(hex, entry);
  };
  for (const rule of rules) {
    for (const d of rule.declarations) {
      if (d.property.startsWith('--')) {
        const literal = coloursIn(d.value);
        if (literal.length === 1 && /^\s*(#|rgb|hsl|white|black)/i.test(d.value)) {
          const entry = colours.get(literal[0]) ?? { occurrences: 0, usedAs: new Set<string>(), source: new Set<string>() };
          if (!entry.cssVar) entry.cssVar = d.property;
          entry.source.add(rule.source);
          colours.set(literal[0], entry);
        }
        continue;
      }
      if (!COLOUR_PROPERTIES.test(d.property)) continue;
      const usedAs = d.property.startsWith('background') ? 'background' : d.property.startsWith('border') || d.property.startsWith('outline') ? 'border' : d.property === 'color' ? 'text' : d.property;
      const cssVar = /var\(\s*(--[\w-]+)/.exec(d.value)?.[1];
      for (const hex of coloursIn(resolve(d.value))) bump(hex, usedAs, rule.source, cssVar);
    }
  }
  const palette = [...colours.entries()]
    .filter(([, e]) => e.occurrences > 0)
    .sort((a, b) => b[1].occurrences - a[1].occurrences || a[0].localeCompare(b[0]))
    .slice(0, 24)
    .map(([hex, e]) => ({
      hex, occurrences: e.occurrences, neutral: isNeutral(hex), usedAs: [...e.usedAs].sort(), ...(e.cssVar ? { cssVar: e.cssVar } : {}),
      source: [...e.source].slice(0, 3).join(', '), _prov: prov([...e.source][0] ?? 'css', 'medium', 'declaration frequency across the captured stylesheets'),
    }));

  // ---- fonts
  const declaredFaces = new Map<string, { weights: Set<string>; styles: Set<string>; src?: string; source: string }>();
  for (const face of faces) {
    const get = (name: string) => face.declarations.find((d) => d.property === name)?.value;
    const family = familiesOf(get('font-family') ?? '')[0];
    if (!family) continue;
    const entry = declaredFaces.get(family.toLowerCase()) ?? { weights: new Set<string>(), styles: new Set<string>(), source: face.source };
    entry.weights.add(get('font-weight') ?? '400');
    entry.styles.add(get('font-style') ?? 'normal');
    entry.src ??= /url\(\s*["']?([^"')]+)/.exec(get('src') ?? '')?.[1];
    declaredFaces.set(family.toLowerCase(), entry);
  }
  const stacks = new Map<string, { family: string; stack: string; roles: Set<string>; occurrences: number; source: Set<string> }>();
  for (const rule of rules) {
    for (const d of rule.declarations) {
      let stack: string | undefined;
      if (d.property === 'font-family') stack = d.value;
      else if (d.property === 'font') stack = stackFromFontShorthand(d.value);
      else if (d.property.startsWith('--') && /font|family|typeface/i.test(d.property) && /,|["']/.test(d.value) && !/\d(px|rem|em)/.test(d.value)) stack = d.value;
      if (!stack) continue;
      const resolved = resolve(stack).trim();
      const families = familiesOf(resolved);
      const family = families[0];
      if (!family || /^var\(/.test(family) || ['inherit', 'initial', 'unset', 'revert'].includes(family.toLowerCase())) continue;
      const key = family.toLowerCase();
      const entry = stacks.get(key) ?? { family, stack: resolved, roles: new Set<string>(), occurrences: 0, source: new Set<string>() };
      entry.occurrences++;
      for (const role of roleOfSelector(rule.selector)) entry.roles.add(role);
      entry.source.add(rule.source);
      if (resolved.length > entry.stack.length) entry.stack = resolved;
      stacks.set(key, entry);
    }
  }
  const fontFamilies = [...stacks.values()]
    .filter((e) => !GENERIC_FAMILIES.has(e.family.toLowerCase()) || stacks.size === 1)
    .map((e) => {
      const icon = ICON_FONT.test(e.family);
      const face = declaredFaces.get(e.family.toLowerCase());
      const roles = icon ? ['icon'] : [...e.roles].sort();
      return {
        family: e.family, stack: e.stack, role: roles.length > 0 ? roles.join('+') : 'other', occurrences: e.occurrences,
        hasFontFace: Boolean(face), ...(face ? { weights: [...face.weights].sort().join(' ') } : {}), verified: Boolean(face) || !GENERIC_FAMILIES.has(e.family.toLowerCase()),
        source: [...e.source].slice(0, 3).join(', '),
        _prov: prov([...e.source][0] ?? 'css', face ? 'high' : 'medium', face ? 'declared in font-family and backed by @font-face' : 'declared in font-family; no @font-face in the captured CSS (a system or externally hosted font)'),
      };
    })
    .sort((a, b) => Number(a.role === 'icon') - Number(b.role === 'icon') || Number(b.role.includes('body')) - Number(a.role.includes('body')) || Number(b.role.includes('heading')) - Number(a.role.includes('heading')) || b.occurrences - a.occurrences)
    .slice(0, 8);
  const fontFaces = [...declaredFaces.entries()].map(([, face]) => {
    const family = faces.map((f) => familiesOf(f.declarations.find((d) => d.property === 'font-family')?.value ?? '')[0]).find((name) => name && declaredFaces.get(name.toLowerCase()) === face) ?? '';
    return {
      family, weight: [...face.weights].sort().join(' '), style: [...face.styles].sort().join(' '), ...(face.src ? { src: face.src } : {}), verified: true, source: face.source,
      _prov: prov(face.source, 'high', '@font-face'),
    };
  });
  if (fontFamilies.length === 0) warnings.push('no font family is declared in the captured CSS');

  // ---- container width
  // Each declaration scores: 1, +2 outside any media query (the width a desktop visitor gets unless a breakpoint
  // overrides it), +1 when the selector says container, +1 when a container-named custom property holds the value.
  const containerVariables = new Set([...variables.entries()].filter(([name]) => /container|content-width|site-width|page-width|wrapper/i.test(name)).map(([, v]) => px(resolve(v.value))));
  const widths = new Map<number, { count: number; selectors: Set<string>; source: string }>();
  for (const rule of rules) {
    if (rule.media.length > 0 && !rule.media.some((m) => /min-width/i.test(m))) continue;
    if (!CONTAINER_SELECTOR.test(rule.selector)) continue;
    for (const d of rule.declarations) {
      if (d.property !== 'max-width' && d.property !== 'width') continue;
      const value = px(resolve(d.value));
      if (value === undefined || value < 720 || value > 1920) continue;
      if (d.property === 'width' && !/container|wrapper|inner/i.test(rule.selector)) continue;
      const entry = widths.get(value) ?? { count: 0, selectors: new Set<string>(), source: rule.source };
      entry.count += 1 + (rule.media.length === 0 ? 2 : 0) + (/container/i.test(rule.selector) ? 1 : 0) + (containerVariables.has(value) ? 1 : 0);
      entry.selectors.add(rule.selector.slice(0, 60));
      widths.set(value, entry);
    }
  }
  let container: Record<string, unknown> | undefined;
  const best = [...widths.entries()].sort((a, b) => b[1].count - a[1].count || b[0] - a[0])[0];
  if (best) {
    container = { px: best[0], selectors: [...best[1].selectors].slice(0, 4), source: best[1].source, _prov: prov(best[1].source, 'medium', 'highest-scoring max-width on a container-like selector (unconditioned rules and container names weigh more)') };
  } else {
    for (const [name, { value, source }] of variables) {
      if (!/container|max-width|content-width|site-width|page-width|wrapper/i.test(name)) continue;
      const value_ = px(resolve(value));
      if (value_ !== undefined && value_ >= 720 && value_ <= 1920) {
        container = { px: value_, cssVar: name, source, _prov: prov(source, 'medium', `custom property ${name}`) };
        break;
      }
    }
  }
  if (!container) {
    const any = new Map<number, number>();
    for (const rule of rules) for (const d of rule.declarations) {
      if (d.property !== 'max-width') continue;
      const value = px(resolve(d.value));
      if (value !== undefined && value >= 960 && value <= 1600) any.set(value, (any.get(value) ?? 0) + 1);
    }
    const fallback = [...any.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    if (fallback) container = { px: fallback[0], source: 'any max-width', _prov: prov('css', 'low', 'no container-like selector declares a width; most frequent max-width between 960 and 1600 px') };
    else warnings.push('no container width found in the captured CSS');
  }

  // ---- breakpoints and type scale
  const breakpoints = new Map<string, { kind: string; px: number }>();
  for (const rule of rules) for (const media of rule.media) {
    for (const match of media.matchAll(/(min|max)-width\s*:\s*([\d.]+)(px|em|rem)/gi)) {
      const value = Math.round(parseFloat(match[2]) * (match[3].toLowerCase() === 'px' ? 1 : 16));
      breakpoints.set(`${match[1].toLowerCase()}:${value}`, { kind: match[1].toLowerCase(), px: value });
    }
  }
  const typeScale: { selector: string; value: string; px: number; source: string }[] = [];
  for (const rule of rules) {
    if (rule.media.length > 0) continue;
    const target = rule.selector.split(',').map((s) => s.trim().toLowerCase()).find((s) => /^(html|body|h[1-6])$/.test(s));
    if (!target) continue;
    const size = rule.declarations.filter((d) => d.property === 'font-size').pop();
    const value = size ? px(resolve(size.value)) : undefined;
    if (size && value !== undefined && !typeScale.some((t) => t.selector === target)) typeScale.push({ selector: target, value: size.value, px: value, source: rule.source });
  }

  const tokens: Record<string, unknown> = {
    schemaVersion: 1,
    kind: 'design-tokens',
    note: 'Derived by kfb prepare (sales-cli) from the captured stylesheets and inline <style> blocks only: frequency of declarations, not computed styles.',
    evidence: { pages, stylesheets: sources.map((s) => ({ label: s.label, bytes: Buffer.byteLength(s.text) })), elementsScanned: 0 },
    palette,
    fontFamilies,
    fontFaces,
    typeScale: typeScale.sort((a, b) => a.px - b.px),
    layout: {
      ...(container ? { container } : {}),
      breakpoints: [...breakpoints.values()].sort((a, b) => a.px - b.px || a.kind.localeCompare(b.kind)),
    },
    cssVariables: [...variables.entries()].slice(0, 200).map(([name, { value, source }]) => ({ name, value, source })),
    warnings,
  };
  const confidence: Confidence = container && fontFamilies.length > 0 && palette.length >= 8 ? 'medium' : 'low';
  return { tokens, confidence, warnings };
}
