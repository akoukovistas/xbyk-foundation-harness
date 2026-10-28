// The rendered page next to its design: how tall it is, how many pictures it shows, how many sections animate in on
// scroll, and a full-page screenshot of each for the runtime judge.
//
// associationsite.example and councilsite.example, 2026-10-15: every gate passed while the home pages lacked the partner-logo grid, the
// photo bands and every scroll animation. The comparer matched text blocks and called each style delta minor; the
// token bar read stylesheets; the runtime judge read the design as HTML source. Nothing looked at the page.
//
// No Playwright import here: callers pass a Playwright `page`, as with chrome-probe.mjs.

import http from 'node:http';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, symlink, copyFile } from 'node:fs/promises';

export const VIEWPORT = { width: 1440, height: 900 };
/** The build's page may be this much shorter or taller than the design's before the skeleton counts as different. */
export const HEIGHT_RANGE = [0.75, 1.33];
/** A design wider than the viewport by more than this factor has unstyled script content; its height is not compared. */
export const OVERFLOW_TOLERANCE = 1.1;
/** Share of the design's pictures the build must show, once the design has at least `IMAGES_MIN`. */
export const IMAGE_SHARE = 0.6;
export const IMAGES_MIN = 4;
/** Sections the design animates in before a build with no scroll animation counts as missing them. */
export const MOTION_MIN = 3;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

/**
 * A served root for one design file in which its references resolve. Design pages sit in `html_design/design/` and
 * point at `../assets/...`; served from `design/` (as the pinned comparer serves a single file), every image 404s,
 * because `..` cannot climb above the server root. The staging directory holds the page with `css`, `js` and
 * `assets` beside it as junctions, so `/assets/...` exists. Returns the staged page's path.
 */
export async function stageDesign(htmlDesignDir, designFile, stagingDir) {
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true });
  const source = path.join(htmlDesignDir, designFile);
  const staged = path.join(stagingDir, path.basename(designFile));
  await copyFile(source, staged);
  const designDir = path.dirname(source);
  for (const [name, target] of [['css', path.join(designDir, 'css')], ['js', path.join(designDir, 'js')], ['assets', path.join(htmlDesignDir, 'assets')]]) {
    if (await stat(target).catch(() => null)) await symlink(target, path.join(stagingDir, name), 'junction');
  }
  return staged;
}

