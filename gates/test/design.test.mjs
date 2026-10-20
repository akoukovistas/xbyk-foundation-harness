import assert from 'node:assert/strict';
import path from 'node:path';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE, EXTRA_OPTIONS, comparerArgs, loadTimedOut, LOAD_TIMEOUT_MS, representatives, findingsFromReport, normaliseText, textOnPage, COLOR_TOLERANCE, embedPlaceholderLabels } from '../design.mjs';
import { workspace, spec, writeSpec, argv, edit, evidenceOf, FIXTURES } from './helpers/fixture.mjs';

async function run(workspaceDir, specValue, extra = []) {
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, options: EXTRA_OPTIONS, argv: argv(specPath, workspaceDir, extra) });
}

/** Stage the two fixture comparer reports where `--reports-dir` will find them. */
async function stageReports(dir, { about = 'design-report-clean.json' } = {}) {
  const reports = path.join(dir, 'reports');
  await mkdir(reports, { recursive: true });
  await cp(path.join(FIXTURES, 'design-report-clean.json'), path.join(reports, 'home.json'));
  await cp(path.join(FIXTURES, about), path.join(reports, 'inner.json'));
  return reports;
}

test('representatives pair each design file with the live page that serves it', async () => {
  const specValue = await spec();
  const found = representatives(specValue);
  assert.equal(found.length, 2);
  assert.deepEqual(
    found.map((entry) => [entry.archetype, entry.liveUrl]),
    [
      ['home', 'http://localhost:5099/'],
      ['inner', 'http://localhost:5099/about'],
    ],
  );
});

test('the comparer is invoked with the design file, the live URL, the language and --fail-on high', () => {
  const args = comparerArgs({
    workspace: 'C:\\ws',
    designFile: 'design/about.html',
    liveUrl: 'http://localhost:5099/about',
    culture: 'cs-CZ',
    outFile: 'C:\\out\\inner.json',
  });
  assert.ok(args[0].endsWith('compare.ts'));
  const rest = args.slice(1);
  assert.deepEqual(rest.slice(0, 2), ['--design', path.join('C:\\ws', 'build_resources', 'html_design', 'design/about.html')]);
  assert.deepEqual(rest.slice(2, 4), ['--live', 'http://localhost:5099/about']);
  assert.deepEqual(rest.slice(4, 6), ['--language', 'cs']);
  assert.deepEqual(rest.slice(8, 10), ['--fail-on', 'high']);
  assert.deepEqual(rest.slice(10), ['--timeout', String(LOAD_TIMEOUT_MS)]);
});

test('a page that only timed out loading is retried; any other comparer failure is not', () => {
  assert.equal(loadTimedOut('x contact-us: Failed to load and extract http://127.0.0.1:56774/contact-us.html: page.goto: Timeout 30000ms exceeded.'), true);
  assert.equal(loadTimedOut("Design page 'home.html' returned HTTP 404 from the local server"), false);
});

test('a clean comparer report produces no finding', async () => {
  const report = JSON.parse(await readFile(path.join(FIXTURES, 'design-report-clean.json'), 'utf8'));
  assert.deepEqual(findingsFromReport(report, 'home'), []);
});

test('content and serving findings block; a style delta only warns', async () => {
  const report = JSON.parse(await readFile(path.join(FIXTURES, 'design-report-findings.json'), 'utf8'));
  const findings = findingsFromReport(report, 'inner');
  assert.equal(findings.filter((item) => item.severity === 'blocker').length, 2);
  assert.equal(findings.filter((item) => item.severity === 'minor').length, 1);
  assert.match(findings.find((item) => item.severity === 'minor').line, /\[styling\]/);
});

test('a missing mirror placeholder for a removed embed only warns', () => {
  // eventsite stage 04: the mirror's "Embedded content" (agenda iframe) and "Form" (HubSpot) stand-ins blocked the stage.
  const html = '<div class="embed-placeholder" data-embed="third-party" role="img" aria-label="Form">Form</div>'
    + '<div class="embed-placeholder" data-embed="youtube">Embedded content</div><p>Form</p>';
  const labels = embedPlaceholderLabels(html);
  assert.deepEqual([...labels].sort(), ['embedded content', 'form'].map((label) => normaliseText(label)).sort());
  const missing = (expected) => ({ severity: 'high', classificationHint: 'serving', title: 'Block <div> from the design (body) is missing on the live page', expected, details: { kind: 'missing-block' } });
  const findings = findingsFromReport({ findings: [missing('Form'), missing('Speaker applications are open')] }, 'detail', { placeholderLabels: labels });
  assert.deepEqual(findings.map((item) => item.severity), ['minor', 'blocker']);
  assert.match(findings[0].line, /mirror placeholder for a removed third-party embed/);
});

test('a missing design block with no text only warns; one with text still blocks', () => {
  // eventsite home: six empty chart-segment divs were blockers next to the one block with real copy.
  const missing = (expected) => ({ severity: 'high', classificationHint: 'serving', title: 'Block <div> from the design (body) is missing on the live page', expected, details: { kind: 'missing-block' } });
  const findings = findingsFromReport({ findings: [missing(''), missing('C-level or Equivalent Vice President Level Director Level')] }, 'home');
  assert.deepEqual(findings.map((item) => item.severity), ['minor', 'blocker']);
  assert.match(findings[0].line, /holds no text/);
});

