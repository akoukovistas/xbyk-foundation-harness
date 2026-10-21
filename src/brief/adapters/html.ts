// A small HTML reader for the deterministic adapters, with no dependency (the harness has no HTML parser and adds
// none). It is built for one kind of input: markup a browser serialised from its DOM (the sales CLI's rendered.html
// is `document.documentElement.outerHTML`, re-serialised by cheerio). Such markup is well formed - every non-void
// element is closed, attributes are quoted, scripts are gone - so a tokenizer plus an open-element stack reads it
// exactly. Hand-written HTML with omitted end tags is handled for the common cases (p, li, dt/dd, tr/td/th, option)
// and otherwise read leniently: an unmatched end tag is ignored, an unclosed element ends with its parent.
//
// What it cannot do: evaluate CSS. An element hidden by a stylesheet rule (a mobile-only copy of a menu, a collapsed
// tab) is still text here; only `hidden`, `aria-hidden="true"` and inline `display:none` / `visibility:hidden` are
// honoured. That is why copy extracted with it is marked confidence medium where it falls back to heuristics.

export interface HtmlElement {
  type: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
  parent: HtmlElement | null;
}

export interface HtmlText {
  type: 'text';
  text: string;
  parent: HtmlElement | null;
}

export type HtmlNode = HtmlElement | HtmlText;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose content is text up to the matching end tag. */
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title']);
const ESCAPABLE_RAW = new Set(['textarea', 'title']);

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•',
  middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×', divide: '÷', para: '¶', sect: '§',
  shy: '\u00ad', zwj: '\u200d', zwnj: '\u200c', thinsp: '\u2009', ensp: '\u2002', emsp: '\u2003', larr: '←', rarr: '→',
  uarr: '↑', darr: '↓', check: '✓', hearts: '♥', star: '☆', iexcl: '¡', iquest: '¿', acute: '´', uml: '¨',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', yacute: 'ý', Aacute: 'Á', Eacute: 'É', Iacute: 'Í',
  Oacute: 'Ó', Uacute: 'Ú', agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù', auml: 'ä', euml: 'ë',
  iuml: 'ï', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', ccedil: 'ç', Ccedil: 'Ç', ntilde: 'ñ',
  Ntilde: 'Ñ', acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û', aring: 'å', Aring: 'Å', aelig: 'æ',
  oslash: 'ø', Oslash: 'Ø', scaron: 'š', Scaron: 'Š', zcaron: 'ž', Zcaron: 'Ž', ccaron: 'č', Ccaron: 'Č',
};

export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name] ?? whole;
  });
}

/** Elements an opening tag closes implicitly when one of them is the current element. */
const CLOSED_BY: Record<string, Set<string>> = {
  li: new Set(['li']),
  dt: new Set(['dt', 'dd']),
  dd: new Set(['dt', 'dd']),
  tr: new Set(['tr', 'td', 'th']),
  td: new Set(['td', 'th']),
  th: new Set(['td', 'th']),
  option: new Set(['option']),
  p: new Set(['p']),
};
const CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    if (name in attrs) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** Parses a document into a tree under a synthetic root element (tag '#document'). */
export function parseHtml(html: string): HtmlElement {
  const root: HtmlElement = { type: 'element', tag: '#document', attrs: {}, children: [], parent: null };
  const stack: HtmlElement[] = [root];
  const current = () => stack[stack.length - 1];
  const addText = (text: string) => {
    if (text === '') return;
    const parent = current();
    const last = parent.children[parent.children.length - 1];
    if (last?.type === 'text') last.text += text;
    else parent.children.push({ type: 'text', text, parent });
  };
  let i = 0;
  const length = html.length;
  while (i < length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      addText(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) addText(decodeEntities(html.slice(i, lt)));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end < 0 ? length : end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt);
      i = end < 0 ? length : end + 1;
      continue;
    }
    if (html[lt + 1] === '/') {
      const match = /^<\/([a-zA-Z][^\s/>]*)[^>]*>/.exec(html.slice(lt, lt + 256));
      if (!match) {
        addText('<');
        i = lt + 1;
        continue;
      }
      const tag = match[1].toLowerCase();
      const index = stack.map((e) => e.tag).lastIndexOf(tag);
      if (index > 0) stack.length = index;
      i = lt + match[0].length;
      continue;
    }
    const nameMatch = /^<([a-zA-Z][^\s/>]*)/.exec(html.slice(lt, lt + 128));
    if (!nameMatch) {
      addText('<');
      i = lt + 1;
      continue;
    }
    // Find the end of the start tag, skipping quoted attribute values.
    let j = lt + nameMatch[0].length;
    let quote = '';
    for (; j < length; j++) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    const tag = nameMatch[1].toLowerCase();
    const inner = html.slice(lt + nameMatch[0].length, j);
    const selfClosing = /\/\s*$/.test(inner);
    const closes = CLOSED_BY[tag];
    if (closes && closes.has(current().tag)) stack.pop();
    else if (CLOSES_P.has(tag) && current().tag === 'p') stack.pop();
    const element: HtmlElement = { type: 'element', tag, attrs: parseAttributes(selfClosing ? inner.replace(/\/\s*$/, '') : inner), children: [], parent: current() };
    current().children.push(element);
    i = j + 1;
    if (VOID.has(tag) || selfClosing) continue;
    if (RAW_TEXT.has(tag)) {
      const close = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(i);
      const found = close.exec(rest);
      const text = found ? rest.slice(0, found.index) : rest;
      if (text) element.children.push({ type: 'text', text: ESCAPABLE_RAW.has(tag) ? decodeEntities(text) : text, parent: element });
      i = found ? i + found.index + found[0].length : length;
      continue;
    }
    stack.push(element);
  }
  return root;
}

