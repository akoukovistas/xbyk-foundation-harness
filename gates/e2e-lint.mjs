#!/usr/bin/env node
// The end-to-end suite's own lint. Two things, both of which a passing suite can hide.
//
// 1. A `test()` that navigates inside a loop. It passes on an idle machine, times out in CI, and when
//    it fails the reporter names the test rather than the route. One test per route, parameterised.
// 2. The spec files a stage is required to have. A suite that is green because it asserts nothing about
//    localization is not a green localization suite.
//
//   node verify/gates/e2e-lint.mjs --spec <stage-spec.resolved.json> --workspace <path> --out <gate.json>

import path from 'node:path';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { walkFiles, readTextOrNull, relative, isDirectory, shorten } from './lib/fs.mjs';
import { mask, findCalls, findLoops, lineOf } from './lib/jsscan.mjs';
import { requiredSpecsForSpec, GENERATED_TABLES } from './lib/required-specs.mjs';

const GATE = 'e2e-lint';

// The schema's acceptance `gate` enum has no `e2e-lint`, so a spec files this gate's items under
// `unit`. Look under both when resolving an acceptance id. See contract-issues-stages.md.
const ACCEPTANCE_GATES = ['e2e-lint', 'unit'];

/** Anything that costs a page load. */
const NAVIGATION = /\b(?:page|request|context)\s*\.\s*(?:goto|get|post|put|delete|navigate)\s*\(|\bopenPage\s*\(|\bgotoRoute\s*\(/;

async function specDir(workspace) {
  for (const candidate of [path.join(workspace, 'tests', 'e2e'), path.join(workspace, 'tests', 'E2E')]) {
    if (await isDirectory(candidate)) return candidate;
  }
  return path.join(workspace, 'tests', 'e2e');
}

const checks = [
  {
    id: 'no-navigation-in-loop',
    requirement: 'No test navigates inside a loop; routes are iterated by parameterising the test',
    async run(ctx) {
      const dir = await specDir(ctx.workspace);
      const files = await walkFiles(dir, { filter: (file) => /\.spec\.[cm]?[jt]s$/i.test(file) });
      const problems = [];
      for (const file of files) {
        const source = await readTextOrNull(file);
        if (source === null) continue;
        const masked = mask(source);
        for (const call of findCalls(masked, ['test', 'it'])) {
          for (const loop of findLoops(masked, call.argsStart, call.argsEnd)) {
            const body = source.slice(loop.bodyStart, loop.bodyEnd);
            const navigation = NAVIGATION.exec(body);
            if (!navigation) continue;
            problems.push(
              `${relative(ctx.workspace, file)}:${lineOf(source, loop.headerStart)}: a '${loop.keyword}' loop inside the test started at line ${lineOf(source, call.start)} calls ${navigation[0].trim()}`,
            );
          }
        }
      }
      if (problems.length === 0) return [];
      return [
        finding({
          requirement: requirementFor(ctx.spec, ACCEPTANCE_GATES, 'no-navigation-in-loop', 'No test navigates inside a loop'),
          severity: severityFor(ctx.spec, ACCEPTANCE_GATES, 'no-navigation-in-loop'),
          evidence: `Use \`for (const route of routes) { test(..., async ({ page }) => { ... }) }\` instead: one navigation per test, each failure named after its route.\n${shorten(problems)}`,
          reproduce: 'node verify/gates/e2e-lint.mjs --only no-navigation-in-loop --spec <spec> --workspace <workspace>',
        }),
      ];
    },
  },
  {
    id: 'required-specs',
    requirement: 'Every spec file this stage is required to have exists',
    async run(ctx) {
      const dir = await specDir(ctx.workspace);
      const files = await walkFiles(dir, { filter: (file) => /\.[cm]?[jt]s$/i.test(file) });
      const present = new Set(files.map((file) => path.basename(file)));
      const missing = requiredSpecsForSpec(ctx.spec).filter((name) => !present.has(name));
      if (missing.length === 0) return [];
      return [
        finding({
          requirement: requirementFor(ctx.spec, ACCEPTANCE_GATES, 'required-specs', 'Every spec file this stage is required to have exists'),
          severity: severityFor(ctx.spec, ACCEPTANCE_GATES, 'required-specs'),
          evidence: `Missing from ${relative(ctx.workspace, dir)}: ${missing.join(', ')}. The skeletons are in .harness/reference/required-specs.md.`,
          reproduce: 'node verify/gates/e2e-lint.mjs --only required-specs --spec <spec> --workspace <workspace>',
        }),
      ];
    },
  },
  {
    id: 'generated-tables',
    requirement: 'The generated route, channel and language tables are present and are what the specs read',
    async run(ctx) {
      const dir = await specDir(ctx.workspace);
      const files = await walkFiles(dir, { filter: (file) => /\.[cm]?[jt]s$/i.test(file) });
      const present = new Set(files.map((file) => path.basename(file)));
      const missing = GENERATED_TABLES.filter((name) => !present.has(name));
      const problems = [];
      if (missing.length > 0) {
        problems.push(`missing generated tables: ${missing.join(', ')} — the harness renders these from stage-spec.resolved.json`);
      }
      const specFiles = files.filter((file) => /\.spec\.[cm]?[jt]s$/i.test(file));
      for (const file of specFiles) {
        const source = await readTextOrNull(file);
        if (source === null) continue;
        const masked = mask(source);
        const importsTable = /from\s+['"]\.\/(routes|channels|languages)\.ts['"]/.test(source);
        const literalPaths = [...source.matchAll(/(?:goto|get)\(\s*['"](\/[^'"]*)['"]/g)].map((m) => m[1]);
        const suspicious = literalPaths.filter((value) => !/^\/(robots\.txt|sitemap\.xml|_harness|admin|search|$)/.test(value));
        if (!importsTable && suspicious.length > 0) {
          problems.push(
            `${relative(ctx.workspace, file)}: navigates to hard-coded paths (${[...new Set(suspicious)].slice(0, 4).join(', ')}) without importing the generated tables`,
          );
        }
        void masked;
      }
      if (problems.length === 0) return [];
      return [
        finding({
          requirement: requirementFor(ctx.spec, ACCEPTANCE_GATES, 'generated-tables', 'The generated route, channel and language tables are present and are what the specs read'),
          severity: missing.length > 0 ? severityFor(ctx.spec, ACCEPTANCE_GATES, 'generated-tables') : 'minor',
          evidence: shorten(problems),
          reproduce: 'node verify/gates/e2e-lint.mjs --only generated-tables --spec <spec> --workspace <workspace>',
        }),
      ];
    },
  },
];

export { checks, GATE, NAVIGATION };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
