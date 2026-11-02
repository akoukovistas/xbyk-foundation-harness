// The builtin gates (POC scripts/modules/gates.psm1, which had no tests) against fake dotnet, npm, npx and claude on
// PATH, with real git.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';

import { writeJsonFile } from '../../src/core/json.ts';
import { newTcpPortReservation, clearTcpPortReservation } from '../../src/platform/ports.ts';
import { run as a11y } from '../../src/gates/builtin/a11y.ts';
import { bootGateTiming, run as boot } from '../../src/gates/builtin/boot.ts';
import { run as build } from '../../src/gates/builtin/build.ts';
import { onlyVolatileChanges, run as ciStore } from '../../src/gates/builtin/ci-store.ts';
import { getTestFailureText } from '../../src/gates/builtin/common.ts';
import { run as e2e } from '../../src/gates/builtin/e2e.ts';
import { BUILTIN_GATES } from '../../src/gates/builtin/index.ts';
import { mcpGateTiming, run as mcp } from '../../src/gates/builtin/mcp.ts';
import { run as unit } from '../../src/gates/builtin/unit.ts';
import type { GateContext } from '../../src/pipeline/contracts.ts';
import { siteProcessNames, stopSite } from '../../src/workspace/site.ts';
import { createFakeTools, useFakePath, type FakeTools } from '../workspace/fake-tools.ts';

const isWindows = process.platform === 'win32';
const SECRET = 'f'.repeat(32);
let root: string;
let fake: FakeTools;
let restorePath: () => void;
let counter = 0;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-gates-'));
  fake = createFakeTools(path.join(root, 'bin'), ['dotnet', 'npm', 'npx', 'claude']);
  restorePath = useFakePath(fake);
  // The fake site's root process: cmd.exe running the shim on Windows, node elsewhere.
  siteProcessNames.push(isWindows ? 'cmd' : 'node');
  mcpGateTiming.attempts = 1;
  mcpGateTiming.probeTimeoutSeconds = 10;
  bootGateTiming.timeoutSeconds = 30;
});

after(async () => {
  restorePath();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

afterEach(async () => {
  await clearTcpPortReservation();
});

interface Workspace {
  path: string;
  context: (gateId: string) => GateContext;
}

async function newWorkspace(options: { info?: Record<string, unknown>; spec?: Record<string, unknown>; pkg?: Record<string, unknown>; mcp?: unknown } = {}): Promise<Workspace> {
  const workspace = path.join(root, `ws${++counter}`);
  mkdirSync(path.join(workspace, 'Demo.Web'), { recursive: true });
  const primary = await newTcpPortReservation();
  const secondary = await newTcpPortReservation();
  await clearTcpPortReservation();
  await writeJsonFile(path.join(workspace, 'workspace-info.json'), {
    projectPath: 'Demo.Web',
    solutionPath: 'Demo.slnx',
    bindingUrls: `http://localhost:${primary};http://localhost:${secondary}`,
    ...options.info,
  });
  await writeJsonFile(path.join(workspace, '.harness', 'secrets.json'), { AdminPassword: 'Adm1n!Password-xyz', HashStringSalt: 'salt-0000-1111', ManagementApiSecret: SECRET });
  if (options.pkg) await writeJsonFile(path.join(workspace, 'package.json'), options.pkg);
  if (options.mcp) await writeJsonFile(path.join(workspace, '.mcp.json'), options.mcp);
  const specPath = path.join(workspace, 'evidence', 'stage-spec.resolved.json');
  await writeJsonFile(specPath, {
    stageId: '02-brochure_site',
    channels: [{ codeName: 'DemoWeb', portRole: 'primary', origin: `http://localhost:${primary}` }],
    acceptance: [],
    ...options.spec,
  });
  const git = (...args: string[]) => spawnSync('git', args, { cwd: workspace, stdio: 'ignore' });
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@localhost');
  writeFileSync(path.join(workspace, '.gitignore'), '.harness/\nevidence/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
  return {
    path: workspace,
    context: (gateId) => ({
      gateId,
      stageId: '02-brochure_site',
      specPath,
      workspacePath: workspace,
      outPath: path.join(workspace, 'evidence', 'gates', `gate-${gateId}.json`),
      logPath: path.join(workspace, 'evidence', 'gates', `${gateId}.log`),
      minor: false,
      definition: { runner: 'builtin', builtin: gateId },
    }),
  };
}

const readGate = (context: GateContext) => JSON.parse(readFileSync(context.outPath, 'utf8'));

test('every builtin gate id the packs name has an implementation', () => {
  assert.deepEqual(Object.keys(BUILTIN_GATES), ['mcp', 'build', 'unit', 'boot', 'ci-store', 'forms', 'e2e', 'a11y', 'migration']);
});

test('build: a clean build passes and writes the POC shape', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: 'build', stdout: 'Build succeeded.\n' }]);
  const context = ws.context('build');
  const result = await build(context);
  assert.equal(result.passed, true);
  assert.equal(result.command, 'dotnet build Demo.slnx');
  assert.deepEqual(result.findings, []);
  const written = readGate(context);
  assert.deepEqual(Object.keys(written), ['gate', 'stageId', 'startedAt', 'finishedAt', 'passed', 'minor', 'command', 'logPath', 'findings']);
  assert.match(written.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}\+00:00$/);
  assert.ok(readFileSync(context.logPath, 'utf8').startsWith('# dotnet build Demo.slnx\n# cwd: '));
});

