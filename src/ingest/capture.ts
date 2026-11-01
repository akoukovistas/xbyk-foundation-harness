// kfb ingest capture: the slice of a locally running source site, rendered and saved as design references. Not a
// crawl: the database already says which pages exist and what each is made of (inventory/pages.json); this renders
// the slice (slice.ts) in a browser so the builder gets the site's real markup, styles, images and fonts to match.
//
// Output: <ingest>/capture/, in the sales CLI crawl format (crawl.json, archive/<path>/{metadata.json, rendered.html,
// render.png}, assets/ + assets-map.json), so the existing reader turns it into the brief's design mirror, tokens,
// navigation and copy (src/brief/adapters/sales-cli.ts, through ingest.ts). Scripts are stripped: a reference is the
// rendered DOM, and it must not call the source's APIs when opened later.
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { REPO_ROOT } from '../packs/loader.ts';
import type { SourcePage } from './inventory.ts';
import { selectSlice, type Slice } from './slice.ts';

export const CAPTURE_DIR = 'capture';
/** Links to the site's pages outside the slice are written on this reserved origin (RFC 2606 .invalid). */
export const SOURCE_ORIGIN = 'https://source.invalid';

// Run inside the page (strings, so this module needs no DOM types).
const IN_PAGE_NAVIGATION_PATHS = `[...document.querySelectorAll('header a[href], nav a[href], [role=navigation] a[href], [role=banner] a[href]')]
  .map((a) => { try { const u = new URL(a.getAttribute('href'), location.href); return u.origin === location.origin ? u.pathname : null; } catch { return null; } })
  .filter(Boolean)`;
// Lazy images load as they scroll into view.
const IN_PAGE_SCROLL = `(async () => {
  for (let y = 0; y < document.body.scrollHeight; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
  window.scrollTo(0, 0);
})()`;
const IN_PAGE_STRIP_SCRIPTS = `document.querySelectorAll('script, noscript, link[rel=modulepreload], link[rel=preload][as=script]').forEach((e) => e.remove())`;

/** Playwright, from the vendored design comparer (it already carries a pinned Playwright and its browsers). */
async function loadChromium(): Promise<any> {
  const require = createRequire(path.join(REPO_ROOT, 'vendor', 'design-validation', 'package.json'));
  const module = await import(pathToFileURL(require.resolve('playwright')).href);
  return module.chromium ?? module.default?.chromium;
}

const EXTENSIONS: Record<string, string> = {
  'text/css': '.css', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif',
  'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'font/woff2': '.woff2', 'font/woff': '.woff',
  'font/ttf': '.ttf', 'font/otf': '.otf', 'application/font-woff2': '.woff2', 'application/font-woff': '.woff', 'video/mp4': '.mp4', 'video/webm': '.webm',
};

/** A flat, unique asset file name for a URL: `<hash>-<basename>` with an extension the content type implies. */
export function assetName(url: string, contentType: string): string {
  const parsed = new URL(url);
  const base = decodeURIComponent(parsed.pathname.split('/').pop() || 'asset').replace(/[^A-Za-z0-9._-]+/g, '-').slice(-60) || 'asset';
  const type = contentType.split(';')[0].trim().toLowerCase();
  const wanted = EXTENSIONS[type];
  const hasExtension = /\.[a-z0-9]{2,5}$/i.test(base);
  const extension = wanted && (!hasExtension || !base.toLowerCase().endsWith(wanted)) ? wanted : hasExtension ? '' : '.bin';
  return `${createHash('sha1').update(url).digest('hex').slice(0, 8)}-${base}${extension}`;
}

