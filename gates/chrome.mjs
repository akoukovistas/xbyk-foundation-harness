#!/usr/bin/env node
// G13 — the site chrome as a visitor meets it, against the live site's recorded reference.
//
// Ingest records the live header at 1024/1280/1440/1920 px and every hover dropdown panel
// (build_resources/html_design/CHROME-REFERENCE.json; the second channel's under html_design/second-channel/).
// This gate measures the build with the same functions (lib/chrome-probe.mjs) and blocks what a visitor notices
// at once: the desktop menu at a width where live shows the hamburger, labels that wrap or buttons that overlap,
// a dropdown that closes on the way down to it or lacks live's links and image cards, and chrome the live site
// does not have (a theme toggle, a breadcrumb bar). eventsite passed every other gate with all of these.
//
// Playwright comes from the workspace (its e2e suite installs it); the gate itself has no dependencies.
//
//   node gates/chrome.mjs --spec <stage-spec.resolved.json> --workspace <path> --out <gate.json>

import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { readJsonOrNull, shorten } from './lib/fs.mjs';
import { joinUrl } from './lib/http.mjs';
import { MENU_WIDTH, WIDTHS, hasBreadcrumbs, normaliseLabel, openMenu, pointerTravel, snapshotHeader } from './lib/chrome-probe.mjs';

const GATE = 'chrome';
/** Share of a live panel's links the build's panel must show. */
export const LINK_COVERAGE = 0.8;

function report(ctx, checkId, sentence, evidence, { severity = null } = {}) {
  return finding({
    requirement: requirementFor(ctx.spec, GATE, checkId, sentence),
    severity: severity ?? severityFor(ctx.spec, GATE, checkId),
    evidence,
    reproduce: `node gates/chrome.mjs --only ${checkId} --spec <spec> --workspace <workspace>`,
  });
}

/** Each channel with its live reference: the primary's in html_design/, the second channel's in html_design/second-channel/. */
export async function channelReferences(spec, workspace) {
  const design = path.join(workspace, 'build_resources', 'html_design');
  const pairs = [];
  for (const channel of spec.channels ?? []) {
    if (!channel.origin) continue;
    const file = channel.portRole === 'secondary'
      ? path.join(design, 'second-channel', 'CHROME-REFERENCE.json')
      : path.join(design, 'CHROME-REFERENCE.json');
    const reference = await readJsonOrNull(file);
    if (reference !== null) pairs.push({ channel, reference });
  }
  return pairs;
}

/** Header problems at one width: the wrong menu mode, wrapped labels live keeps on one line, overlapping items. */
export function headerProblems(width, live, built) {
  const problems = [];
  // A header the probe could not measure is no evidence either way (associationsite's first reference read as "hamburger").
  if (!live || !built || live.mode === 'unknown' || built.mode === 'unknown') return problems;
  if (live.mode !== built.mode) {
    problems.push(`${width} px: the build shows the ${built.mode === 'desktop' ? 'desktop menu' : 'hamburger menu'}, live shows the ${live.mode === 'desktop' ? 'desktop menu' : 'hamburger menu'}`);
    return problems;
  }
  const liveLines = new Map(live.items.map((item) => [normaliseLabel(item.text), item.lines]));
  for (const item of built.items) {
    if (item.text === '' || item.lines < 2) continue;
    if ((liveLines.get(normaliseLabel(item.text)) ?? 1) >= item.lines) continue;
    problems.push(`${width} px: "${item.text}" wraps onto ${item.lines} lines`);
  }
  const boxes = built.items.filter((item) => item.w > 0 && item.h > 0);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      const nested = (a.x >= b.x && a.x + a.w <= b.x + b.w && a.y >= b.y && a.y + a.h <= b.y + b.h)
        || (b.x >= a.x && b.x + b.w <= a.x + a.w && b.y >= a.y && b.y + b.h <= a.y + a.h);
      if (overlapX > 4 && overlapY > 4 && !nested) {
        problems.push(`${width} px: "${a.text || a.label || 'icon'}" and "${b.text || b.label || 'icon'}" overlap by ${overlapX}x${overlapY} px`);
      }
    }
  }
  return problems;
}

/** What a built panel lacks against the live one: links (by text) and image cards. */
export function panelProblems(label, live, built) {
  const problems = [];
  const liveTexts = live.links.filter((link) => !link.card && link.text !== '').map((link) => normaliseLabel(link.text));
  const builtTexts = built.links.map((link) => normaliseLabel(link.text));
  const missing = liveTexts.filter((text) => !builtTexts.some((candidate) => candidate === text || candidate.startsWith(text) || text.startsWith(candidate)));
  if (liveTexts.length > 0 && (liveTexts.length - missing.length) / liveTexts.length < LINK_COVERAGE) {
    problems.push(`"${label}" panel lacks ${missing.length} of live's ${liveTexts.length} links: ${missing.slice(0, 6).join('; ')}`);
  }
  const builtCards = built.links.filter((link) => link.img !== null).length;
  if (live.cards > builtCards) {
    const titles = live.links.filter((link) => link.card).map((link) => link.text).join('; ');
    problems.push(`"${label}" panel shows ${builtCards} image card(s), live shows ${live.cards} (${titles})`);
  }
  return problems;
}

async function loadPlaywright(workspace) {
  try {
    const require = createRequire(path.join(workspace, 'package.json'));
    const module = await import(pathToFileURL(require.resolve('playwright')).href);
    return module.chromium ?? module.default?.chromium;
  } catch {
    return null;
  }
}