test('a missing block whose text is on the live page only warns; a text mismatch still blocks', async () => {
  // portalsite stage 03: the static design keeps fifteen siblings under main, the Page Builder page wraps them in a
  // section; the comparer matched blocks one-to-one and called ten of them missing although every sentence was there.
  const report = JSON.parse(await readFile(path.join(FIXTURES, 'design-report-findings.json'), 'utf8'));
  const liveText = normaliseText('<main><section><div class="rich-text"><h2>Our&nbsp;workshop</h2><p>Lorem ipsum</p></div></section></main>'.replace(/<[^>]+>/g, ' '));
  const findings = findingsFromReport(report, 'inner', { liveText });
  const missing = findings.find((item) => item.line.includes('Block from the design is missing'));
  assert.equal(missing.severity, 'minor');
  assert.match(missing.line, /only the block boundary differs/);
  assert.equal(findings.find((item) => item.line.includes('Text differs')).severity, 'blocker');
  assert.equal(findingsFromReport(report, 'inner').filter((item) => item.severity === 'blocker').length, 2, 'without live text nothing changes');
  assert.equal(textOnPage(liveText, 'Our workshop'), true);
  assert.equal(textOnPage(liveText, 'short'), false, 'a needle under twelve characters never matches');
  assert.equal(normaliseText('&#x158;e&#x161;te v&#x11B;ci online\u2026'), 'řešte věci online');
  assert.equal(normaliseText('kliknete <a>zde</a> .'.replace(/<[^>]+>/g, '')), 'kliknete zde.', 'a space the design leaves before punctuation is not a difference');
});

test('a heading whose text is on the live page at another level only warns', () => {
  // portalsite inner page: the design's four h2 section headings are the live page's h3s, text for text.
  const report = { findings: [{
    id: 'F009', category: 'content', severity: 'high', title: 'Heading (h2) differs: "Základní nebo ověřený účet Portal iD" vs "O Portal iD"',
    expected: 'Základní nebo ověřený účet Portal iD', actual: 'O Portal iD', classificationHint: 'content', details: { kind: 'heading-mismatch' },
  }] };
  const liveText = normaliseText('O Portal iD Naše vize Základní nebo ověřený účet Portal iD Na koho se můžete obrátit');
  const [finding] = findingsFromReport(report, 'inner', { liveText });
  assert.equal(finding.severity, 'minor');
  assert.match(finding.line, /another level or position/);
  assert.equal(findingsFromReport(report, 'inner', { liveText: normaliseText('O Portal iD only') })[0].severity, 'blocker', 'a heading whose text is absent still blocks');
});

test('a suspected language fallback is a blocker', () => {
  const findings = findingsFromReport(
    { comparison: { language: { requested: 'cs', detected: 'en', fallbackSuspected: true } }, findings: [] },
    'inner',
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'blocker');
  assert.match(findings[0].line, /language fallback suspected/);
});

test('reading staged reports: clean reports pass the compare check', async () => {
  const dir = await workspace();
  const reports = await stageReports(dir);
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'compare', '--reports-dir', reports]);
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('reading staged reports: a missing block fails the compare check', async () => {
  const dir = await workspace();
  const reports = await stageReports(dir, { about: 'design-report-findings.json' });
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'compare', '--reports-dir', reports]);
  assert.equal(exitCode, 1);
  const blocker = result.findings.find((item) => item.severity === 'blocker');
  assert.match(blocker.evidence, /\[serving\] Block from the design is missing/);
  assert.ok(result.findings.some((item) => item.severity === 'minor'));
});

test('the token bar passes when the compiled stylesheet carries the design tokens', async () => {
  const dir = await workspace();
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'token-bar']);
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a different font stack fails the token bar', async () => {
  const dir = await workspace();
  await edit(path.join(dir, 'Acme.Web', 'wwwroot', 'css', 'site.css'), (css) => css.replaceAll('"Inter Tight"', '"Comic Sans MS"'));
  const { result } = await run(dir, await spec(), ['--only', 'token-bar']);
  assert.match(evidenceOf(result), /body: the design's font stack is "inter tight, helvetica neue"/);
});

test('a palette from somewhere else fails the token bar, and a near miss does not', async () => {
  const near = await workspace();
  await edit(path.join(near, 'Acme.Web', 'wwwroot', 'css', 'site.css'), (css) => css.replaceAll('#b63a16', '#b83c18'));
  const first = await run(near, await spec(), ['--only', 'token-bar']);
  assert.deepEqual(first.result.findings, [], evidenceOf(first.result));

  const far = await workspace();
  await edit(path.join(far, 'Acme.Web', 'wwwroot', 'css', 'site.css'), (css) =>
    css.replaceAll('#b63a16', '#1d9bf0').replaceAll('#14243a', '#0b7d3e').replaceAll('#f2a83a', '#7a3ff2'),
  );
  const second = await run(far, await spec(), ['--only', 'token-bar']);
  assert.equal(second.exitCode, 0, 'the token bar is a warning by the spec, not a blocker');
  assert.match(evidenceOf(second.result), new RegExp(`within dE00 <= ${COLOR_TOLERANCE}`));
});

test('a container width more than ten per cent away fails the token bar', async () => {
  const dir = await workspace();
  await edit(path.join(dir, 'Acme.Web', 'wwwroot', 'css', 'site.css'), (css) => css.replace('max-width:1200px', 'max-width:1440px'));
  const { result } = await run(dir, await spec(), ['--only', 'token-bar']);
  assert.match(evidenceOf(result), /container width: the design settles at 1200px, the compiled stylesheet at 1440px/);
});

test('no compiled stylesheet at all is reported', async () => {
  const dir = await workspace();
  await edit(path.join(dir, 'Acme.Web', 'wwwroot', 'css', 'site.css'), () => '');
  const { result } = await run(dir, await spec(), ['--only', 'token-bar']);
  assert.match(evidenceOf(result), /No compiled stylesheet under Acme\.Web\/wwwroot\/css/);
});