test('build: compiler errors become one blocker under the spec acceptance id', async () => {
  const ws = await newWorkspace({ spec: { acceptance: [{ id: 'A-02-01', gate: 'build', severity: 'blocker', text: 'builds' }] } });
  fake.set('dotnet', [{ match: 'build', stdout: 'Program.cs(3,1): error CS1002: ; expected\nnoise\nX.cs(1,1): ERROR CS0103: nope\n', exit: 1 }]);
  const result = await build(ws.context('build'));
  assert.equal(result.passed, false);
  assert.deepEqual(result.findings, [{
    requirement: 'A-02-01',
    severity: 'blocker',
    evidence: 'Program.cs(3,1): error CS1002: ; expected\nX.cs(1,1): ERROR CS0103: nope',
    reproduce: 'dotnet build Demo.slnx',
  }]);
});

test('build: a failure without error lines reports the log tail', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: 'build', stdout: 'MSBUILD : fatal\n', exit: 1 }]);
  const result = await build(ws.context('build'));
  assert.equal(result.findings[0].requirement, 'The solution builds');
  assert.match(result.findings[0].evidence, /# dotnet build Demo\.slnx[\s\S]*MSBUILD : fatal/);
});

test('unit: no test project is a minor finding and runs nothing', async () => {
  const ws = await newWorkspace();
  const before = fake.calls('dotnet').length;
  const result = await unit(ws.context('unit'));
  assert.equal(result.passed, true);
  assert.equal(result.command, 'dotnet test (skipped)');
  assert.deepEqual(result.findings, [{
    requirement: 'The stage ships unit tests',
    severity: 'minor',
    evidence: 'No *Tests.csproj found in the workspace; the unit gate had nothing to run.',
    reproduce: 'dotnet test',
  }]);
  assert.equal(fake.calls('dotnet').length, before);
});

test('unit: failing tests are a blocker with the failed lines', async () => {
  const ws = await newWorkspace();
  mkdirSync(path.join(ws.path, 'Demo.Tests'));
  writeFileSync(path.join(ws.path, 'Demo.Tests', 'Demo.Tests.csproj'), '<Project />');
  fake.set('dotnet', [{ match: 'test', stdout: '  Passed A\n  Failed Demo.Tests.Home [12 ms]\nError Message:\n', exit: 1 }]);
  const result = await unit(ws.context('unit'));
  assert.equal(result.command, 'dotnet test Demo.slnx --nologo');
  assert.equal(result.findings[0].evidence, '  Failed Demo.Tests.Home [12 ms]\nError Message:');
  assert.equal(result.findings[0].requirement, 'Unit tests pass');
});

test('ci-store: a CI repository the commit does not hold is a blocker naming the paths', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/@global/a.xml': '<a />' } }]);
  const result = await ciStore(ws.context('ci-store'));
  assert.equal(result.command, 'dotnet run --no-build --no-launch-profile --kxp-ci-store');
  assert.equal(result.findings[0].evidence, 'The CI repository changed when re-serialized, so the committed content is not what the database holds:\n?? Demo.Web/App_Data/CIRepository/');
  assert.equal(result.findings[0].reproduce, 'dotnet run --no-build --no-launch-profile --kxp-ci-store; git status --porcelain -- Demo.Web/App_Data/CIRepository');
  const call = fake.calls('dotnet').at(-1)!;
  assert.equal(path.resolve(call.cwd), path.join(ws.path, 'Demo.Web'));
  assert.equal(call.env.ASPNETCORE_ENVIRONMENT, 'Development', 'the gate serializes like the checkpoint, with the Development hash salt (POC #10 item 4)');
});

