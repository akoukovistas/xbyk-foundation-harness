// kfb doctor: plan section 8's checks, --fix and the probe parser. Fakes only: a temp Claude config folder with plugin
// files, fake claude / npm / dotnet / git / sqllocaldb / reg on PATH, and an injected preflight or probe session. The
// real --probe (a paid headless session) never runs here.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { main } from '../../src/cli/main.ts';
import {
  DOCTOR_CHECK_IDS, KENTICO_PLUGIN, parseProbeOutput, pluginEnabled, pluginInstalled, runDoctor, type DoctorOptions,
} from '../../src/doctor/doctor.ts';
import type { EnvironmentRecord, PreflightOptions } from '../../src/pipeline/environment.ts';
import { createFakeTools, type FakeTools } from '../workspace/fake-tools.ts';
import { quiet } from '../brief/helpers.ts';

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function temp(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'kfb-doctor-'));
  roots.push(root);
  return root;
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2), 'utf8');
}

const installedPlugins = (records: object[]) => ({ version: 2, plugins: { [KENTICO_PLUGIN]: records } });

/** A preflight record as testEnvironment returns it: everything fine, the given MCP servers. */
function record(mcpServers: Record<string, string>, extra: EnvironmentRecord['checks'] = []): EnvironmentRecord {
  const ok = (name: string, detail: string) => ({ name, status: 'ok' as const, detail, remedy: null });
  return {
    checkedAt: '', machine: 'm', node: 'v22.18.0', os: 'os', dotnetSdks: [], dotnetRuntimes: [], templateVersion: '31.8.4', xperienceVersion: '31.8.4',
    npm: '11.10.0', git: 'git', claude: '2.1.306', mcpServers, sqlServer: '(localdb)\\MSSQLLocalDB', localDbInstances: [], licenseFile: 'x', workspaceRoot: 'C:\\w', freeDiskGb: 100,
    checks: [
      ok('dotnet SDK', '10.0.303'), ok('ASP.NET Core runtime', '10.0.11'), ok('Kentico.Xperience.Templates', '31.8.4'), ok('SQL LocalDB', 'started'),
      ok('Node.js', 'v22.18.0'), ok('npm', '11.10.0'), ok('git', 'git'), ok('Claude Code', '2.1.306 (Claude Code)'),
      ok('Kentico Docs MCP', 'claude.ai Kentico Docs MCP'), { name: 'Kentico feedback MCP', status: 'warning', detail: 'not connected', remedy: null },
      ok('Design comparer (Playwright)', 'playwright 1.61.1'), ok('Playwright Chromium', 'chrome'), ok('Xperience license', 'present'), ok('Free disk', '100 GB'),
      ...extra,
    ],
  };
}

/** Fake npm (management MCP resolvable), claude and reg first on PATH for the duration of `fn`. */
async function withFakes<T>(fakes: FakeTools, fn: () => Promise<T>): Promise<T> {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const previous = process.env[key];
  const ci = process.env.CI;
  process.env[key] = fakes.path;
  // The fakes are the only claude this test can reach; the CI guard is exercised separately through options.env.
  delete process.env.CI;
  try {
    return await fn();
  } finally {
    process.env[key] = previous;
    if (ci !== undefined) process.env.CI = ci;
  }
}

async function setup(): Promise<{ root: string; config: string; project: string; fakes: FakeTools; base: DoctorOptions }> {
  const root = await temp();
  const config = path.join(root, 'home', '.claude');
  const project = path.join(root, 'project');
  await mkdir(project, { recursive: true });
  const fakes = createFakeTools(path.join(root, 'bin'), ['npm', 'claude', 'reg']);
  fakes.set('npm', [{ match: 'view @kentico/management-api-mcp version', stdout: '31.9.3\n' }]);
  fakes.set('reg', [{ stdout: '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\FileSystem\r\n    LongPathsEnabled    REG_DWORD    0x1\r\n' }]);
  fakes.set('claude', []);
  return { root, config, project, fakes, base: { claudeConfigDir: config, projectDir: project, env: { PATH: fakes.path }, resolveXperienceVersion: async () => '31.8.4' } };
}

