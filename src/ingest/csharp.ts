// Just enough C# reading for the source-project adapters: assembly attributes, classes with their string constants,
// and auto-properties with the attributes above them. Kentico registers almost everything an upgrade has to carry
// (widgets, sections, page templates, form components, modules, page routes) as attributes with literal or constant
// arguments, so this reads them without compiling the solution (a KX13 solution needs .NET Framework 4.8 and its
// NuGet feed to build at all).
//
// Deliberately not a parser: comments are blanked first, strings are kept whole, and anything it cannot resolve stays
// as the expression text so the inventory shows what it could not read instead of guessing.

/** The source with // and /* *\/ comments replaced by spaces (string and char literals kept), so offsets still match. */
export function stripComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (c === '"' || c === '\'') {
      const verbatim = c === '"' && source[i - 1] === '@';
      let j = i + 1;
      while (j < source.length) {
        if (verbatim ? source[j] === '"' && source[j + 1] === '"' : source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === c) break;
        j++;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Splits an argument list at top-level commas (not inside (), [], {}, <> generics, or string literals). */
export function splitArguments(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      current += c;
      if (c === '\\' && quote === '"' && text[i - 1] !== '@') {
        current += text[++i] ?? '';
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === '\'') quote = c;
    else if ('([{<'.includes(c)) depth++;
    else if (')]}>'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += c;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** The text between the bracket at `open` and its match, or null when unbalanced. */
export function balanced(text: string, open: number): { inner: string; end: number } | null {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const close = pairs[text[open]];
  if (!close) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === '\'') quote = c;
    else if (c === text[open]) depth++;
    else if (c === close && --depth === 0) return { inner: text.slice(open + 1, i), end: i };
  }
  return null;
}

export interface AttributeUse {
  name: string;
  positional: string[];
  named: Record<string, string>;
  /** Offset of the opening `[` in the comment-stripped source. */
  offset: number;
}

function parseArguments(inner: string): { positional: string[]; named: Record<string, string> } {
  const positional: string[] = [];
  const named: Record<string, string> = {};
  for (const argument of splitArguments(inner)) {
    // `Name = value` sets an attribute property; `name: value` names a constructor parameter. Both are kept by name.
    const match = /^([A-Za-z_]\w*)\s*(?:=(?!=)|:(?!:))\s*([\s\S]+)$/.exec(argument);
    if (match) named[match[1]] = match[2].trim();
    else positional.push(argument);
  }
  return { positional, named };
}

/** Every `[assembly: Name(...)]` in a file (also `[assembly: A(...), B(...)]`). */
export function assemblyAttributes(source: string): AttributeUse[] {
  const text = stripComments(source);
  const found: AttributeUse[] = [];
  for (const match of text.matchAll(/\[\s*assembly\s*:/g)) {
    const block = balanced(text, match.index);
    if (!block) continue;
    const body = block.inner.replace(/^\s*assembly\s*:/, '');
    for (const part of splitArguments(body)) {
      const head = /^([A-Za-z_][\w.]*)\s*(\(|$)/.exec(part);
      if (!head) continue;
      const name = head[1].split('.').pop()!.replace(/Attribute$/, '');
      const open = part.indexOf('(');
      const args = open >= 0 ? balanced(part, open)?.inner ?? '' : '';
      found.push({ name, ...parseArguments(args), offset: match.index });
    }
  }
  return found;
}

export interface CsProperty {
  name: string;
  type: string;
  attributes: AttributeUse[];
  /** The initializer expression after `=`, when the property has one. */
  initializer?: string;
}

export interface CsClass {
  name: string;
  namespace: string | null;
  /** Base class and interfaces, as written. */
  bases: string[];
  /** `const string X = "..."` and `static readonly string X = "..."` in the class body. */
  constants: Record<string, string>;
  properties: CsProperty[];
  /** Attributes on the class itself. */
  attributes: AttributeUse[];
  file: string;
}

/** Attributes in a run of `[...]` blocks that ends right before `end` (the member or class they decorate). */
function attributesBefore(text: string, end: number): AttributeUse[] {
  const found: AttributeUse[] = [];
  let i = end;
  for (;;) {
    let j = i - 1;
    while (j >= 0 && /\s/.test(text[j])) j--;
    if (text[j] !== ']') break;
    // Walk back to the matching '['.
    let depth = 0;
    let k = j;
    for (; k >= 0; k--) {
      if (text[k] === ']') depth++;
      else if (text[k] === '[' && --depth === 0) break;
    }
    if (k < 0) break;
    const inner = text.slice(k + 1, j);
    if (/^\s*assembly\s*:/.test(inner)) break;
    for (const part of splitArguments(inner)) {
      const head = /^([A-Za-z_][\w.]*)\s*(\(|$)/.exec(part);
      if (!head) continue;
      const open = part.indexOf('(');
      found.unshift({ name: head[1].split('.').pop()!.replace(/Attribute$/, ''), ...parseArguments(open >= 0 ? balanced(part, open)?.inner ?? '' : ''), offset: k });
    }
    i = k;
  }
  return found;
}

const STRING_LITERAL = /^@?"((?:[^"\\]|\\.|"")*)"$/;

/** A C# string literal's value, or null when the expression is not one. */
export function stringLiteral(expression: string): string | null {
  const match = STRING_LITERAL.exec(expression.trim());
  if (!match) return null;
  return expression.trim().startsWith('@') ? match[1].replace(/""/g, '"') : match[1].replace(/\\(.)/g, (_, c: string) => ({ n: '\n', t: '\t', r: '\r' })[c] ?? c);
}

/** Every class (and record) declared in a file, with its constants, auto-properties and attributes. */
export function classesIn(source: string, file: string): CsClass[] {
  const text = stripComments(source);
  const namespace = /\bnamespace\s+([\w.]+)/.exec(text)?.[1] ?? null;
  const classes: CsClass[] = [];
  for (const match of text.matchAll(/\b(?:class|record)\s+([A-Za-z_]\w*)(?:\s*<[^>{]*>)?\s*(?::\s*([^{]+?))?\s*(?:where\s[^{]*)?\{/g)) {
    const open = match.index + match[0].length - 1;
    const body = balanced(text, open);
    if (!body) continue;
    const constants: Record<string, string> = {};
    for (const constant of body.inner.matchAll(/\b(?:const|static\s+readonly)\s+string\s+([A-Za-z_]\w*)\s*=\s*(@?"(?:[^"\\]|\\.|"")*")\s*;/g)) {
      constants[constant[1]] = stringLiteral(constant[2]) ?? '';
    }
    const properties: CsProperty[] = [];
    for (const property of body.inner.matchAll(/\bpublic\s+(?:virtual\s+|override\s+|new\s+)*([\w.<>,\[\]? ]+?)\s+([A-Za-z_]\w*)\s*\{\s*get\s*;\s*(?:(?:private|protected|internal|init)\s+)?(?:set|init)\s*;\s*\}(\s*=\s*([^;]+);)?/g)) {
      properties.push({
        name: property[2],
        type: property[1].trim(),
        attributes: attributesBefore(body.inner, property.index),
        ...(property[4] ? { initializer: property[4].trim() } : {}),
      });
    }
    classes.push({
      name: match[1],
      namespace,
      bases: match[2] ? splitArguments(match[2]).map((base) => base.trim()) : [],
      constants,
      properties,
      // Attributes sit on the lines above the declaration's modifiers.
      attributes: attributesBefore(text, text.lastIndexOf('\n', match.index) + 1),
      file,
    });
  }
  return classes;
}

/** `typeof(X)` -> 'X' (the last segment); null when the expression is not a typeof. */
export function typeofName(expression: string | undefined): string | null {
  const match = /^typeof\s*\(\s*([\w.]+)(?:<[^>]*>)?\s*\)$/.exec((expression ?? '').trim());
  return match ? match[1].split('.').pop()! : null;
}