/** archive/<path>/ for a URL path ('/' -> archive). */
export function archiveDirOf(urlPath: string): string {
  const segments = urlPath.split('/').filter(Boolean).map((s) => s.replace(/[<>:"|?*\\]/g, '-'));
  return ['archive', ...segments].join('/');
}

const ATTRIBUTE = /(\s(?:src|href|poster|data-src|data-srcset|srcset)\s*=\s*)("([^"]*)"|'([^']*)')/gi;

/**
 * Points a rendered page's references at the archive: captured assets at assets/<name>, captured pages at their
 * archive page.html, both relative to the page's own folder; the site's other pages at SOURCE_ORIGIN + their path.
 * Anything else keeps its URL.
 */
export function rewriteReferences(html: string, pageUrl: string, pageDir: string, assets: ReadonlyMap<string, string>, pages: ReadonlyMap<string, string>): string {
  const origin = new URL(pageUrl).origin;
  const relative = (target: string) => path.posix.relative(pageDir, target) || '.';
  const map = (raw: string): string => {
    const value = raw.trim();
    if (!value || /^(#|data:|mailto:|tel:|javascript:)/i.test(value)) return raw;
    let url: URL;
    try {
      url = new URL(value.replace(/&amp;/g, '&'), pageUrl);
    } catch {
      return raw;
    }
    const asset = assets.get(url.href);
    if (asset) return relative(`assets/${asset}`);
    if (url.origin === origin) {
      const page = pages.get(url.pathname.toLowerCase().replace(/\/+$/, '') || '/');
      if (page) return `${relative(`${page}/page.html`)}${url.hash}`;
      // A page of the site outside the slice: on a reserved origin, so a reader keeps it as a link (a bare path would
      // read as a missing archive file) and the ingest adapter can turn it back into the site path.
      return `${SOURCE_ORIGIN}${url.pathname}${url.search}${url.hash}`;
    }
    return raw;
  };
  const srcset = (value: string) => value.split(',').map((part) => {
    const [url, ...descriptor] = part.trim().split(/\s+/);
    return [map(url), ...descriptor].join(' ');
  }).join(', ');
  return html
    .replace(ATTRIBUTE, (_whole, prefix: string, _quoted, double?: string, single?: string) => {
      const value = double ?? single ?? '';
      const name = prefix.trim().replace(/\s*=\s*$/, '').toLowerCase();
      const next = name.endsWith('srcset') ? srcset(value) : map(value);
      return `${prefix}"${next.replace(/"/g, '&quot;')}"`;
    })
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote: string, value: string) => {
      const next = map(value);
      return next === value ? whole : `url(${quote}${next}${quote})`;
    });
}

/** CSS with url(...) pointing at sibling asset files. */
export function rewriteCss(css: string, cssUrl: string, assets: ReadonlyMap<string, string>): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote: string, value: string) => {
    if (/^data:/i.test(value)) return whole;
    try {
      const asset = assets.get(new URL(value, cssUrl).href);
      return asset ? `url(${quote}${asset}${quote})` : whole;
    } catch {
      return whole;
    }
  });
}

export interface CaptureOptions {
  out: string;
  /** The running source site (runtime.json url). */
  url: string;
  pages: readonly SourcePage[];
  culture: string;
  max?: number;
  log?: (line: string) => void;
}

export interface CaptureResult {
  dir: string;
  slice: Slice;
  captured: number;
  assets: number;
  failures: { url: string; message: string }[];
}

