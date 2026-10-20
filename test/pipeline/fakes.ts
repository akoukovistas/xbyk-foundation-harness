// In-memory stand-ins for the workspace side (src/pipeline/contracts.ts) so the stage pipeline runs end to end with the
// Claude stub and no .NET, SQL or site: a provisioned workspace that is a plain git repository, gates that return what
// a parity golden recorded, a checkpoint that commits and tags, and a site that is always up.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { roundTripTimestamp, writeJournalEvent } from '../../src/core/journal.ts';
import { writeJsonFile } from '../../src/core/json.ts';
import type { WorkspaceSide } from '../../src/pipeline/context.ts';
import type { CheckpointOptions, GateContext, GateFinding, GateResult, ProvisionOptions } from '../../src/pipeline/contracts.ts';

/** A short temporary root with its long name resolved (child processes report long names on Windows). */
export async function tempRoot(prefix: string): Promise<string> {
  return mkdtemp(path.join(realpathSync.native(tmpdir()), prefix));
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=kfb test', '-c', 'user.email=kfb@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export interface FakeGateRecord {
  passed: boolean;
  minor: boolean;
  findings: { requirement: string; severity: 'blocker' | 'minor'; evidence?: string }[];
}

export interface FakeWorkspaceOptions {
  /** Where the workspace folder is created. */
  root: string;
  /** Gate results by gate id; a gate without one passes with no finding. */
  gates: Record<string, FakeGateRecord>;
  /** The .claude/settings.json allow list a provisioned workspace carries. */
  allowedTools: string[];
  /** MCP servers of .harness/mcp-servers.json. */
  mcpServers: string[];
  /** Journal events step 01 writes, e.g. the POC golden's downgrade and checkpoint lines (workspacePath is filled in). */
  stepOneEvents: Record<string, unknown>[];
  databaseName?: string;
  origin?: string;
}

export interface FakeWorkspace {
  side: WorkspaceSide;
  /** Gate ids in the order they ran, per call. */
  gateCalls: string[];
  siteCalls: string[];
  checkpoints: CheckpointOptions[];
  /** Writes the gate results the node gate stand-in reads (KFB_FAKE_GATE_RESULTS). */
  writeGateResults(file: string): Promise<void>;
}

function gateResult(gate: string, stageId: string, record: FakeGateRecord | undefined, logPath: string): GateResult {
  const findings: GateFinding[] = (record?.findings ?? []).map((f) => ({
    requirement: f.requirement, severity: f.severity, evidence: f.evidence ?? `fake evidence for ${f.requirement}`, reproduce: null,
  }));
  writeFileSync(logPath, `fake ${gate} log\n`, 'utf8');
  return {
    gate, stageId, startedAt: roundTripTimestamp(), finishedAt: roundTripTimestamp(),
    passed: record ? record.passed || record.minor : true, minor: false, command: `fake ${gate}`, logPath, findings,
  };
}

/** A workspace side whose provisioning, checkpoint, site and built-in gates are fakes. */
export function fakeWorkspaceSide(options: FakeWorkspaceOptions): FakeWorkspace {
  const gateCalls: string[] = [];
  const siteCalls: string[] = [];
  const checkpoints: CheckpointOptions[] = [];
  const databaseName = options.databaseName ?? 'Xbyk.Demo.20261020-101500';
  const status = { running: true, pid: 4242, url: options.origin ?? 'http://localhost:51234', healthy: true };

  const side: WorkspaceSide = {
    provisionWorkspace: async (provision: ProvisionOptions) => {
      const workspacePath = path.join(options.root, 'ws');
      mkdirSync(path.join(workspacePath, '.harness'), { recursive: true });
      mkdirSync(path.join(workspacePath, '.claude'), { recursive: true });
      await writeFile(path.join(workspacePath, '.gitignore'), '.harness/\nclaude-local-artifacts/\n', 'utf8');
      await writeJsonFile(path.join(workspacePath, 'workspace-info.json'), {
        projectName: provision.projectName,
        brand: provision.brand,
        projectPath: `${provision.projectName}.Web`,
        databaseName,
        sqlServer: provision.sqlServer,
        primaryLanguage: provision.primaryLanguage,
        origins: { primary: options.origin ?? 'http://localhost:51234', secondary: '' },
        runPath: provision.runDir,
      });
      await writeJsonFile(path.join(workspacePath, '.harness', 'secrets.json'), { AdminPassword: 'x', HashStringSalt: 'y', ManagementApiSecret: 'fake-secret' });
      await writeJsonFile(path.join(workspacePath, '.harness', 'mcp-servers.json'), {
        mcpServers: Object.fromEntries(options.mcpServers.map((name) => [name, { type: 'stdio', command: 'npx', args: [] }])),
      });
      await writeJsonFile(path.join(workspacePath, '.claude', 'settings.json'), { permissions: { allow: options.allowedTools } });
      git(workspacePath, 'init', '-q');
      git(workspacePath, 'add', '-A');
      git(workspacePath, 'commit', '-q', '-m', 'chore: foundation scaffold (stage 01)');
      git(workspacePath, 'tag', '-f', 'stage-01-green');
      const downgrades: { capability: string; reason: string; consequence: string }[] = [];
      for (const event of options.stepOneEvents) {
        const { event: name, stageId, workPackageId: _wp, ...data } = event as { event: 'downgrade' | 'checkpoint'; stageId: string; workPackageId?: string };
        if ('workspacePath' in data) (data as Record<string, unknown>).workspacePath = workspacePath;
        if (name === 'downgrade') downgrades.push(data as never);
        writeJournalEvent(provision.runDir, name, { stageId, data });
      }
      return { workspacePath, downgrades, journaled: true, databaseName };
    },
    saveStageCheckpoint: async (checkpoint) => {
      checkpoints.push(checkpoint);
      git(checkpoint.workspacePath, 'add', '-A');
      git(checkpoint.workspacePath, 'commit', '-q', '-m', checkpoint.message);
      git(checkpoint.workspacePath, 'tag', '-f', checkpoint.tag);
      const commit = git(checkpoint.workspacePath, 'rev-parse', 'HEAD').trim();
      const backupPath = path.join(checkpoint.workspacePath, '.harness', 'backups', `${databaseName}-stage-${checkpoint.stageNumber}.bak`);
      writeJournalEvent(checkpoint.runDir, 'checkpoint', {
        stageId: checkpoint.stageId,
        data: { stageId: checkpoint.stageId, stageNumber: checkpoint.stageNumber, commit, tag: checkpoint.tag, backupPath, checkpointAt: roundTripTimestamp() },
      });
      return { outcome: 'green', commit, tag: checkpoint.tag, backupPath, failureReason: null, journaled: true };
    },
    site: {
      startSite: async () => { siteCalls.push('start'); return status; },
      stopSite: async () => { siteCalls.push('stop'); return { ...status, running: false }; },
      restartSite: async () => { siteCalls.push('restart'); return status; },
      getSiteStatus: async () => status,
    },
    linkBuildResources: async () => true,
    runBuiltinGate: async (_builtin: string, context: GateContext) => {
      gateCalls.push(context.gateId);
      return gateResult(context.gateId, context.stageId, options.gates[context.gateId], context.logPath);
    },
  };

  return {
    side,
    gateCalls,
    siteCalls,
    checkpoints,
    writeGateResults: async (file) => writeJsonFile(file, options.gates).then(() => undefined),
  };
}

/** The node gate stand-in: gates/<name>.mjs scripts that answer from KFB_FAKE_GATE_RESULTS with the gate CLI. */
export const FAKE_NODE_GATE = `import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
const out = value('--out');
const gate = /^gate-(.+)\\.json$/.exec(path.basename(out))[1];
const records = JSON.parse(readFileSync(process.env.KFB_FAKE_GATE_RESULTS, 'utf8'));
const record = records[gate];
const findings = (record?.findings ?? []).map((f) => ({ requirement: f.requirement, severity: f.severity, evidence: f.evidence ?? 'fake evidence for ' + f.requirement, reproduce: null }));
const passed = record ? record.passed || record.minor : true;
const now = new Date().toISOString();
writeFileSync(value('--log'), 'fake ' + gate + ' log\\n');
writeFileSync(out, JSON.stringify({ gate, stageId: 'from-spec', startedAt: now, finishedAt: now, passed, minor: false, command: 'fake ' + gate, logPath: value('--log'), findings }, null, 2));
process.exit(passed ? 0 : 1);
`;

/** A gate script root whose gates/*.mjs are the stand-in, for every node gate the packs declare. */
export async function fakeGateScriptRoot(root: string, scripts: readonly string[]): Promise<string> {
  const scriptRoot = path.join(root, 'harness');
  mkdirSync(path.join(scriptRoot, 'gates'), { recursive: true });
  for (const script of scripts) await writeFile(path.join(scriptRoot, ...script.split('/')), FAKE_NODE_GATE, 'utf8');
  return scriptRoot;
}
