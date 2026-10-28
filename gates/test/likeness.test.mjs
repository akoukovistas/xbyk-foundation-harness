import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';

import { contentDifference, contentProblems, likenessProblems, serveDirectory, stageDesign } from '../lib/likeness.mjs';

const page = (overrides = {}) => ({ height: 6000, pictures: 30, images: 20, backgrounds: 10, revealed: 0, brokenCount: 0, broken: [], ...overrides });

describe('likeness', () => {
  it('passes a build that renders the design page', () => {
    assert.deepEqual(likenessProblems(page({ revealed: 12 }), page({ height: 5600, pictures: 26, revealed: 10 }), 'home'), { blockers: [], notes: [] });
  });

  it('blocks the associationsite.example home page: shorter, a third of the pictures, no scroll animation', () => {
    const { blockers } = likenessProblems(page({ height: 6145, pictures: 33, revealed: 36 }), page({ height: 4315, pictures: 9, images: 0, backgrounds: 9 }), 'home');
    assert.equal(blockers.length, 3);
    assert.match(blockers[0], /4315px tall and its design 6145px \(70%\)/);
    assert.match(blockers[1], /design shows 33 pictures .* the build 9/);
    assert.match(blockers[2], /36 sections of the design animate in .* none of the build's do/);
  });

  it('blocks a missing main heading that fits inside the content slack', () => {
    // agencysite.example /what-we-do/paid-media: the hero headline was absent, a few dozen characters on a long page.
    const body = 'Our paid media team plans, buys and optimises campaigns across search, social and programmatic. '.repeat(20);
    const difference = contentDifference([body], [body], {
      designText: `Specialist B2B paid media agency B2B paid media that builds demand, not clicks ${body}`,
      buildText: `Specialist B2B paid media agency ${body}`,
      designHeadings: ['Specialist B2B paid media agency', 'B2B paid media that builds demand, not clicks', 'FAQs'],
    });
    const problems = contentProblems(difference, 'inner');
    assert.equal(problems.length, 1);
    assert.match(problems[0], /1 of the design's main headings are not on the build: "b2b paid media that builds demand, not clicks"/);
  });

  it('accepts a main heading the build shows at another level, and ignores short labels', () => {
    const difference = contentDifference([], [], {
      designText: 'Our work FAQs', buildText: 'our work',
      designHeadings: ['Our work', 'FAQs'],
    });
    assert.deepEqual(contentProblems(difference, 'listing'), []);
  });

  it('notes rather than blocks a height gap when the design reference overflows its viewport', () => {
    // agencysite.example home: the mirror lays both tiny-slider carousels out at full size, 2845px wide and 11166px tall.
    const { blockers, notes } = likenessProblems(page({ height: 11166, width: 2845 }), page({ height: 8186, width: 1440 }), 'home');
    assert.deepEqual(blockers, []);
    assert.match(notes[0], /overflows to 2845px wide, so its height is not comparable/);
  });

  it('still blocks a short build when the design fits its viewport', () => {
    const { blockers } = likenessProblems(page({ height: 6145, width: 1440 }), page({ height: 4315, width: 1440 }), 'home');
    assert.match(blockers[0], /4315px tall and its design 6145px/);
  });

  it('leaves a picture-light design and a little motion alone, and reports broken images on either side', () => {
    const result = likenessProblems(page({ pictures: 3, revealed: 2, brokenCount: 1, broken: ['/assets/a.png'] }), page({ pictures: 0, brokenCount: 2, broken: ['/x.png', '/y.png'] }), 'inner');
    assert.deepEqual(result.blockers, ['inner: 2 image(s) on the build fail to load: /x.png, /y.png']);
    assert.match(result.notes[0], /design reference itself fail to load/);
  });

  it('stages a design file so its ../assets references resolve, and re-staging keeps the originals', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'likeness-'));
    try {
      const html = path.join(root, 'html_design');
      await mkdir(path.join(html, 'design', 'css'), { recursive: true });
      await mkdir(path.join(html, 'assets', 'home'), { recursive: true });
      await writeFile(path.join(html, 'design', 'home.html'), '<base href="/"><link href="css/site.css" rel="stylesheet"><img src="../assets/home/a.png">');
      await writeFile(path.join(html, 'design', 'css', 'site.css'), 'body{}');
      await writeFile(path.join(html, 'assets', 'home', 'a.png'), 'png');
      const staging = path.join(root, 'serve');
      await stageDesign(html, 'design/home.html', staging);
      const staged = await stageDesign(html, 'design/home.html', staging);
      assert.equal(path.basename(staged), 'home.html');
      assert.deepEqual(await readdir(path.join(html, 'assets', 'home')), ['a.png']);
      const server = await serveDirectory(staging);
      try {
        // `../assets/home/a.png` from /home.html is /assets/home/a.png; `css/site.css` under <base href="/"> is /css/site.css.
        for (const [url, status] of [['/home.html', 200], ['/assets/home/a.png', 200], ['/css/site.css', 200], ['/missing.png', 404], ['/..%2f..%2fsecret', 404]]) {
          assert.equal((await fetch(`${server.baseUrl}${url}`)).status, status, url);
        }
      } finally {
        await server.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
