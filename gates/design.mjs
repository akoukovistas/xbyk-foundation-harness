#!/usr/bin/env node
// G10 — design validation. Two halves.
//
// The comparer half wraps the pinned `verify/design-validation/compare.ts`: one run per archetype
// representative, against the live page that archetype's route serves, with `--fail-on high`. Its
// findings are classified by the comparer itself — content, serving or styling — and this gate keeps
// that judgement: a missing block or an unresolved URL is a blocker, a style delta is a warning.
//
// The token-bar half is the mechanical part of "recognisably the customer's brand": the body and
// heading font stacks match the design's, at least six of the design's top eight colours appear in the
// compiled stylesheet within dE00 <= 8, and the container width is within 10%. Everything qualitative
// about likeness belongs to the runtime judge.
//
//   node gates/design.mjs --spec <spec> --workspace <path> --out <gate.json> [--reports-dir <dir>]
//
// `--reports-dir` reads comparer reports that already exist instead of running the comparer. It is how
// the unit tests exercise the report handling without a browser, and how a fix session can re-read a
// run it already paid for.

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { walkFiles, readTextOrNull, readJsonOrNull, relative, isDirectory, hasExtension, webProjectDir, shorten } from './lib/fs.mjs';
import { run, tail } from './lib/runner.mjs';
import { dominantColors, stackFor, stacksAgree, themeFontTokens, dominantContainerWidth, splitStack } from './lib/css.mjs';
import { colorDistance } from './lib/color.mjs';
import { stageDesign, serveDirectory, measurePage, likenessProblems, contentDifference, contentProblems } from './lib/likeness.mjs';
import { rm } from 'node:fs/promises';

const GATE = 'design';

/** dE00 at which two colours stop being the same colour for branding purposes. */
export const COLOR_TOLERANCE = 8;
/** How many of the design's top eight colours must be present. */
export const COLORS_REQUIRED = 6;
/** How far the container width may drift. */
export const WIDTH_TOLERANCE = 0.1;

/** Pages the likeness check measures at once, each in its own tab: 35 associationsite pages took 7 minutes one at a time. */
export const LIKENESS_TABS = 4;

/** How long the comparer waits for each page to load. */
export const LOAD_TIMEOUT_MS = 60_000;

/** True when a comparer run failed only because a page did not finish loading in time: worth one more try. */
export function loadTimedOut(output) {
  return /Timeout \d+ms exceeded/.test(String(output ?? ''));
}

const COMPARER = fileURLToPath(new URL('../vendor/design-validation/compare.ts', import.meta.url));

/** The extra flag this gate accepts on top of the shared ones. */
export const EXTRA_OPTIONS = { 'reports-dir': { type: 'string' } };

/**
 * The comparer invocation for one archetype representative. Pure, so the test can assert the argument
 * assembly without a browser.
 */
export function comparerArgs({ workspace, designFile, designPath = null, liveUrl, culture, outFile }) {
  return [
    COMPARER,
    '--design',
    designPath ?? path.join(workspace, 'build_resources', 'html_design', designFile),
    '--live',
    liveUrl,
    '--language',
    String(culture ?? '').split('-')[0],
    '--out',
    outFile,
    '--fail-on',
    'high',
    // Under the parallel e2e and a11y gates a design page with CDN fonts took more than the default 30 s (councilsite).
    '--timeout',
    String(LOAD_TIMEOUT_MS),
  ];
}

/** Which live page each archetype representative should be compared against. */
export function representatives(spec) {
  const found = [];
  for (const entry of spec.designFiles ?? []) {
    const match = findRouteForDesign(spec, entry);
    if (match) found.push({ ...entry, ...match });
  }
  return found;
}

/**
 * Every route variant with a design file, once per URL: the likeness check measures them all. associationsite.example's join page
 * carried the whole membership-types table, which no representative showed and so nothing compared.
 */
