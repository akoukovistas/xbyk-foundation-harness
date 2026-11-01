// Just enough of an HTML tree for the forms detector (detect.ts): elements with their attributes, parents and text, as a
// browser would nest them on the pages a crawl captures. The POC's detect-forms.mjs used cheerio; this repository keeps
// its runtime dependencies to ajv, and the detector needs ancestors and descendants, which the regular expressions of
// gates/lib/html.mjs cannot give.
//
// What it does like a browser: void elements, raw-text elements (script, style, noscript, textarea, title, iframe),
// the end tags HTML lets a page leave out (p, li, option, dt/dd, table rows and cells), an end tag with no open element
// ignored, a <form> inside an open <form> ignored with its end tag (an ASP.NET WebForms page wraps everything in one),
// and html/body made up when the markup has none. What it does not: foster parenting, adoption agency, foreign content.

export interface HtmlNode {
  type: 'root' | 'element' | 'text';
  /** Lower-case tag name of an element. */
  tag: string;
  attrs: Map<string, string>;
  children: HtmlNode[];
  parent: HtmlNode | null;
  /** Decoded text of a text node. */
  text: string;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'noscript', 'textarea', 'title', 'iframe', 'xmp', 'noembed', 'noframes']);
// Opening one of these closes an open <p>.
const CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);
// Opening the key closes the open elements listed, unless one of the stop elements comes first.
const IMPLIED_END: Record<string, { close: string[]; stop: string[] }> = {
  li: { close: ['li'], stop: ['ul', 'ol', 'menu'] },
  dt: { close: ['dt', 'dd'], stop: ['dl'] },
  dd: { close: ['dt', 'dd'], stop: ['dl'] },
  option: { close: ['option'], stop: ['select', 'datalist', 'optgroup'] },
  optgroup: { close: ['option', 'optgroup'], stop: ['select'] },
  tr: { close: ['tr', 'td', 'th'], stop: ['table', 'tbody', 'thead', 'tfoot'] },
  td: { close: ['td', 'th'], stop: ['tr', 'table'] },
  th: { close: ['td', 'th'], stop: ['tr', 'table'] },
  tbody: { close: ['tbody', 'thead', 'tfoot', 'tr', 'td', 'th'], stop: ['table'] },
  thead: { close: ['tbody', 'thead', 'tfoot', 'tr', 'td', 'th'], stop: ['table'] },
  tfoot: { close: ['tbody', 'thead', 'tfoot', 'tr', 'td', 'th'], stop: ['table'] },
};

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·',
};

/** Decodes character references: numeric, and the named ones the pages of a brochure site use. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref.toLowerCase()] ?? whole;
  });
}

function element(tag: string, attrs: Map<string, string>, parent: HtmlNode): HtmlNode {
  const node: HtmlNode = { type: 'element', tag, attrs, children: [], parent, text: '' };
  parent.children.push(node);
  return node;
}

function parseAttributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const match of source.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = match[1].toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return attrs;
}

/** Parses a page into a tree under a `root` node holding an `html` element with a `body`. */
export function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { type: 'root', tag: '', attrs: new Map(), children: [], parent: null, text: '' };
  const stack: HtmlNode[] = [root];
  const top = () => stack[stack.length - 1];
  const addText = (text: string) => {
    if (text) top().children.push({ type: 'text', tag: '', attrs: new Map(), children: [], parent: top(), text: decodeEntities(text) });
  };
  const closeTo = (index: number) => {
    stack.length = index;
  };
  const indexOfOpen = (tag: string, stop: readonly string[] = []): number => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i].tag === tag) return i;
      if (stop.includes(stack[i].tag)) return -1;
    }
    return -1;
  };
  let ignoredForms = 0;
  const token = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][^\s/>]*)[^>]*>|<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(html)) !== null) {
    addText(html.slice(last, match.index));
    last = token.lastIndex;
    const [, endTag, startTag, rawAttributes] = match;
    if (endTag !== undefined) {
      const tag = endTag.toLowerCase();
      if (tag === 'form' && ignoredForms > 0) {
        ignoredForms--;
        continue;
      }
      const open = indexOfOpen(tag);
      if (open > 0) closeTo(open);
      continue;
    }
    if (startTag === undefined) continue; // comment, doctype, processing instruction
    const tag = startTag.toLowerCase();
    if (tag === 'form' && indexOfOpen('form') > 0) {
      ignoredForms++;
      continue;
    }
    if (CLOSES_P.has(tag)) {
      const p = indexOfOpen('p', ['button']);
      if (p > 0) closeTo(p);
    }
    const implied = IMPLIED_END[tag];
    if (implied) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (implied.stop.includes(stack[i].tag)) break;
        if (implied.close.includes(stack[i].tag)) {
          closeTo(i);
          break;
        }
      }
    }
    const node = element(tag, parseAttributes(rawAttributes ?? ''), top());
    // A self-closed element (<path/> in an inline SVG) is closed, as in foreign content.
    if (VOID.has(tag) || (/\/\s*$/.test(rawAttributes ?? '') && !RAW_TEXT.has(tag))) continue;
    if (RAW_TEXT.has(tag)) {
      const end = new RegExp(`</${tag}\\s*>`, 'ig');
      end.lastIndex = token.lastIndex;
      const close = end.exec(html);
      const content = html.slice(token.lastIndex, close ? close.index : html.length);
      if (content) node.children.push({ type: 'text', tag: '', attrs: new Map(), children: [], parent: node, text: decodeEntities(content) });
      last = token.lastIndex = close ? end.lastIndex : html.length;
      continue;
    }
    stack.push(node);
  }
  addText(html.slice(last));
  return ensureBody(root);
}