export async function captureSite(options: CaptureOptions): Promise<CaptureResult> {
  const log = options.log ?? (() => {});
  const dir = path.join(options.out, CAPTURE_DIR);
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, 'assets'), { recursive: true });
  const base = options.url.replace(/\/+$/, '');
  const chromium = await loadChromium();
  if (!chromium) throw new Error('Playwright is not installed in vendor/design-validation (npm --prefix vendor/design-validation ci).');
  const browser = await chromium.launch({ headless: true });
  const assets = new Map<string, string>();
  const cssTexts = new Map<string, { url: string; text: string }>();
  const failures: { url: string; message: string }[] = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    // ---- the home page's navigation decides which pages a visitor reaches first
    const probe = await context.newPage();
    await probe.goto(`${base}/`, { waitUntil: 'load', timeout: 90_000 });
    await probe.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    const navigationPaths: string[] = await probe.evaluate(IN_PAGE_NAVIGATION_PATHS);
    await probe.close();
    const slice = selectSlice(options.pages, { culture: options.culture, navigationPaths, max: options.max });
    log(`  slice: ${slice.pages.length} page(s); templates ${slice.coverage.templates.covered}/${slice.coverage.templates.total}, widgets ${slice.coverage.widgets.covered}/${slice.coverage.widgets.total}, page types ${slice.coverage.contentTypes.covered}/${slice.coverage.contentTypes.total}`);
    await writeFile(path.join(options.out, 'inventory', 'slice.json'), `${JSON.stringify(slice, null, 2)}\n`, 'utf8');
    const pageDirs = new Map(slice.pages.map((p) => [p.urlPath.toLowerCase().replace(/\/+$/, '') || '/', archiveDirOf(p.urlPath)]));

    // ---- each page: render, keep its resources, strip scripts, point references at the archive
    let captured = 0;
    for (const entry of slice.pages) {
      const url = `${base}${entry.urlPath === '/' ? '/' : entry.urlPath}`;
      const page = await context.newPage();
      const pending: Promise<void>[] = [];
      page.on('response', (response: any) => {
        const type = response.request().resourceType();
        if (!['stylesheet', 'image', 'font', 'media'].includes(type) || response.status() !== 200 || assets.has(response.url())) return;
        pending.push((async () => {
          try {
            const body: Buffer = await response.body();
            const name = assetName(response.url(), response.headers()['content-type'] ?? '');
            assets.set(response.url(), name);
            if (type === 'stylesheet') cssTexts.set(name, { url: response.url(), text: body.toString('utf8') });
            else await writeFile(path.join(dir, 'assets', name), body);
          } catch {
            // a response the browser discarded (a redirect, an aborted image): not part of the reference
          }
        })());
      });
      try {
        // `load`, then a bounded wait for quiet: a page with a long-polling script never reaches network idle.
        const response = await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
        if ((response?.status() ?? 0) >= 400) throw new Error(`HTTP ${response!.status()}`);
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
        await page.evaluate(IN_PAGE_SCROLL);
        await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
        const archive = archiveDirOf(entry.urlPath);
        await mkdir(path.join(dir, ...archive.split('/')), { recursive: true });
        await page.screenshot({ path: path.join(dir, ...archive.split('/'), 'render.png'), fullPage: true }).catch(() => undefined);
        await page.evaluate(IN_PAGE_STRIP_SCRIPTS);
        await Promise.all(pending);
        const html = rewriteReferences(await page.content(), page.url(), archive, assets, pageDirs);
        await writeFile(path.join(dir, ...archive.split('/'), 'rendered.html'), html, 'utf8');
        await writeFile(path.join(dir, ...archive.split('/'), 'metadata.json'), `${JSON.stringify({ url, finalUrl: page.url(), status: response?.status() ?? null, sourcePage: entry.id, contentType: entry.contentType, template: entry.template }, null, 2)}\n`, 'utf8');
        captured++;
        log(`  ${response?.status() ?? '?'} ${entry.urlPath}`);
      } catch (error) {
        failures.push({ url, message: String((error as Error).message ?? error).split('\n')[0] });
        log(`  FAILED ${entry.urlPath}: ${failures.at(-1)!.message}`);
      } finally {
        await Promise.all(pending);
        await page.close();
      }
    }

    // ---- stylesheets last, once every asset they point at has a name
    for (const [name, css] of cssTexts) await writeFile(path.join(dir, 'assets', name), rewriteCss(css.text, css.url, assets), 'utf8');
    await writeFile(path.join(dir, 'assets-map.json'), `${JSON.stringify(Object.fromEntries([...assets].map(([url, name]) => [url, `assets/${name}`])), null, 2)}\n`, 'utf8');
    await writeFile(path.join(dir, 'crawl.json'), `${JSON.stringify({ url: `${base}/`, capturedPages: captured, assets: assets.size, failures, capturedBy: 'kfb ingest capture', slice: 'inventory/slice.json' }, null, 2)}\n`, 'utf8');
    return { dir, slice, captured, assets: assets.size, failures };
  } finally {
    await browser.close();
  }
}
