// The workspace side against the real toolchain, $0 (no Claude session): provisions a workspace from
// fixtures/demo-3page with a real database, starts, stops and restarts the site, runs every builtin gate, saves a
// checkpoint, and removes the workspace and its database.
//
//   XBYK_LICENSE_FILE=<licence path> npm run test:integration
//
// Skipped unless XBYK_LICENSE_FILE is set and LocalDB is installed (Windows). It needs dotnet 10, git, and network for
// NuGet and npx. Each run uses its own folder under KFB_IT_WORKSPACE_ROOT (default C:\xbyk-builds\kfb-it-<random>) and
// its own reserved ports, so it can run beside a real build; it never touches another workspace.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { getJournalEvents } from '../../src/core/journal.ts';
import { runNative } from '../../src/core/proc.ts';
import { BUILTIN_GATES } from '../../src/gates/builtin/index.ts';
import type { GateContext, GateResult } from '../../src/pipeline/contracts.ts';
import { databaseExists, hasLocalDb, resolveSqlTarget } from '../../src/platform/sql/index.ts';
import { resolveStageSpec } from '../../src/spec/resolve.ts';
import { saveStageCheckpoint } from '../../src/workspace/checkpoint.ts';
import { readWorkspaceInfo } from '../../src/workspace/info.ts';
import { provisionWorkspace } from '../../src/workspace/provision.ts';
import { removeWorkspace } from '../../src/workspace/remove.ts';
import { bindingPorts, findPortListeners, getSiteStatus, restartSite, startSite, stopSite } from '../../src/workspace/site.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const licenseFile = process.env.XBYK_LICENSE_FILE;
const skip = !licenseFile ? 'XBYK_LICENSE_FILE is not set' : !hasLocalDb() ? 'LocalDB is not installed' : false;
const SQL_SERVER = '(localdb)\\MSSQLLocalDB';

const root = process.env.KFB_IT_WORKSPACE_ROOT ?? path.join('C:\\xbyk-builds', `kfb-it-${randomBytes(3).toString('hex')}`);
const runDir = path.join(root, 'run');
const inputs = path.join(root, 'inputs');
let workspacePath: string | undefined;
let databaseName: string | undefined;
const timings: [string, number][] = [];

async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await work();
  } finally {
    timings.push([label, Math.round((performance.now() - started) / 100) / 10]);
  }
}

before(() => {
  if (skip) return;
  cpSync(path.join(REPO, 'fixtures', 'demo-3page'), inputs, { recursive: true });
});

after(async () => {
  if (skip) return;
  if (workspacePath && existsSync(workspacePath)) {
    const removed = await timed('remove workspace and database', () => removeWorkspace(workspacePath!));
    for (const warning of removed.warnings) console.log(`warning: ${warning}`);
  }
  if (databaseName) assert.equal(await databaseExists(resolveSqlTarget(SQL_SERVER), databaseName), false, `${databaseName} is still on ${SQL_SERVER}`);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  console.log(`timings (s):\n${timings.map(([label, seconds]) => `  ${seconds.toFixed(1).padStart(6)}  ${label}`).join('\n')}`);
});

function gateContext(gateId: string, specPath: string): GateContext {
  const gates = path.join(runDir, 'evidence', '02-brochure_site', 'gates');
  return {
    gateId,
    stageId: '02-brochure_site',
    specPath,
    workspacePath: workspacePath!,
    outPath: path.join(gates, `gate-${gateId}.json`),
    logPath: path.join(gates, `${gateId}.log`),
    minor: false,
    definition: { runner: 'builtin', builtin: gateId },
  };
}