describe('plugin checks', () => {
  it('reads installed_plugins.json: user scope counts, another project\'s local install does not', async () => {
    const { config, project } = await setup();
    assert.equal(pluginInstalled(config, project).installed, false);
    await writeJson(path.join(config, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'local', projectPath: path.join(project, '..', 'other'), version: '1.0.0' }]));
    assert.match(pluginInstalled(config, project).detail, /only for other projects/);
    await writeJson(path.join(config, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'local', projectPath: project, version: '1.0.0' }]));
    assert.equal(pluginInstalled(config, project).installed, true);
    await writeJson(path.join(config, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'user', version: '1.0.0' }]));
    assert.match(pluginInstalled(config, project).detail, /1\.0\.0 \(user scope\)/);
  });

  it('reads enabledPlugins with local settings over project settings over user settings', async () => {
    const { config, project } = await setup();
    assert.equal(pluginEnabled(config, project).enabled, false);
    await writeJson(path.join(config, 'settings.json'), { enabledPlugins: { [KENTICO_PLUGIN]: true } });
    assert.equal(pluginEnabled(config, project).enabled, true);
    await writeJson(path.join(project, '.claude', 'settings.local.json'), { enabledPlugins: { [KENTICO_PLUGIN]: false } });
    const local = pluginEnabled(config, project);
    assert.equal(local.enabled, false);
    assert.match(local.detail, /disabled in .*settings\.local\.json/);
  });
});

describe('the probe parser', () => {
  const init = (tools: string[]) => JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: [] });
  const use = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__claude_ai_Kentico_Docs_MCP__kentico_docs_search', input: { query: 'content types' } }] } });
  const result = (content: string, isError = false) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: isError, content }] } });
  const end = JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.0123, permission_denials: [] });
  const tools = ['Read', 'mcp__claude_ai_Kentico_Docs_MCP__kentico_docs_search', 'mcp__claude_ai_Kentico_Docs_MCP__kentico_docs_fetch'];

  it('ok when the tool is visible and its call returns a result', () => {
    const probe = parseProbeOutput([init(tools), use, result('[{"title":"Content types"}]'), end].join('\n'));
    assert.deepEqual([probe.status, probe.visible, probe.called, probe.authorised, probe.costUsd], ['ok', true, true, true, 0.0123]);
  });
  it('blocker when headless sessions do not see the tool', () => {
    const probe = parseProbeOutput([init(['Read']), end].join('\n'));
    assert.equal(probe.status, 'blocker');
    assert.match(probe.message, /does not see a Kentico Docs search tool/);
  });
  it('blocker when the call fails (an unauthorised connector)', () => {
    const probe = parseProbeOutput([init(tools), use, result('Error: Unauthorized - complete the OAuth flow', true), end].join('\n'));
    assert.equal(probe.status, 'blocker');
    assert.match(probe.message, /call failed \(not authorised\?\): Error: Unauthorized/);
  });
  it('blocker when the session was not permitted to call it; warning when it simply did not', () => {
    const denied = JSON.stringify({ type: 'result', total_cost_usd: 0.01, permission_denials: [{ tool_name: 'mcp__kentico-docs__kentico_docs_search' }] });
    assert.equal(parseProbeOutput([init(tools), denied].join('\n')).status, 'blocker');
    assert.equal(parseProbeOutput([init(tools), end].join('\n')).status, 'warning');
    assert.equal(parseProbeOutput('').status, 'blocker');
  });
});