function ensureBody(root: HtmlNode): HtmlNode {
  let htmlElement = root.children.find((child) => child.type === 'element' && child.tag === 'html');
  if (!htmlElement) {
    htmlElement = { type: 'element', tag: 'html', attrs: new Map(), children: root.children, parent: root, text: '' };
    for (const child of htmlElement.children) child.parent = htmlElement;
    root.children = [htmlElement];
  }
  if (!htmlElement.children.some((child) => child.type === 'element' && child.tag === 'body')) {
    const body: HtmlNode = { type: 'element', tag: 'body', attrs: new Map(), children: [], parent: htmlElement, text: '' };
    const kept: HtmlNode[] = [];
    for (const child of htmlElement.children) {
      if (child.type === 'element' && child.tag === 'head') kept.push(child);
      else {
        child.parent = body;
        body.children.push(child);
      }
    }
    htmlElement.children = [...kept, body];
  }
  return root;
}

// ---- queries ---------------------------------------------------------------------------------------------------

export function attr(node: HtmlNode, name: string): string | undefined {
  return node.attrs.get(name);
}

export function isElement(node: HtmlNode | null | undefined, ...tags: string[]): node is HtmlNode {
  return node !== null && node !== undefined && node.type === 'element' && (tags.length === 0 || tags.includes(node.tag));
}

/** Every element under `node`, in document order (not `node` itself). */
export function descendants(node: HtmlNode, predicate: (element: HtmlNode) => boolean = () => true): HtmlNode[] {
  const found: HtmlNode[] = [];
  const walk = (current: HtmlNode) => {
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      if (predicate(child)) found.push(child);
      walk(child);
    }
  };
  walk(node);
  return found;
}

/** The first element under `node`, in document order, that the predicate accepts. */
export function find(node: HtmlNode, predicate: (element: HtmlNode) => boolean): HtmlNode | undefined {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (predicate(child)) return child;
    const deeper = find(child, predicate);
    if (deeper) return deeper;
  }
  return undefined;
}

/** The element's ancestors, nearest first, up to and including <html> (never the root). */
export function ancestors(node: HtmlNode): HtmlNode[] {
  const found: HtmlNode[] = [];
  for (let current = node.parent; current && current.type === 'element'; current = current.parent) found.push(current);
  return found;
}

/** The element itself or its nearest ancestor that the predicate accepts. */
export function closest(node: HtmlNode, predicate: (element: HtmlNode) => boolean): HtmlNode | undefined {
  if (node.type === 'element' && predicate(node)) return node;
  return ancestors(node).find(predicate);
}

/** The text under a node, skipping any subtree `skip` accepts. */
export function textContent(node: HtmlNode, skip?: (element: HtmlNode) => boolean): string {
  if (node.type === 'text') return node.text;
  let text = '';
  for (const child of node.children) {
    if (child.type === 'element' && skip?.(child)) continue;
    text += textContent(child, skip);
  }
  return text;
}

/** Whether a class attribute holds the class token. */
export function hasClass(node: HtmlNode, name: string): boolean {
  return (attr(node, 'class') ?? '').split(/\s+/).includes(name);
}