/** One browser session over every channel; the checks read what it measured. */
async function measure(ctx) {
  if (ctx.chromeMeasure) return ctx.chromeMeasure;
  ctx.chromeMeasure = (async () => {
    const pairs = await channelReferences(ctx.spec, ctx.workspace);
    if (pairs.length === 0) return { skipped: 'no CHROME-REFERENCE.json in build_resources/html_design (an ingest made before the chrome capture)', channels: [] };
    const chromium = await loadPlaywright(ctx.workspace);
    if (!chromium) return { skipped: 'Playwright is not installed in the workspace (npm ci)', channels: [] };
    const browser = await chromium.launch({ headless: true });
    try {
      const channels = [];
      for (const { channel, reference } of pairs) {
        const page = await browser.newPage({ viewport: { width: MENU_WIDTH, height: 900 } });
        const home = joinUrl(channel.origin, '/');
        await page.goto(home, { waitUntil: 'load', timeout: 60_000 });
        await page.waitForTimeout(800);
        const widths = {};
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(300);
          widths[width] = await snapshotHeader(page);
        }
        await page.setViewportSize({ width: MENU_WIDTH, height: 900 });
        await page.waitForTimeout(300);
        const menus = [];
        for (const liveMenu of reference.menus ?? []) {
          const opened = await openMenu(page, liveMenu.label);
          if (opened === null) {
            menus.push({ live: liveMenu, built: null });
            continue;
          }
          const travel = opened.links.length > 0 ? await pointerTravel(page, opened) : { stayedOpen: false, closedAt: null };
          menus.push({ live: liveMenu, built: opened, travel });
        }
        const inner = (ctx.spec.routes ?? [])
          .filter((route) => route.channel === channel.codeName && !route.container)
          .flatMap((route) => Object.values(route.variants ?? {}).map((variant) => variant.path))
          .filter((routePath) => routePath && routePath !== '/')
          .slice(0, 3);
        const breadcrumbPages = [];
        for (const routePath of inner) {
          await page.goto(joinUrl(channel.origin, routePath), { waitUntil: 'load', timeout: 60_000 }).catch(() => undefined);
          if (await hasBreadcrumbs(page).catch(() => false)) breadcrumbPages.push(routePath);
        }
        channels.push({ channel, reference, widths, menus, breadcrumbPages });
        await page.close();
      }
      return { channels };
    } finally {
      await browser.close();
    }
  })();
  return ctx.chromeMeasure;
}

function skippedFinding(ctx, measured, checkId, sentence) {
  return measured.skipped ? [report(ctx, checkId, sentence, `Not measured: ${measured.skipped}.`, { severity: 'minor' })] : null;
}

const checks = [
  {
    id: 'header',
    requirement: 'The header switches to the hamburger menu where live does, and no label wraps or item overlaps at 1024, 1280, 1440 or 1920 px',
    async run(ctx) {
      const sentence = this.requirement;
      const measured = await measure(ctx);
      const skipped = skippedFinding(ctx, measured, 'header', sentence);
      if (skipped) return skipped;
      const problems = [];
      for (const { channel, reference, widths } of measured.channels) {
        for (const width of WIDTHS) {
          if (!widths[width]) {
            problems.push(`${channel.codeName}: no <header> at ${width} px`);
            continue;
          }
          for (const problem of headerProblems(width, reference.widths?.[width], widths[width])) problems.push(`${channel.codeName} ${problem}`);
        }
      }
      return problems.length === 0 ? [] : [report(ctx, 'header', sentence, shorten(problems, 20))];
    },
  },
  {
    id: 'menus',
    requirement: 'Every header dropdown opens on hover, stays open while the pointer moves into it, and shows the live panel\'s links and image cards',
    async run(ctx) {
      const sentence = this.requirement;
      const measured = await measure(ctx);
      const skipped = skippedFinding(ctx, measured, 'menus', sentence);
      if (skipped) return skipped;
      const problems = [];
      for (const { channel, menus } of measured.channels) {
        for (const { live, built, travel } of menus) {
          // References captured before the capture skipped them list a search toggle as a menu with no links.
          if ((live.links ?? []).length === 0) continue;
          if (built === null) {
            problems.push(`${channel.codeName}: no header menu "${live.label}" at ${MENU_WIDTH} px (live has one)`);
            continue;
          }
          if (built.links.length === 0) {
            problems.push(`${channel.codeName}: hovering "${live.label}" opens nothing`);
            continue;
          }
          if (!travel.stayedOpen) {
            const where = travel.closedAt ? `, ${travel.closedAt.belowTrigger} px below the trigger` : '';
            problems.push(`${channel.codeName}: the "${live.label}" panel closes while the pointer moves down into it${where}`);
          }
          for (const problem of panelProblems(live.label, live, built)) problems.push(`${channel.codeName}: ${problem}`);
        }
      }
      return problems.length === 0 ? [] : [report(ctx, 'menus', sentence, shorten(problems, 20))];
    },
  },
  {
    id: 'extraChrome',
    requirement: 'The build adds no chrome the live site does not have: no theme toggle, no breadcrumb bar',
    async run(ctx) {
      const sentence = this.requirement;
      const measured = await measure(ctx);
      const skipped = skippedFinding(ctx, measured, 'extraChrome', sentence);
      if (skipped) return skipped;
      const problems = [];
      for (const { channel, reference, widths, breadcrumbPages } of measured.channels) {
        if (!reference.themeToggle && Object.values(widths).some((snapshot) => snapshot?.themeToggle)) {
          problems.push(`${channel.codeName}: the header has a theme toggle; the live site has none`);
        }
        if (!reference.breadcrumbs && breadcrumbPages.length > 0) {
          problems.push(`${channel.codeName}: a breadcrumb bar shows under the header (${breadcrumbPages.join(', ')}); the live site shows none`);
        }
      }
      return problems.length === 0 ? [] : [report(ctx, 'extraChrome', sentence, shorten(problems, 20))];
    },
  },
];

export { checks, GATE };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
