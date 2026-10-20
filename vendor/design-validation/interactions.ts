#!/usr/bin/env node
// design-validation — drive the interactive elements of a live Xperience by
// Kentico site against a behavior checklist and report which ones actually
// work. Complements compare.ts, which is structurally blind to behavior:
// a static page can be pixel-identical to the design and still have dead
// dropdowns, accordions, and forms.
//
// CLI entry point, sibling to compare.ts. Runs directly on Node.js 22.18+ via
// native TypeScript type stripping — no build step.
//
// Usage:
//   node interactions.ts --checklist <file.json> --live <base-url> [options]
//
// The checklist is a JSON array of checks, typically generated from the
// design spec's interactive-element inventory:
//   [{ "page": "/", "kind": "accordion", "selector": ".faq-item", "label": "FAQ accordion" }]
//
// Kinds and what "working" means:
//   nav-dropdown  hover/click the trigger  -> hidden content appears or aria-expanded flips
//   accordion     click, then click again  -> panel expands, then collapses
//   carousel      click next control (or wait for auto-advance) -> active slide changes
//   tabs          click a non-active tab   -> visible content changes
//   filter        click a non-active option-> visible result set changes
//   form          submit empty, fill, submit -> inline validation appears, then success
// Every page additionally gets a "global" check: zero uncaught console errors
// and zero failed script/stylesheet requests during load and interactions.

import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Browser, Locator, Page } from 'playwright';

import { launchBrowser } from './src/extraction/browser.ts';

const HELP = `design-validation interactions — verify interactive elements on a live site

Usage:
  node interactions.ts --checklist <file.json> --live <base-url> [options]

Options:
  --checklist <path>   JSON array of checks: {page, kind, selector, label}
                       kinds: nav-dropdown | accordion | carousel | tabs | filter | form
  --live <url>         Site base URL; each check's 'page' is resolved against it
  --viewport <WxH>     Viewport, e.g. 1280x900 (default 1280x900)
  --out <path>         Report output file (default <scripts>/reports/interactions.<ts>.json)
  --timeout <ms>       Per-page navigation timeout (default 30000)
  --settle <ms>        Wait after each action before asserting (default 400)
  --fail-on-findings   Exit code 2 when any check fails
  --help               Show this help

Output: one JSON report + a console summary.
Exit codes: 0 ran, 1 usage/runtime error, 2 --fail-on-findings matched.`;

const KINDS = ['nav-dropdown', 'accordion', 'carousel', 'tabs', 'filter', 'form'] as const;
type Kind = (typeof KINDS)[number];

interface Check {
  page: string;
  kind: Kind;
  selector: string;
  label?: string;
}

type Outcome = 'pass' | 'fail' | 'not-found' | 'error';

interface CheckResult {
  page: string;
  kind: Kind | 'global';
  selector?: string;
  label?: string;
  outcome: Outcome;
  /** What was observed, phrased so a fix can be routed without re-running. */
  evidence: string;
}

function fail(message: string): never {
  console.error(`Error: ${message}\n\nRun with --help for usage.`);
  process.exit(1);
}

/** Snapshot of the observable state around an element, compared before/after an action. */
interface StateSnapshot {
  visibleCount: number;
  visibleText: string;
  ariaExpanded: string;
  activeMarkers: string;
}

/**
 * Capture the state of `scope` and its descendants (falling back to the whole
 * document when the scope match is empty). Interactions are asserted as a
 * *difference* between two snapshots, so the assertions stay generic across
 * markup conventions.
 */
