#!/usr/bin/env node
// G2 — codegen freshness. A thin wrapper: the workspace owns the recipe (`scripts/regen-models.ps1`,
// written by step 01), because the order of the three generator passes, the `--namespace` rule and the
// "invoke the built assembly, not dotnet run" trap are all project facts. This gate runs that script in
// check mode and turns its exit code into a finding.
//
// Blocker for stages 02, 04 and 05, where a stale generated model means the code does not match the
// content model. A warning for 03 and 06, which change content and resources rather than the model —
// the harness passes `--minor` for those (stages.psd1 `MinorGates`).
//
//   node verify/gates/codegen.mjs --spec <spec> --workspace <path> --out <gate.json> [--minor]

import path from 'node:path';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { exists, relative } from './lib/fs.mjs';
import { run, tail } from './lib/runner.mjs';

const GATE = 'codegen';

const SCRIPT = path.join('scripts', 'regen-models.ps1');

const checks = [
  {
    id: 'freshness',
    requirement: 'The generated content-model classes match the content model in the database',
    async run(ctx) {
      const script = path.join(ctx.workspace, SCRIPT);
      if (!(await exists(script))) {
        return [
          finding({
            requirement: requirementFor(ctx.spec, GATE, 'freshness', 'The workspace provides scripts/regen-models.ps1 -Check'),
            severity: 'minor',
            evidence: `${relative(ctx.workspace, script)} does not exist, so codegen freshness could not be checked. Step 01 writes this script; without it nothing proves the generated classes still match the content model.`,
            reproduce: `node verify/gates/codegen.mjs --spec <spec> --workspace ${ctx.workspace}`,
          }),
        ];
      }

      const result = await run('pwsh', ['-NoProfile', '-NonInteractive', '-File', script, '-Check'], {
        cwd: ctx.workspace,
        timeoutMs: 15 * 60 * 1000,
      });
      ctx.log(`${result.command}\nexit ${result.code}\n${result.stdout}\n${result.stderr}`);

      if (result.code === 0) return [];

      const why = result.timedOut ? 'the check timed out' : `exit code ${result.code}`;
      return [
        finding({
          requirement: requirementFor(ctx.spec, GATE, 'freshness', 'The generated content-model classes match the content model in the database'),
          severity: severityFor(ctx.spec, GATE, 'freshness'),
          evidence: `${SCRIPT} -Check reported ${why}. Regenerating produces a different result than what is committed, so the code and the content model disagree.\n${tail(`${result.stdout}\n${result.stderr}`, 20)}`,
          reproduce: `pwsh -NoProfile -File ${SCRIPT} -Check   (in ${ctx.workspace})`,
        }),
      ];
    },
  },
];

export { checks, GATE, SCRIPT };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
