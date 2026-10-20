import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { headerProblems, panelProblems } from '../chrome.mjs';
import { openMenu, pointerTravel, snapshotHeader } from '../lib/chrome-probe.mjs';

const item = (text, x, extra = {}) => ({ text, label: '', trigger: false, theme: false, lines: 1, x, y: 20, w: 80, h: 30, ...extra });
const snapshot = (mode, items) => ({ top: 0, bottom: 74, height: 74, mode, items, themeToggle: false });

test('the header is wrong when its menu mode differs from live at that width', () => {
  // eventsite: live shows the hamburger below 1280 px, the build showed a squeezed desktop menu.
  const problems = headerProblems(1024, snapshot('burger', []), snapshot('desktop', [item('Attend', 300)]));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /1024 px: the build shows the desktop menu, live shows the hamburger menu/);
});

test('a header the probe could not measure is never reported as a menu mode mismatch', () => {
  assert.deepEqual(headerProblems(1440, { ...snapshot('unknown', []), height: 0 }, snapshot('desktop', [item('Who We Are', 300)])), []);
});

test('a label that wraps only in the build, and overlapping items, are reported', () => {
  const live = snapshot('desktop', [item("Who You'll Meet", 300, { lines: 2 }), item('Content Hub', 500)]);
  const built = snapshot('desktop', [
    item("Who You'll Meet", 300, { lines: 2 }),
    item('Content Hub', 500, { lines: 2 }),
    item('Apply to Sponsor', 900, { w: 160 }),
    item('', 1040, { label: 'Dark theme', w: 40 }),
  ]);
  const problems = headerProblems(1024, live, built);
  assert.equal(problems.length, 2, problems.join('\n'));
  assert.match(problems[0], /"Content Hub" wraps onto 2 lines/);
  assert.match(problems[1], /"Apply to Sponsor" and "Dark theme" overlap/);
});

test('a panel without live\'s links or image cards is reported', () => {
  const live = {
    cards: 2,
    links: [
      { text: 'Sponsor & Exhibit', card: false },
      { text: 'Download Brochure', card: false },
      { text: 'Hear from past sponsors', card: true },
      { text: 'Download the event brochure', card: true },
    ],
  };
  const built = { links: [{ text: 'Sponsor & Exhibit', img: null }] };
  const problems = panelProblems('Sponsor With Us', live, built);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /lacks 1 of live's 2 links: download brochure/);
  assert.match(problems[1], /shows 0 image card\(s\), live shows 2/);
  assert.deepEqual(panelProblems('Sponsor With Us', live, { links: [
    { text: 'Sponsor & Exhibit', img: null }, { text: 'Download Brochure', img: null },
    { text: 'Hear from past sponsors', img: 'a.webp' }, { text: 'Download the event brochure', img: 'b.webp' },
  ] }), []);
});

// The gate takes Playwright from the workspace; the test borrows the vendored design-validation copy's, and skips without it.
async function chromiumOrNull() {
  try {
    const require = createRequire(fileURLToPath(new URL('../../vendor/design-validation/package.json', import.meta.url)));
    const module = await import(pathToFileURL(require.resolve('playwright')).href);
    return module.chromium ?? module.default?.chromium ?? null;
  } catch {
    return null;
  }
}

// A CSS hover menu: `gap` puts the panel 8 px below its trigger with a margin (eventsite's `lg:mt-2`), so the
// pointer leaves the hover target on the way down; otherwise the 8 px is padding inside the panel.
const page = (gap) => `<!doctype html><html lang="en"><head><style>
  body { margin: 0; font: 16px sans-serif; }
  header { height: 74px; display: flex; align-items: center; gap: 24px; padding: 0 40px; border-bottom: 1px solid #ddd; }
  nav ul { display: flex; gap: 24px; list-style: none; margin: 0; padding: 0; }
  nav li { position: relative; }
  .panel { display: none; position: absolute; top: 100%; left: 0; width: 320px; background: #fff; border: 1px solid #ccc;
           ${gap ? 'margin-top: 8px; padding: 12px;' : 'padding: 20px 12px 12px;'} }
  nav li:hover .panel { display: block; }
  .panel a { display: block; padding: 4px 0; }
</style></head><body><header><a href="/">Logo</a><nav><ul>
  <li><button type="button" aria-haspopup="true">Attend</button><div class="panel"><a href="/about">About</a><a href="/who">Who attends</a></div></li>
  <li><a href="/agenda">Agenda</a></li><li><a href="/contact">Contact</a></li>
</ul></nav></header><main><h1>Home</h1></main></body></html>`;

test('a dropdown that closes in the gap above it is caught; one that touches its trigger is not', { timeout: 120_000 }, async (context) => {
  const chromium = await chromiumOrNull();
  if (!chromium) return context.skip('Playwright is not installed in vendor/design-validation/');
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page(request.url === '/gap'));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // associationsite.example: the <header> holds only a position: fixed bar, so the element itself is 0 px tall.
    await tab.setContent(`<html><body style="margin:0"><header><div style="position:fixed;top:0;left:0;right:0;height:132px;display:flex;gap:24px;align-items:center">
      <a href="/">Logo</a><a href="/who">Who We Are</a><a href="/what">What We Do</a><a href="/join">Join</a></div></header><main style="margin-top:140px">Home</main></body></html>`);
    const fixed = await snapshotHeader(tab);
    assert.equal(fixed.mode, 'desktop');
    assert.equal(fixed.height, 132);
    for (const [path, expectOpen] of [['/gap', false], ['/flush', true]]) {
      await tab.goto(`${origin}${path}`);
      const header = await snapshotHeader(tab);
      assert.equal(header.mode, 'desktop');
      const opened = await openMenu(tab, 'Attend');
      assert.equal(opened.links.length, 2, path);
      const travel = await pointerTravel(tab, opened);
      assert.equal(travel.stayedOpen, expectOpen, `${path}: ${JSON.stringify(travel)}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
});