test('provisions, runs the site and every builtin gate, checkpoints and cleans up', { skip, timeout: 60 * 60_000 }, async () => {
  // ---------------------------------------------------------------- step 01
  const provisioned = await timed('provision (step 01)', () => provisionWorkspace({
    projectName: 'Kfbit',
    brand: 'Kfb Integration',
    workspaceRoot: root,
    runDir,
    licenseFile: licenseFile!,
    sqlServer: SQL_SERVER,
    xperienceVersion: '31.8.4',
    primaryLanguage: 'en-US',
    useHttps: false,
    includeAspire: false,
    skipNpmInstall: true,
    dryRun: true,
    buildResourcesPath: path.join(inputs, 'build_resources'),
    onProgress: (line) => console.log(line),
  }));
  workspacePath = provisioned.workspacePath;
  databaseName = provisioned.databaseName;
  const info = await readWorkspaceInfo(workspacePath);
  assert.equal(info.databaseName, databaseName);
  assert.equal(await databaseExists(resolveSqlTarget(SQL_SERVER), databaseName!), true);
  assert.deepEqual(info.gitTags, ['stage-01-green']);
  assert.ok(provisioned.downgrades.some((d) => d.capability === 'design-conventions skill'));
  const journal = getJournalEvents(runDir);
  assert.deepEqual(journal.map((e) => e.event), [...provisioned.downgrades.map(() => 'downgrade'), 'checkpoint']);
  assert.ok(existsSync(path.join(workspacePath, 'build_resources', 'content_model', 'content-model.md')), 'build_resources links the stage inputs');

  // ------------------------------------------------------------------ site
  const ports = bindingPorts(String(info.bindingUrls));
  const up = await getSiteStatus(workspacePath);
  assert.equal(up.running && up.healthy, true, 'step 01 leaves the site running');
  const down = await timed('stop site', () => stopSite(workspacePath!));
  assert.equal(down.stopped, true);
  assert.deepEqual(await findPortListeners(ports), [], 'stopping frees the binding ports');
  assert.equal(existsSync(path.join(workspacePath, '.harness', 'site.pid')), false);
  const started = await timed('start site', () => startSite(workspacePath!, { timeoutSeconds: 300 }));
  assert.equal(started.healthy, true);
  assert.ok(readFileSync(path.join(workspacePath, '.harness', 'site.out.log'), 'utf8').length > 0, 'the site writes its log while it runs');
  const restarted = await timed('restart site (no build)', () => restartSite(workspacePath!, { noBuild: true, timeoutSeconds: 300 }));
  assert.equal(restarted.healthy, true);
  assert.notEqual(restarted.pid, started.pid);

  // ----------------------------------------------------------------- gates
  const specPath = path.join(runDir, 'evidence', '02-brochure_site', 'stage-spec.resolved.json');
  await resolveStageSpec({
    specPath: path.join(inputs, 'stage-spec.json'),
    originByPortRole: info.origins as Record<string, unknown>,
    run: { runId: 'integration', workspacePath },
    outputPath: specPath,
  });
  const results: Record<string, GateResult> = {};
  for (const gateId of ['mcp', 'build', 'unit', 'ci-store', 'boot', 'e2e', 'a11y']) {
    const context = gateContext(gateId, specPath);
    results[gateId] = await timed(`gate ${gateId}`, () => BUILTIN_GATES[gateId](context));
    const written = JSON.parse(readFileSync(context.outPath, 'utf8'));
    assert.deepEqual(Object.keys(written), ['gate', 'stageId', 'startedAt', 'finishedAt', 'passed', 'minor', 'command', 'logPath', 'findings']);
    assert.equal(written.gate, gateId);
    console.log(`gate ${gateId}: passed=${results[gateId].passed} ${results[gateId].findings.map((f) => `[${f.severity}] ${f.requirement}`).join(' | ')}`);
  }
  assert.equal(results.build.passed, true, results.build.findings[0]?.evidence);
  assert.equal(results.build.command, 'dotnet build Kfbit.slnx');
  assert.deepEqual(results.unit.findings.map((f) => f.requirement), ['The stage ships unit tests']);
  assert.equal(results.boot.passed, true, results.boot.findings[0]?.evidence);
  assert.deepEqual(results.boot.findings.map((f) => f.severity), ['minor'], 'no home page yet: the channel root 404s');
  // Step 01 never serializes, so the first CI store leaves an untracked repository (as in the POC baseline).
  assert.match(results['ci-store'].findings[0]?.evidence ?? '', /\?\? Kfbit\.Web\/App_Data\/CIRepository\//);
  assert.equal(results.mcp.passed, true, results.mcp.findings.map((f) => f.evidence).join('\n'));
  // npm install was skipped, so the suites cannot run (the POC dry-run baseline shows the same).
  assert.equal(results.e2e.passed, false);
  assert.equal(results.a11y.passed, false);

  // ------------------------------------------------------------ checkpoint
  const checkpoint = await timed('checkpoint stage 02', () => saveStageCheckpoint({
    workspacePath: workspacePath!,
    runDir,
    stageId: '02-brochure_site',
    stageNumber: '02',
    message: 'stage 02: 02-brochure_site',
    tag: 'stage-02-green',
  }));
  assert.equal(checkpoint.outcome, 'green', checkpoint.failureReason ?? '');
  assert.ok(checkpoint.backupPath && existsSync(checkpoint.backupPath), 'the database was backed up');
  const log = await runNative('git', ['log', '--format=%s'], { cwd: workspacePath, logFile: path.join(root, 'git-log.log') });
  assert.deepEqual(log.stdout.trim().split(/\r?\n/), ['stage 02: 02-brochure_site', 'chore: foundation scaffold (stage 01)']);
  const tags = await runNative('git', ['tag', '--list'], { cwd: workspacePath, logFile: path.join(root, 'git-tag.log') });
  assert.deepEqual(tags.stdout.trim().split(/\r?\n/), ['stage-01-green', 'stage-02-green']);
  assert.equal((await getSiteStatus(workspacePath)).running, false, 'the checkpoint stops the site');
});