export function pagesWithDesign(spec) {
  const representativeArchetype = new Map((spec.designFiles ?? []).map((entry) => [entry.file, entry.archetype]));
  const seen = new Set();
  const pages = [];
  for (const route of spec.routes ?? []) {
    const channel = (spec.channels ?? []).find((candidate) => candidate.codeName === route.channel);
    if (!channel?.origin) continue;
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (!variant.designFile || !variant.path) continue;
      const liveUrl = `${channel.origin.replace(/\/+$/, '')}${variant.path}`;
      if (seen.has(liveUrl)) continue;
      seen.add(liveUrl);
      const representative = representativeArchetype.has(variant.designFile) && !pages.some((page) => page.representative && page.file === variant.designFile);
      const archetype = representative ? representativeArchetype.get(variant.designFile) : route.archetype;
      pages.push({ routeKey: String(route.routeKey ?? variant.path), archetype, culture, file: variant.designFile, liveUrl, representative });
    }
  }
  return pages;
}

function findRouteForDesign(spec, entry) {
  for (const route of spec.routes ?? []) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (variant.designFile !== entry.file) continue;
      if (entry.locale && entry.locale !== culture) continue;
      const channel = (spec.channels ?? []).find((candidate) => candidate.codeName === route.channel);
      if (!channel?.origin) continue;
      return { route, culture, liveUrl: `${channel.origin.replace(/\/+$/, '')}${variant.path}`, channel };
    }
  }
  // Fall back to the archetype: a design file may be named differently from the variant that uses it.
  for (const route of spec.routes ?? []) {
    if (route.archetype !== entry.archetype) continue;
    const channel = (spec.channels ?? []).find((candidate) => candidate.codeName === route.channel);
    if (!channel?.origin) continue;
    const culture = entry.locale ?? channel.primaryLanguage;
    const variant = route.variants?.[culture];
    if (!variant) continue;
    return { route, culture, liveUrl: `${channel.origin.replace(/\/+$/, '')}${variant.path}`, channel };
  }
  return null;
}

