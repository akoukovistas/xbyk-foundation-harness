// Enough JavaScript/TypeScript scanning to answer one question honestly: does a `test()` body navigate
// inside a loop?
//
// The technique is masking rather than parsing. Every comment, string, template literal and regular
// expression is replaced by spaces of the same length, so the masked text has identical offsets to the
// original but contains no punctuation that could be mistaken for structure. Brace and parenthesis
// matching over the mask is then exact, and any match found there can be quoted from the original.

/** Replace comments, strings, template literals and regex literals with spaces of the same length. */
export function mask(source) {
  const text = String(source ?? '');
  const out = new Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text[i];

  const blank = (from, to) => {
    for (let i = from; i < to && i < text.length; i += 1) out[i] = text[i] === '\n' ? '\n' : ' ';
  };

  let i = 0;
  let previousSignificant = '';
  const templateStack = [];

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === ch || text[j] === '\n') break;
        else j += 1;
      }
      blank(i, Math.min(j + 1, text.length));
      i = Math.min(j + 1, text.length);
      previousSignificant = 'x';
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      let depth = 0;
      while (j < text.length) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (depth === 0 && text[j] === '`') break;
        if (text[j] === '$' && text[j + 1] === '{') {
          depth += 1;
          j += 2;
          continue;
        }
        if (depth > 0 && text[j] === '}') depth -= 1;
        j += 1;
      }
      blank(i, Math.min(j + 1, text.length));
      i = Math.min(j + 1, text.length);
      previousSignificant = 'x';
      continue;
    }
    if (ch === '/' && canStartRegex(previousSignificant)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < text.length) {
        const c = text[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '\n') break;
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        while (j + 1 < text.length && /[a-z]/i.test(text[j + 1])) j += 1;
        blank(i, j + 1);
        i = j + 1;
        previousSignificant = 'x';
        continue;
      }
    }

    if (!/\s/.test(ch)) previousSignificant = ch;
    i += 1;
  }

  void templateStack;
  return out.join('');
}

function canStartRegex(previous) {
  return previous === '' || '(,=:[!&|?{};+-*%~^<>'.includes(previous);
}

/** Index of the bracket that closes the one at `open`, or -1. `masked` must come from `mask`. */
export function matchBracket(masked, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const opener = masked[open];
  const closer = pairs[opener];
  if (!closer) return -1;
  let depth = 0;
  for (let i = open; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === opener) depth += 1;
    else if (ch === closer) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** The 1-based line number of an offset. */
export function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Every call to one of `names`, as `{ name, start, argsStart, argsEnd }`, where the argument span
 * excludes the parentheses.
 */
export function findCalls(masked, names) {
  const calls = [];
  const pattern = new RegExp(`\\b(${names.join('|')})(?:\\.[A-Za-z$_][\\w$]*)*\\s*\\(`, 'g');
  for (const match of masked.matchAll(pattern)) {
    const open = match.index + match[0].length - 1;
    const close = matchBracket(masked, open);
    if (close === -1) continue;
    calls.push({ name: match[1], start: match.index, argsStart: open + 1, argsEnd: close });
  }
  return calls;
}

/**
 * Every loop inside `[from, to)`, as `{ keyword, headerStart, bodyStart, bodyEnd }`. A `forEach`,
 * `map` or `flatMap` callback counts as a loop: it iterates the same way and costs the same.
 */
export function findLoops(masked, from, to) {
  const loops = [];
  const region = masked.slice(from, to);

  for (const match of region.matchAll(/\b(for|while)\s*\(/g)) {
    const open = from + match.index + match[0].length - 1;
    const headerEnd = matchBracket(masked, open);
    if (headerEnd === -1) continue;
    let bodyStart = headerEnd + 1;
    while (bodyStart < to && /\s/.test(masked[bodyStart])) bodyStart += 1;
    const bodyEnd = masked[bodyStart] === '{' ? matchBracket(masked, bodyStart) : nextStatementEnd(masked, bodyStart, to);
    if (bodyEnd === -1) continue;
    loops.push({ keyword: match[1], headerStart: from + match.index, bodyStart, bodyEnd });
  }

  for (const match of region.matchAll(/\.(forEach|map|flatMap)\s*\(/g)) {
    const open = from + match.index + match[0].length - 1;
    const close = matchBracket(masked, open);
    if (close === -1) continue;
    loops.push({ keyword: match[1], headerStart: from + match.index, bodyStart: open + 1, bodyEnd: close });
  }

  return loops.sort((a, b) => a.headerStart - b.headerStart);
}

function nextStatementEnd(masked, from, limit) {
  for (let i = from; i < limit; i += 1) {
    if (masked[i] === ';' || masked[i] === '\n') return i;
  }
  return limit;
}