test('ci-store: a committed, unchanged repository passes', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/@global/a.xml': '<a />' } }]);
  await ciStore(ws.context('ci-store'));
  spawnSync('git', ['add', '-A'], { cwd: ws.path });
  spawnSync('git', ['commit', '-q', '-m', 'content'], { cwd: ws.path });
  const result = await ciStore(ws.context('ci-store'));
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
});

test('ci-store: a form whose submission counter moved keeps the committed file; a real change still blocks', async () => {
  const ws = await newWorkspace();
  const form = (items: number, name = 'Contact') => `<cms.form>\n  <FormDisplayName>${name}</FormDisplayName>\n  <FormItems>${items}</FormItems>\n</cms.form>\n`;
  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/@global/cms.form/contact.xml': form(0) } }]);
  await ciStore(ws.context('ci-store'));
  spawnSync('git', ['add', '-A'], { cwd: ws.path });
  spawnSync('git', ['commit', '-q', '-m', 'content'], { cwd: ws.path });

  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/@global/cms.form/contact.xml': form(3) } }]);
  const counted = await ciStore(ws.context('ci-store'));
  assert.deepEqual(counted.findings, []);
  assert.equal(readFileSync(path.join(ws.path, 'Demo.Web', 'App_Data', 'CIRepository', '@global', 'cms.form', 'contact.xml'), 'utf8').replace(/\r\n/g, '\n'), form(0));

  fake.set('dotnet', [{ match: '--kxp-ci-store', files: { 'App_Data/CIRepository/@global/cms.form/contact.xml': form(3, 'Contact us') } }]);
  const renamed = await ciStore(ws.context('ci-store'));
  assert.match(renamed.findings[0].evidence, /cms\.form\/contact\.xml/);
});

test('onlyVolatileChanges accepts a counter-only diff and nothing else', () => {
  const header = 'diff --git a/x.xml b/x.xml\nindex 1..2 100644\n--- a/x.xml\n+++ b/x.xml\n@@ -3 +3 @@\n';
  assert.equal(onlyVolatileChanges(`${header}-  <FormItems>0</FormItems>\n+  <FormItems>1</FormItems>\n`), true);
  assert.equal(onlyVolatileChanges(`${header}-  <FormDisplayName>A</FormDisplayName>\n+  <FormDisplayName>B</FormDisplayName>\n`), false);
  assert.equal(onlyVolatileChanges(''), false);
});

test('ci-store: a failing store, a missing repository and a missing project path each block', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: '--kxp-ci-store', stdout: 'Unhandled exception\n', exit: 3 }]);
  const failed = await ciStore(ws.context('ci-store'));
  assert.match(failed.findings[0].evidence, /Unhandled exception/);
  assert.equal(failed.findings[0].reproduce, 'dotnet run --no-build --no-launch-profile --kxp-ci-store (cwd Demo.Web)');

  fake.set('dotnet', [{ match: '--kxp-ci-store' }]);
  const missing = await ciStore(ws.context('ci-store'));
  assert.equal(missing.findings[0].evidence, `No CI repository at ${path.join(ws.path, 'Demo.Web', 'App_Data', 'CIRepository')} after --kxp-ci-store.`);

  const bare = await newWorkspace({ info: { projectPath: '' } });
  const notRun = await ciStore(bare.context('ci-store'));
  assert.equal(notRun.command, '(not run)');
  assert.equal(notRun.findings[0].evidence, 'workspace-info.json records no projectPath, so the CI store cannot run.');
});

test('e2e: no script is a minor finding', async () => {
  const ws = await newWorkspace({ pkg: { scripts: {} } });
  const result = await e2e(ws.context('e2e'));
  assert.equal(result.passed, true);
  assert.equal(result.command, 'npm run test:e2e (skipped)');
  assert.deepEqual(result.findings[0], {
    requirement: 'The end-to-end suite passes',
    severity: 'minor',
    evidence: "package.json declares no 'test:e2e' script; the e2e gate had nothing to run.",
    reproduce: 'npm run test:e2e',
  });
});