describe('runDoctor', () => {
  it('reports every check id in order, the plugin and Playwright gaps, and is not ready', async () => {
    const { fakes, base } = await setup();
    const report = await withFakes(fakes, () => runDoctor({ ...base, preflight: async () => record({ 'claude.ai Kentico Docs MCP': 'connected' }) }));
    assert.equal(report.schemaVersion, 1);
    assert.deepEqual(report.checks.map((c) => c.id), [...DOCTOR_CHECK_IDS]);
    for (const check of report.checks) assert.ok(['ok', 'warning', 'blocker', 'skipped'].includes(check.status), check.id);
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    assert.equal(status['kentico-plugin-installed'], 'blocker');
    assert.equal(status['kentico-plugin-enabled'], 'skipped');
    assert.equal(status['playwright-mcp'], 'warning');
    assert.equal(status['management-api-mcp'], 'ok');
    assert.equal(status['docs-mcp-probe'], 'skipped');
    assert.equal(status['windows-longpaths'], process.platform === 'win32' ? 'ok' : 'skipped');
    assert.equal(report.ready, false);
    assert.equal(report.restartRequired, false);
    assert.deepEqual(report.fixesApplied, []);
    assert.equal(fakes.calls('claude').length, 0, 'without --fix nothing is installed');
  });

  it('--fix installs the marketplace, plugin and Playwright MCP, then asks for a restart', async () => {
    const { config, fakes, base } = await setup();
    // `claude plugin install` writes what the real CLI writes: the install record and the enabled flag.
    fakes.set('claude', [{
      match: 'plugin install',
      files: {
        [path.join(config, 'plugins', 'installed_plugins.json')]: JSON.stringify(installedPlugins([{ scope: 'user', version: '1.0.0' }])),
        [path.join(config, 'settings.json')]: JSON.stringify({ enabledPlugins: { [KENTICO_PLUGIN]: true } }),
      },
    }]);
    let calls = 0;
    const preflight = async () => (++calls === 1 ? record({ 'claude.ai Kentico Docs MCP': 'connected' }) : record({ 'claude.ai Kentico Docs MCP': 'connected', playwright: 'connected' }));
    const report = await withFakes(fakes, () => runDoctor({ ...base, fix: true, probe: true, preflight, probeSession: async () => { throw new Error('the probe must not run after a restart-requiring fix'); } }));
    assert.deepEqual(fakes.calls('claude').map((c) => c.args.join(' ')), [
      'plugin marketplace add Kentico/xperience-by-kentico-kenticopilot',
      `plugin install ${KENTICO_PLUGIN}`,
      'mcp add --scope user playwright -- npx @playwright/mcp@latest',
    ]);
    assert.deepEqual(report.fixesApplied.map((f) => [f.id, f.ok, f.restart]), [['kentico-plugin-installed', true, true], ['kentico-plugin-installed', true, true], ['playwright-mcp', true, true]]);
    assert.equal(report.restartRequired, true);
    assert.match(report.message, /Restart Claude Code now/);
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    assert.equal(status['kentico-plugin-installed'], 'ok');
    assert.equal(status['kentico-plugin-enabled'], 'ok');
    assert.equal(status['docs-mcp-probe'], 'skipped');
    assert.equal(report.ready, true);
  });

  it('--fix registers the Docs MCP only when there is none, never over one that needs authentication', async () => {
    const { config, fakes, base } = await setup();
    await writeJson(path.join(config, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'user', version: '1.0.0' }]));
    await writeJson(path.join(config, 'settings.json'), { enabledPlugins: { [KENTICO_PLUGIN]: true } });
    const docsBlocker = { name: 'Kentico Docs MCP', status: 'blocker' as const, detail: 'No connected Kentico Docs MCP', remedy: 'add it' };
    const noDocs = record({ playwright: 'connected' });
    noDocs.checks = noDocs.checks.filter((c) => c.name !== 'Kentico Docs MCP').concat(docsBlocker);
    await withFakes(fakes, () => runDoctor({ ...base, fix: true, preflight: async () => noDocs }));
    assert.deepEqual(fakes.calls('claude').map((c) => c.args.join(' ')), ['mcp add --transport http --scope user kentico-docs https://docs.kentico.com/mcp']);

    const { fakes: fakes2, base: base2, config: config2 } = await setup();
    await writeJson(path.join(config2, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'user', version: '1.0.0' }]));
    await writeJson(path.join(config2, 'settings.json'), { enabledPlugins: { [KENTICO_PLUGIN]: true } });
    const unauthorised = record({ 'kentico-docs': 'needs-authentication', playwright: 'connected' });
    unauthorised.checks = unauthorised.checks.filter((c) => c.name !== 'Kentico Docs MCP').concat(docsBlocker);
    const report = await withFakes(fakes2, () => runDoctor({ ...base2, fix: true, preflight: async () => unauthorised }));
    assert.equal(fakes2.calls('claude').length, 0);
    assert.equal(report.restartRequired, false);
    assert.match(report.message, /Nothing to fix automatically/);
  });

  it('--probe reports the headless session\'s verdict, with the Docs servers it may call', async () => {
    const { config, fakes, base } = await setup();
    await writeJson(path.join(config, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'user', version: '1.0.0' }]));
    await writeJson(path.join(config, 'settings.json'), { enabledPlugins: { [KENTICO_PLUGIN]: true } });
    let servers: string[] = [];
    const report = await withFakes(fakes, () => runDoctor({
      ...base, probe: true, preflight: async () => record({ 'claude.ai Kentico Docs MCP': 'connected', playwright: 'connected' }),
      probeSession: async (docs) => {
        servers = docs;
        return { status: 'ok', message: 'visible and authorised', visible: true, called: true, authorised: true, costUsd: 0.01, evidence: null };
      },
    }));
    assert.deepEqual(servers, ['claude.ai Kentico Docs MCP']);
    assert.deepEqual(report.checks.find((c) => c.id === 'docs-mcp-probe'), { id: 'docs-mcp-probe', status: 'ok', message: 'visible and authorised', fix: null });
    assert.equal(report.ready, true);
  });

  it('in CI the real claude CLI is never run: the preflight records the stub and the Claude checks are skipped', async () => {
    const { fakes, base } = await setup();
    let seen: PreflightOptions | undefined;
    const report = await withFakes(fakes, () => runDoctor({ ...base, env: { ...base.env, CI: 'true' }, fix: true, probe: true, preflight: async (options) => {
      seen = options;
      return record({});
    } }));
    assert.equal(seen?.dryRun, true);
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    for (const id of ['claude-code', 'docs-mcp-probe', 'playwright-mcp', 'mcp-servers']) assert.equal(status[id], 'skipped', id);
    assert.equal(fakes.calls('claude').length, 0);
  });

  it('runs the real preflight against fake tools only, and kfb doctor --json prints the contract', async () => {
    const { root, config, project, fakes } = await setup();
    const all = createFakeTools(fakes.bin, ['dotnet', 'sqllocaldb', 'git']);
    all.set('dotnet', [
      { match: '--list-sdks', stdout: '10.0.303 [C:\\dotnet\\sdk]\n' },
      { match: '--list-runtimes', stdout: 'Microsoft.AspNetCore.App 10.0.11 [C:\\dotnet\\shared]\n' },
      { match: 'new uninstall', stdout: 'Kentico.Xperience.Templates\n   Version: 31.8.4\n' },
    ]);
    all.set('sqllocaldb', [{ match: 'info', stdout: 'MSSQLLocalDB\n' }, { stdout: 'started\n' }]);
    all.set('git', [{ match: '--version', stdout: 'git version 2.54.0\n' }, { match: 'core.longpaths', stdout: 'true\n' }]);
    fakes.set('npm', [{ match: 'view @kentico/management-api-mcp version', stdout: '31.9.3\n' }, { match: '--version', stdout: '11.10.0\n' }]);
    fakes.set('claude', [{ match: '--version', stdout: '2.1.306 (Claude Code)\n' }, { match: 'mcp list', stdout: 'Checking MCP server health...\n\nclaude.ai Kentico Docs MCP: https://docs.kentico.com/mcp - ✓ Connected\nplaywright: npx @playwright/mcp@latest - ✓ Connected\n' }]);
    await writeJson(path.join(config, 'plugins', 'installed_plugins.json'), installedPlugins([{ scope: 'user', version: '1.0.0' }]));
    await writeJson(path.join(config, 'settings.json'), { enabledPlugins: { [KENTICO_PLUGIN]: true } });
    const licence = path.join(root, 'licence.txt');
    await writeFile(licence, 'not read', 'utf8');
    // A harness root whose design comparer has Playwright and a browser that exists.
    const harness = path.join(root, 'harness');
    const playwright = path.join(harness, 'vendor', 'design-validation', 'node_modules', 'playwright');
    await mkdir(playwright, { recursive: true });
    await writeFile(path.join(harness, 'vendor', 'design-validation', 'package.json'), JSON.stringify({ name: 'dv', private: true }));
    await writeFile(path.join(playwright, 'package.json'), JSON.stringify({ name: 'playwright', version: '1.61.1', main: 'index.js' }));
    await writeFile(path.join(playwright, 'index.js'), `exports.chromium = { executablePath: () => ${JSON.stringify(licence)} };\n`);

    const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const previous = process.env[key];
    const ci = process.env.CI;
    process.env[key] = fakes.bin; // fakes only: no real tool can answer
    delete process.env.CI;
    try {
      const report = await runDoctor({ claudeConfigDir: config, projectDir: project, licenseFile: licence, workspaceRoot: root, harnessRoot: harness, env: { PATH: fakes.bin }, resolveXperienceVersion: async () => '31.8.4' });
      const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
      for (const id of ['node', 'git', 'dotnet-sdk', 'aspnet-runtime', 'xperience-templates', 'sql', 'license', 'claude-code', 'docs-mcp', 'playwright-mcp', 'management-api-mcp', 'kentico-plugin-installed', 'kentico-plugin-enabled', 'design-comparer', 'playwright-chromium']) {
        assert.equal(status[id], 'ok', `${id}: ${report.checks.find((c) => c.id === id)?.message}`);
      }
      assert.equal(report.ready, true, JSON.stringify(report.checks.filter((c) => c.status === 'blocker')));

      const cli = await quiet(() => main(['doctor', '--json', '--license', licence, '--workspace-root', root, '--project', project, '--xperience-version', '31.8.4']));
      const output = JSON.parse(cli.out);
      assert.deepEqual(Object.keys(output).sort(), ['checks', 'error', 'exitCode', 'fixesApplied', 'kind', 'message', 'ready', 'restartRequired', 'schemaVersion']);
      assert.deepEqual(output.checks.map((c: { id: string }) => c.id), [...DOCTOR_CHECK_IDS]);
      for (const check of output.checks) assert.deepEqual(Object.keys(check).sort(), ['fix', 'id', 'message', 'status']);
      assert.equal(cli.value, output.ready ? 0 : 1);
    } finally {
      process.env[key] = previous;
      if (ci !== undefined) process.env.CI = ci;
    }
  });

  it('kfb doctor rejects an unknown option with exit code 2', async () => {
    const { value, out } = await quiet(() => main(['doctor', '--json', '--bogus']));
    assert.equal(value, 2);
    assert.equal(JSON.parse(out).exitCode, 2);
  });
});
