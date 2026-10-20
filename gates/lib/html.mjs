// Just enough HTML and XML scraping for the smoke and search gates.
//
// Regular expressions, deliberately. These gates read machine-rendered pages for four or five facts
// each — the title, the document language, the canonical link, the hrefs, the sitemap's locations — and
// a DOM would be a dependency and a browser for no gain. Anything that needs a real DOM (computed
// styles, marker counts, interactions) belongs in the Playwright suite or the runtime judge, not here.

export function title(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? decode(match[1]).trim() : null;
}

export function htmlLang(html) {
  const match = /<html[^>]*\slang\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html);
  return match ? (match[2] ?? match[3] ?? match[4] ?? '').trim() : null;
}

export function canonical(html) {
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  for (const link of links) {
    if (/\brel\s*=\s*("canonical"|'canonical'|canonical)/i.test(link)) {
      const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(link);
      if (href) return decode(href[2] ?? href[3] ?? href[4] ?? '').trim();
    }
  }
  return null;
}

/** Every `href` value on the page, decoded. */
export function hrefs(html) {
  return [...html.matchAll(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map((m) =>
    decode(m[2] ?? m[3] ?? m[4] ?? '').trim(),
  );
}

/** The `<loc>` values of a sitemap. */
export function sitemapLocations(xml) {
  return [...xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((m) => decode(m[1]).trim());
}

/** The `Sitemap:` lines of a robots.txt. */
export function robotsSitemaps(text) {
  return text
    .split(/\r?\n/)
    .map((line) => /^\s*sitemap\s*:\s*(\S+)/i.exec(line))
    .filter(Boolean)
    .map((match) => match[1].trim());
}

/** Page text with tags, scripts and styles removed — enough to look for a marker string. */
export function visibleText(html) {
  return decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the page looks like an unhandled server error rather than a rendered page. */
export function looksLikeErrorPage(html) {
  return /An unhandled exception occurred|Developer Exception Page|Server Error in/i.test(html);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decode(text) {
  return String(text ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : match;
  });
}