async function snapshot(page: Page, scopeSelector: string): Promise<StateSnapshot> {
  return await page.evaluate((sel: string) => {
    const scopes = Array.from(document.querySelectorAll(sel));
    const roots: Element[] = scopes.length > 0 ? scopes : [document.body];
    const isVisible = (el: Element) => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    let visibleCount = 0;
    let visibleText = '';
    const expanded: string[] = [];
    const active: string[] = [];
    for (const root of roots) {
      // Include the roots' subtree plus their parents' subtree — dropdown
      // panels and carousel tracks often live as siblings of the trigger.
      const container = root.parentElement ?? root;
      for (const el of [container, ...Array.from(container.querySelectorAll('*'))]) {
        if (!isVisible(el)) continue;
        visibleCount++;
        const aria = el.getAttribute('aria-expanded');
        if (aria !== null) expanded.push(aria);
        const cls = typeof el.className === 'string' ? el.className : '';
        if (/(?:^|[\s-])(active|open|expanded|show|current|selected)(?:$|[\s-])/i.test(cls)) {
          active.push(`${el.tagName}:${cls}`);
        }
      }
      visibleText += (container as HTMLElement).innerText ?? '';
    }
    return {
      visibleCount,
      visibleText: visibleText.replace(/\s+/g, ' ').trim().slice(0, 4000),
      ariaExpanded: expanded.join(','),
      activeMarkers: active.join('|'),
    };
  }, scopeSelector);
}

function changed(before: StateSnapshot, after: StateSnapshot): string[] {
  const deltas: string[] = [];
  if (after.visibleCount !== before.visibleCount) {
    deltas.push(`visible elements ${before.visibleCount} -> ${after.visibleCount}`);
  }
  if (after.ariaExpanded !== before.ariaExpanded) {
    deltas.push(`aria-expanded [${before.ariaExpanded}] -> [${after.ariaExpanded}]`);
  }
  if (after.activeMarkers !== before.activeMarkers) deltas.push('active/open marker moved');
  if (after.visibleText !== before.visibleText) deltas.push('visible text changed');
  return deltas;
}

/** First matching, visible-or-not locator; null when nothing matches. */
async function firstMatch(page: Page, selector: string): Promise<Locator | null> {
  const locator = page.locator(selector).first();
  return (await locator.count()) > 0 ? locator : null;
}

/**
 * The element to actually hover/click for a matched checklist row. Checklist
 * selectors usually name the component container; the click must land on the
 * trigger inside it (a container-center click misses an inner button).
 */
async function clickTarget(scope: Locator): Promise<Locator> {
  const inner = scope.locator('button, a[href], [role="button"], summary, [aria-expanded], [tabindex]').first();
  return (await inner.count()) > 0 ? inner : scope;
}