test('e2e: failed tests, their details and the summary are the evidence; the secret reaches the suite', async () => {
  const ws = await newWorkspace({ pkg: { scripts: { 'test:e2e': 'playwright test' } } });
  const log = [
    'Running 3 tests using 1 worker',
    '  ✓  1 [pages] › home.spec.ts:3:1 › home (1.2s)',
    '  ✘  2 [pages] › about.spec.ts:3:1 › about (2.0s)',
    '',
    '  1) [pages] › about.spec.ts:3:1 › about',
    '    Error: expect(received).toBe(expected)',
    '',
    '  1 failed',
    '  1 passed',
    '',
  ].join('\n');
  fake.set('npm', [{ match: 'test:e2e', stdout: log, exit: 1 }]);
  const result = await e2e(ws.context('e2e'));
  assert.equal(result.passed, false);
  assert.equal(result.command, 'npm run test:e2e -- --project=*pages --retries=1');
  assert.equal(result.findings[0].reproduce, 'npm run test:e2e -- --project=*pages --retries=1');
  assert.equal(result.findings[0].evidence, [
    '  ✘  2 [pages] › about.spec.ts:3:1 › about (2.0s)',
    '',
    '  1) [pages] › about.spec.ts:3:1 › about',
    '    Error: expect(received).toBe(expected)',
    '',
    '  1 failed',
    '  1 passed',
    '',
    '  1 failed',
    '  1 passed',
  ].join('\n'));
  const call = fake.calls('npm').at(-1)!;
  assert.deepEqual(call.args, ['run', 'test:e2e', '--', '--project=*pages', '--retries=1']);
  assert.equal(call.env.MANAGEMENT_API_SECRET, SECRET);
});

test('a11y: a passing suite has no findings; the pipeline-supplied environment wins', async () => {
  const ws = await newWorkspace({ pkg: { scripts: { 'test:a11y': 'playwright test' } } });
  fake.set('npm', [{ match: 'test:a11y', stdout: '  4 passed\n' }]);
  const result = await a11y({ ...ws.context('a11y'), env: { MANAGEMENT_API_SECRET: 'from-pipeline' } });
  assert.equal(result.passed, true);
  assert.equal(result.command, 'npm run test:a11y -- --retries=1');
  assert.equal(fake.calls('npm').at(-1)!.env.MANAGEMENT_API_SECRET, 'from-pipeline');
});

test('getTestFailureText falls back to the log tail without a failure marker', async () => {
  const file = path.join(root, 'tail.log');
  writeFileSync(file, "line 1\n(node:1) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.\nline 2\n");
  assert.equal(await getTestFailureText(file), 'line 1\nline 2');
});

const MCP_CONFIG = {
  mcpServers: {
    'xperience-management-mcp': {
      type: 'stdio',
      command: 'npx',
      args: ['@kentico/management-api-mcp@latest'],
      env: { MANAGEMENT_API_URL: 'http://localhost:1/kentico-api/management', MANAGEMENT_API_SECRET: '${MANAGEMENT_API_SECRET}' },
    },
  },
};

test('mcp: a server that offers tools passes; listing states are minor findings', async () => {
  const ws = await newWorkspace({ mcp: MCP_CONFIG });
  fake.set('claude', [{
    match: 'mcp list',
    stdout: [
      'Checking MCP server health...',
      '',
      'claude.ai Figma: https://mcp.figma.com/mcp - ! Needs authentication',
      'claude.ai Kentico Docs MCP: https://docs.kentico.com/mcp - ✓ Connected',
      'xperience-management-mcp: npx @kentico/management-api-mcp@latest - ✗ Failed to connect',
      '',
    ].join('\n'),
  }]);
  fake.set('npx', [{ match: 'management-api-mcp', mcpTools: ['list-content-types', 'create-page'] }]);
  const context = ws.context('mcp');
  const result = await mcp(context);
  assert.equal(result.passed, true, JSON.stringify(result.findings));
  assert.equal(result.command, 'claude mcp list');
  assert.deepEqual(result.findings, [
    {
      requirement: "MCP server 'xperience-management-mcp' is Connected before the builder starts",
      severity: 'minor',
      evidence: `'xperience-management-mcp' is 'not-connected' in claude mcp list; the builder receives it through --mcp-config instead. See ${context.logPath}.`,
      reproduce: `claude mcp list (cwd ${ws.path})`,
    },
    {
      requirement: 'Machine MCP servers are healthy',
      severity: 'minor',
      evidence: 'Not connected, and not required by this build: claude.ai Figma.',
      reproduce: `claude mcp list (cwd ${ws.path})`,
    },
  ]);
  const probe = fake.calls('npx').at(-1)!;
  assert.equal(probe.env.MANAGEMENT_API_SECRET, SECRET, 'the ${NAME} placeholder is filled from the harness environment');
  assert.equal(probe.env.MANAGEMENT_API_URL, 'http://localhost:1/kentico-api/management');
  assert.equal(fake.calls('claude').at(-1)!.env.MANAGEMENT_API_SECRET, SECRET);
});