// ------------------------------------------------------------------------------------------------- traversal ---

export function* walk(node: HtmlElement): Generator<HtmlElement> {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    yield child;
    yield* walk(child);
  }
}

export function findAll(root: HtmlElement, predicate: (e: HtmlElement) => boolean): HtmlElement[] {
  const out: HtmlElement[] = [];
  for (const element of walk(root)) if (predicate(element)) out.push(element);
  return out;
}

export function findFirst(root: HtmlElement, predicate: (e: HtmlElement) => boolean): HtmlElement | undefined {
  for (const element of walk(root)) if (predicate(element)) return element;
  return undefined;
}

export function closest(element: HtmlElement, predicate: (e: HtmlElement) => boolean): HtmlElement | undefined {
  for (let e: HtmlElement | null = element; e; e = e.parent) if (e.tag !== '#document' && predicate(e)) return e;
  return undefined;
}

const SKIP_TEXT = new Set(['script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'canvas', 'select', 'datalist', 'object', 'head']);

/** Hidden without CSS: the `hidden` attribute, aria-hidden, or an inline display:none / visibility:hidden. */
export function isHidden(element: HtmlElement): boolean {
  if ('hidden' in element.attrs) return true;
  if (element.attrs['aria-hidden'] === 'true') return true;
  const style = (element.attrs.style ?? '').toLowerCase().replace(/\s+/g, '');
  return style.includes('display:none') || style.includes('visibility:hidden');
}

/** The text of an element, whitespace collapsed, hidden and non-text subtrees skipped. */
export function textOf(node: HtmlNode): string {
  const parts: string[] = [];
  const visit = (n: HtmlNode) => {
    if (n.type === 'text') {
      parts.push(n.text);
      return;
    }
    if (SKIP_TEXT.has(n.tag) || isHidden(n)) return;
    for (const child of n.children) visit(child);
  };
  visit(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/** Like the DOM's textContent (hidden text included), whitespace collapsed. */
export function rawTextOf(node: HtmlNode): string {
  const parts: string[] = [];
  const visit = (n: HtmlNode) => {
    if (n.type === 'text') parts.push(n.text);
    else for (const child of n.children) visit(child);
  };
  visit(node);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

export function hasRole(element: HtmlElement, ...roles: string[]): boolean {
  return roles.includes((element.attrs.role ?? '').toLowerCase());
}

// --------------------------------------------------------------------------------------------- page metadata ---

export interface PageHead {
  title?: string;
  lang?: string;
  siteName?: string;
  canonical?: string;
  description?: string;
  /** `<link rel="alternate" hreflang>` entries other than x-default. */
  alternates: { hreflang: string; href: string }[];
}

export function readHead(doc: HtmlElement): PageHead {
  const html = findFirst(doc, (e) => e.tag === 'html');
  const titleElement = findFirst(doc, (e) => e.tag === 'title' && !closest(e, (p) => p.tag === 'svg'));
  const meta = (predicate: (e: HtmlElement) => boolean) => findFirst(doc, (e) => e.tag === 'meta' && predicate(e))?.attrs.content?.trim() || undefined;
  const alternates = findAll(doc, (e) => e.tag === 'link' && /(^|\s)alternate(\s|$)/i.test(e.attrs.rel ?? '') && Boolean(e.attrs.hreflang) && Boolean(e.attrs.href))
    .filter((e) => e.attrs.hreflang.toLowerCase() !== 'x-default')
    .map((e) => ({ hreflang: e.attrs.hreflang, href: e.attrs.href }));
  return {
    title: titleElement ? textOf(titleElement) || undefined : undefined,
    lang: html?.attrs.lang?.trim() || undefined,
    siteName: meta((e) => e.attrs.property === 'og:site_name'),
    description: meta((e) => (e.attrs.name ?? '').toLowerCase() === 'description'),
    canonical: findFirst(doc, (e) => e.tag === 'link' && /(^|\s)canonical(\s|$)/i.test(e.attrs.rel ?? ''))?.attrs.href,
    alternates,
  };
}

// --------------------------------------------------------------------------------------------- copy as text ---

const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

/** Containers that are chrome rather than copy when they sit inside the main region (cookie and consent notices). */
const CONSENT = /(^|[\s_-])(cookie|consent|gdpr|onetrust|cookiebot)([\s_-]|$)/i;

export interface CopyOptions {
  /** Elements whose subtree is left out (the header, footer and navigation when no <main> exists). */
  exclude?: Set<HtmlElement>;
  /** Maps an <img> src to what the Markdown image should point at; returning undefined leaves the image out. */
  image?: (src: string) => string | undefined;
}

/**
 * The visible copy of a region as Markdown, verbatim: headings keep their level, paragraphs and list items their
 * text, table rows their cells; images become `![alt](target)` when `image` maps them. Nothing is reworded.
 */
export function copyAsMarkdown(region: HtmlElement, options: CopyOptions = {}): string {
  const blocks: string[] = [];
  let inline = '';
  let listDepth = 0;
  /** The bullet the next block gets: the first block of a list item, whatever element it sits in. */
  let bullet: string | null = null;
  const tablesStarted = new Set<HtmlElement>();
  /** Adds a block: the first one of a list item carries the bullet, later ones are indented under it. */
  const push = (block: string) => {
    const indent = '  '.repeat(listDepth);
    const lead = bullet ?? indent;
    blocks.push(block.split('\n').map((line, index) => (index === 0 ? lead + line : line ? indent + line : line)).join('\n'));
    bullet = null;
  };
  const flush = () => {
    const lines = inline.replace(/[ \t\f\v\u00a0]+/g, ' ').split('\n').map((line) => line.trim()).filter(Boolean);
    inline = '';
    if (lines.length === 0) return;
    // A line break inside a list item's first line stays one item; elsewhere it is a Markdown hard break.
    push(lines.join(bullet !== null ? ' ' : '  \n'));
  };
  const visit = (node: HtmlNode) => {
    if (node.type === 'text') {
      inline += node.text.replace(/\s+/g, ' ');
      return;
    }
    const tag = node.tag;
    if (SKIP_TEXT.has(tag) || isHidden(node) || options.exclude?.has(node)) return;
    if (tag !== 'main' && tag !== 'body' && CONSENT.test(`${node.attrs.id ?? ''} ${node.attrs.class ?? ''}`)) return;
    if (tag === 'br') {
      inline += '\n';
      return;
    }
    if (tag === 'img') {
      const target = options.image?.(node.attrs.src ?? '');
      if (target !== undefined) {
        flush();
        push(`![${(node.attrs.alt ?? '').replace(/[[\]]/g, '').trim()}](${target})`);
      }
      return;
    }
    if (tag === 'input') return;
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      flush();
      const saved = bullet;
      bullet = null;
      for (const child of node.children) visit(child);
      const text = inline.replace(/\s+/g, ' ').trim();
      inline = '';
      bullet = saved;
      if (text) push(`${'#'.repeat(Number(heading[1]))} ${text}`);
      return;
    }
    if (tag === 'li') {
      flush();
      bullet = `${'  '.repeat(listDepth)}- `;
      listDepth++;
      for (const child of node.children) visit(child);
      flush();
      listDepth--;
      bullet = null;
      return;
    }
    if (tag === 'tr') {
      flush();
      const cells = node.children.filter((c): c is HtmlElement => c.type === 'element' && (c.tag === 'td' || c.tag === 'th')).map((c) => textOf(c).replace(/\|/g, '\\|'));
      if (!cells.some(Boolean)) return;
      const table = closest(node, (e) => e.tag === 'table');
      const row = `| ${cells.join(' | ')} |`;
      // The first row is the header of a Markdown table, whatever the source marked up as <th>.
      if (table && !tablesStarted.has(table)) {
        tablesStarted.add(table);
        push(`${row}\n|${cells.map(() => ' --- |').join('')}`);
      } else {
        push(row);
      }
      return;
    }
    if (tag === 'blockquote') {
      flush();
      const inner = copyAsMarkdown({ type: 'element', tag: 'div', attrs: {}, children: node.children, parent: null }, options);
      if (inner) push(inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n'));
      return;
    }
    if (tag === 'pre') {
      flush();
      const text = textOfPre(node);
      if (text.trim()) push('```\n' + text.replace(/\n+$/, '') + '\n```');
      return;
    }
    const block = BLOCK.has(tag);
    if (block) flush();
    for (const child of node.children) visit(child);
    if (block) flush();
    // Adjacent buttons ("Accept""Decline") render apart, and so does a step number or badge set beside its text
    // (`<span>01</span>A kickoff`, spaced by CSS). Links, labels and other inline text stay exactly as written.
    else if (tag === 'button' || /^[\d.#)/:–-]{1,6}$/.test(rawTextOf(node))) inline += ' ';
  };
  visit(region);
  flush();
  // Lists and tables render tight: no blank line between the items of one list or the rows of one table.
  const out: string[] = [];
  for (const block of blocks) {
    const previous = out[out.length - 1];
    const last = previous?.split('\n').pop() ?? '';
    if (previous !== undefined && /^\s*- /.test(block) && /^\s*- /.test(last)) out[out.length - 1] = `${previous}\n${block}`;
    else if (previous !== undefined && /^\s*\| /.test(block) && /^\s*\|/.test(last)) out[out.length - 1] = `${previous}\n${block}`;
    else out.push(block);
  }
  return out.join('\n\n');
}

function textOfPre(node: HtmlNode): string {
  if (node.type === 'text') return node.text;
  if (node.tag === 'br') return '\n';
  return node.children.map(textOfPre).join('');
}

// ------------------------------------------------------------------------------------------ attribute rewrites ---

/**
 * Rewrites URL-bearing attributes (src, href, poster, srcset, data-src, data-srcset) and CSS url() references in
 * markup without re-serialising it: everything else stays byte for byte. `rewrite` returns the new value or
 * undefined to keep the old one.
 */
export function rewriteMarkupUrls(html: string, rewrite: (url: string, kind: 'attr' | 'css') => string | undefined): string {
  const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  let out = html.replace(/(\s(?:src|href|poster|srcset|data-src|data-srcset|data-bg|xlink:href)\s*=\s*)("([^"]*)"|'([^']*)')/gi, (whole, lead: string, _q, dq?: string, sq?: string) => {
    const raw = decodeEntities(dq ?? sq ?? '');
    const isSrcset = /srcset/i.test(lead);
    const next = isSrcset
      ? raw.split(/,(?=\s*\S)/).map((candidate) => {
        const trimmed = candidate.trim();
        const [url, ...descriptor] = trimmed.split(/\s+/);
        const replaced = rewrite(url, 'attr') ?? url;
        return [replaced, ...descriptor].join(' ');
      }).join(', ')
      : rewrite(raw, 'attr');
    if (next === undefined || next === raw) return whole;
    return `${lead}"${escapeAttr(next)}"`;
  });
  out = rewriteCssUrls(out, (url) => rewrite(url, 'css'));
  return out;
}

/**
 * Rewrites every url(...) in CSS text (also inside style attributes and <style> blocks of markup), keeping the
 * original quoting: `"..."`, `'...'`, `&quot;...&quot;` (CSS inside a double-quoted style attribute) or none.
 */
export function rewriteCssUrls(css: string, rewrite: (url: string) => string | undefined): string {
  return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|&quot;((?:(?!&quot;)[^)])*)&quot;|([^)'"\s]*))\s*\)/gi, (whole, dq?: string, sq?: string, eq?: string, bare?: string) => {
    const raw = decodeEntities(dq ?? sq ?? eq ?? bare ?? '');
    const next = rewrite(raw);
    if (next === undefined || next === raw) return whole;
    if (dq !== undefined) return `url("${next.replace(/"/g, '%22')}")`;
    if (sq !== undefined) return `url('${next.replace(/'/g, '%27')}')`;
    if (eq !== undefined) return `url(&quot;${next.replace(/&/g, '&amp;').replace(/"/g, '%22')}&quot;)`;
    return `url(${next.replace(/[\s()'"]/g, (ch) => encodeURIComponent(ch))})`;
  });
}