/** Try hover then click on the trigger; some menus only respond to one of them. */
async function hoverThenClick(page: Page, trigger: Locator, settle: number): Promise<'hover' | 'click' | null> {
  const before = await snapshot(page, ':root');
  await trigger.hover({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(settle);
  if (changed(before, await snapshot(page, ':root')).length > 0) return 'hover';
  await trigger.click({ timeout: 2000, force: true }).catch(() => {});
  await page.waitForTimeout(settle);
  if (changed(before, await snapshot(page, ':root')).length > 0) return 'click';
  return null;
}

async function checkToggle(page: Page, check: Check, settle: number, expectCollapse: boolean): Promise<CheckResult> {
  const base = { page: check.page, kind: check.kind, selector: check.selector, label: check.label };
  const scope = await firstMatch(page, check.selector);
  if (!scope) return { ...base, outcome: 'not-found', evidence: `no element matches '${check.selector}'` };
  const trigger = await clickTarget(scope);

  const before = await snapshot(page, check.selector);
  const via = await hoverThenClick(page, trigger, settle);
  const openState = await snapshot(page, check.selector);
  const openDeltas = changed(before, openState);
  if (!via || openDeltas.length === 0) {
    return { ...base, outcome: 'fail', evidence: 'hover and click both produced no observable change (element appears static)' };
  }
  if (!expectCollapse) return { ...base, outcome: 'pass', evidence: `opened via ${via}: ${openDeltas.join('; ')}` };

  // Accordions must also close again.
  await trigger.click({ timeout: 2000, force: true }).catch(() => {});
  await page.waitForTimeout(settle);
  const closeDeltas = changed(openState, await snapshot(page, check.selector));
  if (closeDeltas.length === 0) {
    return { ...base, outcome: 'fail', evidence: `opens (${openDeltas.join('; ')}) but does not collapse on second click` };
  }
  return { ...base, outcome: 'pass', evidence: `expands and collapses: ${openDeltas.join('; ')}` };
}

async function checkCarousel(page: Page, check: Check, settle: number): Promise<CheckResult> {
  const base = { page: check.page, kind: check.kind, selector: check.selector, label: check.label };
  const root = await firstMatch(page, check.selector);
  if (!root) return { ...base, outcome: 'not-found', evidence: `no element matches '${check.selector}'` };

  const before = await snapshot(page, check.selector);
  // Prefer an explicit next/dot control inside the carousel; fall back to auto-advance.
  const control = root.locator(
    '[class*="next" i], [aria-label*="next" i], [class*="arrow" i], [class*="dot" i]:nth-child(2), [class*="indicator" i]:nth-child(2)',
  ).first();
  let via: string;
  if ((await control.count()) > 0) {
    await control.click({ timeout: 2000, force: true }).catch(() => {});
    await page.waitForTimeout(settle);
    via = 'next control';
  } else {
    await page.waitForTimeout(Math.max(settle, 6000));
    via = 'auto-advance wait (no next control found)';
  }
  const deltas = changed(before, await snapshot(page, check.selector));
  if (deltas.length === 0) {
    return { ...base, outcome: 'fail', evidence: `${via} left the carousel unchanged (single static slide?)` };
  }
  return { ...base, outcome: 'pass', evidence: `advanced via ${via}: ${deltas.join('; ')}` };
}

async function checkTabsOrFilter(page: Page, check: Check, settle: number): Promise<CheckResult> {
  const base = { page: check.page, kind: check.kind, selector: check.selector, label: check.label };
  const options = page.locator(check.selector);
  const count = await options.count();
  if (count === 0) return { ...base, outcome: 'not-found', evidence: `no element matches '${check.selector}'` };
  if (count === 1) {
    return { ...base, outcome: 'fail', evidence: `only one option matches '${check.selector}' — nothing to switch between` };
  }
  const before = await snapshot(page, ':root');
  await options.nth(1).click({ timeout: 2000, force: true }).catch(() => {});
  await page.waitForTimeout(settle);
  const deltas = changed(before, await snapshot(page, ':root'));
  if (deltas.length === 0) {
    return { ...base, outcome: 'fail', evidence: 'clicking the second option changed nothing visible' };
  }
  return { ...base, outcome: 'pass', evidence: `second option switches content: ${deltas.join('; ')}` };
}

async function checkForm(page: Page, check: Check, settle: number): Promise<CheckResult> {
  const base = { page: check.page, kind: check.kind, selector: check.selector, label: check.label };
  const form = await firstMatch(page, check.selector);
  if (!form) return { ...base, outcome: 'not-found', evidence: `no element matches '${check.selector}'` };

  const evidence: string[] = [];
  const submit = form.locator('button[type="submit"], input[type="submit"], button:not([type])').first();
  if ((await submit.count()) === 0) {
    return { ...base, outcome: 'fail', evidence: 'form has no submit control' };
  }

  // 1. Empty submit should be blocked or produce inline validation.
  const beforeEmpty = await snapshot(page, check.selector);
  await submit.click({ timeout: 2000, force: true }).catch(() => {});
  await page.waitForTimeout(settle);
  const invalidCount = await form.locator(':invalid').count().catch(() => 0);
  const emptyDeltas = changed(beforeEmpty, await snapshot(page, check.selector));
  if (invalidCount > 0) evidence.push(`empty submit blocked by ${invalidCount} :invalid field(s)`);
  else if (emptyDeltas.length > 0) evidence.push(`empty submit produced feedback: ${emptyDeltas.join('; ')}`);
  else evidence.push('empty submit produced no validation feedback');

  // 2. Fill fields with plausible values and submit for real.
  const posts: number[] = [];
  page.on('response', (res) => {
    if (res.request().method() === 'POST') posts.push(res.status());
  });
  await form.evaluate((el: HTMLElement) => {
    const value = (input: Element) => {
      const type = input.getAttribute('type') ?? 'text';
      if (type === 'email') return 'demo@example.com';
      if (type === 'tel') return '+420123456789';
      if (type === 'number') return '42';
      if (type === 'checkbox' || type === 'radio') return null;
      return 'Interaction check';
    };
    for (const input of el.querySelectorAll('input, textarea')) {
      const v = value(input);
      if (v === null) (input as HTMLInputElement).checked = true;
      else (input as HTMLInputElement).value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const select of el.querySelectorAll('select')) {
      const s = select as HTMLSelectElement;
      if (s.options.length > 1) s.selectedIndex = 1;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  const beforeFilled = await snapshot(page, ':root');
  await submit.click({ timeout: 2000, force: true }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  const filledDeltas = changed(beforeFilled, await snapshot(page, ':root'));
  const posted = posts.some((s) => s >= 200 && s < 400);
  if (posted) evidence.push(`filled submit POSTed (${posts.join(',')})`);
  if (filledDeltas.length > 0) evidence.push(`page responded: ${filledDeltas.join('; ')}`);

  if (!posted && filledDeltas.length === 0) {
    return { ...base, outcome: 'fail', evidence: `filled submit did nothing (no POST, no visible response). ${evidence.join('. ')}` };
  }
  // If a submission store exists, verify server-side via `xbyk manage` — the
  // browser alone can't prove persistence; the report notes this for the agent.
  evidence.push('verify persistence server-side via `xbyk manage` where applicable');
  return { ...base, outcome: 'pass', evidence: evidence.join('. ') };
}

async function runCheck(page: Page, check: Check, settle: number): Promise<CheckResult> {
  switch (check.kind) {
    case 'nav-dropdown':
      return checkToggle(page, check, settle, false);
    case 'accordion':
      return checkToggle(page, check, settle, true);
    case 'carousel':
      return checkCarousel(page, check, settle);
    case 'tabs':
    case 'filter':
      return checkTabsOrFilter(page, check, settle);
    case 'form':
      return checkForm(page, check, settle);
  }
}

/** Load one page, run its checks in order, and collect the global console/network check. */
async function runPage(
  browser: Browser,
  baseUrl: string,
  pagePath: string,
  checks: Check[],
  options: { viewport: { width: number; height: number }; timeout: number; settle: number },
): Promise<CheckResult[]> {
  const context = await browser.newContext({ viewport: options.viewport, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  const failedAssets: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err).slice(0, 300)));
  page.on('response', (res) => {
    const type = res.request().resourceType();
    if (res.status() >= 400 && (type === 'script' || type === 'stylesheet')) {
      failedAssets.push(`${res.status()} ${res.url()}`);
    }
  });

  const url = new URL(pagePath, baseUrl).toString();
  const results: CheckResult[] = [];
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: options.timeout });
    if (response && response.status() >= 400) {
      return checks
        .map((c): CheckResult => ({ page: pagePath, kind: c.kind, selector: c.selector, label: c.label, outcome: 'error', evidence: `page returned HTTP ${response.status()}` }))
        .concat([{ page: pagePath, kind: 'global', outcome: 'fail', evidence: `page returned HTTP ${response.status()}` }]);
    }
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});

    for (const check of checks) {
      try {
        results.push(await runCheck(page, check, options.settle));
      } catch (err) {
        results.push({ page: pagePath, kind: check.kind, selector: check.selector, label: check.label, outcome: 'error', evidence: (err as Error).message.slice(0, 300) });
      }
    }
  } catch (err) {
    return [{ page: pagePath, kind: 'global', outcome: 'error', evidence: `failed to load ${url}: ${(err as Error).message.slice(0, 300)}` }];
  } finally {
    const globalOutcome: Outcome = consoleErrors.length === 0 && failedAssets.length === 0 ? 'pass' : 'fail';
    results.push({
      page: pagePath,
      kind: 'global',
      outcome: globalOutcome,
      evidence:
        globalOutcome === 'pass'
          ? 'no console errors, no failed script/stylesheet requests'
          : [...consoleErrors.map((e) => `console: ${e}`), ...failedAssets.map((a) => `asset: ${a}`)].join(' | '),
    });
    await context.close();
  }
  return results;
}