test('mcp: a server with no tools blocks and says why', async () => {
  const ws = await newWorkspace({ mcp: MCP_CONFIG });
  fake.set('claude', [{ match: 'mcp list', stdout: 'xperience-management-mcp: npx x - ✓ Connected\n' }]);
  fake.set('npx', [{ match: 'management-api-mcp', stderr: 'Error: could not read the OpenAPI document\n', exit: 1 }]);
  const result = await mcp(ws.context('mcp'));
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  const [finding] = result.findings;
  assert.equal(finding.requirement, "MCP server 'xperience-management-mcp' offers tools to the session");
  assert.match(finding.evidence, /^The MCP handshake returned no tools: no tools\/list response within 10 seconds\. The OpenAPI document could not be fetched: .+ A server with no tools is why a builder silently does the work by hand\. stderr tail: Error: could not read the OpenAPI document/s);
  assert.equal(finding.reproduce, 'Start the site, then run: npx @kentico/management-api-mcp@latest');
});

test('mcp: a declared server missing from the listing blocks; an empty listing is noted', async () => {
  const ws = await newWorkspace({ mcp: { mcpServers: { other: { type: 'http', url: 'https://example.invalid/mcp' } } } });
  fake.set('claude', [{ match: 'mcp list', stdout: 'No MCP servers configured.\n' }]);
  const context = ws.context('mcp');
  const result = await mcp(context);
  assert.deepEqual(result.findings.map((f) => [f.severity, f.requirement]), [
    ['blocker', "MCP server 'other' is available to the builder session"],
    ['minor', 'claude mcp list reports the session MCP servers'],
  ]);
  assert.equal(result.findings[1].evidence, `claude mcp list listed no servers (exit 0). See ${context.logPath}.`);
});

test('mcp: no claude on PATH blocks before anything runs', async () => {
  const ws = await newWorkspace({ mcp: MCP_CONFIG });
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const saved = process.env[key];
  process.env[key] = path.join(root, 'nothing-here');
  try {
    const result = await mcp(ws.context('mcp'));
    assert.deepEqual(result.findings, [{ requirement: 'Claude Code CLI is on PATH', severity: 'blocker', evidence: 'claude was not found on PATH.', reproduce: 'claude --version' }]);
    assert.equal(result.command, 'claude mcp list');
  } finally {
    process.env[key] = saved;
  }
});

test('boot: the site comes up, a channel root without a home page is minor', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: 'run --project', serve: true }]);
  const context = ws.context('boot');
  try {
    const result = await boot(context);
    assert.equal(result.passed, true, JSON.stringify(result.findings));
    assert.equal(result.command, 'tools/Start-Site.ps1');
    const origin = JSON.parse(readFileSync(path.join(ws.path, 'workspace-info.json'), 'utf8')).bindingUrls.split(';')[0];
    assert.deepEqual(result.findings, [{
      requirement: 'The site boots and every channel origin answers',
      severity: 'minor',
      evidence: `Channel DemoWeb root ${origin} answered HTTP 404 - the binding is live but no home page is published yet.`,
      reproduce: `curl ${origin}`,
    }]);
    assert.equal(readFileSync(context.logPath, 'utf8').trim(), `health: ${origin}/_harness/health -> True`);
    const call = fake.calls('dotnet').at(-1)!;
    assert.deepEqual(call.args, ['run', '--project', 'Demo.Web', '--no-launch-profile', '--no-build']);
    assert.equal(call.env.ASPNETCORE_ENVIRONMENT, 'Development');
    assert.equal(call.env.MANAGEMENT_API_SECRET, SECRET);
  } finally {
    await stopSite(ws.path);
  }
});

test('boot: a site that exits at start is a blocker naming its log', async () => {
  const ws = await newWorkspace();
  fake.set('dotnet', [{ match: 'run --project', stderr: 'Unhandled exception. System.IO.IOException: address in use\n', exit: 1 }]);
  const result = await boot(ws.context('boot'));
  assert.equal(result.passed, false);
  assert.equal(result.findings[0].evidence, `The site process exited early with code 1. See ${path.join(ws.path, '.harness', 'site.err.log')}.`);
  assert.equal(result.findings[0].reproduce, 'pwsh tools/Start-Site.ps1');
  assert.match(readFileSync(path.join(ws.path, '.harness', 'site.err.log'), 'utf8'), /address in use/);
});