/** Lower-cased, entity-decoded, whitespace-collapsed text, the form both sides of a text comparison take. */
export function normaliseText(value) {
  return String(value ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/[\u2026]|\.\.\.$/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
}

/** The visible text of a live page: no scripts, styles or tags, normalised like `normaliseText`. Empty when it cannot be read. */
export async function liveTextOf(url, { timeoutMs = 20_000 } = {}) {
  if (!url) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: 'text/html' } });
    if (!response.ok) return '';
    const html = await response.text();
    return normaliseText(html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/** True when the design block's text (its first 80 normalised characters, at least 12) appears in the live page text. */
export function textOnPage(liveText, expected) {
  const needle = normaliseText(expected).slice(0, 80).trim();
  return needle.length >= 12 && String(liveText ?? '').includes(needle);
}

/**
 * The labels the design mirror wrote into its `embed-placeholder` stand-ins for removed iframes (build-design-mirror.mjs),
 * normalised like `normaliseText`.
 */
export function embedPlaceholderLabels(html) {
  const labels = new Set();
  for (const match of String(html ?? '').matchAll(/<[a-z]+\b[^>]*\bclass="[^"]*\bembed-placeholder\b[^"]*"[^>]*>([^<]*)</gi)) {
    const label = normaliseText(match[1]);
    if (label !== '') labels.add(label);
  }
  return labels;
}

/**
 * Turn one comparer report into findings. Exported so the test can drive it directly. With `liveText`, a block the
 * comparer calls missing whose text is on the live page is a boundary difference (Page Builder wraps in a section
 * what the design keeps as a landmark's child) and warns instead of blocking.
 */
export function findingsFromReport(report, label, { liveText = '', placeholderLabels = new Set() } = {}) {
  const findings = [];
  const comparison = report?.comparison ?? {};
  if (comparison?.language?.fallbackSuspected) {
    findings.push({
      severity: 'blocker',
      line: `${label}: language fallback suspected — requested '${comparison.language.requested}', the page answered in '${comparison.language.detected}'`,
    });
  }
  for (const item of report?.findings ?? []) {
    if (item.severity !== 'high') continue;
    let blocking = item.classificationHint === 'content' || item.classificationHint === 'serving';
    let note = '';
    if (blocking && item.details?.kind === 'missing-block' && placeholderLabels.has(normaliseText(item.expected ?? ''))) {
      // The mirror's own stand-in for a third-party embed or form ("Embedded content", "Form"): not source copy.
      blocking = false;
      note = ' — a mirror placeholder for a removed third-party embed, which the build replaces by design';
    } else if (blocking && item.details?.kind === 'missing-block' && normaliseText(item.expected ?? '') === '') {
      // eventsite home: a chart's segment divs carry no text, so nothing a reader could miss is gone; the
      // styling and runtime judges own decorative structure.
      blocking = false;
      note = ' — the design block holds no text, so this is a layout difference, not missing content';
    } else if (blocking && item.details?.kind === 'missing-block' && textOnPage(liveText, item.expected)) {
      blocking = false;
      note = ' — its text is on the live page; only the block boundary differs';
    } else if (blocking && /^heading \(h[1-6]\) differs/i.test(String(item.title ?? '')) && textOnPage(liveText, item.expected)) {
      // portalsite inner page: the design's h2 section headings are the live page's h3s, text for text.
      blocking = false;
      note = ' — the heading text is on the live page at another level or position';
    }
    findings.push({
      severity: blocking ? 'blocker' : 'minor',
      line: `${label}: [${item.classificationHint}] ${item.title}${item.expected ? ` — expected "${String(item.expected).slice(0, 60)}"` : ''}${
        item.actual ? `, live "${String(item.actual).slice(0, 60)}"` : ''
      }${note}`,
    });
  }
  return findings;
}

async function designCss(workspace) {
  const root = path.join(workspace, 'build_resources', 'html_design', 'design');
  const files = await walkFiles(root, { filter: (file) => hasExtension(file, '.css') });
  const parts = [];
  for (const file of files) {
    const text = await readTextOrNull(file);
    if (text) parts.push(text);
  }
  return parts.join('\n');
}

async function compiledCss(workspace, prefix) {
  const web = await webProjectDir(workspace, prefix ?? '');
  const root = path.join(web, 'wwwroot', 'css');
  const files = await walkFiles(root, { filter: (file) => hasExtension(file, '.css') });
  const parts = [];
  for (const file of files) {
    const text = await readTextOrNull(file);
    if (text) parts.push(text);
  }
  if (parts.length === 0) {
    const assets = await walkFiles(path.join(web, 'Assets'), { filter: (file) => hasExtension(file, '.css') });
    for (const file of assets) {
      const text = await readTextOrNull(file);
      if (text) parts.push(text);
    }
  }
  return parts.join('\n');
}

const checks = [
  {
    id: 'compare',
    requirement: 'Every archetype representative matches its design with no high-severity content or serving finding',
    async run(ctx) {
      const reportsDir = ctx.values['reports-dir'] ?? null;
      const pages = representatives(ctx.spec);
      if (pages.length === 0) {
        return [
          finding({
            requirement: requirementFor(ctx.spec, GATE, 'compare', 'The spec names an archetype representative for each design file'),
            severity: 'minor',
            evidence: 'designFiles is empty, or no route variant names any of its files, so nothing was compared.',
          }),
        ];
      }

      const outDir = reportsDir ?? path.join(ctx.workspace, '.harness', 'design-reports', String(ctx.spec.stageId ?? 'stage'));
      const lines = [];
      for (const page of pages) {
        const outFile = path.join(outDir, `${page.archetype}.json`);
        const label = `${page.archetype} (${page.file} vs ${page.liveUrl})`;
        if (!reportsDir) {
          // Staged so the design's ../assets references resolve under the comparer's server (lib/likeness.mjs).
          const designPath = await stageDesign(
            path.join(ctx.workspace, 'build_resources', 'html_design'),
            page.file,
            path.join(ctx.workspace, '.harness', 'design-serve', page.archetype),
          );
          const args = comparerArgs({
            workspace: ctx.workspace,
            designFile: page.file,
            designPath,
            liveUrl: page.liveUrl,
            culture: page.culture,
            outFile,
          });
          let result = await run('node', args, { cwd: ctx.workspace, timeoutMs: 10 * 60 * 1000 });
          ctx.log(`${result.command}\nexit ${result.code}\n${tail(result.stdout, 30)}\n${tail(result.stderr, 10)}`);
          if (result.code === 1 && loadTimedOut(`${result.stdout}\n${result.stderr}`)) {
            result = await run('node', args, { cwd: ctx.workspace, timeoutMs: 10 * 60 * 1000 });
            ctx.log(`retry after a load timeout: exit ${result.code}\n${tail(result.stdout, 30)}\n${tail(result.stderr, 10)}`);
          }
          if (result.code === 1) {
            lines.push({ severity: 'blocker', line: `${label}: the comparer could not run or the page failed to load — ${tail(result.stderr || result.stdout, 4)}` });
            continue;
          }
        }
        const report = await readJsonOrNull(outFile);
        if (!report) {
          lines.push({ severity: 'blocker', line: `${label}: no comparer report at ${relative(ctx.workspace, outFile)}` });
          continue;
        }
        const liveText = reportsDir ? '' : await liveTextOf(page.liveUrl);
        const designHtml = await readTextOrNull(path.join(ctx.workspace, 'build_resources', 'html_design', page.file));
        lines.push(...findingsFromReport(report, label, { liveText, placeholderLabels: embedPlaceholderLabels(designHtml) }));
      }

      const blockers = lines.filter((item) => item.severity === 'blocker');
      const minors = lines.filter((item) => item.severity === 'minor');
      const findings = [];
      if (blockers.length > 0) {
        findings.push(
          finding({
            requirement: requirementFor(ctx.spec, GATE, 'compare', 'Every archetype representative matches its design with no high-severity content or serving finding'),
            severity: severityFor(ctx.spec, GATE, 'compare'),
            evidence: shorten(blockers.map((item) => item.line), 15),
            reproduce: `node gates/design.mjs --only compare --spec <spec> --workspace ${ctx.workspace}`,
          }),
        );
      }
      if (minors.length > 0) {
        findings.push(
          finding({
            requirement: 'Style deltas against the design are reviewed',
            severity: 'minor',
            evidence: shorten(minors.map((item) => item.line), 15),
          }),
        );
      }
      return findings;
    },
  },
  {
    id: 'likeness',
    requirement: "Every page renders its design: its content, its length, its pictures and its scroll animations",
    async run(ctx) {
      if (ctx.values['reports-dir']) return [];
      const pages = pagesWithDesign(ctx.spec);
      if (pages.length === 0) return [];
      const chromium = await loadPlaywright(ctx.workspace);
      if (!chromium) {
        return [finding({ requirement: 'The likeness check can open a browser', severity: 'minor', evidence: 'Playwright is not installed in the workspace (npm ci), so the rendered pages were not compared.' })];
      }
      const htmlDesign = path.join(ctx.workspace, 'build_resources', 'html_design');
      const shots = path.join(ctx.workspace, '.harness', 'design-shots', String(ctx.spec.stageId ?? 'stage'));
      await rm(shots, { recursive: true, force: true });
      const browser = await chromium.launch({ headless: true });
      // One result per page, kept in page order so the evidence reads the same however the tabs finish.
      const results = new Array(pages.length);
      const measureOne = async (page, slot) => {
        const label = `${page.routeKey} (${page.file} vs ${page.liveUrl})`;
        const staging = path.join(ctx.workspace, '.harness', 'design-serve', `likeness-${slot}`);
        const staged = await stageDesign(htmlDesign, page.file, staging);
        const server = await serveDirectory(staging);
        const tab = await browser.newPage();
        // A representative is always photographed for the runtime judge; any other page only when it fails.
        const shotName = page.representative ? page.archetype : `page-${page.routeKey.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home'}`;
        try {
          const design = await measurePage(tab, `${server.baseUrl}/${encodeURIComponent(path.basename(staged))}`, { screenshot: path.join(shots, `${shotName}-design.png`) });
          const build = await measurePage(tab, page.liveUrl, { screenshot: path.join(shots, `${shotName}-build.png`) });
          const { blocks: designBlocks, text: designText, headings: designHeadings, ...designMeasure } = design;
          const { blocks: buildBlocks, text: buildText, headings: _buildHeadings, ...buildMeasure } = build;
          const problems = likenessProblems(design, build, label);
          const content = contentProblems(contentDifference(designBlocks, buildBlocks, { designText, buildText, designHeadings }), label);
          const pageBlockers = [...problems.blockers, ...content];
          if (pageBlockers.length === 0 && !page.representative) {
            await rm(path.join(shots, `${shotName}-design.png`), { force: true });
            await rm(path.join(shots, `${shotName}-build.png`), { force: true });
          }
          return { log: `${label}\n  design ${JSON.stringify(designMeasure)}\n  build  ${JSON.stringify(buildMeasure)}`, blockers: pageBlockers, notes: problems.notes };
        } catch (error) {
          return { log: `${label}\n  failed: ${String(error?.message ?? error).split('\n')[0]}`, blockers: [`${label}: the page could not be measured - ${String(error?.message ?? error).split('\n')[0]}`], notes: [] };
        } finally {
          await tab.close();
          await server.close();
        }
      };
      try {
        let next = 0;
        const worker = async (slot) => {
          while (next < pages.length) {
            const index = next++;
            results[index] = await measureOne(pages[index], slot);
          }
        };
        await Promise.all(Array.from({ length: Math.min(LIKENESS_TABS, pages.length) }, (_, slot) => worker(slot)));
      } finally {
        await browser.close();
      }
      const blockers = results.flatMap((result) => result.blockers);
      const notes = results.flatMap((result) => result.notes);
      for (const result of results) ctx.log(result.log);
      const findings = [];
      const where = `Full-page screenshots after scrolling, of every archetype representative and every failing page: ${relative(ctx.workspace, shots)}/<name>-design.png and -build.png`;
      if (blockers.length > 0) {
        // A generated reference carries sample copy, so its spec marks likeness minor (src/compile/acceptance.ts).
        findings.push(finding({
          requirement: requirementFor(ctx.spec, GATE, 'likeness', "Every page renders its design: its content, its length, its pictures and its scroll animations"),
          severity: severityFor(ctx.spec, GATE, 'likeness'),
          evidence: `${shorten(blockers, 25)}\n${where}`,
          reproduce: `node gates/design.mjs --only likeness --spec <spec> --workspace ${ctx.workspace}`,
        }));
      }
      if (notes.length > 0) findings.push(finding({ requirement: 'The design reference renders completely', severity: 'minor', evidence: shorten(notes, 10) }));
      return findings;
    },
  },
  {
    id: 'token-bar',
    requirement: 'The compiled stylesheet carries the design\'s typography, palette and container width',
    async run(ctx) {
      const design = await designCss(ctx.workspace);
      const compiled = await compiledCss(ctx.workspace, ctx.spec.prefix);
      if (design.trim().length === 0) {
        return [
          finding({
            requirement: 'The design mirror carries a stylesheet the token bar can read',
            severity: 'minor',
            evidence: 'No CSS under build_resources/html_design/design, so the token bar could not be measured.',
          }),
        ];
      }
      if (compiled.trim().length === 0) {
        return [
          finding({
            requirement: requirementFor(ctx.spec, GATE, 'token-bar', "The compiled stylesheet carries the design's typography, palette and container width"),
            severity: severityFor(ctx.spec, GATE, 'token-bar'),
            evidence: `No compiled stylesheet under ${ctx.spec.prefix}.Web/wwwroot/css. Tailwind's build output is committed so the site runs without a Node toolchain.`,
          }),
        ];
      }

      const tokens = await readJsonOrNull(path.join(ctx.workspace, 'build_resources', 'html_design', 'DESIGN-TOKENS.json'));
      const problems = [];

      // Typography
      for (const selector of ['body', 'h1']) {
        const wanted = tokenStack(tokens, selector) ?? stackFor(design, selector);
        if (!wanted) continue;
        const candidates = [stackFor(compiled, selector), ...Object.values(themeFontTokens(compiled))].filter(Boolean);
        if (!candidates.some((candidate) => stacksAgree(wanted, candidate))) {
          problems.push(
            `${selector}: the design's font stack is "${wanted.slice(0, 2).join(', ')}" and the compiled stylesheet offers ${
              candidates.length === 0 ? 'no font stack at all' : candidates.map((c) => c.slice(0, 2).join(', ')).slice(0, 3).map((c) => `"${c}"`).join(', ')
            }`,
          );
        }
      }

      // Palette
      const wantedColors = tokenColors(tokens) ?? dominantColors(design, 8);
      const compiledColors = dominantColors(compiled, 64);
      if (wantedColors.length > 0) {
        const matched = wantedColors.filter((color) =>
          compiledColors.some((candidate) => {
            const distance = colorDistance(color, candidate);
            return distance !== null && distance <= COLOR_TOLERANCE;
          }),
        );
        const required = Math.min(COLORS_REQUIRED, wantedColors.length);
        if (matched.length < required) {
          const missing = wantedColors.filter((color) => !matched.includes(color));
          problems.push(
            `palette: ${matched.length} of the design's top ${wantedColors.length} colours appear in the compiled stylesheet within dE00 <= ${COLOR_TOLERANCE}; ${required} are required. Missing: ${missing.join(', ')}`,
          );
        }
      }

      // Container width
      const wantedWidth = tokens?.containerWidth ?? dominantContainerWidth(design);
      const actualWidth = dominantContainerWidth(compiled);
      if (wantedWidth && actualWidth) {
        const drift = Math.abs(actualWidth - wantedWidth) / wantedWidth;
        if (drift > WIDTH_TOLERANCE) {
          problems.push(`container width: the design settles at ${wantedWidth}px, the compiled stylesheet at ${actualWidth}px (${(drift * 100).toFixed(0)}% away)`);
        }
      } else if (wantedWidth && !actualWidth) {
        problems.push(`container width: the design settles at ${wantedWidth}px and the compiled stylesheet declares no container max-width`);
      }

      if (problems.length === 0) return [];
      return [
        finding({
          requirement: requirementFor(ctx.spec, GATE, 'token-bar', "The compiled stylesheet carries the design's typography, palette and container width"),
          severity: severityFor(ctx.spec, GATE, 'token-bar', 'minor'),
          evidence: shorten(problems),
          reproduce: `node gates/design.mjs --only token-bar --spec <spec> --workspace ${ctx.workspace}`,
        }),
      ];
    },
  },
];

async function loadPlaywright(workspace) {
  try {
    const require = createRequire(path.join(workspace, 'package.json'));
    const module = await import(pathToFileURL(require.resolve('playwright')).href);
    return module.chromium ?? module.default?.chromium;
  } catch {
    return null;
  }
}

function tokenStack(tokens, selector) {
  const value = tokens?.fonts?.[selector] ?? tokens?.typography?.[selector]?.fontFamily;
  return value ? splitStack(value) : null;
}

function tokenColors(tokens) {
  const list = tokens?.topColors ?? tokens?.colors;
  if (!Array.isArray(list)) return null;
  return list
    .map((entry) => (typeof entry === 'string' ? entry : entry?.value ?? entry?.color))
    .filter((value) => typeof value === 'string')
    .slice(0, 8);
}

export { checks, GATE };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks, options: EXTRA_OPTIONS });
}