function parseViewport(value: string): { width: number; height: number } {
  const m = value.match(/^(\d+)x(\d+)$/i);
  if (!m) fail(`Invalid --viewport '${value}' — expected WIDTHxHEIGHT, e.g. 1280x900.`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      checklist: { type: 'string' },
      live: { type: 'string' },
      viewport: { type: 'string' },
      out: { type: 'string' },
      timeout: { type: 'string' },
      settle: { type: 'string' },
      'fail-on-findings': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(HELP);
    process.exit(0);
  }
  if (!values.checklist || !values.live) fail('Provide both --checklist <file.json> and --live <base-url>.');
  if (!/^https?:\/\//i.test(values.live)) fail(`--live '${values.live}' is not an http(s) URL.`);

  let checks: Check[];
  try {
    checks = JSON.parse(await readFile(path.resolve(values.checklist), 'utf8'));
  } catch (err) {
    fail(`Cannot read checklist '${values.checklist}': ${(err as Error).message}`);
  }
  if (!Array.isArray(checks) || checks.length === 0) fail('Checklist must be a non-empty JSON array.');
  for (const [i, c] of checks.entries()) {
    if (!c.page || !c.selector || !KINDS.includes(c.kind)) {
      fail(`Checklist entry ${i} is invalid — need {page, kind (${KINDS.join('|')}), selector}.`);
    }
  }

  const viewport = values.viewport ? parseViewport(values.viewport) : { width: 1280, height: 900 };
  const timeout = values.timeout !== undefined ? Number(values.timeout) : 30000;
  const settle = values.settle !== undefined ? Number(values.settle) : 400;
  if (Number.isNaN(timeout) || Number.isNaN(settle)) fail('--timeout and --settle must be numbers.');

  const byPage = new Map<string, Check[]>();
  for (const check of checks) {
    const list = byPage.get(check.page) ?? [];
    list.push(check);
    byPage.set(check.page, list);
  }

  const browser = await launchBrowser();
  const results: CheckResult[] = [];
  try {
    for (const [pagePath, pageChecks] of byPage) {
      console.log(`Checking '${pagePath}' (${pageChecks.length} interaction(s))`);
      results.push(...(await runPage(browser, values.live, pagePath, pageChecks, { viewport, timeout, settle })));
    }
  } finally {
    await browser.close();
  }

  const totals = { pass: 0, fail: 0, 'not-found': 0, error: 0 } as Record<Outcome, number>;
  for (const r of results) totals[r.outcome]++;
  const report = {
    live: values.live,
    viewport,
    checkedAt: new Date().toISOString(),
    summary: totals,
    results,
  };

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = values.out ? path.resolve(values.out) : path.join(scriptDir, 'reports', `interactions.${timestamp}.json`);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('');
  for (const r of results) {
    const mark = r.outcome === 'pass' ? 'ok' : r.outcome === 'fail' ? 'X ' : '? ';
    console.log(`  ${mark} [${r.kind}] ${r.page} ${r.label ?? r.selector ?? ''} — ${r.outcome}`);
    if (r.outcome !== 'pass') console.log(`       ${r.evidence}`);
  }
  console.log(`\n  pass: ${totals.pass}  fail: ${totals.fail}  not-found: ${totals['not-found']}  error: ${totals.error}`);
  console.log(`  Full report: ${outPath}`);

  if (values['fail-on-findings'] && (totals.fail > 0 || totals['not-found'] > 0 || totals.error > 0)) {
    process.exit(2);
  }
}

main().catch((err: Error) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
