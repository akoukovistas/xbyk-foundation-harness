#!/usr/bin/env node
/**
 * Runs `@axe-core/cli` over every published page variant of every channel and fails on any
 * violation.
 *
 * This is the standalone accessibility gate. `npm run test:a11y` runs the same axe rule set
 * in-process through `@axe-core/playwright` - that suite additionally covers the dark theme and
 * interactive states, because it can drive the page. The CLI cannot set `localStorage`, so it
 * audits the default theme only; use it to reproduce and debug a single failing route with the real
 * Chrome/ChromeDriver stack.
 *
 * ## Where the URL list comes from
 *
 * It is **imported from `routes.ts`**, not restated here. Those tables are rendered by the build
 * harness from `stage-spec.resolved.json`, so a second literal copy of them here would be the copy
 * nobody updates. Node's type stripping (22.18+ / 23.6+) is what lets plain Node import them.
 *
 * Usage:
 *   node tests/e2e/run-axe-cli.mjs                    audit every route of every channel
 *   node tests/e2e/run-axe-cli.mjs --design-baseline  audit the static HTML design
 *   node tests/e2e/run-axe-cli.mjs --channel=<code>   audit one channel only
 *   node tests/e2e/run-axe-cli.mjs /about /contact    audit only the given paths, on the primary channel
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const REPORT_DIR = resolve('axe-reports');
const DESIGN_DIR = resolve('build_resources', 'html_design', 'design');

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
const supportsTypeStripping =
  nodeMajor > 23 || (nodeMajor === 23 && nodeMinor >= 6) || (nodeMajor === 22 && nodeMinor >= 18);

if (!supportsTypeStripping) {
  console.error(
    `axe: this runner reads tests/e2e/routes.ts directly and needs Node 22.18+ or 23.6+ for that.\n` +
      `     You are on ${process.versions.node}. Upgrade Node, or run \`npm run test:a11y\`, which\n` +
      '     audits the same variants in-process through Playwright.',
  );
  process.exit(1);
}

// package.json declares "type": "module" but the .ts imports still make Node warn once about
// sniffing the module system; the warning is unactionable and would head every axe run.
const warningListeners = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'MODULE_TYPELESS_PACKAGE_JSON') {
    return;
  }
  for (const listener of warningListeners) {
    listener(warning);
  }
});

const { allLocalizedRoutes, localizedRoutesIn } = await import('./routes.ts');
const { channels, findChannel, primaryChannel } = await import('./channels.ts');

const argv = process.argv.slice(2);
const designBaseline = argv.includes('--design-baseline');
const channelOption = argv.find((argument) => argument.startsWith('--channel='))?.slice('--channel='.length);
const explicitPaths = argv.filter((argument) => !argument.startsWith('--'));

function designUrls() {
  if (!existsSync(DESIGN_DIR)) {
    throw new Error(`axe: --design-baseline needs ${DESIGN_DIR}, which does not exist in this workspace.`);
  }
  const walk = (directory) =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        return walk(full);
      }
      return entry.name.endsWith('.html') ? [pathToFileURL(full).href] : [];
    });
  return walk(DESIGN_DIR).sort();
}

function siteUrls() {
  if (explicitPaths.length > 0) {
    const channel = channelOption ? findChannel(channelOption) : primaryChannel;
    return explicitPaths.map((path) => `${channel.baseUrl}${path.startsWith('/') ? path : `/${path}`}`);
  }
  const selected = channelOption ? [findChannel(channelOption)] : channels;
  return selected.flatMap((channel) => localizedRoutesIn(channel).map((route) => route.url));
}

function runAxe(urls) {
  rmSync(REPORT_DIR, { recursive: true, force: true });
  mkdirSync(REPORT_DIR, { recursive: true });

  const args = [
    require.resolve('@axe-core/cli/dist/src/bin/cli.js'),
    ...urls,
    '--tags',
    AXE_TAGS.join(','),
    '--load-delay',
    '800',
    '--timeout',
    '120',
    '--chrome-options=headless,no-sandbox,disable-gpu,ignore-certificate-errors,window-size=1440x1000',
    '--dir',
    REPORT_DIR,
    '--save',
    'results.json',
  ];

  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

function summarise() {
  const reports = readdirSync(REPORT_DIR).filter((entry) => entry.endsWith('.json'));
  let total = 0;

  for (const report of reports) {
    const parsed = JSON.parse(readFileSync(join(REPORT_DIR, report), 'utf8'));
    const results = Array.isArray(parsed) ? parsed : [parsed];

    for (const page of results) {
      const violations = page.violations ?? [];
      total += violations.length;
      if (violations.length === 0) {
        continue;
      }
      console.error(`\n${page.url}`);
      for (const violation of violations) {
        console.error(`  [${violation.impact}] ${violation.id} — ${violation.help} (${violation.nodes.length} node(s))`);
        for (const node of violation.nodes) {
          console.error(`      ${node.target.join(' ')}`);
        }
      }
    }
  }

  return total;
}

const urls = designBaseline ? designUrls() : siteUrls();

if (!designBaseline && explicitPaths.length === 0 && !channelOption && urls.length !== allLocalizedRoutes.length) {
  // A cheap guard against the route table and this runner drifting apart in a way that silently
  // audits fewer pages.
  throw new Error(
    `axe: built ${urls.length} URLs from a route table that declares ${allLocalizedRoutes.length} published variants.`,
  );
}

console.log(
  `axe: auditing ${urls.length} ${designBaseline ? 'design file(s)' : 'route(s)'} against ${AXE_TAGS.join(', ')}\n`,
);

runAxe(urls);
const violations = summarise();

if (violations > 0) {
  console.error(`\naxe found ${violations} violation(s). Reports in ${REPORT_DIR}.`);
  process.exit(1);
}

console.log(`\naxe found no violations across ${urls.length} page(s).`);
