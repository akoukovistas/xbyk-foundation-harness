// A small, dependency-free XML reader, sized for Xperience's Continuous Integration repository.
//
// Why not a package: these gates must run on a machine with no npm install, inside a workspace the
// harness created minutes ago. The CI repository's XML is machine-written and narrow — elements, text,
// CDATA, a handful of attributes, no namespaces, no DTD, no processing instructions beyond the
// declaration — so a hundred lines of reader is cheaper than a dependency and its lockfile.
//
// Not a general XML parser. It does not validate, does not resolve entities beyond the five predefined
// ones plus numeric references, and treats anything it does not recognise as text.

const PREDEFINED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decode the predefined entities and numeric character references. */
export function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(PREDEFINED, body) ? PREDEFINED[body] : match;
  });
}

/**
 * Parse an XML document into `{ name, attrs, children, text }` nodes.
 * `text` is the node's own concatenated character data with surrounding whitespace trimmed.
 */
export function parseXml(source) {
  const input = source.replace(/^﻿/, '');
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;

  const top = () => stack[stack.length - 1];

  while (i < input.length) {
    const lt = input.indexOf('<', i);
    if (lt === -1) {
      appendText(top(), input.slice(i));
      break;
    }
    if (lt > i) appendText(top(), input.slice(i, lt));

    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4);
      i = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', lt)) {
      const end = input.indexOf(']]>', lt + 9);
      const body = end === -1 ? input.slice(lt + 9) : input.slice(lt + 9, end);
      top().text += body;
      i = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input.startsWith('<?', lt) || input.startsWith('<!', lt)) {
      const end = input.indexOf('>', lt);
      i = end === -1 ? input.length : end + 1;
      continue;
    }
    if (input.startsWith('</', lt)) {
      const end = input.indexOf('>', lt);
      if (stack.length > 1) stack.pop();
      i = end === -1 ? input.length : end + 1;
      continue;
    }

    const end = findTagEnd(input, lt);
    if (end === -1) {
      appendText(top(), input.slice(lt));
      break;
    }
    const tag = input.slice(lt + 1, end);
    const selfClosing = tag.endsWith('/');
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const nameMatch = body.match(/^[^\s/>]+/);
    const node = {
      name: nameMatch ? nameMatch[0] : '',
      attrs: parseAttributes(body.slice(nameMatch ? nameMatch[0].length : 0)),
      children: [],
      text: '',
    };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
    i = end + 1;
  }

  for (const node of walk(root)) node.text = node.text.trim();
  return root;
}

function findTagEnd(input, from) {
  let quote = null;
  for (let i = from + 1; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function appendText(node, raw) {
  node.text += decodeEntities(raw);
}

function parseAttributes(source) {
  const attrs = {};
  const pattern = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    attrs[match[1]] = decodeEntities(match[3] ?? match[4] ?? match[5] ?? '');
  }
  return attrs;
}

/** Depth-first iteration over a node and everything under it. */
export function* walk(node) {
  yield node;
  for (const child of node.children) yield* walk(child);
}

/** The document element of a parsed document, or the node itself when it already is one. */
export function documentElement(node) {
  return node.name === '#document' ? (node.children.find((c) => c.name) ?? null) : node;
}

/** Direct children with this element name. */
export function childrenNamed(node, name) {
  return node ? node.children.filter((child) => child.name === name) : [];
}

/** The first direct child with this element name, or null. */
export function child(node, name) {
  return childrenNamed(node, name)[0] ?? null;
}

/** The trimmed text of the first direct child with this name, or `fallback`. */
export function childText(node, name, fallback = null) {
  const found = child(node, name);
  return found ? found.text : fallback;
}

/**
 * Xperience writes a reference to another object as a child element carrying `<CodeName>`, `<GUID>`,
 * `<ObjectType>` and sometimes a nested `<Parent>`. This returns that shape, flattened.
 */
export function reference(node, name) {
  const found = child(node, name);
  if (!found) return null;
  const parent = child(found, 'Parent');
  return {
    codeName: childText(found, 'CodeName'),
    guid: childText(found, 'GUID'),
    objectType: childText(found, 'ObjectType'),
    parentCodeName: parent ? childText(parent, 'CodeName') : null,
    parentObjectType: parent ? childText(parent, 'ObjectType') : null,
  };
}

/** Every descendant element with this name, at any depth. */
export function findAll(node, name) {
  const found = [];
  for (const candidate of walk(node)) {
    if (candidate.name === name) found.push(candidate);
  }
  return found;
}