/** A static server over `root` on a free port. */
export async function serveDirectory(root) {
  const server = http.createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const file = path.resolve(root, `.${pathname}`);
    const inside = path.relative(root, file);
    const info = inside.startsWith('..') || path.isAbsolute(inside) ? null : await stat(file).catch(() => null);
    if (!info?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Runs in the page before any scrolling: the elements below the fold that are invisible now. A scroll animation
// (AOS, WOW, an IntersectionObserver adding a class) starts them at opacity 0 or visibility hidden.
function markHidden() {
  const marked = [];
  for (const element of document.querySelectorAll('body *')) {
    const rect = element.getBoundingClientRect();
    if (rect.top + scrollY < innerHeight || rect.width < 40 || rect.height < 24) continue;
    const style = getComputedStyle(element);
    if (style.display === 'none') continue;
    if (Number(style.opacity) > 0.1 && style.visibility !== 'hidden') continue;
    // Count the outermost hidden element only: a hidden card hides its children too.
    if (marked.some((other) => other.contains(element))) continue;
    marked.push(element);
  }
  marked.forEach((element, index) => { element.dataset.likenessHidden = String(index); });
  return marked.length;
}

// Runs in the page after scrolling through it: how many marked elements became visible.
function countRevealed() {
  return [...document.querySelectorAll('[data-likeness-hidden]')].filter((element) => {
    const style = getComputedStyle(element);
    return Number(style.opacity) >= 0.9 && style.visibility !== 'hidden';
  }).length;
}

// Runs in the page: its height and the pictures a visitor sees outside the header and footer.
function readSkeleton() {
  const chrome = (element) => element.closest('header, footer, [role="banner"], [role="contentinfo"]') !== null;
  const shown = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width >= 40 && rect.height >= 40 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const images = [...document.querySelectorAll('img, svg[viewBox]')].filter((element) => !chrome(element) && shown(element));
  const loaded = images.filter((element) => element.tagName !== 'IMG' || (element.complete && element.naturalWidth > 0));
  const broken = images.filter((element) => element.tagName === 'IMG' && element.complete && element.naturalWidth === 0).map((element) => element.getAttribute('src'));
  const backgrounds = [...document.querySelectorAll('body *')].filter((element) => {
    if (chrome(element)) return false;
    const rect = element.getBoundingClientRect();
    return rect.width >= 80 && rect.height >= 80 && /url\(/.test(getComputedStyle(element).backgroundImage);
  });
  return {
    height: document.documentElement.scrollHeight,
    width: document.documentElement.scrollWidth,
    pictures: loaded.length + backgrounds.length,
    images: loaded.length,
    backgrounds: backgrounds.length,
    broken: broken.slice(0, 10),
    brokenCount: broken.length,
    bodyFont: getComputedStyle(document.body).fontFamily,
  };
}

// Runs in the page: the text of every content block outside the header, footer, navigation and breadcrumbs, innermost
// blocks only, so a card's paragraph is not counted again as part of the card.
function readBlocks() {
  const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, blockquote, figcaption, label, summary';
  const skip = (element) => element.closest('header, footer, nav, [role="banner"], [role="contentinfo"], [role="navigation"], [aria-label*="breadcrumb" i], [class*="breadcrumb" i], script, style, noscript, template') !== null;
  const shown = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const blocks = [...document.querySelectorAll(BLOCKS)]
    .filter((element) => !skip(element) && shown(element) && element.querySelector(BLOCKS) === null)
    .map((element) => (element.innerText ?? '').replace(/\s+/g, ' ').trim())
    .filter((text) => text.length > 0);
  const headings = [...document.querySelectorAll('h1, h2')]
    .filter((element) => !skip(element) && shown(element))
    .map((element) => (element.innerText ?? '').replace(/\s+/g, ' ').trim())
    .filter((text) => text.length > 0);
  // All visible text outside the chrome, whatever element holds it: a block is "present" when it is anywhere in here,
  // so a design that keeps a sentence in a <div> and a build that puts it in a <p> agree.
  const parts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent === null || skip(parent) || !shown(parent) || node.textContent.trim() === '') continue;
    parts.push(node.textContent);
  }
  return { blocks, headings, text: parts.join(' ').replace(/\s+/g, ' ') };
}

/** Lower-cased, quote- and dash-folded, whitespace-collapsed text: the form both sides of a content comparison take. */
export function normaliseBlock(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Blocks shorter than this are labels and buttons, which the layout may legitimately reword or move. */
export const BLOCK_MIN = 25;
/** Text in characters, and as a share of the page, that may differ before the page counts as a different page. */
export const CONTENT_SLACK_CHARS = 300;
export const CONTENT_SLACK_SHARE = 0.2;
/**
 * A design h1 or h2 at least this long must be on the build whatever the slack: agencysite.example's paid-media hero
 * headline (45 characters) was missing from a page whose slack it fit, and only the runtime judge saw it.
 */
export const HEADING_MIN = 12;

/**
 * Which blocks of one side are not on the other. A block is present when its first 60 normalised characters occur
 * anywhere in the other side's text, so a paragraph split or merged differently still counts as present.
 */
export function contentDifference(designBlocks, buildBlocks, { designText = null, buildText = null, designHeadings = [] } = {}) {
  const joined = (blocks) => blocks.map(normaliseBlock).join(' \u2016 ');
  const designAll = designText === null ? joined(designBlocks) : `${normaliseBlock(designText)} \u2016 ${joined(designBlocks)}`;
  const buildAll = buildText === null ? joined(buildBlocks) : `${normaliseBlock(buildText)} \u2016 ${joined(buildBlocks)}`;
  const absent = (blocks, other) => blocks
    .map(normaliseBlock)
    .filter((block) => block.length >= BLOCK_MIN && !other.includes(block.slice(0, 60)));
  const size = (blocks) => blocks.reduce((sum, block) => sum + block.length, 0);
  const missing = absent(designBlocks, buildAll);
  const extra = absent(buildBlocks, designAll);
  const missingHeadings = [...new Set(designHeadings.map(normaliseBlock))]
    .filter((heading) => heading.length >= HEADING_MIN && !buildAll.includes(heading.slice(0, 60)));
  return {
    missing, extra, missingHeadings,
    missingChars: size(missing), extraChars: size(extra),
    designChars: size(designBlocks.map(normaliseBlock)), buildChars: size(buildBlocks.map(normaliseBlock)),
  };
}

/** Problems when the build's page carries content its design does not, or lacks content the design has. */
export function contentProblems(difference, label) {
  const problems = [];
  const quote = (blocks) => blocks.slice(0, 3).map((block) => `"${block.slice(0, 70)}${block.length > 70 ? '…' : ''}"`).join(', ');
  const tooMuch = (chars, total) => chars > CONTENT_SLACK_CHARS && chars > total * CONTENT_SLACK_SHARE;
  if (tooMuch(difference.extraChars, difference.buildChars)) {
    problems.push(`${label}: ${difference.extraChars} characters of content are on the build and not in the design (${difference.extra.length} blocks), for example ${quote(difference.extra)}`);
  }
  if (tooMuch(difference.missingChars, difference.designChars)) {
    problems.push(`${label}: ${difference.missingChars} characters of the design's content are not on the build (${difference.missing.length} blocks), for example ${quote(difference.missing)}`);
  }
  if ((difference.missingHeadings ?? []).length > 0) {
    problems.push(`${label}: ${difference.missingHeadings.length} of the design's main headings are not on the build: ${quote(difference.missingHeadings)}`);
  }
  return problems;
}

/**
 * Loads `url`, scrolls through it like a visitor, and returns its skeleton, how many hidden sections the scroll
 * revealed, and (with `screenshot`) a full-page shot taken after the scroll.
 */
export async function measurePage(page, url, { screenshot = null, timeoutMs = 60_000 } = {}) {
  await page.setViewportSize(VIEWPORT);
  await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(800);
  const hidden = await page.evaluate(markHidden);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let top = 0; top < height; top += Math.round(VIEWPORT.height * 0.5)) {
    await page.evaluate((y) => window.scrollTo(0, y), top);
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(1200);
  const revealed = await page.evaluate(countRevealed);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  const skeleton = await page.evaluate(readSkeleton);
  const { blocks, text } = await page.evaluate(readBlocks);
  if (screenshot) {
    await mkdir(path.dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot, fullPage: true });
  }
  return { ...skeleton, hidden, revealed, blocks, text };
}

/** What makes the build's page a different page from its design, as blocker lines, plus notes that do not block. */
export function likenessProblems(design, build, label) {
  const blockers = [];
  const notes = [];
  const ratio = build.height / Math.max(1, design.height);
  // A mirror without the site's scripts can lay a carousel out at full size (agencysite.example: 2845px wide, 11166px
  // tall); its height then measures the missing script, not the page.
  const designOverflows = (design.width ?? 0) > VIEWPORT.width * OVERFLOW_TOLERANCE;
  if (designOverflows && (ratio < HEIGHT_RANGE[0] || ratio > HEIGHT_RANGE[1])) {
    notes.push(`${label}: the page is ${build.height}px tall and its design ${design.height}px (${Math.round(ratio * 100)}%), but the design reference overflows to ${design.width}px wide, so its height is not comparable; the screenshots show the difference`);
  }
  else if (ratio < HEIGHT_RANGE[0] || ratio > HEIGHT_RANGE[1]) {
    blockers.push(`${label}: the page is ${build.height}px tall and its design ${design.height}px (${Math.round(ratio * 100)}%), so whole sections are missing or added`);
  }
  if (design.pictures >= IMAGES_MIN && build.pictures < Math.ceil(design.pictures * IMAGE_SHARE)) {
    blockers.push(`${label}: the design shows ${design.pictures} pictures outside the header and footer (${design.images} images, ${design.backgrounds} background images) and the build ${build.pictures} (${build.images} images, ${build.backgrounds} background images)`);
  }
  if (design.revealed >= MOTION_MIN && build.revealed === 0) {
    blockers.push(`${label}: ${design.revealed} sections of the design animate in as they scroll into view and none of the build's do`);
  }
  if (build.brokenCount > 0) blockers.push(`${label}: ${build.brokenCount} image(s) on the build fail to load: ${build.broken.join(', ')}`);
  if (design.brokenCount > 0) notes.push(`${label}: ${design.brokenCount} image(s) in the design reference itself fail to load (${design.broken.slice(0, 3).join(', ')}); its picture count is a lower bound`);
  return { blockers, notes };
}
