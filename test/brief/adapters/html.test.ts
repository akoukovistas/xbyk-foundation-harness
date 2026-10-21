import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  copyAsMarkdown, decodeEntities, findAll, findFirst, parseHtml, rawTextOf, readHead, rewriteCssUrls, rewriteMarkupUrls, textOf,
} from '../../../src/brief/adapters/html.ts';

test('the parser reads browser-serialised markup: void elements, raw text, attributes, entities', () => {
  const doc = parseHtml('<!DOCTYPE html><html lang="cs"><head><title>A &amp; B</title><style>p > a { color: red }</style></head>'
    + '<body><!-- note --><p class="x" data-y=\'1\'>One<br>Two &copy; &#x263A; &unknown;</p><img src="a.png" alt="An &quot;image&quot;"><svg><path d="M0"/></svg><p>Three</p></body></html>');
  const html = findFirst(doc, (e) => e.tag === 'html')!;
  assert.equal(html.attrs.lang, 'cs');
  assert.equal(textOf(findFirst(doc, (e) => e.tag === 'title')!), 'A & B');
  const style = findFirst(doc, (e) => e.tag === 'style')!;
  assert.equal(rawTextOf(style), 'p > a { color: red }');
  const [p1, p2] = findAll(doc, (e) => e.tag === 'p');
  assert.deepEqual(p1.attrs, { class: 'x', 'data-y': '1' });
  assert.equal(textOf(p1), 'OneTwo © ☺ &unknown;');
  assert.equal(textOf(p2), 'Three');
  assert.equal(findFirst(doc, (e) => e.tag === 'img')!.attrs.alt, 'An "image"');
  // The self-closed SVG child did not swallow the following paragraph.
  assert.equal(p2.parent!.tag, 'body');
  assert.equal(decodeEntities('&lt;&nbsp;&gt;'), '< >');
});

test('the parser closes what hand-written HTML leaves open (li, p, td) and ignores stray end tags', () => {
  const doc = parseHtml('<ul><li>One<li>Two</ul><p>Para<div>Block</div></span><table><tr><td>a<td>b</table>');
  assert.deepEqual(findAll(doc, (e) => e.tag === 'li').map(textOf), ['One', 'Two']);
  assert.equal(textOf(findFirst(doc, (e) => e.tag === 'p')!), 'Para');
  assert.deepEqual(findAll(doc, (e) => e.tag === 'td').map(textOf), ['a', 'b']);
});

test('readHead finds the title, language, site name, canonical and hreflang alternates', () => {
  const head = readHead(parseHtml('<html lang="en-GB"><head><title> Home | Brand </title><meta property="og:site_name" content="Brand">'
    + '<link rel="canonical" href="https://x.test/"><link rel="alternate" hreflang="de" href="https://x.test/de/"><link rel="alternate" hreflang="x-default" href="https://x.test/"></head></html>'));
  assert.deepEqual(head, { title: 'Home | Brand', lang: 'en-GB', siteName: 'Brand', description: undefined, canonical: 'https://x.test/', alternates: [{ hreflang: 'de', href: 'https://x.test/de/' }] });
});

test('copy is verbatim Markdown: headings, paragraphs, nested lists, tables, quotes, images; hidden and consent text left out', () => {
  const doc = parseHtml(`<main>
    <h1>Title <span>here</span></h1>
    <p>First line<br>second line with <a href="#">a link</a>.</p>
    <ul><li><h3>Card</h3><p>Card text.</p></li><li>Plain item<ul><li>Nested</li></ul></li></ul>
    <table><tr><th>K</th><th>V</th></tr><tr><td>a|b</td><td>2</td></tr></table>
    <blockquote><p>Quoted.</p></blockquote>
    <img src="pic.png" alt="A picture"><img src="skip.png" alt="no">
    <div hidden>Hidden</div><p aria-hidden="true">Decor</p><p style="display: none">Invisible</p>
    <div class="cookie-notice"><p>We use cookies</p></div>
    <script>alert(1)</script>
  </main>`);
  const markdown = copyAsMarkdown(findFirst(doc, (e) => e.tag === 'main')!, { image: (src) => (src === 'pic.png' ? 'assets/pic.png' : undefined) });
  assert.equal(markdown, [
    '# Title here',
    'First line  \nsecond line with a link.',
    '- ### Card\n\n  Card text.',
    '- Plain item\n  - Nested',
    '| K | V |\n| --- | --- |\n| a\\|b | 2 |',
    '> Quoted.',
    '![A picture](assets/pic.png)',
  ].join('\n\n'));
});

test('a step number set beside its text by CSS stays apart; inline text otherwise stays as written (found on a real site)', () => {
  const doc = parseHtml('<main><ol><li><span class="num">01</span>A kickoff</li><li><strong>Bold</strong>face and <em>it</em>alic</li></ol></main>');
  assert.equal(copyAsMarkdown(findFirst(doc, (e) => e.tag === 'main')!), '- 01 A kickoff\n- Boldface and italic');
});

test('URL rewrites keep the markup byte for byte and the original quoting of url()', () => {
  const html = '<link rel="stylesheet" href="../assets/a.css"><img src=\'../assets/b.png\' srcset="../assets/b.png 1x, ../assets/c.png 2x" alt="x">'
    + '<div style="background: url(&quot;../assets/d.png&quot;)"></div><style>.x { background: url(../assets/e.png) } .y { background: url(\'../assets/f.png\') }</style><a href="https://out.test/">out</a>';
  const out = rewriteMarkupUrls(html, (url) => (url.startsWith('../assets/') ? url.replace('../assets/', 'A/') : undefined));
  assert.equal(out, '<link rel="stylesheet" href="A/a.css"><img src="A/b.png" srcset="A/b.png 1x, A/c.png 2x" alt="x">'
    + '<div style="background: url(&quot;A/d.png&quot;)"></div><style>.x { background: url(A/e.png) } .y { background: url(\'A/f.png\') }</style><a href="https://out.test/">out</a>');
  assert.equal(rewriteCssUrls('a{b:url("x.woff2") format("woff2")}', (u) => `../${u}`), 'a{b:url("../x.woff2") format("woff2")}');
});
